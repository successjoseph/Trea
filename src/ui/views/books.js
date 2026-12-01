/**
 * Books: the double-entry side. Accounts, journal, trial balance, months
 * (open, closed, reopened, locked), bank statements, other currencies,
 * assets and loans. One tab each, kept in the address (#books/journal).
 */
import { state } from '../../core/state.js';
import { escapeHtml } from '../../core/dom.js';
import { fmt } from '../../core/money.js';
import { monthLabel, monthKey, dayKey, fmtDateTime } from '../../core/time.js';
import { can } from '../../core/rbac.js';
import { pageTitle, button, statusDot, listRow, switchTitle, faint, emptyState, panel, factRow, INPUT_CLASS } from '../components.js';
import { chart, allJournals, fxValuation } from '../../features/books.js';
import { currentIndex } from '../../features/periods.js';
import { periodRows } from '../../calc/periods.js';
import { trialBalance, accountBalancesByMonth, debitNormal, ACCOUNT_TYPES } from '../../calc/accounts.js';
import { depreciationSchedule, bookValueAt } from '../../calc/depreciation.js';
import { loanSchedule, loanSummary, effectiveAnnualRate } from '../../calc/loans.js';
import { MAPPABLE } from '../../calc/bankStatement.js';

const TABS = [
    { id: 'accounts', label: 'Accounts' },
    { id: 'journal', label: 'Journal' },
    { id: 'trial', label: 'Trial balance' },
    { id: 'months', label: 'Months' },
    { id: 'statements', label: 'Statements' },
    { id: 'currencies', label: 'Currencies' },
    { id: 'assets', label: 'Assets' },
    { id: 'loans', label: 'Loans' }
];

export function currentTab() {
    return TABS.some((t) => t.id === state.ui.sub) ? state.ui.sub : 'accounts';
}

const TYPE_LABELS = { asset: 'Assets', liability: 'Liabilities', equity: 'Equity', income: 'Income', expense: 'Expenses' };
const SOURCE_LABELS = { entry: 'Entry', invoice: 'Invoice', payroll: 'Payroll', depreciation: 'Depreciation', manual: 'Journal' };
const STATE_TONE = { open: 'active', closed: 'void', reopened: 'pending', locked: 'danger' };
const STATE_LABEL = { open: 'Open', closed: 'Closed', reopened: 'Reopened', locked: 'Locked' };

const accountName = (code) => chart().find((a) => a.code === code)?.name ?? `Account ${code}`;

/* -------------------------------------------------------------- Accounts */

function accountsTab() {
    const c = chart();
    const balances = accountBalancesByMonth(allJournals());
    return faint('Every entry lands in two accounts. Categories map to accounts; add your own accounts to split things further.')
        + ACCOUNT_TYPES.map((type) => {
            const rows = c.filter((a) => a.type === type);
            const sign = debitNormal(type) ? 1 : -1;
            return `<h3 class="text-[13px] ink-3 font-medium mt-8 mb-1">${TYPE_LABELS[type]}</h3>
            <ul class="hairline-b">${rows.map((a) => listRow({
                title: `${a.code}  ${a.name}`,
                details: escapeHtml([a.custom ? 'Your account' : 'Standard', ...(a.categories?.length ? [`Categories: ${a.categories.join(', ')}`] : [])].join(' · ')),
                right: `<span class="text-[15px] tabular-nums">${escapeHtml(fmt(sign * (balances.get(a.code) ?? 0)))}</span>`,
                action: 'books:account',
                data: { code: a.code }
            })).join('')}</ul>`;
        }).join('');
}

