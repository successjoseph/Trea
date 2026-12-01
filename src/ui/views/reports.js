/**
 * Reports: financial statements, charts, and getting data out.
 * One tab each, kept in the address (#reports/charts). Months are closed in
 * Books > Months; bank statements are imported and reconciled in Books > Statements.
 */
import { state } from '../../core/state.js';
import { escapeHtml } from '../../core/dom.js';
import { fmt } from '../../core/money.js';
import { monthLabel, monthKey } from '../../core/time.js';
import { can } from '../../core/rbac.js';
import { balanceSeries } from '../../features/snapshots.js';
import { monthOverMonth } from '../../features/analytics.js';
import { groupByCategory } from '../../data/ledger.js';
import { balanceLineChart, inOutBarChart } from '../charts.js';
import { chartSwitch, currentChartMode } from './overview.js';
import { button, statusDot, switchTitle, exportMenu, statementBlock, factRow, INPUT_CLASS, emptyState } from '../components.js';
import { profitAndLoss, balanceSheet, cashFlow } from '../../calc/financials.js';
import { allJournals, chart } from '../../features/books.js';

const TABS = ['financials', 'charts', 'data'];

/* ----------------------------------------------------------- Financials */

/** The range shown: this financial year to date unless picked. */
export function financialRange() {
    const yearEnd = String(state.taxProfile?.yearEndMonth ?? '12').padStart(2, '0');
    const to = state.ui.finTo ?? monthKey();
    const [y, m] = to.split('-').map(Number);
    const startM = Number(yearEnd) % 12 + 1;
    const startY = m >= startM ? y : y - 1;
    const from = state.ui.finFrom ?? `${startY}-${String(startM).padStart(2, '0')}`;
    return { from: from <= to ? from : to, to, statement: state.ui.finStatement ?? 'pl' };
}

export function financialStatements() {
    const { from, to } = financialRange();
    const j = allJournals();
    const c = chart();
    return {
        from, to,
        pl: profitAndLoss(j, c, { fromMonth: from, toMonth: to }),
        bs: balanceSheet(j, c, { toMonth: to, yearStartMonth: String(Number(String(state.taxProfile?.yearEndMonth ?? '12')) % 12 + 1).padStart(2, '0') }),
        cf: cashFlow(j, c, { fromMonth: from, toMonth: to })
    };
}

const toRows = (section) => section.rows.map((r) => ({ label: r.name, amountMinor: r.amountMinor }));

