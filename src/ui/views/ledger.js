/**
 * The ledger: every entry as a row, newest first.
 *
 * Entries that have not reached the balance (still correctable, or waiting for
 * approval) come first with their buttons inline. Counted entries are grouped
 * by month. Clicking a row opens everything known about that entry, and
 * reversing lives there rather than on every row.
 */
import { state } from '../../core/state.js';
import { escapeHtml } from '../../core/dom.js';
import { fmt } from '../../core/money.js';
import { fmtDate, fmtDateTime, monthKey, monthLabel } from '../../core/time.js';
import { can } from '../../core/rbac.js';
import {
    effectiveStatus, effectiveMs, effectiveMonthKey, withRunningBalance, sortByTime,
    isCorrectable, STATUS
} from '../../data/ledger.js';
import { applyFilters, activeFilterCount, knownCategories, EMPTY_FILTERS } from '../../features/search.js';
import { closingOf } from '../../features/snapshots.js';
import { DEFAULT_CATEGORIES } from '../../data/transactions.js';
import { allJournals, chart } from '../../features/books.js';
import { pageTitle, button, select, statusDot, emptyState } from '../components.js';

const TYPE_LABELS = { credit: 'Dues', debit: 'Money Out', income: 'Money In', adjustment: 'Adjustment' };
const STATUS_WORDS = {
    [STATUS.PENDING]: ['Correctable', 'pending'],
    [STATUS.HELD]: ['Waiting for approval', 'held'],
    [STATUS.ACTIVE]: ['Counted', 'active'],
    [STATUS.VOID]: ['Void', 'void']
};
const MONTH_STEP = 6;

/* -------------------------------------------------------- View state */

const FOLD_KEY = 'trea:ledger-folds';
let folds = (() => { try { return JSON.parse(localStorage.getItem(FOLD_KEY) ?? '{}') ?? {}; } catch { return {}; } })();
let filtersOpen = false;
let monthsShown = MONTH_STEP;
let newestMonth = null;

export function toggleFold(mk) {
    folds[mk] = !isOpen(mk);
    try { localStorage.setItem(FOLD_KEY, JSON.stringify(folds)); } catch { /* storage blocked; lasts for this page */ }
}
export function toggleFiltersPanel() { filtersOpen = !filtersOpen; }
export function showMoreMonths() { monthsShown += MONTH_STEP; }
export function resetMonths() { monthsShown = MONTH_STEP; }

/** The current and newest months are open; others are folded unless opened. A search opens everything. */
function isOpen(mk) {
    if (mk in folds) return folds[mk];
    return mk === monthKey() || mk === newestMonth || activeFilterCount() > 0;
}

/* ---------------------------------------------- Filters and the address */

const QUERY_KEYS = { text: 'q', type: 'type', status: 'status', category: 'category', member: 'member', from: 'from', to: 'to' };

/** `#ledger?q=fuel&type=debit`, so a filtered view can be shared. */
export function filtersToHash(filters = state.ui.filters) {
    const params = new URLSearchParams();
    for (const [key, param] of Object.entries(QUERY_KEYS)) {
        const value = filters[key] ?? EMPTY_FILTERS[key];
        if (value && value !== 'all') params.set(param, value);
    }
    const query = params.toString();
    return '#ledger' + (query ? '?' + query : '');
}

export function filtersFromQuery(query) {
    const params = new URLSearchParams(query);
    const next = { ...EMPTY_FILTERS };
    for (const [key, param] of Object.entries(QUERY_KEYS)) {
        if (params.has(param)) next[key] = params.get(param);
    }
    return next;
}

function memberName(id) {
    if (!id || id === 'org') return 'Organisation';
    const m = state.members.find((x) => (x.email ?? x.id) === id);
    return m?.name ?? id;
}