export function renderAccountDialog(code) {
    const a = chart().find((x) => x.code === code);
    if (!a) return '';
    const lines = [];
    for (const j of allJournals()) {
        for (const l of j.lines) if (l.account === code) lines.push({ j, l });
    }
    const recent = lines.slice(-25).reverse();
    return panel({
        kicker: `${TYPE_LABELS[a.type]} · ${a.code}`,
        title: a.name,
        wide: true,
        body: recent.length
            ? `<ul class="hairline-b">${recent.map(({ j, l }) => `<li class="hairline-t py-2.5 flex items-baseline justify-between gap-4">
                <span class="min-w-0"><span class="block text-[15px] truncate">${escapeHtml(j.memo || SOURCE_LABELS[j.source])}</span>
                <span class="block text-[13px] ink-3">${escapeHtml(j.date)} · ${escapeHtml(SOURCE_LABELS[j.source] ?? j.source)}${j.monthKey !== String(j.date).slice(0, 7) ? ' · counts in ' + monthLabel(j.monthKey) : ''}</span></span>
                <span class="text-[15px] tabular-nums whitespace-nowrap">${l.amountMinor > 0 ? 'Dr ' : 'Cr '}${escapeHtml(fmt(Math.abs(l.amountMinor)))}</span></li>`).join('')}</ul>
               <p class="text-[13px] ink-3 mt-2">Latest ${recent.length} of ${lines.length} lines.</p>`
            : '<p class="text-[15px] ink-2">Nothing has moved through this account yet.</p>',
        footer: can('journal.post') ? button('Edit account', { action: 'books:account-edit', data: { code }, tone: 'ghost' }) : ''
    });
}

/* --------------------------------------------------------------- Journal */

function journalTab() {
    // Ledger entries are in the Ledger, each with its own lines; this list is everything else.
    const journals = allJournals().filter((j) => j.source !== 'entry').slice().reverse();
    const filter = state.ui.bookSource === 'entry' ? 'all' : (state.ui.bookSource ?? 'all');
    const shown = journals.filter((j) => filter === 'all' || j.source === filter).slice(0, 200);
    const select = `<select class="${INPUT_CLASS} max-w-[220px]" data-change="books:source" aria-label="Show">
        ${[['all', 'Everything'], ['manual', 'Journals only'], ['invoice', 'Invoices'], ['payroll', 'Payroll'], ['depreciation', 'Depreciation']]
            .map(([v, l]) => `<option value="${v}"${v === filter ? ' selected' : ''}>${l}</option>`).join('')}</select>`;
    const voided = (state.journals ?? []).filter((j) => j.voidedAtMs).length;
    return `<div class="flex flex-wrap items-center justify-between gap-3 mb-4">
            <p class="text-[13px] ink-3">${journals.length} journals${voided ? ` · ${voided} void, kept for the record` : ''} · money in and out is in the Ledger; open an entry to see its lines</p>${select}</div>
        ${shown.length ? `<ul class="hairline-b">${shown.map((j) => {
            const total = j.lines.filter((l) => l.amountMinor > 0).reduce((s, l) => s + l.amountMinor, 0);
            const late = j.monthKey !== String(j.date).slice(0, 7);
            return listRow({
                title: j.memo || SOURCE_LABELS[j.source],
                details: escapeHtml([j.date, SOURCE_LABELS[j.source] ?? j.source, `${j.lines.length} lines`, late ? `counts in ${monthLabel(j.monthKey)}` : ''].filter(Boolean).join(' · ')),
                right: `<span class="text-[15px] tabular-nums">${escapeHtml(fmt(total))}</span>`,
                action: 'books:journal',
                data: { id: j.id }
            });
        }).join('')}</ul>` : emptyState('No journals to show.')}`;
}

export function renderJournalDialog(id) {
    const j = allJournals().find((x) => x.id === id);
    if (!j) return '';
    const debit = j.lines.filter((l) => l.amountMinor > 0).reduce((s, l) => s + l.amountMinor, 0);
    const stored = j.source === 'manual' ? (state.journals ?? []).find((x) => x.id === j.sourceId) : null;
    return panel({
        kicker: `${SOURCE_LABELS[j.source] ?? j.source} · ${j.date}`,
        title: j.memo || 'Journal',
        wide: true,
        body: `<div class="overflow-x-auto"><table class="w-full text-[15px]">
            <thead><tr class="text-[13px] ink-3 text-left"><th class="py-2 font-medium">Account</th><th class="py-2 font-medium text-right">Debit</th><th class="py-2 font-medium text-right">Credit</th></tr></thead>
            <tbody>${j.lines.map((l) => `<tr class="hairline-t"><td class="py-2">${escapeHtml(l.account)} ${escapeHtml(accountName(l.account))}${l.memo ? `<span class="block text-[13px] ink-3">${escapeHtml(l.memo)}</span>` : ''}</td>
                <td class="py-2 text-right tabular-nums">${l.amountMinor > 0 ? escapeHtml(fmt(l.amountMinor)) : ''}</td>
                <td class="py-2 text-right tabular-nums">${l.amountMinor < 0 ? escapeHtml(fmt(-l.amountMinor)) : ''}</td></tr>`).join('')}
            <tr class="hairline-t font-semibold"><td class="py-2">Total</td><td class="py-2 text-right tabular-nums">${escapeHtml(fmt(debit))}</td><td class="py-2 text-right tabular-nums">${escapeHtml(fmt(debit))}</td></tr>
            </tbody></table></div>
            ${factRow('Counts in', monthLabel(j.monthKey))}
            ${stored ? factRow('Posted by', `${stored.createdBy ?? ''} · ${fmtDateTime(stored.createdAtMs)}`) : ''}
            ${j.source !== 'manual' ? `<p class="text-[13px] ink-3 mt-3">Made from the ${escapeHtml((SOURCE_LABELS[j.source] ?? j.source).toLowerCase())}. Change it there, not here.</p>` : ''}`,
        footer: stored && can('journal.post') ? button('Void journal', { action: 'books:journal-void', data: { id: stored.id }, tone: 'ghost' }) : ''
    });
}

