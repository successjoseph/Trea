/**
 * Planning: budgets, savings goals and recurring entries, one tab each.
 *
 * Rows open their edit dialog; the destructive action (Delete, Archive) sits
 * inside that dialog rather than on the row.
 */
import { state } from '../../core/state.js';
import { escapeHtml } from '../../core/dom.js';
import { fmt } from '../../core/money.js';
import { monthLabel, monthKey } from '../../core/time.js';
import { can } from '../../core/rbac.js';
import { budgetUtilisation, goalProgress } from '../../features/analytics.js';
import { dueRecurring } from '../../features/records.js';
import { pageTitle, button, statusDot, listRow, showToggle, tabs } from '../components.js';

const TABS = ['budgets', 'goals', 'recurring'];
let showArchivedGoals = false;
export function toggleArchivedGoals() { showArchivedGoals = !showArchivedGoals; }

export function currentTab() {
    return TABS.includes(state.ui.sub) ? state.ui.sub : 'budgets';
}

function bar(ratio, tone) {
    const colour = { bad: 'bg-rose-500', warn: 'bg-amber-500', ok: 'bg-[color:var(--status)]' }[tone];
    const width = Math.max(0, Math.min(1, ratio || 0)) * 100;
    return `<span class="block h-1 w-full rounded-full bg-[color:var(--hairline)] overflow-hidden mt-2" aria-hidden="true">
        <span class="block h-full ${colour}" style="width:${width.toFixed(1)}%"></span></span>`;
}

function emptyLine(text, action) {
    return `<div class="hairline-t hairline-b py-4 flex flex-wrap items-center justify-between gap-3">
        <p class="text-[13px] ink-3">${escapeHtml(text)}</p>${action}</div>`;
}

const ordinal = (n) => {
    const s = ['th', 'st', 'nd', 'rd'];
    const v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
};

/* ------------------------------------------------------------ Budgets */

function budgetsTab() {
    const budgets = budgetUtilisation();
    const manage = can('budget.manage');
    if (!budgets.length) return emptyLine('No budgets yet.', manage ? button('New budget', { action: 'budget:new', size: 'sm' }) : '');

    const rows = budgets.map((b) => {
        const tone = b.breached ? 'bad' : b.ratio >= 0.85 ? 'warn' : 'ok';
        const left = b.breached
            ? `<span class="text-rose-700 dark:text-rose-400">${escapeHtml(fmt(-b.remainingMinor))} over</span>`
            : `<span class="ink-2">${escapeHtml(fmt(b.remainingMinor))} left</span>`;
        const inner = `<span class="min-w-0 flex-1">
                <span class="flex items-baseline justify-between gap-4">
                    <span class="text-[15px] font-semibold truncate">${escapeHtml(b.category)}</span>
                    <span class="text-[13px] tabular-nums shrink-0">${left}</span>
                </span>
                <span class="block text-[13px] ink-3 tabular-nums">${escapeHtml(fmt(b.spentMinor))} of ${escapeHtml(fmt(b.limitMinor))} used</span>
                ${bar(b.ratio, tone)}
            </span>`;
        return manage
            ? `<li class="hairline-t"><button type="button" data-action="budget:edit" data-id="${escapeHtml(b.id)}"
                class="w-[calc(100%+1rem)] -mx-2 px-2 py-3 min-h-[64px] text-left rounded-[10px] flex items-center hover:bg-[color:var(--hairline)] focus-visible:outline-offset-[-2px]">${inner}</button></li>`
            : `<li class="hairline-t py-3 min-h-[64px] flex items-center">${inner}</li>`;
    }).join('');

    return `<p class="text-[13px] ink-3 mb-4">${escapeHtml(monthLabel(monthKey()))}</p><ul class="hairline-b">${rows}</ul>`;
}

/* -------------------------------------------------------------- Goals */

function goalRow(g, archived = false) {
    const overdue = g.daysLeft !== null && g.daysLeft < 0 && g.ratio < 1;
    const [word, tone] = archived ? ['Archived', 'void']
        : g.ratio >= 1 ? ['Funded', 'active']
            : overdue ? ['Overdue', 'danger'] : ['Saving', 'info'];
    const deadline = g.deadline
        ? (g.daysLeft !== null && g.daysLeft >= 0 ? `Due ${g.deadline} · ${g.daysLeft} days left` : `Was due ${g.deadline}`)
        : 'No deadline';
    const details = archived
        ? escapeHtml(`Target ${fmt(Number(g.targetMinor) || 0)}`)
        : escapeHtml(`${Math.round(g.ratio * 100)}% of ${fmt(g.targetMinor)} · ${deadline}`);
    return listRow({
        title: g.name,
        details,
        right: statusDot(word, tone),
        action: can('goal.manage') ? 'goal:edit' : '',
        data: { id: g.id },
        className: archived ? 'opacity-60' : ''
    });
}

