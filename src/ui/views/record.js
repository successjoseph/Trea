/**
 * Recording money in and out.
 *
 * One form with a switch for the three kinds of entry. Amount comes first and
 * the button repeats it, so the person reads back what they are about to record.
 * Notices appear only when they apply: the approval hold while a large spend is
 * being typed, the month seal when this entry starts a new month.
 */
import { state } from '../../core/state.js';
import { $, escapeHtml } from '../../core/dom.js';
import { fmt, toMinor, currencySymbol } from '../../core/money.js';
import { dayKey, monthKey, monthLabel, fmtDate } from '../../core/time.js';
import { can } from '../../core/rbac.js';
import { DEFAULT_CATEGORIES, approvalThresholdMinor } from '../../data/transactions.js';
import { effectiveStatus, effectiveMs, STATUS } from '../../data/ledger.js';
import { latestEntryMonth } from '../../features/snapshots.js';
import { windowSeconds } from '../../features/pending.js';
import { knownCategories } from '../../features/search.js';
import { pageTitle, field, input, select, statusDot } from '../components.js';
import { vatOn, whtTypes } from '../../calc/tax/engine.js';

const TYPES = [
    { id: 'credit', label: 'Dues', noun: 'payment', category: 'Dues' },
    { id: 'debit', label: 'Money Out', noun: 'spend', category: 'Supplies' },
    { id: 'income', label: 'Money In', noun: 'income', category: '' }
];
const SOURCES = [
    { value: 'donation', label: 'Donation' },
    { value: 'grant', label: 'Grant' },
    { value: 'interest', label: 'Bank interest' },
    { value: 'gift', label: 'Gift' },
    { value: 'refund', label: 'Refund' },
    { value: 'other', label: 'Other' }
];

const TYPE_KEY = 'trea:record-type';
const CATEGORY_KEY = 'trea:record-category';

const store = {
    get(key, fallback) { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch { /* storage blocked; lasts for this page */ } }
};

let currentType = TYPES.some((t) => t.id === store.get(TYPE_KEY, '')) ? store.get(TYPE_KEY, '') : 'credit';
let lastCategory = (() => { try { return JSON.parse(store.get(CATEGORY_KEY, '{}')) ?? {}; } catch { return {}; } })();
let keptDate = '';
let draftAmount = '';

const typeOf = (id) => TYPES.find((t) => t.id === id) ?? TYPES[0];

export function currentRecordType() { return currentType; }

/** Switch the form; the amount typed so far carries over. */
export function setType(id) {
    draftAmount = $('#rec-amount')?.value ?? draftAmount;
    keptDate = $('#rec-date')?.value || keptDate;
    currentType = typeOf(id).id;
    store.set(TYPE_KEY, currentType);
}

function activeMembers() {
    return state.members
        .filter((m) => m.status !== 'archived')
        .sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')));
}

function categoryOptions() {
    return knownCategories(DEFAULT_CATEGORIES).map((c) => ({ value: c, label: c }));
}

/* ------------------------------------------------------- Member picker */

function memberPicker(members) {
    return `<div class="relative" data-combo>
        <input id="rec-member-search" class="control" role="combobox" aria-expanded="false" aria-controls="rec-member-list"
            aria-autocomplete="list" autocomplete="off" placeholder="Search by name or email">
        <input id="rec-member" type="hidden" value="">
        <ul id="rec-member-list" role="listbox" class="surface-overlay rounded-[10px] absolute left-0 right-0 top-full mt-1 z-20 max-h-64 overflow-y-auto py-1 hidden">
            ${members.map((m) => `<li role="option" id="rec-opt-${escapeHtml(m.id ?? m.email)}" data-value="${escapeHtml(m.email ?? m.id)}" data-name="${escapeHtml(m.name ?? m.email ?? m.id)}"
                class="px-3 py-2 cursor-pointer flex items-baseline justify-between gap-3 hover:bg-[color:var(--hairline)] aria-selected:bg-[color:var(--hairline)]">
                <span class="text-[15px] truncate">${escapeHtml(m.name ?? m.id)}</span>
                <span class="text-[13px] ink-3 truncate">${escapeHtml(m.email ?? '')}</span>
            </li>`).join('')}
            <li data-empty class="px-3 py-2 text-[13px] ink-3 hidden">No member matches.</li>
        </ul>
    </div>`;
}