/** Line editor for a new journal. Lines are added in the dialog without a re-render. */
export function journalLineRow(i) {
    const options = chart().map((a) => `<option value="${a.code}">${a.code} ${escapeHtml(a.name)}</option>`).join('');
    return `<div class="grid grid-cols-[1fr_110px_110px] gap-2 mb-2" data-line="${i}">
        <select class="${INPUT_CLASS}" data-k="account" aria-label="Account, line ${i + 1}"><option value="">Account</option>${options}</select>
        <input class="${INPUT_CLASS} text-right" data-k="debit" inputmode="decimal" placeholder="Debit" aria-label="Debit, line ${i + 1}">
        <input class="${INPUT_CLASS} text-right" data-k="credit" inputmode="decimal" placeholder="Credit" aria-label="Credit, line ${i + 1}">
    </div>`;
}

export function renderJournalEditor() {
    return panel({
        kicker: 'New journal',
        title: 'Post a journal',
        wide: true,
        body: `<p class="text-[13px] ink-3 mb-4 max-w-[70ch]">For accruals, corrections between accounts and opening balances. Money that moved through the bank is recorded as an entry instead, so bank accounts are not offered here.</p>
            <div class="grid sm:grid-cols-[160px_1fr] gap-3 mb-4">
                <label class="block"><span class="block text-[13px] ink-3 mb-1">Date</span><input id="je-date" type="date" class="${INPUT_CLASS}" value="${dayKey()}"></label>
                <label class="block"><span class="block text-[13px] ink-3 mb-1">What it is for</span><input id="je-memo" class="${INPUT_CLASS}" placeholder="December rent owed"></label>
            </div>
            <div id="je-lines">${[0, 1].map(journalLineRow).join('')}</div>
            <div class="flex flex-wrap items-center justify-between gap-3 mt-2">
                ${button('Add a line', { action: 'books:journal-line', tone: 'ghost', size: 'sm' })}
                <p id="je-check" class="text-[13px] ink-3" aria-live="polite">Debits and credits must be equal.</p>
            </div>`,
        footer: button('Post journal', { action: 'books:journal-post' })
    });
}

/* ---------------------------------------------------------- Trial balance */

function trialTab() {
    const mk = state.ui.bookMonth ?? monthKey();
    const tb = trialBalance(allJournals(), chart(), { toMonth: mk });
    const picker = `<input type="month" class="${INPUT_CLASS} max-w-[180px]" value="${mk}" data-change="books:month" aria-label="Up to the end of">`;
    return `<div class="flex flex-wrap items-center justify-between gap-3 mb-4">
            <p class="text-[15px]">${statusDot(tb.balanced ? `Balanced at ${fmt(tb.debitMinor)}` : `Out by ${fmt(Math.abs(tb.debitMinor - tb.creditMinor))}`, tb.balanced ? 'active' : 'danger')}</p>
            <div class="flex gap-2 items-center">${picker}${button('Print', { action: 'books:print-trial', tone: 'ghost', size: 'sm' })}</div></div>
        ${tb.rows.length ? `<div class="overflow-x-auto"><table class="w-full text-[15px]">
            <thead><tr class="text-[13px] ink-3 text-left"><th class="py-2 font-medium">Account</th><th class="py-2 font-medium text-right">Debit</th><th class="py-2 font-medium text-right">Credit</th></tr></thead>
            <tbody>${tb.rows.map((r) => `<tr class="hairline-t"><td class="py-2.5">${escapeHtml(r.code)} ${escapeHtml(r.name)}</td>
                <td class="py-2.5 text-right tabular-nums">${r.debitMinor ? escapeHtml(fmt(r.debitMinor)) : ''}</td>
                <td class="py-2.5 text-right tabular-nums">${r.creditMinor ? escapeHtml(fmt(r.creditMinor)) : ''}</td></tr>`).join('')}
            <tr class="hairline-t font-semibold"><td class="py-2.5">Total</td><td class="py-2.5 text-right tabular-nums">${escapeHtml(fmt(tb.debitMinor))}</td><td class="py-2.5 text-right tabular-nums">${escapeHtml(fmt(tb.creditMinor))}</td></tr>
            </tbody></table></div>` : emptyState('Nothing recorded up to that month.')}`;
}