function filterTags() {
    const f = { ...EMPTY_FILTERS, ...state.ui.filters };
    const tags = [];
    if (f.text) tags.push(['text', `“${f.text}”`]);
    if (f.type !== 'all') tags.push(['type', TYPE_LABELS[f.type] ?? f.type]);
    if (f.status !== 'all') tags.push(['status', STATUS_WORDS[f.status]?.[0] ?? f.status]);
    if (f.category !== 'all') tags.push(['category', f.category]);
    if (f.member !== 'all') tags.push(['member', f.member === 'org' ? 'Organisation only' : memberName(f.member)]);
    if (f.from) tags.push(['from', `From ${fmtDate(Date.parse(f.from + 'T12:00:00'))}`]);
    if (f.to) tags.push(['to', `To ${fmtDate(Date.parse(f.to + 'T12:00:00'))}`]);
    if (!tags.length) return '';
    return `<div class="flex flex-wrap items-center gap-2 mt-3">
        ${tags.map(([key, label]) => `<button type="button" data-action="ledger:unset" data-key="${key}" aria-label="Remove filter ${escapeHtml(label)}"
            class="inline-flex items-center gap-1.5 min-h-[32px] pl-3 pr-2 rounded-full border border-[color:var(--edge)] text-[13px] hover:bg-[color:var(--hairline)]">
            ${escapeHtml(label)}<span aria-hidden="true" class="ink-3 text-base leading-none">×</span></button>`).join('')}
        <button type="button" data-action="ledger:clear" class="min-h-[32px] px-2 text-[13px] font-medium text-[color:var(--action-ink)] hover:underline">Clear all</button>
    </div>`;
}

function toolbar() {
    const f = { ...EMPTY_FILTERS, ...state.ui.filters };
    const more = ['status', 'category', 'member', 'from', 'to'].filter((k) => f[k] && f[k] !== 'all').length;

    const panel = filtersOpen ? `<div id="ledger-filters" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-3 mt-4 max-w-[860px]">
        <label class="block"><span class="block text-[13px] ink-3 mb-1">Status</span>${select({ id: 'filter-status', value: f.status, options: [
            { value: 'all', label: 'Any status' },
            { value: STATUS.ACTIVE, label: 'Counted' },
            { value: STATUS.PENDING, label: 'Correctable' },
            { value: STATUS.HELD, label: 'Waiting for approval' },
            { value: STATUS.VOID, label: 'Void' }
        ] })}</label>
        <label class="block"><span class="block text-[13px] ink-3 mb-1">Category</span>${select({ id: 'filter-category', value: f.category, options: [
            { value: 'all', label: 'All categories' },
            ...knownCategories(DEFAULT_CATEGORIES).map((c) => ({ value: c, label: c }))
        ] })}</label>
        <label class="block"><span class="block text-[13px] ink-3 mb-1">Member</span>${select({ id: 'filter-member', value: f.member, options: [
            { value: 'all', label: 'Everyone' },
            { value: 'org', label: 'Organisation only' },
            ...state.members.map((m) => ({ value: m.email ?? m.id, label: m.name ?? m.id }))
        ] })}</label>
        <label class="block"><span class="block text-[13px] ink-3 mb-1">From</span><input id="filter-from" type="date" class="control" value="${escapeHtml(f.from ?? '')}"></label>
        <label class="block"><span class="block text-[13px] ink-3 mb-1">To</span><input id="filter-to" type="date" class="control" value="${escapeHtml(f.to ?? '')}"></label>
    </div>` : '';

    return `<div class="mb-8">
        <div class="flex flex-wrap items-center gap-2">
            <input id="filter-text" type="search" class="control flex-1 min-w-[12rem] max-w-[420px]" placeholder="Search reason, member, category, reference"
                aria-label="Search the ledger" value="${escapeHtml(f.text)}" autocomplete="off">
            <div class="w-[11rem]">${select({ id: 'filter-type', value: f.type, attrs: 'aria-label="Type"', options: [
                { value: 'all', label: 'All types' },
                { value: 'credit', label: 'Dues' },
                { value: 'debit', label: 'Money Out' },
                { value: 'income', label: 'Money In' },
                { value: 'adjustment', label: 'Adjustments' }
            ] })}</div>
            <button type="button" data-action="ledger:filters" aria-expanded="${String(filtersOpen)}" aria-controls="ledger-filters"
                class="inline-flex items-center gap-2 min-h-[40px] px-4 rounded-[10px] border border-[color:var(--edge)] text-[15px] font-medium hover:bg-[color:var(--hairline)]">
                Filters${more ? ` <span class="tabular-nums ink-3">${more}</span>` : ''}</button>
        </div>
        ${panel}
        ${filterTags()}
    </div>`;
}