function setListOpen(open) {
    const list = $('#rec-member-list');
    if (!list) return;
    list.classList.toggle('hidden', !open);
    $('#rec-member-search')?.setAttribute('aria-expanded', String(open));
}

function filterMembers() {
    const query = ($('#rec-member-search')?.value ?? '').trim().toLowerCase();
    const options = [...document.querySelectorAll('#rec-member-list [role="option"]')];
    let shown = 0;
    for (const opt of options) {
        const hit = !query || (opt.dataset.name + ' ' + opt.dataset.value).toLowerCase().includes(query);
        opt.classList.toggle('hidden', !hit);
        opt.removeAttribute('aria-selected');
        if (hit) shown++;
    }
    $('#rec-member-list [data-empty]')?.classList.toggle('hidden', shown > 0);
    setListOpen(true);
}

function pickMember(opt) {
    if (!opt) return;
    $('#rec-member').value = opt.dataset.value;
    $('#rec-member-search').value = opt.dataset.name;
    setListOpen(false);
}

function moveActive(step) {
    const visible = [...document.querySelectorAll('#rec-member-list [role="option"]:not(.hidden)')];
    if (!visible.length) return;
    const index = visible.findIndex((o) => o.getAttribute('aria-selected') === 'true');
    visible.forEach((o) => o.removeAttribute('aria-selected'));
    const next = visible[(index + step + visible.length) % visible.length];
    next.setAttribute('aria-selected', 'true');
    next.scrollIntoView({ block: 'nearest' });
    $('#rec-member-search')?.setAttribute('aria-activedescendant', next.id);
}

/* ------------------------------------------------------ Live feedback */

function amountMinor() {
    const value = $('#rec-amount')?.value ?? '';
    if (!value) return 0;
    const minor = Math.abs(toMinor(value));
    return Number.isFinite(minor) ? minor : 0;
}

function buttonLabel(type, minor) {
    const noun = typeOf(type).noun;
    return minor ? `Record ${fmt(minor)} ${noun}` : `Record ${noun}`;
}

function notices(type, minor, dateValue) {
    const lines = [];
    const threshold = approvalThresholdMinor();
    if (type === 'debit' && threshold && minor >= threshold) {
        lines.push(`Over ${fmt(threshold)}: a trustee approves it before it counts.`);
    }
    const latest = latestEntryMonth();
    const entryMonth = monthKey(Date.parse((dateValue || dayKey()) + 'T12:00:00'));
    if (latest && entryMonth > latest) lines.push(`Recording this seals ${monthLabel(latest)} first.`);
    return lines.map((l) => `<p class="text-[13px] text-amber-700 dark:text-amber-400">${escapeHtml(l)}</p>`).join('');
}

/** Repaint the button label and notices as the amount and date change. */
function refreshLive() {
    const minor = amountMinor();
    const submit = $('#rec-submit');
    if (submit) submit.textContent = buttonLabel(currentType, minor);
    const host = $('#rec-notices');
    if (host) host.innerHTML = notices(currentType, minor, $('#rec-date')?.value);
}

let wired = false;
/** Document-level listeners for the member search and live label. Wired once. */
export function wireRecordForm() {
    if (wired) return;
    wired = true;
    document.addEventListener('input', (e) => {
        const id = e.target?.id;
        if (id === 'rec-amount' || id === 'rec-date') refreshLive();
        if (id === 'rec-member-search') { $('#rec-member').value = ''; filterMembers(); }
    });
    document.addEventListener('change', (e) => { if (e.target?.id === 'rec-date') refreshLive(); });
    document.addEventListener('focusin', (e) => { if (e.target?.id === 'rec-member-search') filterMembers(); });
    document.addEventListener('mousedown', (e) => {
        const opt = e.target.closest?.('#rec-member-list [role="option"]');
        if (opt) { e.preventDefault(); pickMember(opt); return; }
        if (!e.target.closest?.('[data-combo]')) setListOpen(false);
    });
    document.addEventListener('keydown', (e) => {
        if (e.target?.id !== 'rec-member-search') return;
        if (e.key === 'ArrowDown') { e.preventDefault(); setListOpen(true); moveActive(1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); moveActive(-1); }
        else if (e.key === 'Enter') {
            const active = $('#rec-member-list [aria-selected="true"]');
            if (active) { e.preventDefault(); pickMember(active); }
        } else if (e.key === 'Escape') setListOpen(false);
    });
}

