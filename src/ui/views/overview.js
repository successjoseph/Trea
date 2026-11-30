/**
 * Overview: the screen a treasurer looks at every day.
 *
 * One main figure (the balance) with its trend beside it, then a single row of
 * plain figures that each link to their page, then three short lists. Alerts
 * live in the "!" button and entries still in their correction window sit at
 * the top of every page, so neither is repeated here.
 */
import { state } from '../../core/state.js';
import { escapeHtml } from '../../core/dom.js';
import { fmt } from '../../core/money.js';
import { monthLabel, monthShortLabel, monthKey } from '../../core/time.js';
import { can } from '../../core/rbac.js';
import { windowRemainingMs, groupByCategory } from '../../data/ledger.js';
import { pendingEntries, windowSeconds } from '../../features/pending.js';
import { balanceSeries } from '../../features/snapshots.js';
import {
    burnRateMinor, averageIncomeMinor, runwayMonths, netFlowThisMonth,
    monthOverMonth, budgetUtilisation, goalProgress
} from '../../features/analytics.js';
import { balanceLineChart, inOutBarChart } from '../charts.js';
import { pageTitle, button, statusDot } from '../components.js';

/* ------------------------------------------- Correction panel (every page) */

/**
 * Entries still inside their correction window. Shown at the top of whichever
 * page is open, so Correct and Discard sit next to where the entry was made.
 * Re-rendered on a tick, so the countdown is the only thing repainting.
 */
export function renderPendingStrip() {
    const pending = pendingEntries();
    if (pending.length === 0) return '';

    const rows = pending.map((tx) => {
        const remaining = windowRemainingMs(tx);
        const seconds = Math.ceil(remaining / 1000);
        const ratio = Math.max(0, Math.min(1, remaining / (windowSeconds() * 1000)));
        const who = tx.userId && tx.userId !== 'org' ? tx.userId : '';
        const mine = tx.createdBy === state.session?.email;
        const canEdit = can(mine ? 'tx.correct' : 'tx.correct.any');
        const details = [String(tx.type), who, tx.editCount ? `corrected ${tx.editCount}×` : ''].filter(Boolean).join(' · ');

        return `<li class="hairline-t py-3 flex flex-wrap items-center gap-x-4 gap-y-2">
            <div class="w-12 shrink-0">
                <p class="text-[15px] font-semibold tabular-nums">${seconds}s</p>
                <div class="h-[3px] rounded-full bg-slate-500/15 overflow-hidden mt-1" aria-hidden="true">
                    <div class="h-full bg-amber-500" style="width:${(ratio * 100).toFixed(1)}%"></div>
                </div>
            </div>
            <div class="min-w-0 flex-1 basis-48">
                <p class="text-[15px] font-semibold truncate"><span class="tabular-nums">${escapeHtml(fmt(tx.amountMinor ?? 0, { showSign: true }))}</span>${tx.reason ? ` <span class="font-normal ink-2">${escapeHtml(tx.reason)}</span>` : ''}</p>
                <p class="text-[13px] ink-3 truncate">${escapeHtml(details)}</p>
            </div>
            ${statusDot('Not in the balance yet', 'pending')}
            ${canEdit ? `<div class="flex gap-2">
                ${button('Correct', { action: 'tx:correct', data: { id: tx.id }, tone: 'ghost', size: 'sm' })}
                ${button('Discard', { action: 'tx:discard', data: { id: tx.id }, tone: 'ghost', size: 'sm' })}
            </div>` : ''}
        </li>`;
    }).join('');

    return `<section class="mb-10" aria-label="Entries you can still correct">
        <ul class="hairline-b">${rows}</ul>
    </section>`;
}

/* --------------------------------------------------- Balance | In and out */

const CHART_KEY = 'trea:overview-chart';
let chartMode = (() => {
    try { return localStorage.getItem(CHART_KEY) === 'flow' ? 'flow' : 'balance'; } catch { return 'balance'; }
})();

export function currentChartMode() { return chartMode; }

