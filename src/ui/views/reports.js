/**
 * Reports: month end, charts, reconciliation, and getting data in and out.
 * One tab each, kept in the address (#reports/charts).
 */
import { state } from '../../core/state.js';
import { escapeHtml } from '../../core/dom.js';
import { fmt } from '../../core/money.js';
import { monthLabel, monthKey, fmtDate } from '../../core/time.js';
import { can } from '../../core/rbac.js';
import { balanceSeries, closingOf } from '../../features/snapshots.js';
import { monthOverMonth } from '../../features/analytics.js';
import { groupByCategory } from '../../data/ledger.js';
import { balanceLineChart, inOutBarChart } from '../charts.js';
import { chartSwitch, currentChartMode } from './overview.js';
import { pageTitle, button, statusDot, listRow, tabs, exportMenu, INPUT_CLASS } from '../components.js';

const TABS = ['month-end', 'charts', 'reconciliation', 'data'];

export function currentTab() {
    return TABS.includes(state.ui.sub) ? state.ui.sub : 'month-end';
}

function emptyLine(text, action = '') {
    return `<div class="hairline-t hairline-b py-4 flex flex-wrap items-center justify-between gap-3">
        <p class="text-[13px] ink-3">${escapeHtml(text)}</p>${action}</div>`;
}

function lastDay(mk) {
    const [y, m] = mk.split('-').map(Number);
    return `${mk}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
}

/* ---------------------------------------------------------- Month end */

function monthEndTab() {
    const snapshots = state.snapshots
        .slice()
        .sort((a, b) => String(b.monthKey ?? b.id).localeCompare(String(a.monthKey ?? a.id)));
    if (!snapshots.length) return emptyLine('Nothing sealed yet. A month seals itself when the next month gets its first entry.');

    return `<ul class="hairline-b">${snapshots.map((s) => {
        const mk = s.monthKey ?? s.id;
        const auto = s.auto !== false;
        const inMinor = (s.incomeMinor ?? 0) + (s.creditsMinor ?? 0);
        const details = [
            `Opening ${fmt(s.openingBalanceMinor ?? 0)}`,
            `In ${fmt(inMinor)}`,
            `Out ${fmt(Math.abs(s.debitsMinor ?? 0))}`,
            auto ? 'Sealed automatically' : `Checkpoint${s.generatedBy ? ' by ' + s.generatedBy : ''}`
        ].join(' · ');
        return listRow({
            title: s.monthYear ?? monthLabel(mk),
            details: escapeHtml(details),
            right: `<span class="text-right">
                <span class="block text-[15px] font-semibold tabular-nums">${escapeHtml(fmt(closingOf(s)))}</span>
                <span class="block text-[13px] ink-3">Closing</span></span>`,
            action: 'nav',
            data: { target: `ledger?from=${mk}-01&to=${lastDay(mk)}` }
        });
    }).join('')}</ul>`;
}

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

/* ----------------------------------------------------- Reconciliation */

function reconciliationTab() {
    const history = (state.reconciliations ?? [])
        .slice()
        .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));
    const intro = `<p class="text-[13px] ink-3 mb-6">The ledger says ${escapeHtml(fmt(state.totals.balanceMinor))} now. A difference is kept as a record, never corrected silently.</p>`;
    if (!history.length) return intro + emptyLine('No reconciliations yet.');

    return intro + `<ul class="hairline-b">${history.map((r) => {
        const diff = Number(r.diffMinor ?? 0);
        const details = [
            `Statement ${fmt(r.statementBalanceMinor ?? 0)} · Ledger ${fmt(r.computedBalanceMinor ?? 0)}`,
            r.note ?? '',
            r.by ? `by ${r.by}` : ''
        ].filter(Boolean).join(' · ');
        return listRow({
            title: r.asOf ? fmtDate(Date.parse(r.asOf + 'T12:00:00')) : fmtDate(r.createdAtMs),
            details: escapeHtml(details),
            right: diff === 0 ? statusDot('Agrees', 'active') : statusDot(`Off by ${fmt(diff, { showSign: true })}`, 'danger')
        });
    }).join('')}</ul>`;
}

/* -------------------------------------------------- Import and export */

function dataTab() {
    const exportBlock = can('data.export')
        ? `<div class="mb-2">${exportMenu()}</div>
           <p class="text-[13px] ink-3 mb-10">Every format has the same columns and labels entries that are not counted yet.</p>`
        : '';
    const importBlock = can('data.import')
        ? `<h3 class="text-lg font-semibold tracking-[-0.01em] mb-1">Import from CSV</h3>
           <p class="text-[13px] ink-3 mb-4">Nothing is written until you have checked a preview of every row.</p>
           <div class="flex flex-wrap gap-2 items-center">
               <input type="file" id="import-file" accept=".csv,text/csv" aria-label="CSV file to import" class="${INPUT_CLASS} max-w-xs text-xs">
               ${button('Download template', { action: 'import:template', tone: 'ghost', size: 'sm' })}
           </div>
           <div id="import-preview" class="mt-4"></div>`
        : '';
    return exportBlock + importBlock || emptyLine('Your role cannot import or export.');
}

/* --------------------------------------------------------------- Page */

export function render() {
    const tab = currentTab();
    const actions = {
        'month-end': can('snapshot.create') ? button('Checkpoint this month', { action: 'snapshot:manual', tone: 'ghost' }) : '',
        reconciliation: can('reconcile.manage') ? button('Record reconciliation', { action: 'reconcile:new' }) : '',
        charts: '',
        data: ''
    }[tab];
    const body = { 'month-end': monthEndTab, charts: chartsTab, reconciliation: reconciliationTab, data: dataTab }[tab]();
    return `
        ${pageTitle('Reports', '', actions)}
        ${tabs('reports', [
            { id: 'month-end', label: 'Month end' },
            { id: 'charts', label: 'Charts' },
            { id: 'reconciliation', label: 'Reconciliation' },
            { id: 'data', label: 'Import and export' }
        ], tab)}
        ${body}`;
}

export const view = { id: 'reports', label: 'Reports', render };
