/**
 * Members: who contributes, what they have paid, and who is behind.
 *
 * The list answers "who is behind" on each row, so there is no separate
 * arrears table. Each member has their own page (#members/email) with their
 * entries and the actions that apply to them.
 */
import { state } from '../../core/state.js';
import { escapeHtml } from '../../core/dom.js';
import { fmt } from '../../core/money.js';
import { fmtDate } from '../../core/time.js';
import { can } from '../../core/rbac.js';
import { effectiveStatus, effectiveMs, sortByTime, withRunningBalance, STATUS } from '../../data/ledger.js';
import { memberSummaries, arrearsReport } from '../../features/analytics.js';
import { pageTitle, button, statusDot, emptyState, listRow, showToggle, select } from '../components.js';

let query = '';
let filter = 'active';
let showArchived = false;

export function setSearch(value) { query = String(value ?? ''); }
export function setFilter(value) { filter = ['active', 'archived', 'behind'].includes(value) ? value : 'active'; }
export function toggleArchived() { showArchived = !showArchived; }

function arrearsByEmail() {
    return new Map(arrearsReport().map((a) => [a.email, a]));
}

function behindText(a) {
    return `Behind ${a.missedCount} month${a.missedCount === 1 ? '' : 's'} · ${fmt(a.owedMinor)} owed`;
}

function memberRow(m, arrears) {
    const archived = m.status === 'archived';
    const behind = arrears.get(m.email);
    const middle = [
        m.duesMonthlyMinor ? `${fmt(m.duesMonthlyMinor)} a month` : 'No dues',
        `${fmt(m.totalMinor)} contributed`
    ].join(' · ');
    const details = `${escapeHtml(m.email)}${behind ? ` · <span class="text-amber-700 dark:text-amber-400">${escapeHtml(behindText(behind))}</span>` : ''}`;
    return listRow({
        title: m.name ?? m.email,
        details,
        right: `<span class="hidden md:inline text-[13px] ink-2 tabular-nums">${escapeHtml(middle)}</span>
            <span class="w-24 flex justify-end">${archived ? statusDot('Archived', 'void') : statusDot('Active', 'active')}</span>`,
        action: 'nav',
        data: { target: 'members/' + encodeURIComponent(m.email) },
        className: archived ? 'opacity-60' : ''
    });
}

function listView() {
    const all = memberSummaries();
    const arrears = arrearsByEmail();
    const active = all.filter((m) => m.status !== 'archived');
    const archived = all.filter((m) => m.status === 'archived');
    const q = query.trim().toLowerCase();
    const match = (m) => !q || `${m.name ?? ''} ${m.email}`.toLowerCase().includes(q);

    let rows;
    let tail = '';
    if (filter === 'archived') rows = archived.filter(match);
    else if (filter === 'behind') rows = active.filter((m) => arrears.has(m.email)).filter(match);
    else {
        rows = active.filter(match);
        const hidden = archived.filter(match);
        if (hidden.length) {
            tail = showArchived
                ? `<ul class="hairline-b mt-6">${hidden.map((m) => memberRow(m, arrears)).join('')}</ul>${showToggle('Hide archived', 'members:archived')}`
                : showToggle(`Show ${hidden.length} archived`, 'members:archived');
        }
    }

    const tools = all.length ? `<div class="flex flex-wrap gap-2 mb-6 max-w-[560px]">
        <input id="member-search" type="search" class="control flex-1 min-w-[12rem]" placeholder="Search by name or email"
            aria-label="Search members" value="${escapeHtml(query)}" autocomplete="off">
        <div class="w-[11rem]">${select({ id: 'member-filter', value: filter, attrs: 'aria-label="Show"', options: [
            { value: 'active', label: 'Active' },
            { value: 'behind', label: `Behind on dues${arrears.size ? ` (${arrears.size})` : ''}` },
            { value: 'archived', label: 'Archived' }
        ] })}</div>
    </div>` : '';

    let body;
    if (!all.length) {
        body = emptyState('No members yet.', can('member.manage') ? button('Add member', { action: 'member:new', size: 'sm' }) : '');
    } else if (!rows.length) {
        body = `<p class="hairline-t hairline-b py-4 text-[15px] ink-2">Nothing matches.</p>${tail}`;
    } else {
        body = `<ul class="hairline-b">${rows.map((m) => memberRow(m, arrears)).join('')}</ul>${tail}`;
    }

    const owed = [...arrears.values()].reduce((s, a) => s + a.owedMinor, 0);
    const summary = [
        `${active.length} active`,
        archived.length ? `${archived.length} archived` : '',
        arrears.size ? `${arrears.size} behind · ${fmt(owed)} owed` : ''
    ].filter(Boolean).join(' · ');

    return `
        ${pageTitle('Members', summary, can('member.manage') ? button('Add member', { action: 'member:new' }) : '')}
        ${tools}
        ${body}`;
}