function financialsTab() {
    const { from, to, statement } = financialRange();
    const s = financialStatements();
    const pick = `<div class="flex flex-wrap items-end gap-3 mb-6">
        <label class="block"><span class="block text-[13px] ink-3 mb-1">Statement</span>
            <select class="${INPUT_CLASS}" data-change="fin:statement">
            ${[['pl', 'Profit and loss'], ['bs', 'Balance sheet'], ['cf', 'Cash flow']].map(([v, l]) => `<option value="${v}"${v === statement ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
        ${statement === 'bs' ? '' : `<label class="block"><span class="block text-[13px] ink-3 mb-1">From</span><input type="month" class="${INPUT_CLASS}" value="${from}" data-change="fin:from"></label>`}
        <label class="block"><span class="block text-[13px] ink-3 mb-1">${statement === 'bs' ? 'At the end of' : 'To'}</span><input type="month" class="${INPUT_CLASS}" value="${to}" data-change="fin:to"></label>
        <div class="flex gap-2">${button('Print or PDF', { action: 'fin:print', tone: 'ghost' })}${can('data.export') ? button('Excel', { action: 'fin:excel', tone: 'ghost' }) : ''}</div>
    </div>`;
    let body;
    if (statement === 'bs') {
        const b = s.bs;
        body = `${statementBlock('What the organisation owns', toRows(b.assets), b.assets.totalMinor, { totalLabel: 'Total assets' })}
            ${statementBlock('What it owes', toRows(b.liabilities), b.liabilities.totalMinor, { totalLabel: 'Total liabilities' })}
            ${statementBlock("Owners' share", toRows(b.equity), b.equity.totalMinor, { totalLabel: 'Total equity' })}
            <p class="text-[15px] mt-6">${statusDot(b.balanced ? 'Assets equal liabilities plus equity' : `Out by ${fmt(b.differenceMinor)}`, b.balanced ? 'active' : 'danger')}</p>`;
    } else if (statement === 'cf') {
        const f = s.cf;
        const rows = (sec) => sec.rows.map((r) => ({ label: r.name, amountMinor: r.amountMinor }));
        body = `${factRow('Cash at the start', fmt(f.openingMinor))}
            ${statementBlock('Running the organisation', rows(f.operating), f.operating.totalMinor, { totalLabel: 'Net from operations' })}
            ${statementBlock('Buying and selling assets', rows(f.investing), f.investing.totalMinor, { totalLabel: 'Net from investing' })}
            ${statementBlock('Loans and owners', rows(f.financing), f.financing.totalMinor, { totalLabel: 'Net from financing' })}
            ${f.fxEffectMinor ? factRow('Exchange rate changes', fmt(f.fxEffectMinor)) : ''}
            ${factRow('Cash at the end', fmt(f.closingMinor), { strong: true })}`;
    } else {
        const p = s.pl;
        body = `${statementBlock('Income', toRows(p.income), p.income.totalMinor, { totalLabel: 'Total income' })}
            ${statementBlock('Expenses', toRows(p.expenses), p.expenses.totalMinor, { totalLabel: 'Total expenses' })}
            ${factRow(p.netMinor >= 0 ? 'Surplus' : 'Deficit', fmt(p.netMinor), { strong: true })}`;
    }
    return pick + body + `<p class="text-[13px] ink-3 mt-6 max-w-[70ch]">From the double-entry books. Each figure uses the month it counts in, so a closed month's statements stay the same.</p>`;
}

/** Print markup for the statement on screen. */
export function financialsPrintHtml() {
    const { statement } = financialRange();
    const s = financialStatements();
    const org = escapeHtml(state.org?.orgName ?? '');
    const block = (title, rows, total, label) => `<h2>${escapeHtml(title)}</h2><table><tbody>
        ${rows.map((r) => `<tr><td>${escapeHtml(r.label)}</td><td class="n">${escapeHtml(fmt(r.amountMinor))}</td></tr>`).join('')}
        <tr class="sub"><td>${escapeHtml(label)}</td><td class="n">${escapeHtml(fmt(total))}</td></tr></tbody></table>`;
    if (statement === 'bs') {
        const b = s.bs;
        return `<h1>Balance sheet</h1><p class="muted">${org} · at the end of ${escapeHtml(monthLabel(s.to))}</p>
            ${block('Assets', toRows(b.assets), b.assets.totalMinor, 'Total assets')}
            ${block('Liabilities', toRows(b.liabilities), b.liabilities.totalMinor, 'Total liabilities')}
            ${block('Equity', toRows(b.equity), b.equity.totalMinor, 'Total equity')}`;
    }
    if (statement === 'cf') {
        const f = s.cf;
        const rows = (sec) => sec.rows.map((r) => ({ label: r.name, amountMinor: r.amountMinor }));
        return `<h1>Cash flow</h1><p class="muted">${org} · ${escapeHtml(monthLabel(s.from))} to ${escapeHtml(monthLabel(s.to))}</p>
            <p>Cash at the start: ${escapeHtml(fmt(f.openingMinor))}</p>
            ${block('Operating', rows(f.operating), f.operating.totalMinor, 'Net from operations')}
            ${block('Investing', rows(f.investing), f.investing.totalMinor, 'Net from investing')}
            ${block('Financing', rows(f.financing), f.financing.totalMinor, 'Net from financing')}
            <table><tbody><tr class="total"><td>Cash at the end</td><td class="n">${escapeHtml(fmt(f.closingMinor))}</td></tr></tbody></table>`;
    }
    const p = s.pl;
    return `<h1>Profit and loss</h1><p class="muted">${org} · ${escapeHtml(monthLabel(s.from))} to ${escapeHtml(monthLabel(s.to))}</p>
        ${block('Income', toRows(p.income), p.income.totalMinor, 'Total income')}
        ${block('Expenses', toRows(p.expenses), p.expenses.totalMinor, 'Total expenses')}
        <table><tbody><tr class="total"><td>${p.netMinor >= 0 ? 'Surplus' : 'Deficit'}</td><td class="n">${escapeHtml(fmt(p.netMinor))}</td></tr></tbody></table>`;
}

export function currentTab() {
    return TABS.includes(state.ui.sub) ? state.ui.sub : 'financials';
}

const emptyLine = (text, action = '') => emptyState(text, action);

/* ------------------------------------------------------------- Charts */

function chartsTab() {
    const series = balanceSeries();
    const chart = currentChartMode() === 'flow'
        ? inOutBarChart(series.slice(-18))
        : balanceLineChart(series);

    const mom = monthOverMonth();
    const delta = (label, d, invert = false) => {
        const good = invert ? d.absolute <= 0 : d.absolute >= 0;
        return `<span>${escapeHtml(label)} <span class="font-semibold tabular-nums ${good ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}">${escapeHtml(fmt(d.absolute, { showSign: true }))}</span></span>`;
    };
    const compare = mom.previousKey
        ? `<p class="text-[13px] ink-3 flex flex-wrap gap-x-5 gap-y-1 mt-3">
            <span>${escapeHtml(monthLabel(mom.currentKey))} vs ${escapeHtml(monthLabel(mom.previousKey))}</span>
            ${delta('In', mom.income)}${delta('Out', mom.spend, true)}${delta('Net', mom.net)}</p>`
        : '';

    const cats = groupByCategory(state.transactions, { monthKey: monthKey() });
    const top = cats[0]?.totalMinor || 1;
    const catRows = cats.length
        ? `<ul class="hairline-b">${cats.map((c) => `<li class="hairline-t py-3">
            <div class="flex items-baseline justify-between gap-4">
                <span class="text-[15px] font-semibold truncate">${escapeHtml(c.category)}</span>
                <span class="text-[15px] tabular-nums">${escapeHtml(fmt(c.totalMinor))}</span>
            </div>
            <span class="block h-1 rounded-full bg-[color:var(--hairline)] mt-2 overflow-hidden" aria-hidden="true">
                <span class="block h-full bg-[color:var(--action)]" style="width:${(c.totalMinor / top * 100).toFixed(1)}%"></span></span>
        </li>`).join('')}</ul>`
        : emptyLine('No spending recorded this month.');

    return `
        <div class="flex justify-end mb-2">${chartSwitch()}</div>
        <div class="h-56 ink-3">${chart}</div>
        ${compare}
        <h3 class="text-lg font-semibold tracking-[-0.01em] mt-12 mb-1">Spend by category</h3>
        <p class="text-[13px] ink-3 mb-3">${escapeHtml(monthLabel(monthKey()))}</p>
        ${catRows}`;
}

/* -------------------------------------------------- Import and export */

function dataTab() {
    if (!can('data.export')) return emptyLine('Your role cannot export.');
    return `<div class="mb-2">${exportMenu()}</div>
        <p class="text-[13px] ink-3 mb-10">Every format has the same columns and labels entries that are not counted yet.</p>
        <p class="text-[13px] ink-3">To bring in a bank statement, use Books, Statements.</p>`;
}

/* --------------------------------------------------------------- Page */

export function render() {
    const tab = currentTab();
    const body = { financials: financialsTab, charts: chartsTab, data: dataTab }[tab]();
    return `
        ${switchTitle('Reports', [
            { id: 'financials', label: 'Financials' },
            { id: 'charts', label: 'Charts' },
            { id: 'data', label: 'Export' }
        ], tab, { view: 'reports' })}
        ${body}`;
}

export const view = { id: 'reports', label: 'Reports', render };