export function setChartMode(mode) {
    chartMode = mode === 'flow' ? 'flow' : 'balance';
    try { localStorage.setItem(CHART_KEY, chartMode); } catch { /* storage blocked; lasts for this page */ }
}

export function chartSwitch() {
    const opt = (id, label) => `<button type="button" data-action="overview:chart" data-mode="${id}" aria-pressed="${String(chartMode === id)}"
        class="min-h-[32px] px-3 rounded-[8px] text-[13px] font-medium transition-colors ${chartMode === id ? 'bg-slate-500/20' : 'ink-3 hover:text-[color:var(--ink)]'}">${label}</button>`;
    return `<div class="inline-flex p-0.5 rounded-[10px] bg-slate-500/10" role="group" aria-label="Chart">
        ${opt('balance', 'Balance')}${opt('flow', 'In and out')}
    </div>`;
}

/* ------------------------------------------------------- Figures and lists */

function figure({ label, value, hint = '', target, tone = '' }) {
    return `<button type="button" data-action="nav" data-target="${target}"
        class="text-left min-w-0 py-1 rounded-[6px] hover:opacity-80 focus-visible:outline-offset-2">
        <span class="block text-[13px] ink-3">${escapeHtml(label)}</span>
        <span class="block text-lg leading-snug font-semibold tabular-nums mt-0.5 ${tone}">${escapeHtml(value)}</span>
        ${hint ? `<span class="block text-xs ink-3 mt-0.5">${escapeHtml(hint)}</span>` : ''}
    </button>`;
}

function bar(ratio, colour) {
    return `<div class="h-1 rounded-full bg-slate-500/15 overflow-hidden mt-2" aria-hidden="true">
        <div class="h-full ${colour}" style="width:${Math.max(0, Math.min(100, ratio * 100)).toFixed(1)}%"></div>
    </div>`;
}

function list(title, target, items, empty) {
    const seeAll = `<button type="button" data-action="nav" data-target="${target}" class="min-h-[32px] text-[13px] font-medium text-[color:var(--action-ink)] hover:underline">See all</button>`;
    return `<section class="min-w-0">
        <div class="flex items-center justify-between gap-3 mb-2">
            <h3 class="text-lg font-semibold tracking-[-0.01em]">${escapeHtml(title)}</h3>
            ${items.length ? seeAll : ''}
        </div>
        ${items.length
            ? `<ul class="hairline-b">${items.join('')}</ul>`
            : `<p class="hairline-t py-3 text-[15px] ink-3">${empty}</p>`}
    </section>`;
}

function listRow(name, right, barHtml, rightTone = 'ink-2') {
    return `<li class="hairline-t py-3">
        <div class="flex items-baseline justify-between gap-3">
            <span class="text-[15px] font-medium truncate">${escapeHtml(name)}</span>
            <span class="text-[13px] tabular-nums shrink-0 ${rightTone}">${right}</span>
        </div>
        ${barHtml}
    </li>`;
}

/* ----------------------------------------------------------------- View */

