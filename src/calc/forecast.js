/**
 * Seeing ahead: a month-by-month cash forecast, days of cash on hand, and
 * what-if changes on top of it.
 *
 * The forecast is built from things already known:
 *   recurring entries        on their day each month
 *   unpaid invoices          on their due date, less expected tax withheld
 *   loan schedules           repayments (loans received) or receipts (loans given)
 *   the usual month          average of the last few months' other money,
 *                            leaving out the known items above so nothing counts twice
 *
 * Pure. Amounts in kobo.
 */
import { monthsBetween } from './financials.js';
import { loanSchedule } from './loans.js';

function addMonthsKey(mk, n) {
    const [y, m] = mk.split('-').map(Number);
    const t = (m - 1) + n;
    return `${y + Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

const KNOWN_TAGS = new Set(['recurring']);
const KNOWN_CATEGORIES = new Set(['Customer payment', 'Loan received', 'Loan repayment', 'Loan interest', 'Loan given', 'Loan repaid to us']);

/**
 * entries: counted entries { monthKey, amountMinor, tags, category }
 * Returns { inMinor, outMinor } per month on average over the last `months`
 * full months before `fromMonth`, leaving out what the forecast adds itself.
 */
export function usualMonth(entries, fromMonth, months = 3) {
    const first = addMonthsKey(fromMonth, -months);
    const last = addMonthsKey(fromMonth, -1);
    let inSum = 0, outSum = 0;
    const seen = new Set();
    for (const e of entries) {
        if (!e.monthKey || e.monthKey < first || e.monthKey > last) continue;
        if ((e.tags ?? []).some((t) => KNOWN_TAGS.has(t)) || KNOWN_CATEGORIES.has(e.category)) continue;
        seen.add(e.monthKey);
        const a = Number(e.amountMinor) || 0;
        if (a > 0) inSum += a; else outSum += -a;
    }
    const n = Math.max(1, seen.size);
    return { inMinor: Math.round(inSum / n), outMinor: Math.round(outSum / n), basedOnMonths: seen.size };
}

/**
 * opts: { startBalanceMinor, fromMonth, months, entries, recurring, invoices,
 *         loans, todayKey, includeUsual, adjustments }
 * adjustments (what-if): [{ label, amountMinor (+in/-out), fromMonth, toMonth|null, kind: 'monthly'|'once' }]
 * plus { incomeChangePct, spendChangePct } applied to the usual month.
 */
export function forecast(opts) {
    const months = monthsBetween(opts.fromMonth, addMonthsKey(opts.fromMonth, Math.max(1, opts.months ?? 6) - 1));
    const usual = opts.includeUsual === false ? { inMinor: 0, outMinor: 0, basedOnMonths: 0 } : usualMonth(opts.entries ?? [], opts.fromMonth);
    const inPct = 1 + (Number(opts.incomeChangePct) || 0) / 100;
    const outPct = 1 + (Number(opts.spendChangePct) || 0) / 100;
    const today = opts.todayKey ?? `${opts.fromMonth}-01`;

    let balance = Math.round(opts.startBalanceMinor ?? 0);
    const rows = months.map((mk) => {
        const items = [];
        if (usual.inMinor) items.push({ label: 'Usual money in', amountMinor: Math.round(usual.inMinor * inPct), kind: 'usual' });
        if (usual.outMinor) items.push({ label: 'Usual money out', amountMinor: -Math.round(usual.outMinor * outPct), kind: 'usual' });

        for (const r of opts.recurring ?? []) {
            if (r.active === false) continue;
            if (mk === opts.fromMonth && r.lastRunMonthKey === mk) continue; // already recorded this month
            items.push({ label: r.label, amountMinor: Number(r.amountMinor) || 0, kind: 'recurring' });
        }
        for (const inv of opts.invoices ?? []) {
            if (!['issued', 'sent'].includes(inv.status)) continue;
            const due = String(inv.dueDate || inv.issueDate || '');
            const dueMonth = due < today ? opts.fromMonth : due.slice(0, 7); // overdue: assume this month
            if (dueMonth !== mk) continue;
            const t = inv.totals ?? {};
            items.push({ label: `Invoice ${inv.number}`, amountMinor: (t.totalMinor ?? 0) - (t.whtMinor ?? 0), kind: 'invoice' });
        }
        for (const loan of opts.loans ?? []) {
            if (loan.status === 'closed') continue;
            const sign = loan.direction === 'given' ? 1 : -1;
            for (const row of loanSchedule(loan)) {
                if (row.dueDate.slice(0, 7) !== mk || row.dueDate < today) continue;
                items.push({ label: `${loan.name}: payment ${row.n}`, amountMinor: sign * row.paymentMinor, kind: 'loan' });
            }
        }
        for (const adj of opts.adjustments ?? []) {
            const from = adj.fromMonth ?? opts.fromMonth;
            const hit = adj.kind === 'once' ? mk === from : mk >= from && (!adj.toMonth || mk <= adj.toMonth);
            if (hit) items.push({ label: adj.label || 'What-if', amountMinor: Math.round(Number(adj.amountMinor) || 0), kind: 'whatif' });
        }

        const inMinor = items.filter((i) => i.amountMinor > 0).reduce((s, i) => s + i.amountMinor, 0);
        const outMinor = -items.filter((i) => i.amountMinor < 0).reduce((s, i) => s + i.amountMinor, 0);
        const opening = balance;
        balance += inMinor - outMinor;
        return { monthKey: mk, openingMinor: opening, inMinor, outMinor, closingMinor: balance, items };
    });
    const lowest = rows.reduce((lo, r) => (r.closingMinor < lo.closingMinor ? r : lo), rows[0]);
    const firstShort = rows.find((r) => r.closingMinor < 0) ?? null;
    return { rows, usual, lowest, firstShortMonth: firstShort?.monthKey ?? null };
}

/**
 * Days of cash on hand: how long the balance lasts at the recent rate of
 * spending, ignoring income. Null when nothing was spent.
 */
export function daysCashOnHand(balanceMinor, entries, { todayKey, days = 90 }) {
    const from = new Date(`${todayKey}T00:00:00Z`);
    from.setUTCDate(from.getUTCDate() - days);
    const fromKey = from.toISOString().slice(0, 10);
    const spent = entries
        .filter((e) => (Number(e.amountMinor) || 0) < 0 && String(e.effectiveDate) > fromKey && String(e.effectiveDate) <= todayKey)
        .reduce((s, e) => s - Number(e.amountMinor), 0);
    if (!spent) return null;
    const perDay = spent / days;
    return Math.max(0, Math.floor(balanceMinor / perDay));
}

/** Compare a what-if forecast with the base one, month by month. */
export function compareForecasts(base, whatIf) {
    return base.rows.map((r, i) => ({
        monthKey: r.monthKey,
        baseMinor: r.closingMinor,
        whatIfMinor: whatIf.rows[i]?.closingMinor ?? r.closingMinor,
        differenceMinor: (whatIf.rows[i]?.closingMinor ?? r.closingMinor) - r.closingMinor
    }));
}