/* -------------------------------------------------------------- Rows */

function details(tx) {
    return [
        tx.category ?? 'Uncategorised',
        memberName(tx.userId),
        tx.reference ? 'ref ' + tx.reference : '',
        fmtDate(effectiveMs(tx)),
        tx.lateFrom ? `counts in ${monthLabel(tx.monthKey)}` : '',
        tx.currency ? tx.currency : '',
        tx.editCount ? `corrected ${tx.editCount}×` : '',
        tx.reversalOfId ? 'reversal' : '',
        tx.reversedById ? 'reversed' : ''
    ].filter(Boolean).join(' · ');
}

function title(tx) {
    return tx.reason || tx.category || TYPE_LABELS[tx.type] || tx.type;
}

function amountBlock(tx, status) {
    const muted = status !== STATUS.ACTIVE;
    const tone = muted ? 'ink-2' : (tx.amountMinor ?? 0) < 0 ? 'text-rose-700 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400';
    return `<span class="text-right shrink-0">
        <span class="block text-[15px] font-semibold tabular-nums ${tone}">${escapeHtml(fmt(tx.amountMinor ?? 0, { showSign: true }))}</span>
        ${Number.isFinite(tx.runningMinor) ? `<span class="block text-[13px] ink-3 tabular-nums">${escapeHtml(fmt(tx.runningMinor))}</span>` : ''}
    </span>`;
}

function stateDot(status) {
    const [word, tone] = STATUS_WORDS[status] ?? STATUS_WORDS[STATUS.ACTIVE];
    return statusDot(word, tone);
}

/** Counted or void: the whole row opens the entry. */
function countedRow(tx) {
    const status = effectiveStatus(tx);
    return `<li class="hairline-t ${status === STATUS.VOID ? 'opacity-60' : ''}">
        <button type="button" data-action="ledger:open" data-id="${escapeHtml(tx.id)}"
            class="w-[calc(100%+1rem)] text-left py-3 px-2 -mx-2 rounded-[10px] grid grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_auto_9rem] items-center gap-x-4 hover:bg-[color:var(--hairline)] focus-visible:outline-offset-[-2px]">
            <span class="min-w-0">
                <span class="block text-[15px] font-semibold truncate">${escapeHtml(title(tx))}</span>
                <span class="block text-[13px] ink-3 truncate">${escapeHtml(details(tx))}</span>
                ${status === STATUS.ACTIVE ? '' : `<span class="sm:hidden block mt-1">${stateDot(status)}</span>`}
            </span>
            ${amountBlock(tx, status)}
            <span class="hidden sm:flex justify-end">${stateDot(status)}</span>
        </button>
    </li>`;
}

/** Not yet in the balance: the title opens it, the buttons act on it. */
function waitingRow(tx) {
    const status = effectiveStatus(tx);
    const mine = tx.createdBy === state.session?.email;
    const correctable = isCorrectable(tx) && can(mine ? 'tx.correct' : 'tx.correct.any');
    const approvable = status === STATUS.HELD && can('tx.approve') && !mine;
    const actions = [
        correctable ? button('Correct', { action: 'tx:correct', data: { id: tx.id }, tone: 'ghost', size: 'sm' }) : '',
        correctable ? button('Discard', { action: 'tx:discard', data: { id: tx.id }, tone: 'ghost', size: 'sm' }) : '',
        approvable ? button('Approve', { action: 'tx:approve', data: { id: tx.id }, size: 'sm' }) : ''
    ].filter(Boolean).join('');

    return `<li class="hairline-t py-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <button type="button" data-action="ledger:open" data-id="${escapeHtml(tx.id)}"
            class="min-w-0 flex-1 basis-56 text-left rounded-[6px] hover:opacity-80 focus-visible:outline-offset-[-2px]">
            <span class="block text-[15px] font-semibold truncate">${escapeHtml(title(tx))}</span>
            <span class="block text-[13px] ink-3 truncate">${escapeHtml(details(tx))}</span>
        </button>
        <span class="text-[15px] font-semibold tabular-nums">${escapeHtml(fmt(tx.amountMinor ?? 0, { showSign: true }))}</span>
        ${stateDot(status)}
        ${actions ? `<span class="flex gap-2">${actions}</span>` : ''}
    </li>`;
}