/* ----------------------------------------------------------------- Months */

function monthsTab() {
    const months = new Set(state.transactions.map((t) => t.monthKey).filter(Boolean));
    const rows = periodRows([...months], currentIndex()).filter((r) => r.monthKey <= monthKey());
    return faint('A month closes when the next one starts. Late entries count in the current month and keep their real date. Reopen a month to fix it, with a reason. Lock it once taxes or reports for it are filed.')
        + (rows.length ? `<ul class="hairline-b">${rows.map((r) => {
            const last = r.history[r.history.length - 1];
            return listRow({
                title: monthLabel(r.monthKey),
                details: escapeHtml(last ? `${last.action} by ${last.by} · ${fmtDateTime(last.atMs)}${last.reason ? ' · ' + last.reason : ''}` : r.state === 'open' ? 'Taking entries' : 'Closed automatically'),
                right: statusDot(STATE_LABEL[r.state], STATE_TONE[r.state]),
                action: 'books:period',
                data: { month: r.monthKey }
            });
        }).join('')}</ul>` : emptyState('No months yet.'));
}

export function renderPeriodDialog(mk) {
    const r = periodRows([mk], currentIndex()).find((x) => x.monthKey === mk);
    if (!r) return '';
    const actions = [];
    if (can('period.manage')) {
        if (r.state === 'closed') actions.push(button('Reopen month', { action: 'books:period-reopen', data: { month: mk }, tone: 'ghost' }));
        if (r.state === 'reopened') actions.push(button('Close again', { action: 'books:period-close', data: { month: mk } }));
        if (r.state !== 'locked' && mk < monthKey()) actions.push(button('Lock for good', { action: 'books:period-lock', data: { month: mk }, tone: 'ghost' }));
    }
    const late = state.transactions.filter((t) => t.lateFrom === mk).length;
    return panel({
        kicker: 'Month',
        title: monthLabel(mk),
        body: `${factRow('State', STATE_LABEL[r.state])}
            ${r.record?.amendedClosingMinor != null ? factRow('Closing after changes', fmt(r.record.amendedClosingMinor)) : ''}
            ${late ? factRow('Late entries for this month', `${late}, counted later`) : ''}
            <h4 class="text-[13px] ink-3 font-medium mt-6 mb-1">History</h4>
            ${r.history.length ? `<ul class="hairline-b">${r.history.slice().reverse().map((h) => `<li class="hairline-t py-2.5">
                <span class="block text-[15px]">${escapeHtml(h.action[0].toUpperCase() + h.action.slice(1))} by ${escapeHtml(h.by)}</span>
                <span class="block text-[13px] ink-3">${escapeHtml(fmtDateTime(h.atMs))}${h.reason ? ' · ' + escapeHtml(h.reason) : ''}</span></li>`).join('')}</ul>`
                : '<p class="text-[13px] ink-3">No changes.</p>'}`,
        footer: actions.join('')
    });
}

/* ------------------------------------------------------------- Statements */

let statementState = null;
export const setStatementState = (s) => { statementState = s; };
export const getStatementState = () => statementState;

const FIELD_LABELS = { date: 'Date', description: 'Description', debit: 'Money out', credit: 'Money in', amount: 'Amount', direction: 'In or out', balance: 'Balance', reference: 'Reference' };