/* ------------------------------------------------------- Member page */

function memberPage(email) {
    const member = state.members.find((m) => (m.email ?? m.id) === email);
    const back = `<button type="button" data-action="nav" data-target="members"
        class="inline-flex items-center gap-1 min-h-[32px] mb-4 text-[13px] font-medium text-[color:var(--action-ink)] hover:underline">
        <svg viewBox="0 0 24 24" class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>Members</button>`;
    if (!member) {
        return `${back}${pageTitle('Member not found')}${emptyState('This member is not on the list.')}`;
    }

    const archived = member.status === 'archived';
    const behind = arrearsByEmail().get(email);
    const theirs = state.transactions.filter((tx) => tx.userId === email);
    const ascending = withRunningBalance(sortByTime(theirs, 'asc'));
    const total = ascending.length ? ascending[ascending.length - 1].runningMinor : 0;
    const counted = theirs.filter((tx) => effectiveStatus(tx) === STATUS.ACTIVE).length;

    const actions = [
        can('data.export') && theirs.length ? button('Export statement', { action: 'member:statement', data: { email }, tone: 'ghost', size: 'sm' }) : '',
        can('member.manage') ? button('Edit', { action: 'member:edit', data: { email }, tone: 'ghost', size: 'sm' }) : '',
        can('member.manage') && !archived ? button('Archive', { action: 'member:archive', data: { email }, tone: 'ghost', size: 'sm' }) : ''
    ].join('');

    const subtitle = [
        email,
        member.duesMonthlyMinor ? `${fmt(member.duesMonthlyMinor)} a month` : 'No dues',
        archived ? 'Archived' : ''
    ].filter(Boolean).join(' · ');

    const word = {
        [STATUS.PENDING]: ['Correctable', 'pending'],
        [STATUS.HELD]: ['Waiting for approval', 'held'],
        [STATUS.ACTIVE]: ['Counted', 'active'],
        [STATUS.VOID]: ['Void', 'void']
    };
    const rows = ascending.slice().reverse().map((tx) => {
        const status = effectiveStatus(tx);
        const [label, tone] = word[status] ?? word[STATUS.ACTIVE];
        return listRow({
            title: tx.reason || tx.category || tx.type,
            details: escapeHtml([tx.category, fmtDate(effectiveMs(tx)), tx.editCount ? `corrected ${tx.editCount}×` : ''].filter(Boolean).join(' · ')),
            right: `<span class="text-right">
                    <span class="block text-[15px] font-semibold tabular-nums">${escapeHtml(fmt(tx.amountMinor ?? 0, { showSign: true }))}</span>
                    <span class="block text-[13px] ink-3 tabular-nums">${escapeHtml(fmt(tx.runningMinor))}</span>
                </span>
                <span class="hidden sm:flex w-36 justify-end">${statusDot(label, tone)}</span>`,
            action: 'ledger:open',
            data: { id: tx.id },
            className: status === STATUS.VOID ? 'opacity-60' : ''
        });
    }).join('');

    return `
        ${back}
        ${pageTitle(member.name ?? email, subtitle, actions)}
        <div class="hairline-t hairline-b py-5 mb-10 grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-4">
            <div><p class="text-[13px] ink-3">Contributed</p><p class="text-lg font-semibold tabular-nums mt-0.5">${escapeHtml(fmt(total))}</p></div>
            <div><p class="text-[13px] ink-3">Counted entries</p><p class="text-lg font-semibold tabular-nums mt-0.5">${counted}</p></div>
            <div><p class="text-[13px] ink-3">Dues</p><p class="text-lg font-semibold tabular-nums mt-0.5 ${behind ? 'text-amber-700 dark:text-amber-400' : ''}">${escapeHtml(behind ? behindText(behind) : 'Up to date')}</p></div>
        </div>
        <h3 class="text-lg font-semibold tracking-[-0.01em] mb-2">Entries</h3>
        ${rows ? `<ul class="hairline-b">${rows}</ul>` : emptyState('Nothing recorded for this member yet.')}`;
}

export function render() {
    const email = state.ui.sub;
    return email ? memberPage(email) : listView();
}

export const view = { id: 'members', label: 'Members', render };