/* --------------------------------------------------------------- View */

function typeSwitch() {
    return `<div class="inline-flex p-0.5 rounded-[10px] bg-slate-500/10 mb-8 max-w-full overflow-x-auto" role="group" aria-label="Kind of entry">
        ${TYPES.map((t) => `<button type="button" data-action="record:type" data-type="${t.id}" aria-pressed="${String(currentType === t.id)}"
            class="min-h-[40px] px-4 rounded-[8px] text-[15px] font-medium whitespace-nowrap transition-colors ${currentType === t.id ? 'bg-[color:var(--action-fill)] text-white shadow-sm' : 'ink-3 hover:text-[color:var(--ink)]'}">${t.label}</button>`).join('')}
    </div>`;
}

function recentEntries() {
    const mine = state.transactions
        .filter((tx) => tx.createdBy === state.session?.email)
        .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0))
        .slice(0, 5);
    if (!mine.length) return '';
    const word = {
        [STATUS.PENDING]: ['Not in the balance yet', 'pending'],
        [STATUS.HELD]: ['Waiting for approval', 'held'],
        [STATUS.ACTIVE]: ['Counted', 'active'],
        [STATUS.VOID]: ['Void', 'void']
    };
    return `<section class="mt-14 max-w-[640px]">
        <h3 class="text-lg font-semibold tracking-[-0.01em] mb-2">Your last entries</h3>
        <ul class="hairline-b">${mine.map((tx) => {
            const [label, tone] = word[effectiveStatus(tx)] ?? word[STATUS.ACTIVE];
            const details = [tx.category, tx.userId && tx.userId !== 'org' ? tx.userId : '', fmtDate(effectiveMs(tx))].filter(Boolean).join(' · ');
            return `<li class="hairline-t">
                <button type="button" data-action="ledger:open" data-id="${escapeHtml(tx.id)}"
                    class="w-[calc(100%+1rem)] text-left py-3 px-2 -mx-2 rounded-[10px] flex items-center gap-4 hover:bg-[color:var(--hairline)] focus-visible:outline-offset-[-2px]">
                    <span class="min-w-0 flex-1">
                        <span class="block text-[15px] font-semibold truncate"><span class="tabular-nums">${escapeHtml(fmt(tx.amountMinor ?? 0, { showSign: true }))}</span>${tx.reason ? ` <span class="font-normal ink-2">${escapeHtml(tx.reason)}</span>` : ''}</span>
                        <span class="block text-[13px] ink-3 truncate">${escapeHtml(details)}</span>
                    </span>
                    ${statusDot(label, tone)}
                </button>
            </li>`;
        }).join('')}</ul>
    </section>`;
}