function statementsTab() {
    const intro = faint('Upload the Excel or CSV statement your bank gives you. Trea finds the columns, shows every line, and marks the ones already in the ledger. Nothing is written until you confirm.');
    const upload = can('data.import')
        ? `<div class="flex flex-wrap gap-2 items-center mb-6">
            <input type="file" id="statement-file" accept=".xlsx,.xls,.csv,text/csv" aria-label="Bank statement file" class="${INPUT_CLASS} max-w-xs text-xs"></div>`
        : '<p class="text-[13px] ink-3">Your role cannot import.</p>';
    const s = statementState;
    if (!s) return intro + upload;
    if (s.loading) return intro + upload + `<p class="text-[15px] ink-2">Reading ${escapeHtml(s.name)}…</p>`;

    const p = s.preview;
    const header = p.header ?? [];
    const mapping = `<details class="mb-6"${p.ok ? '' : ' open'}><summary class="text-[15px] font-medium cursor-pointer">Columns${p.ok ? ': found automatically' : ''}</summary>
        <div class="grid sm:grid-cols-2 gap-x-6 gap-y-2 mt-3">
            <label class="block"><span class="block text-[13px] ink-3 mb-1">Header row</span>
            <input type="number" min="1" class="${INPUT_CLASS}" data-change="statement:header" value="${p.headerIndex + 1}"></label>
            ${MAPPABLE.map((f) => `<label class="block"><span class="block text-[13px] ink-3 mb-1">${FIELD_LABELS[f]}</span>
                <select class="${INPUT_CLASS}" data-change="statement:map" data-field="${f}">
                <option value="">Not in this file</option>
                ${header.map((h, i) => `<option value="${i}"${p.map[f] === i ? ' selected' : ''}>${escapeHtml(String(h || `Column ${i + 1}`))}</option>`).join('')}
                </select></label>`).join('')}
        </div></details>`;
    if (!p.ok) return intro + upload + `<p class="text-[15px] mb-4">${statusDot(p.message, 'pending')}</p>` + mapping;

    const c = p.counts;
    const summary = `<p class="text-[15px] mb-2">${escapeHtml(s.name)}: ${c.total} lines · ${c.matched} already recorded · <span class="${c.errors ? 'text-amber-700 dark:text-amber-400' : ''}">${c.errors} with problems</span> · ${c.fresh} new</p>
        ${p.breaks.length ? `<p class="text-[13px] mb-2">${statusDot(`Running balance breaks at line ${p.breaks.slice(0, 5).join(', ')}${p.breaks.length > 5 ? '…' : ''}. Lines may be missing from the file.`, 'pending')}</p>` : ''}
        ${p.closing ? `<p class="text-[13px] ink-3 mb-4">Statement closing balance ${escapeHtml(fmt(p.closing.balanceMinor))} on ${escapeHtml(p.closing.date)}.</p>` : ''}`;
    const lines = p.lines.slice(0, 300).map((l) => {
        const state = l.errors.length ? statusDot(l.errors[0], 'danger') : l.match ? statusDot('Already recorded', 'void') : statusDot('New', 'active');
        return `<li class="hairline-t py-2.5 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 items-center">
            <span class="min-w-0"><span class="block text-[15px] truncate">${escapeHtml(l.description || '(no description)')}</span>
            <span class="block text-[13px] ink-3">${escapeHtml([l.date ?? 'no date', l.reference, `line ${l.line}`].filter(Boolean).join(' · '))}</span></span>
            <span class="text-right"><span class="block text-[15px] tabular-nums">${l.amountMinor != null ? escapeHtml(fmt(l.amountMinor, { showSign: true })) : ''}</span>${state}</span>
        </li>`;
    }).join('');
    const actions = `<div class="flex flex-wrap gap-2 mt-6">
        ${c.fresh ? button(`Record ${c.fresh} new line${c.fresh === 1 ? '' : 's'}`, { action: 'statement:commit' }) : ''}
        ${p.closing && can('reconcile.manage') ? button('Reconcile to this statement', { action: 'statement:reconcile', tone: 'ghost' }) : ''}
        ${button('Clear', { action: 'statement:clear', tone: 'ghost' })}</div>`;
    return intro + upload + mapping + summary + `<ul class="hairline-b">${lines}</ul>`
        + (p.lines.length > 300 ? `<p class="text-[13px] ink-3 mt-2">Showing 300 of ${p.lines.length} lines. All are recorded.</p>` : '') + actions;
}

/* ------------------------------------------------------------- Currencies */