function monthHeader(mk, rows) {
    const open = isOpen(mk);
    const snap = state.snapshots.find((s) => (s.monthKey ?? s.id) === mk);
    const extra = snap ? ` · Sealed · closing ${fmt(closingOf(snap))}` : '';
    return `<button type="button" data-action="ledger:fold" data-month="${mk}" aria-expanded="${String(open)}"
        class="w-full flex items-center gap-2 py-2 text-left rounded-[6px] focus-visible:outline-offset-[-2px]">
        <svg viewBox="0 0 24 24" class="w-4 h-4 ink-3 transition-transform ${open ? 'rotate-90' : ''}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
        <span class="text-[15px] font-semibold">${escapeHtml(monthLabel(mk))}</span>
        <span class="text-[13px] ink-3 tabular-nums">${rows.length} ${rows.length === 1 ? 'entry' : 'entries'}${escapeHtml(extra)}</span>
    </button>`;
}

/* -------------------------------------------------------------- View */

/** Running balance over the whole ledger, so any filter still shows true figures. */
function runningById() {
    const all = withRunningBalance(sortByTime(state.transactions, 'asc'), 0);
    return new Map(all.map((tx) => [tx.id, tx.runningMinor]));
}

export function render() {
    const filtered = applyFilters();
    const running = runningById();
    const withBal = sortByTime(filtered, 'desc').map((tx) => ({ ...tx, runningMinor: running.get(tx.id) }));

    const waiting = withBal.filter((tx) => [STATUS.PENDING, STATUS.HELD].includes(effectiveStatus(tx)));
    const settled = withBal.filter((tx) => ![STATUS.PENDING, STATUS.HELD].includes(effectiveStatus(tx)));

    const months = new Map();
    for (const tx of settled) {
        const mk = effectiveMonthKey(tx);
        if (!months.has(mk)) months.set(mk, []);
        months.get(mk).push(tx);
    }
    const monthKeys = [...months.keys()].sort().reverse();
    newestMonth = monthKeys[0] ?? null;
    const visibleMonths = monthKeys.slice(0, monthsShown);

    const net = filtered
        .filter((tx) => effectiveStatus(tx) === STATUS.ACTIVE)
        .reduce((s, tx) => s + (tx.amountMinor ?? 0), 0);

    const exportBtn = can('data.export')
        ? button('Export filtered as CSV', { action: 'export:csv-filtered', tone: 'ghost', size: 'sm' })
        : '';

    let body;
    if (!filtered.length) {
        body = activeFilterCount()
            ? emptyState('Nothing matches.', button('Clear filters', { action: 'ledger:clear', tone: 'ghost', size: 'sm' }))
            : emptyState('No entries recorded yet.', can('tx.create') ? button('Record entry', { action: 'nav', data: { target: 'record' }, size: 'sm' }) : '');
    } else {
        const waitingSection = waiting.length ? `<section class="mb-10">
            <h3 class="text-lg font-semibold tracking-[-0.01em] mb-2">Not in the balance yet</h3>
            <ul class="hairline-b">${waiting.map(waitingRow).join('')}</ul>
        </section>` : '';

        const monthSections = visibleMonths.map((mk) => {
            const rows = months.get(mk);
            return `<section class="mb-6">
                ${monthHeader(mk, rows)}
                ${isOpen(mk) ? `<ul class="hairline-b">${rows.map(countedRow).join('')}</ul>` : ''}
            </section>`;
        }).join('');

        const older = monthKeys.length > visibleMonths.length
            ? `<button type="button" data-action="ledger:more" class="min-h-[40px] px-4 rounded-[10px] border border-[color:var(--edge)] text-[15px] font-medium hover:bg-[color:var(--hairline)]">
                Show older months <span class="ink-3 tabular-nums">${monthKeys.length - visibleMonths.length}</span></button>`
            : '';

        body = waitingSection + monthSections + older;
    }

    return `
        ${pageTitle('Ledger',
            `${filtered.length} of ${state.transactions.length} entries · ${fmt(net, { showSign: true })} net in this selection`,
            exportBtn)}
        ${toolbar()}
        ${body}`;
}