export function render() {
    const totals = state.totals;
    const series = balanceSeries();
    const flow = netFlowThisMonth();
    const mom = monthOverMonth();
    const runway = runwayMonths();

    const vs = (d) => {
        if (!mom.previousKey) return '';
        const sign = d.absolute >= 0 ? '+' : '';
        return `${sign}${d.percent.toFixed(0)}% vs ${monthShortLabel(mom.previousKey)}`;
    };

    const shortRunway = Number.isFinite(runway) && runway < 3;
    const figures = [
        figure({ label: 'Money in this month', value: fmt(flow.inflow), hint: vs(mom.income), target: 'ledger' }),
        figure({ label: 'Money out this month', value: fmt(flow.outflow), hint: vs(mom.spend), target: 'ledger' }),
        figure({ label: 'Net this month', value: fmt(flow.net, { showSign: true }), target: 'ledger' }),
        figure({ label: 'Average spend', value: fmt(burnRateMinor()), hint: 'Last 6 months', target: 'reports' }),
        figure({ label: 'Average income', value: fmt(averageIncomeMinor()), hint: 'Last 6 months', target: 'reports' }),
        figure({
            label: 'Runway',
            value: Number.isFinite(runway) ? `${runway.toFixed(1)} months` : 'Not burning down',
            hint: Number.isFinite(runway) ? 'At the current burn' : 'Income covers spending',
            target: 'reports',
            tone: shortRunway ? 'text-amber-700 dark:text-amber-400' : ''
        })
    ].join('');

    const spend = (groupByCategory(state.transactions, { monthKey: monthKey() }) ?? [])
        .filter((r) => r.totalMinor > 0)
        .sort((a, b) => b.totalMinor - a.totalMinor);
    const topSpend = spend[0]?.totalMinor || 1;
    const spendRows = spend.slice(0, 5).map((r) =>
        listRow(r.category, escapeHtml(fmt(r.totalMinor)), bar(r.totalMinor / topSpend, 'bg-slate-400 dark:bg-slate-500')));

    const budgetRows = budgetUtilisation().slice(0, 3).map((b) => listRow(
        b.category,
        `${escapeHtml(fmt(b.spentMinor))} of ${escapeHtml(fmt(b.limitMinor))}`,
        bar(b.ratio, b.breached ? 'bg-rose-500' : b.ratio >= 0.85 ? 'bg-amber-500' : 'bg-[color:var(--status)]'),
        b.breached ? 'text-rose-600 dark:text-rose-400 font-semibold' : 'ink-2'));

    const goalRows = goalProgress().slice(0, 3).map((g) => listRow(
        g.name,
        `${Math.round(g.ratio * 100)}% of ${escapeHtml(fmt(g.targetMinor))}`,
        bar(Math.min(1, g.ratio), 'bg-[color:var(--status)]')));

    const addLink = (label, target) => can('budget.manage')
        ? ` <button type="button" data-action="nav" data-target="${target}" class="text-[color:var(--action-ink)] hover:underline">${label}</button>`
        : '';

    const chart = chartMode === 'flow'
        ? inOutBarChart(series.slice(-12))
        : balanceLineChart(series.slice(-12));

    return `
        ${pageTitle(
            state.org?.orgName ?? 'Treasury',
            `${monthLabel(monthKey())} · ${state.transactions.length} entries`,
            can('tx.create') ? button('Record entry', { action: 'nav', data: { target: 'record' } }) : ''
        )}

        <div class="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-10 gap-y-6 items-start mb-10">
            <div class="min-w-0">
                <p class="text-sm ink-3">Total balance</p>
                <p class="text-[clamp(32px,4.5vw,44px)] leading-[1.1] font-semibold tracking-[-0.02em] tabular-nums mt-1">${escapeHtml(fmt(totals.balanceMinor))}</p>
                <p class="text-sm ink-2 mt-2">${totals.pendingCount
                    ? `${escapeHtml(fmt(totals.pendingMinor, { showSign: true }))} pending release`
                    : 'Every entry counted'}</p>
            </div>
            <div class="min-w-0">
                <div class="flex justify-end mb-2">${chartSwitch()}</div>
                <div class="h-48 ink-3">${chart}</div>
            </div>
        </div>

        <div class="hairline-t hairline-b py-5 mb-12 grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-x-6 gap-y-5 items-start">${figures}</div>

        <div class="grid grid-cols-1 lg:grid-cols-3 gap-x-10 gap-y-12">
            ${list(`Spend in ${monthShortLabel(monthKey())}`, 'reports', spendRows, 'Nothing spent this month.')}
            ${list('Budgets', 'planning', budgetRows, `No budgets set.${addLink('Add one', 'planning')}`)}
            ${list('Goals', 'planning', goalRows, `No goals yet.${addLink('Add one', 'planning')}`)}
        </div>`;
}

export const view = {
    id: 'overview',
    label: 'Overview',
    render
};