function currenciesTab() {
    const positions = fxValuation();
    const rates = (state.fxRates ?? []).filter((r) => !r.voidedAtMs).slice().sort((a, b) => b.date.localeCompare(a.date));
    const held = positions.length ? `<ul class="hairline-b">${positions.map((p) => listRow({
        title: `${p.currency} ${(p.foreignMinor / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })}`,
        details: escapeHtml(p.closingRate ? `In the books at ${fmt(p.carryingMinor)} · worth ${fmt(p.valueMinor)} at ${p.closingRate} (${p.rateDate})` : `In the books at ${fmt(p.carryingMinor)} · add a rate to value it`),
        right: p.closingRate && p.gainMinor
            ? `<span class="flex items-center gap-3"><span class="text-[15px] tabular-nums">${escapeHtml(fmt(p.gainMinor, { showSign: true }))}</span>
               ${can('journal.post') ? button('Post', { action: 'books:revalue', data: { currency: p.currency }, size: 'sm', tone: 'ghost' }) : ''}</span>`
            : statusDot(p.closingRate ? 'Up to date' : 'No rate', p.closingRate ? 'active' : 'pending')
    })).join('')}</ul>` : emptyState('No money held in other currencies. Record an entry in another currency to start.');
    const rateList = rates.length ? `<ul class="hairline-b">${rates.slice(0, 40).map((r) => listRow({
        title: `${r.currency} ${r.rate}`,
        details: escapeHtml([r.date, r.source].filter(Boolean).join(' · '))
    })).join('')}</ul>` : emptyState('No rates yet.');
    return faint('Naira is the base. An entry in another currency keeps the foreign amount and the rate used. Revaluing at a newer rate shows the gain or loss.')
        + `<h3 class="text-[15px] font-semibold mb-1">Held</h3>${held}
        <h3 class="text-[15px] font-semibold mt-10 mb-1">Rates</h3>${rateList}`;
}

/* ----------------------------------------------------------------- Assets */

function assetsTab() {
    const mk = monthKey();
    const list = (state.assets ?? []).filter((a) => !a.archived);
    if (!list.length) return faint('Equipment, vehicles and other things that last more than a year. Their cost is spread over their life as depreciation.')
        + emptyState('No assets yet.');
    const total = list.reduce((s, a) => s + bookValueAt(a, mk), 0);
    return `<p class="text-[13px] ink-3 mb-4">${list.length} assets · book value ${escapeHtml(fmt(total))}</p>
        <ul class="hairline-b">${list.map((a) => listRow({
            title: a.name,
            details: escapeHtml([`Bought ${a.acquiredOn} for ${fmt(a.costMinor)}`, a.method === 'reducing' ? `${a.ratePct}% a year on what is left` : `over ${Math.round(a.usefulLifeMonths / 12 * 10) / 10} years`, a.disposedOn ? `disposed ${a.disposedOn}` : ''].filter(Boolean).join(' · ')),
            right: `<span class="text-[15px] tabular-nums">${escapeHtml(fmt(bookValueAt(a, mk)))}</span>`,
            action: 'books:asset',
            data: { id: a.id }
        })).join('')}</ul>`;
}

export function renderAssetDialog(id) {
    const a = (state.assets ?? []).find((x) => x.id === id);
    if (!a) return '';
    const life = String(a.acquiredOn).slice(0, 4) * 1 + Math.ceil(a.usefulLifeMonths / 12) + 1;
    const rows = depreciationSchedule(a, `${life}-12`);
    const byYear = new Map();
    for (const r of rows) {
        const y = r.monthKey.slice(0, 4);
        const e = byYear.get(y) ?? { y, charge: 0, end: 0 };
        e.charge += r.chargeMinor; e.end = r.bookValueMinor;
        byYear.set(y, e);
    }
    return panel({
        kicker: 'Asset', title: a.name,
        body: `${factRow('Cost', fmt(a.costMinor))}${factRow('Left at the end', fmt(a.residualMinor ?? 0))}${factRow('Book value now', fmt(bookValueAt(a, monthKey())), { strong: true })}
            <h4 class="text-[13px] ink-3 font-medium mt-6 mb-1">Depreciation by year</h4>
            <ul class="hairline-b">${[...byYear.values()].map((e) => `<li class="hairline-t py-2 flex justify-between gap-4 text-[15px]">
                <span>${e.y}</span><span class="tabular-nums">${escapeHtml(fmt(e.charge))} <span class="ink-3">→ ${escapeHtml(fmt(e.end))}</span></span></li>`).join('')}</ul>
            <p class="text-[13px] ink-3 mt-3">Accounting depreciation. Capital allowances for tax are worked out separately.</p>`,
        footer: can('asset.manage') ? button('Edit', { action: 'books:asset-edit', data: { id }, tone: 'ghost' }) : ''
    });
}