/* ------------------------------------------------------- Entry window */

function fact(label, value) {
    if (value === '' || value === null || value === undefined) return '';
    return `<div class="hairline-t py-2.5 grid grid-cols-[9rem_minmax(0,1fr)] gap-3">
        <dt class="text-[13px] ink-3">${escapeHtml(label)}</dt>
        <dd class="text-[15px] min-w-0 break-words">${value}</dd>
    </div>`;
}

const link = (id, label) => `<button type="button" data-action="ledger:open" data-id="${escapeHtml(id)}" class="text-[color:var(--action-ink)] font-medium hover:underline">${escapeHtml(label)}</button>`;

/** The debit and credit lines this entry makes in the books, once it counts. */
function bookLines(tx) {
    const j = allJournals().find((x) => x.id === 'tx:' + tx.id);
    if (!j) return '';
    const accounts = chart();
    const name = (code) => accounts.find((a) => a.code === code)?.name ?? `Account ${code}`;
    return `<details class="mt-4"><summary class="text-[13px] ink-3 cursor-pointer">In the books</summary>
        <table class="w-full text-[13px] mt-2"><thead><tr class="ink-3 text-left"><th class="py-1 font-medium">Account</th><th class="py-1 font-medium text-right">Debit</th><th class="py-1 font-medium text-right">Credit</th></tr></thead>
        <tbody>${j.lines.map((l) => `<tr class="hairline-t"><td class="py-1.5">${escapeHtml(l.account)} ${escapeHtml(name(l.account))}</td>
            <td class="py-1.5 text-right tabular-nums">${l.amountMinor > 0 ? escapeHtml(fmt(l.amountMinor)) : ''}</td>
            <td class="py-1.5 text-right tabular-nums">${l.amountMinor < 0 ? escapeHtml(fmt(-l.amountMinor)) : ''}</td></tr>`).join('')}</tbody></table></details>`;
}

