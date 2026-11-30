/**
 * Financial statements from the journal.
 *
 *   Profit and loss  income less expenses for a range of months
 *   Balance sheet    what is owned, owed and the owners' share at a month end
 *   Cash flow        money in and out of bank and cash, by activity (direct)
 *
 * All three use the month each journal counts in, so a closed month's
 * statements never change unless that month is reopened.
 *
 * Pure. Amounts in kobo. Journal lines: + debit, - credit.
 */
import { accountBalancesByMonth, debitNormal } from './accounts.js';

const CASH_ROLES = new Set(['bank', 'bankFx', 'pettyCash']);
const isCash = (a) => a && (CASH_ROLES.has(a.role) || a.cash === 'cash');

function prevMonth(mk) {
    const [y, m] = mk.split('-').map(Number);
    return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

function section(chart, balances, type) {
    const sign = debitNormal(type) ? 1 : -1;
    const rows = chart
        .filter((a) => a.type === type && balances.get(a.code))
        .map((a) => ({ code: a.code, name: a.name, amountMinor: sign * balances.get(a.code) }));
    return { rows, totalMinor: rows.reduce((s, r) => s + r.amountMinor, 0) };
}

/** Profit and loss for fromMonth..toMonth inclusive. */
export function profitAndLoss(journals, chart, { fromMonth, toMonth }) {
    const b = accountBalancesByMonth(journals, { fromMonth, toMonth });
    const income = section(chart, b, 'income');
    const expenses = section(chart, b, 'expense');
    return { fromMonth, toMonth, income, expenses, netMinor: income.totalMinor - expenses.totalMinor };
}

/**
 * Balance sheet at the end of `toMonth`. Profit from the start of the
 * financial year is shown as "This year's result"; earlier years' profit
 * sits in retained earnings so the sheet balances without closing entries.
 */
export function balanceSheet(journals, chart, { toMonth, yearStartMonth = '01' }) {
    const b = accountBalancesByMonth(journals, { toMonth });
    const assets = section(chart, b, 'asset');
    const liabilities = section(chart, b, 'liability');
    const equity = section(chart, b, 'equity');

    const [y, m] = toMonth.split('-');
    const fyStart = m >= yearStartMonth ? `${y}-${yearStartMonth}` : `${Number(y) - 1}-${yearStartMonth}`;
    const thisYear = profitAndLoss(journals, chart, { fromMonth: fyStart, toMonth }).netMinor;
    const before = profitAndLoss(journals, chart, { fromMonth: '0000-01', toMonth: prevMonth(fyStart) }).netMinor;
    if (before) equity.rows.push({ code: 'RE', name: 'Results of earlier years', amountMinor: before });
    if (thisYear) equity.rows.push({ code: 'CY', name: "This year's result", amountMinor: thisYear });
    equity.totalMinor = equity.rows.reduce((s, r) => s + r.amountMinor, 0);

    const diff = assets.totalMinor - liabilities.totalMinor - equity.totalMinor;
    return { toMonth, financialYearFrom: fyStart, assets, liabilities, equity, balanced: diff === 0, differenceMinor: diff };
}

/**
 * Direct cash flow. For each journal that touches bank or cash, the cash
 * movement is split across its other lines, and each line's account says
 * which activity it belongs to. Exchange revaluations are shown apart.
 */
export function cashFlow(journals, chart, { fromMonth, toMonth }) {
    const byCode = new Map(chart.map((a) => [a.code, a]));
    const groups = { operating: new Map(), investing: new Map(), financing: new Map() };
    let fxEffect = 0;
    let opening = 0;

    for (const j of journals) {
        const cashLines = j.lines.filter((l) => isCash(byCode.get(l.account)));
        if (!cashLines.length) continue;
        const cashMove = cashLines.reduce((s, l) => s + l.amountMinor, 0);
        if (j.monthKey < fromMonth) { opening += cashMove; continue; }
        if (j.monthKey > toMonth) continue;
        if (j.kind === 'fx') { fxEffect += cashMove; continue; }
        for (const l of j.lines) {
            const a = byCode.get(l.account);
            if (isCash(a)) continue;
            const cls = groups[a?.cash] ? a.cash : 'operating';
            const key = a?.name ?? `Account ${l.account}`;
            groups[cls].set(key, (groups[cls].get(key) ?? 0) - l.amountMinor);
        }
    }
    const toSection = (m) => {
        const rows = [...m].filter(([, v]) => v).map(([name, amountMinor]) => ({ name, amountMinor }))
            .sort((a, b) => b.amountMinor - a.amountMinor);
        return { rows, totalMinor: rows.reduce((s, r) => s + r.amountMinor, 0) };
    };
    const operating = toSection(groups.operating);
    const investing = toSection(groups.investing);
    const financing = toSection(groups.financing);
    const net = operating.totalMinor + investing.totalMinor + financing.totalMinor + fxEffect;
    return {
        fromMonth, toMonth, openingMinor: opening,
        operating, investing, financing, fxEffectMinor: fxEffect,
        netMinor: net, closingMinor: opening + net
    };
}

/** Months between two keys inclusive, for period pickers and charts. */
export function monthsBetween(fromMonth, toMonth) {
    const out = [];
    let mk = fromMonth;
    for (let i = 0; i < 240 && mk <= toMonth; i++) {
        out.push(mk);
        const [y, m] = mk.split('-').map(Number);
        mk = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    }
    return out;
}

/** Profit by month, for a small chart under the statement. */
export function profitByMonth(journals, chart, { fromMonth, toMonth }) {
    return monthsBetween(fromMonth, toMonth).map((mk) => ({ monthKey: mk, ...pick(profitAndLoss(journals, chart, { fromMonth: mk, toMonth: mk })) }));
    function pick(p) { return { incomeMinor: p.income.totalMinor, expensesMinor: p.expenses.totalMinor, netMinor: p.netMinor }; }
}