/* ------------------------------------------------------------------ Loans */

function loansTab() {
    const list = state.loans ?? [];
    if (!list.length) return faint('Money borrowed or lent, with its repayment schedule. Each payment you record splits into principal and interest.')
        + emptyState('No loans yet.');
    const today = dayKey();
    return `<ul class="hairline-b">${list.map((l) => {
        const s = loanSummary(l, today);
        const due = s.rows.filter((r) => r.dueDate <= today && !(l.paidRows ?? []).includes(r.n)).length;
        return listRow({
            title: l.name,
            details: escapeHtml([l.direction === 'given' ? `Lent to ${l.counterparty ?? 'someone'}` : `From ${l.counterparty ?? 'a lender'}`, `${fmt(l.principalMinor)} at ${l.annualRatePct}% ${l.method}`, s.next ? `next ${fmt(s.next.paymentMinor)} on ${s.next.dueDate}` : 'schedule complete'].join(' · ')),
            right: l.status === 'closed' ? statusDot('Closed', 'void') : due ? statusDot(`${due} to record`, 'pending') : statusDot('Up to date', 'active'),
            action: 'books:loan',
            data: { id: l.id }
        });
    }).join('')}</ul>`;
}

export function renderLoanDialog(id) {
    const l = (state.loans ?? []).find((x) => x.id === id);
    if (!l) return '';
    const s = loanSummary(l, dayKey());
    const paid = new Set(l.paidRows ?? []);
    const eff = l.method === 'flat' ? effectiveAnnualRate(l) : null;
    return panel({
        kicker: l.direction === 'given' ? 'Loan given' : 'Loan received', title: l.name, wide: true,
        body: `${factRow('Amount', fmt(l.principalMinor))}${factRow('Total interest', fmt(s.totalInterestMinor))}
            ${eff ? factRow('True yearly rate (flat loans cost more than they say)', `${(eff * 100).toFixed(1)}%`, { strong: true }) : ''}
            <ul class="hairline-b mt-6">${loanSchedule(l).map((r) => `<li class="hairline-t py-2 grid grid-cols-[1fr_auto] gap-3 items-center">
                <span class="min-w-0"><span class="block text-[15px]">${r.n}. ${escapeHtml(r.dueDate)} · ${escapeHtml(fmt(r.paymentMinor))}</span>
                <span class="block text-[13px] ink-3">Principal ${escapeHtml(fmt(r.principalMinor))} · interest ${escapeHtml(fmt(r.interestMinor))} · left ${escapeHtml(fmt(r.balanceMinor))}</span></span>
                ${paid.has(r.n) ? statusDot('Recorded', 'active') : can('loan.manage') ? button('Record', { action: 'books:loan-pay', data: { id, n: r.n }, size: 'sm', tone: 'ghost' }) : statusDot('Not recorded', 'void')}
            </li>`).join('')}</ul>`,
        footer: can('loan.manage') ? button('Edit', { action: 'books:loan-edit', data: { id }, tone: 'ghost' }) : ''
    });
}

/* ------------------------------------------------------------------- Page */

export function render() {
    const tab = currentTab();
    const actions = {
        accounts: can('journal.post') ? button('Add account', { action: 'books:account-new', tone: 'ghost' }) : '',
        journal: can('journal.post') ? button('Post a journal', { action: 'books:journal-new' }) : '',
        currencies: can('journal.post') ? button('Add rate', { action: 'books:rate-new' }) : '',
        assets: can('asset.manage') ? button('Add asset', { action: 'books:asset-new' }) : '',
        loans: can('loan.manage') ? button('Add loan', { action: 'books:loan-new' }) : ''
    }[tab] ?? '';
    const body = {
        accounts: accountsTab, journal: journalTab, trial: trialTab, months: monthsTab,
        statements: statementsTab, currencies: currenciesTab, assets: assetsTab, loans: loansTab
    }[tab]();
    return `${switchTitle('Books', TABS, tab, { view: 'books', actions })}${body}`;
}

export const view = { id: 'books', label: 'Books', render };