export function render() {
    if (!can('tx.create')) {
        return `${pageTitle('Record an entry')}
            <p class="text-[15px] ink-2">Your role can't record entries. A trustee or admin can.</p>`;
    }

    const type = currentType;
    const today = dayKey();
    const date = keptDate || today;
    const members = activeMembers();
    const category = lastCategory[type] || typeOf(type).category;

    const amountField = `<label class="block mb-6">
        <span class="block text-sm font-medium mb-1.5 ink-2">Amount</span>
        <span class="relative block">
            <span class="absolute left-4 top-1/2 -translate-y-1/2 text-2xl font-semibold ink-3 pointer-events-none" aria-hidden="true">${escapeHtml(currencySymbol())}</span>
            <input id="rec-amount" type="number" min="0" step="0.01" inputmode="decimal" placeholder="0.00" value="${escapeHtml(draftAmount)}"
                class="control !py-3 !pl-11 !text-2xl font-semibold tabular-nums" aria-label="Amount in ${escapeHtml(currencySymbol())}">
        </span>
    </label>`;

    const memberField = type !== 'credit' ? ''
        : members.length
            ? field('Member', memberPicker(members))
            : `<div class="mb-4">
                <span class="block text-sm font-medium mb-1.5 ink-2">Member</span>
                <p class="text-[15px] ink-2">No members yet. ${can('member.manage')
                    ? '<button type="button" data-action="record:add-member" class="min-h-[32px] font-medium text-[color:var(--action-ink)] hover:underline">Add a member</button>'
                    : 'Ask an admin to add one.'}</p>
            </div>`;

    const sourceField = type === 'income'
        ? field('Source', select({ id: 'rec-source', options: SOURCES, value: lastCategory.income || 'donation' }))
        : '';
    const categoryField = type === 'income'
        ? ''
        : field('Category', select({ id: 'rec-category', options: categoryOptions(), value: category }));

    const reasonLabel = { credit: 'Note', debit: 'Reason', income: 'Description' }[type];
    const reasonHint = { credit: 'e.g. March dues', debit: 'What was it for?', income: 'Who from, or what for' }[type];
    const reasonField = field(reasonLabel, input({ id: 'rec-reason', placeholder: reasonHint }));
    const referenceField = type === 'debit'
        ? field('Reference', input({ id: 'rec-reference', placeholder: 'Receipt or invoice number' }))
        : '';
    const dateField = field('Date', input({ id: 'rec-date', type: 'date', value: date, attrs: `max="${today}"` }));

    const blocked = type === 'credit' && !members.length;
    const extraFields = type === 'credit' ? '' : taxAndCurrencyFields(type);

    return `
        ${pageTitle('Record an entry')}
        ${typeSwitch()}
        <form class="max-w-[640px]" aria-label="${escapeHtml(typeOf(type).label)}">
            ${amountField}
            ${memberField}${sourceField}${categoryField}
            ${reasonField}
            ${referenceField}
            ${dateField}
            ${extraFields}
            <div class="mt-6">
                <button id="rec-submit" type="submit" data-action="tx:create" data-type="${type}" ${blocked ? 'disabled' : ''}
                    class="w-full sm:w-auto inline-flex items-center justify-center min-h-[44px] px-6 rounded-[10px] text-[15px] font-medium text-white bg-[color:var(--action-fill)] hover:brightness-90 disabled:opacity-50 transition-[filter]">${escapeHtml(buttonLabel(type, amountMinor() || (draftAmount ? Math.abs(toMinor(draftAmount)) || 0 : 0)))}</button>
                <p class="text-[13px] ink-3 mt-3">You'll have ${windowSeconds()} seconds to correct it.</p>
                <div id="rec-notices" class="mt-1 space-y-1" aria-live="polite">${notices(type, draftAmount ? Math.abs(toMinor(draftAmount)) || 0 : 0, date)}</div>
            </div>
        </form>
        ${recentEntries()}`;
}

/* -------------------------------------------- Optional tax and currency */

const CURRENCIES = ['NGN', 'USD', 'GBP', 'EUR'];

/** Closed by default: most entries need none of this. */
function taxAndCurrencyFields(type) {
    const out = type === 'debit';
    const vat = select({ id: 'rec-vat-treatment', value: 'none', options: [
        { value: 'none', label: 'No VAT on this' },
        { value: 'standard', label: 'Includes VAT' },
        { value: 'zero', label: 'Zero-rated' },
        { value: 'exempt', label: 'Exempt' }] });
    const wht = select({ id: 'rec-wht-type', value: '', options: [{ value: '', label: 'None' }, ...whtTypes(dayKey()).map((t) => ({ value: t.id, label: t.label }))] });
    const kind = select({ id: 'rec-cp-kind', value: '', options: [{ value: '', label: 'Not given' }, { value: 'company', label: 'A company' }, { value: 'individual', label: 'A person or business name' }] });
    const cur = select({ id: 'rec-currency', value: 'NGN', options: CURRENCIES.map((c) => ({ value: c, label: c })) });
    return `<details class="mt-2 mb-4 hairline-t pt-3">
        <summary class="cursor-pointer min-h-[40px] flex items-center text-[15px] font-medium ink-2">Tax and currency <span class="ml-2 text-[13px] ink-3 font-normal">optional</span></summary>
        <div class="pt-3">
            ${field('VAT', vat)}
            ${field('VAT in the amount (₦)', input({ id: 'rec-vat', type: 'number', placeholder: 'Worked out if left empty', attrs: 'min="0" step="0.01"' }))}
            ${field(out ? 'Tax we withheld' : 'Tax the payer withheld', wht)}
            ${field('Amount withheld (₦)', input({ id: 'rec-wht', type: 'number', placeholder: '0.00', attrs: 'min="0" step="0.01"' }))}
            ${field(out ? 'Paid to' : 'Received from', input({ id: 'rec-counterparty', placeholder: 'Name' }))}
            ${field('Their TIN', input({ id: 'rec-cp-tin' }))}
            ${field('They are', kind)}
            ${field('Currency', cur, 'Pick another currency if the money moved in dollars, pounds or euros. The amount above stays in naira.')}
            ${field('Amount in that currency', input({ id: 'rec-foreign', type: 'number', attrs: 'min="0" step="0.01"' }))}
            ${field('Rate used (naira per unit)', input({ id: 'rec-fx-rate', type: 'number', attrs: 'min="0" step="0.0001"' }))}
            ${field('Where the rate came from', input({ id: 'rec-fx-source', placeholder: 'Your bank, for example' }))}
        </div>
    </details>`;
}