/** Everything about one entry, with the actions that apply to it now. */
export function renderEntryDialog(id) {
    const tx = state.transactions.find((t) => t.id === id);
    if (!tx) return '';
    const status = effectiveStatus(tx);
    const mine = tx.createdBy === state.session?.email;
    const correctable = isCorrectable(tx) && can(mine ? 'tx.correct' : 'tx.correct.any');
    const reversible = status === STATUS.ACTIVE && !tx.reversedById && !tx.reversalOfId && can('tx.void');
    const approvable = status === STATUS.HELD && can('tx.approve') && !mine;
    const reversal = tx.reversedById && state.transactions.find((t) => t.id === tx.reversedById);

    const approval = !tx.approvalRequired ? ''
        : tx.approvedAtMs
            ? escapeHtml(`Approved by ${tx.approvedBy ?? 'a trustee'}, ${fmtDateTime(tx.approvedAtMs)}`)
            : 'Waiting for a trustee';
    const corrections = tx.editCount
        ? escapeHtml(`Corrected ${tx.editCount}×${tx.editedBy ? `, last by ${tx.editedBy}` : ''}${tx.editedAtMs ? ` at ${fmtDateTime(tx.editedAtMs)}` : ''}`)
        : '';

    const actions = [
        correctable ? button('Correct', { action: 'tx:correct', data: { id: tx.id }, tone: 'ghost' }) : '',
        correctable ? button('Discard', { action: 'tx:discard', data: { id: tx.id }, tone: 'ghost' }) : '',
        approvable ? button('Approve', { action: 'tx:approve', data: { id: tx.id } }) : '',
        reversible ? button('Reverse', { action: 'tx:reverse', data: { id: tx.id }, tone: 'ghost' }) : ''
    ].filter(Boolean).join('');

    return `<div class="surface-overlay rounded-[14px] w-full max-w-lg p-6 my-auto" role="dialog" aria-modal="true" aria-labelledby="entry-title">
        <div class="flex items-start justify-between gap-4">
            <div class="min-w-0">
                <p class="text-[13px] ink-3">${escapeHtml(TYPE_LABELS[tx.type] ?? tx.type)}</p>
                <h3 id="entry-title" class="text-lg font-semibold mt-0.5 break-words">${escapeHtml(title(tx))}</h3>
            </div>
            <button type="button" data-action="ledger:close" aria-label="Close" class="w-10 h-10 -mr-2 -mt-2 grid place-items-center rounded-[10px] ink-3 hover:text-[color:var(--ink)] hover:bg-[color:var(--hairline)]">
                <svg viewBox="0 0 24 24" class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>
            </button>
        </div>
        <div class="flex flex-wrap items-baseline justify-between gap-3 mt-4 mb-4">
            <p class="text-[28px] leading-tight font-semibold tabular-nums">${escapeHtml(fmt(tx.amountMinor ?? 0, { showSign: true }))}</p>
            ${stateDot(status)}
        </div>
        <dl class="hairline-b">
            ${fact('Category', escapeHtml(tx.category ?? 'Uncategorised'))}
            ${fact('Member', escapeHtml(memberName(tx.userId)))}
            ${fact('Source', tx.source ? escapeHtml(tx.source) : '')}
            ${fact('Reference', tx.reference ? escapeHtml(tx.reference) : '')}
            ${fact('Applies to', escapeHtml(fmtDate(effectiveMs(tx))))}
            ${fact('Counts in', tx.lateFrom ? escapeHtml(`${monthLabel(tx.monthKey)}. It happened in ${monthLabel(tx.lateFrom)}, which was already closed.`) : '')}
            ${fact('VAT', tx.tax?.vatMinor ? escapeHtml(fmt(tx.tax.vatMinor)) : tx.tax?.vatTreatment && tx.tax.vatTreatment !== 'none' ? escapeHtml(tx.tax.vatTreatment === 'zero' ? 'Zero-rated' : 'Exempt') : '')}
            ${fact('Tax withheld', tx.tax?.whtMinor ? escapeHtml(fmt(tx.tax.whtMinor)) : '')}
            ${fact(tx.amountMinor < 0 ? 'Paid to' : 'Received from', tx.tax?.counterparty ? escapeHtml([tx.tax.counterparty, tx.tax.counterpartyTin ? `TIN ${tx.tax.counterpartyTin}` : ''].filter(Boolean).join(' · ')) : '')}
            ${fact('Currency', tx.currency ? escapeHtml(`${(tx.foreignAmountMinor / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })} ${tx.currency} at ₦${tx.fxRate}${tx.fxRateSource ? `, ${tx.fxRateSource}` : ''}`) : '')}
            ${fact('Recorded', tx.createdAtMs ? escapeHtml(fmtDateTime(tx.createdAtMs)) : '')}
            ${fact('Recorded by', tx.createdBy ? escapeHtml(tx.createdBy) : '')}
            ${fact('Corrections', corrections)}
            ${fact('Approval', approval)}
            ${fact('Note', tx.note ? escapeHtml(tx.note) : '')}
            ${fact('Tags', (tx.tags ?? []).length ? escapeHtml(tx.tags.join(', ')) : '')}
            ${fact('Reversed by', tx.reversedById ? link(tx.reversedById, reversal ? `${fmt(reversal.amountMinor ?? 0, { showSign: true })} on ${fmtDate(effectiveMs(reversal))}` : 'Open reversal') : '')}
            ${fact('Reverses', tx.reversalOfId ? link(tx.reversalOfId, 'Open original entry') : '')}
        </dl>
        ${bookLines(tx)}
        ${actions ? `<div class="flex flex-wrap justify-end gap-2 mt-5">${actions}</div>` : ''}
    </div>`;
}

export const view = { id: 'ledger', label: 'Ledger', render };
