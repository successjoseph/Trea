/**
 * Reopening, closing again and locking months. The rule itself lives in
 * src/calc/periods.js; this module applies it to the live state and writes.
 */
import { state } from '../core/state.js';
import { now, monthKey, monthLabel, monthEndMs } from '../core/time.js';
import { fmt } from '../core/money.js';
import { periodIndex, periodState, postingMonth } from '../calc/periods.js';
import { groupByMonth, balanceAsOf } from '../data/ledger.js';
import { ValidationError } from '../data/transactions.js';
import { guard, setRecord } from './store.js';

export const currentIndex = (extraSealed = []) => {
    const index = periodIndex({ snapshots: state.snapshots, periods: state.periods });
    for (const mk of extraSealed) index.sealed.add(mk);
    return index;
};

export const stateOf = (mk) => periodState(mk, currentIndex());

/** Where an entry dated `dateKey` counts today. */
export function postingFor(dateKey, extraSealed = []) {
    return postingMonth(dateKey, currentIndex(extraSealed), monthKey());
}

function entry(action, reason) {
    return { action, by: state.session.email, atMs: now(), reason: String(reason ?? '').slice(0, 300) };
}

function historyOf(mk) {
    return state.periods.find((p) => (p.monthKey ?? p.id) === mk)?.history ?? [];
}

export async function reopenMonth(mk, reason) {
    guard('period.manage');
    const s = stateOf(mk);
    if (s === 'locked') throw new ValidationError(`${monthLabel(mk)} is locked because it was filed. Fixes go in the current month.`);
    if (s !== 'closed') throw new ValidationError(`${monthLabel(mk)} is not closed.`);
    if (!String(reason ?? '').trim()) throw new ValidationError('Give a reason for reopening the month.');
    await setRecord('periods', mk, {
        monthKey: mk, reopened: true, locked: false,
        history: [...historyOf(mk), entry('reopened', reason)]
    }, `Reopened ${monthLabel(mk)}: ${String(reason).slice(0, 200)}`);
}

/** Figures a reopened month closes with now, stored beside the original seal. */
function amendedFigures(mk) {
    const month = groupByMonth(state.transactions).find((m) => m.monthKey === mk);
    return {
        amendedNetMinor: month?.netMinor ?? 0,
        amendedClosingMinor: balanceAsOf(state.transactions, monthEndMs(mk))
    };
}

export async function closeAgain(mk) {
    guard('period.manage');
    if (stateOf(mk) !== 'reopened') throw new ValidationError(`${monthLabel(mk)} is not reopened.`);
    const figures = amendedFigures(mk);
    await setRecord('periods', mk, {
        monthKey: mk, reopened: false, ...figures,
        history: [...historyOf(mk), entry('closed again', `Net now ${fmt(figures.amendedNetMinor)}`)]
    }, `Closed ${monthLabel(mk)} again at ${fmt(figures.amendedClosingMinor)}`);
}

/** Lock for good, once taxes or reports for the month are filed. */
export async function lockMonth(mk, reason) {
    guard('period.manage');
    if (mk >= monthKey()) throw new ValidationError('Only a month that has ended can be locked.');
    const s = stateOf(mk);
    if (s === 'locked') throw new ValidationError(`${monthLabel(mk)} is already locked.`);
    if (!String(reason ?? '').trim()) throw new ValidationError('Say what was filed, for example "VAT return filed 21 March".');
    const figures = s === 'reopened' ? amendedFigures(mk) : {};
    await setRecord('periods', mk, {
        monthKey: mk, reopened: false, locked: true, ...figures,
        history: [...historyOf(mk), entry('locked', reason)]
    }, `Locked ${monthLabel(mk)} for good: ${String(reason).slice(0, 200)}`);
}