function readExtras(type, amount) {
    const value = (id) => $('#' + id)?.value?.trim() ?? '';
    if (!$('#rec-vat-treatment')) return {};
    const extras = {};
    const treatment = value('rec-vat-treatment');
    const whtType = value('rec-wht-type');
    const counterparty = value('rec-counterparty');
    if (treatment !== 'none' || whtType || value('rec-wht') || counterparty) {
        let vatMinor = Math.abs(toMinor(value('rec-vat')) || 0);
        if (!vatMinor && treatment === 'standard') vatMinor = vatOn(Math.abs(toMinor(amount) || 0), { dateKey: value('rec-date') || dayKey(), inclusive: true }).vatMinor;
        extras.tax = {
            vatTreatment: treatment, vatMinor,
            whtType, whtMinor: Math.abs(toMinor(value('rec-wht')) || 0),
            counterparty, counterpartyTin: value('rec-cp-tin'), counterpartyKind: value('rec-cp-kind')
        };
    }
    const currency = value('rec-currency');
    if (currency && currency !== 'NGN') {
        Object.assign(extras, { currency, foreignAmount: value('rec-foreign'), fxRate: value('rec-fx-rate'), fxRateSource: value('rec-fx-source') });
    }
    return extras;
}

/** Read the form into the shape `createTransaction` expects. */
export function readForm(type = currentType) {
    const value = (id) => $('#' + id)?.value?.trim() ?? '';
    const effectiveDate = value('rec-date') || dayKey();
    if (type === 'credit') {
        return {
            type, userId: value('rec-member'), amount: value('rec-amount'),
            category: value('rec-category'), reason: value('rec-reason'), effectiveDate
        };
    }
    if (type === 'debit') {
        return {
            type, amount: value('rec-amount'), category: value('rec-category'),
            reason: value('rec-reason'), reference: value('rec-reference'), effectiveDate,
            ...readExtras(type, value('rec-amount'))
        };
    }
    const source = value('rec-source');
    return {
        type: 'income', amount: value('rec-amount'), source,
        category: source === 'interest' ? 'Interest' : 'Donation',
        reason: value('rec-reason') || source, effectiveDate,
        ...readExtras(type, value('rec-amount'))
    };
}

/**
 * After a successful entry: remember the category and date, clear the rest.
 * The caller re-renders, which keeps the type.
 */
export function clearForm(type = currentType) {
    lastCategory[type] = type === 'income' ? ($('#rec-source')?.value || '') : ($('#rec-category')?.value || '');
    store.set(CATEGORY_KEY, JSON.stringify(lastCategory));
    keptDate = $('#rec-date')?.value || keptDate;
    draftAmount = '';
    for (const id of ['rec-amount', 'rec-reason', 'rec-reference', 'rec-member', 'rec-member-search', 'rec-vat', 'rec-wht', 'rec-counterparty', 'rec-cp-tin', 'rec-foreign', 'rec-fx-rate']) {
        const node = $('#' + id);
        if (node) node.value = '';
    }
}

/** Type label for the confirmation toast. */
export function typeLabel(type) { return typeOf(type).label; }

export const view = { id: 'record', label: 'Record', perm: 'tx.create', render };