function goalsTab() {
    const goals = goalProgress();
    const archived = (state.goals ?? []).filter((g) => g.status === 'archived');
    const manage = can('goal.manage');
    const tail = archived.length
        ? (showArchivedGoals
            ? `<ul class="hairline-b mt-6">${archived.map((g) => goalRow(g, true)).join('')}</ul>${showToggle('Hide archived', 'goal:archived')}`
            : showToggle(`Show ${archived.length} archived`, 'goal:archived'))
        : '';
    if (!goals.length) return emptyLine('No goals yet.', manage ? button('New goal', { action: 'goal:new', size: 'sm' }) : '') + tail;
    return `<ul class="hairline-b">${goals.map((g) => goalRow(g)).join('')}</ul>${tail}`;
}

/* ---------------------------------------------------------- Recurring */

function recurringTab() {
    const list = state.recurring ?? [];
    const manage = can('recurring.manage');
    if (!list.length) return emptyLine('Nothing recurring yet.', manage ? button('New recurring', { action: 'recurring:new', size: 'sm' }) : '');

    const due = dueRecurring();
    const dueIds = new Set(due.map((r) => r.id));
    const dueLine = due.length && can('tx.create')
        ? `<div class="flex flex-wrap items-center justify-between gap-3 mb-4">
            <p class="text-[15px]">${statusDot(`${due.length} due now`, 'pending')}</p>
            ${button(`Run ${due.length} due now`, { action: 'recurring:run', size: 'sm' })}
        </div>`
        : '';

    const rows = list.map((r) => {
        const paused = r.active === false;
        const [word, tone] = paused ? ['Paused', 'void'] : dueIds.has(r.id) ? ['Due', 'pending'] : ['Active', 'active'];
        const details = [
            `Runs on the ${ordinal(r.dayOfMonth ?? 1)}`,
            r.lastRunMonthKey ? `Last run ${monthLabel(r.lastRunMonthKey)}` : 'Not run yet',
            r.category ?? ''
        ].filter(Boolean).join(' · ');
        const amount = Number(r.amountMinor ?? 0);
        const inner = `<span class="min-w-0 flex-1">
                <span class="block text-[15px] font-semibold truncate">${escapeHtml(r.label)}</span>
                <span class="block text-[13px] ink-3 truncate">${escapeHtml(details)}</span>
            </span>
            <span class="text-[15px] font-semibold tabular-nums ${amount < 0 ? '' : 'text-emerald-700 dark:text-emerald-400'}">${escapeHtml(fmt(amount, { showSign: true }))}</span>
            <span class="hidden sm:flex w-20">${statusDot(word, tone)}</span>`;
        const main = manage
            ? `<button type="button" data-action="recurring:edit" data-id="${escapeHtml(r.id)}"
                class="flex-1 min-w-0 -ml-2 pl-2 pr-2 py-3 min-h-[56px] text-left rounded-[10px] flex items-center gap-4 hover:bg-[color:var(--hairline)] focus-visible:outline-offset-[-2px]">${inner}</button>`
            : `<div class="flex-1 min-w-0 py-3 min-h-[56px] flex items-center gap-4">${inner}</div>`;
        const toggle = manage
            ? button(paused ? 'Resume' : 'Pause', { action: 'recurring:toggle', data: { id: r.id, active: paused ? '1' : '0' }, tone: 'ghost', size: 'sm' })
            : '';
        return `<li class="hairline-t flex items-center gap-3 ${paused ? 'opacity-60' : ''}">${main}${toggle}</li>`;
    }).join('');

    return `${dueLine}<ul class="hairline-b">${rows}</ul>`;
}

/* ------------------------------------------------------------- Page */

export function render() {
    const tab = currentTab();
    const newButton = {
        budgets: can('budget.manage') ? button('New budget', { action: 'budget:new' }) : '',
        goals: can('goal.manage') ? button('New goal', { action: 'goal:new' }) : '',
        recurring: can('recurring.manage') ? button('New recurring', { action: 'recurring:new' }) : ''
    }[tab];
    const body = { budgets: budgetsTab, goals: goalsTab, recurring: recurringTab }[tab]();
    return `
        ${pageTitle('Planning', '', newButton)}
        ${tabs('planning', [
            { id: 'budgets', label: 'Budgets' },
            { id: 'goals', label: 'Goals' },
            { id: 'recurring', label: 'Recurring', count: dueRecurring().length || '' }
        ], tab)}
        ${body}`;
}

export const view = { id: 'planning', label: 'Planning', render };
