/**
 * Shared presentational pieces.
 *
 * Every view builds from these so spacing, borders and dark-mode colours are
 * defined once. All of them return escaped HTML strings.
 */
import { escapeHtml } from '../core/dom.js';
import { fmt } from '../core/money.js';
import { relative } from '../core/time.js';
import { sparkline } from './charts.js';
import { STATUS } from '../data/ledger.js';

/** Raised surfaces are for overlays only. Page content sits on the background. */
export const SURFACE = 'surface-overlay';

/**
 * A section of a page: no box, just a hairline above and space around it.
 * The name is kept so every view keeps working unchanged.
 */
export function card(inner, { className = '' } = {}) {
    return `<section class="hairline-t pt-6 pb-2 min-w-0 ${className}">${inner}</section>`;
}

export function sectionHeader(title, subtitle = '', actions = '') {
    return `<div class="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div class="min-w-0">
            <h3 class="text-lg font-semibold tracking-[-0.01em]">${escapeHtml(title)}</h3>
            ${subtitle ? `<p class="text-sm ink-3 mt-1 max-w-[70ch]">${escapeHtml(subtitle)}</p>` : ''}
        </div>
        ${actions ? `<div class="flex gap-2 flex-wrap">${actions}</div>` : ''}
    </div>`;
}

export function pageTitle(title, subtitle = '', actions = '') {
    return `<div class="flex flex-wrap items-end justify-between gap-4 mb-8">
        <div class="min-w-0">
            <h2 class="text-2xl font-semibold tracking-[-0.01em]">${escapeHtml(title)}</h2>
            ${subtitle ? `<p class="ink-2 mt-1 max-w-[70ch]">${escapeHtml(subtitle)}</p>` : ''}
        </div>
        ${actions ? `<div class="flex gap-2 flex-wrap">${actions}</div>` : ''}
    </div>`;
}

/**
 * A figure on the page. Colour only when it carries meaning: red for a
 * figure that is bad news. `headline` makes it the one large figure on a screen.
 */
export function statTile({ label, value, hint = '', accent = null, trend = null, id = null, headline = false }) {
    const tone = accent === 'red' ? ' text-rose-600 dark:text-rose-400' : '';
    const size = headline ? 'text-[clamp(28px,4vw,36px)] leading-[1.15]' : 'text-2xl';
    return `<div class="hairline-t pt-4 min-w-0">
        <p class="text-sm ink-3">${escapeHtml(label)}</p>
        <p class="${size} font-semibold tracking-[-0.01em] mt-1 tabular-nums${tone}"${id ? ` id="${escapeHtml(id)}"` : ''}>${escapeHtml(value)}</p>
        ${hint ? `<p class="text-xs ink-3 mt-1">${escapeHtml(hint)}</p>` : ''}
        ${trend?.length ? `<div class="mt-2 text-[color:var(--action)]">${sparkline(trend, { color: 'currentColor' })}</div>` : ''}
    </div>`;
}

export function button(label, { action = '', data = {}, tone = 'primary', perm = null, size = 'md', title = '' } = {}) {
    const primary = 'bg-[color:var(--action-fill)] hover:brightness-90 text-white';
    const quiet = 'border border-[color:var(--edge)] hover:bg-[color:var(--hairline)]';
    const tones = {
        primary,
        // Approving and publishing are actions, so they use the action colour.
        success: primary,
        danger: 'bg-rose-600 hover:bg-rose-700 text-white',
        neutral: quiet,
        ghost: quiet
    };
    const sizes = {
        sm: 'min-h-[32px] px-3 text-sm',
        md: 'min-h-[40px] px-4 text-[15px]',
        lg: 'min-h-[44px] px-5 text-[15px]'
    };
    const attrs = Object.entries(data)
        .map(([k, v]) => ` data-${escapeHtml(k)}="${escapeHtml(v)}"`).join('');
    return `<button data-action="${escapeHtml(action)}"${attrs}${perm ? ` data-perm="${escapeHtml(perm)}"` : ''}
        ${title ? ` title="${escapeHtml(title)}"` : ''}
        class="inline-flex items-center justify-center gap-2 rounded-[10px] font-medium transition-[filter,background-color] duration-100 ${tones[tone] ?? tones.primary} ${sizes[size] ?? sizes.md}">${escapeHtml(label)}</button>`;
}

const BADGE_TONES = {
    pending: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
    held: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
    active: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
    danger: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
    void: 'bg-slate-500/10 ink-3',
    neutral: 'bg-slate-500/15 ink-2',
    info: 'bg-slate-500/15 ink-2'
};

/** Dot colours for states. A state is always a dot plus a word, never colour alone. */
const DOT_TONES = {
    active: 'bg-[color:var(--status)]',
    pending: 'bg-amber-500',
    held: 'bg-amber-500',
    danger: 'bg-rose-500',
    void: 'bg-slate-400',
    info: 'bg-[color:var(--action)]'
};

export function statusDot(text, tone = 'info') {
    return `<span class="inline-flex items-center gap-2 text-sm ink-2 whitespace-nowrap">
        <span class="w-2 h-2 rounded-full shrink-0 ${DOT_TONES[tone] ?? DOT_TONES.info}" aria-hidden="true"></span>${escapeHtml(text)}</span>`;
}

/** States show as a dot and a word. Labels that are not states (roles, categories) stay as quiet pills. */
export function badge(text, tone = 'neutral') {
    if (tone in DOT_TONES && tone !== 'info') return statusDot(text, tone);
    return `<span class="inline-block px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap ${BADGE_TONES[tone] ?? BADGE_TONES.neutral}">${escapeHtml(text)}</span>`;
}

export function statusBadge(status) {
    const labels = {
        [STATUS.PENDING]: 'Correctable',
        [STATUS.ACTIVE]: 'Published',
        [STATUS.HELD]: 'Awaiting approval',
        [STATUS.VOID]: 'Void'
    };
    return badge(labels[status] ?? status, status);
}

/**
 * Nothing to list yet: one centred message. Pass an action only when the page
 * header does not already offer the same step (for example "Clear filters").
 */
export function emptyState(message, action = '') {
    return `<div class="min-h-[40vh] flex flex-col items-center justify-center gap-4 py-12 text-center">
        <p class="text-[15px] ink-2 max-w-[48ch]">${escapeHtml(message)}</p>
        ${action ? `<div>${action}</div>` : ''}
    </div>`;
}

export function amountCell(minor, { muted = false } = {}) {
    const tone = muted
        ? 'ink-3'
        : minor < 0 ? 'text-rose-700 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400';
    return `<span class="font-semibold tabular-nums ${tone}">${escapeHtml(fmt(minor, { showSign: true }))}</span>`;
}

export function table({ headers, rows, empty = 'Nothing here yet.' }) {
    if (!rows.length) return emptyState(empty);
    return `<div class="overflow-x-auto">
        <table class="w-full text-left text-[15px] border-collapse">
            <thead><tr class="hairline-b text-xs uppercase tracking-[0.04em] ink-3">
                ${headers.map((h) => `<th class="py-2.5 px-2 first:pl-0 font-medium whitespace-nowrap">${escapeHtml(h)}</th>`).join('')}
            </tr></thead>
            <tbody>${rows.join('')}</tbody>
        </table>
    </div>`;
}

export function row(cells, { className = '' } = {}) {
    return `<tr class="hairline-b ${className}">
        ${cells.map((c) => `<td class="py-3 px-2 first:pl-0 align-top">${c}</td>`).join('')}
    </tr>`;
}

export function relativeTime(ms) {
    return `<span title="${escapeHtml(ms ? new Date(ms).toLocaleString() : '')}">${escapeHtml(relative(ms))}</span>`;
}

export function field(label, control, hint = '') {
    return `<label class="block mb-4">
        <span class="block text-sm font-medium mb-1.5 ink-2">${escapeHtml(label)}</span>
        ${control}
        ${hint ? `<span class="block text-xs ink-3 mt-1.5">${escapeHtml(hint)}</span>` : ''}
    </label>`;
}

export const INPUT_CLASS = 'control';

export function input({ id, type = 'text', placeholder = '', value = '', attrs = '' }) {
    return `<input id="${escapeHtml(id)}" type="${escapeHtml(type)}" placeholder="${escapeHtml(placeholder)}"
        value="${escapeHtml(value)}" class="${INPUT_CLASS}" ${attrs}>`;
}

export function select({ id, options, value = '', attrs = '' }) {
    return `<select id="${escapeHtml(id)}" class="${INPUT_CLASS}" ${attrs}>
        ${options.map((o) => `<option value="${escapeHtml(o.value)}"${String(o.value) === String(value) ? ' selected' : ''}>${escapeHtml(o.label)}</option>`).join('')}
    </select>`;
}

export { fmt, escapeHtml };

/* ------------------------------------------------- Shared list pieces */

/**
 * Tabs that live in the address (#view/tab), so a tab can be shared and the
 * back button steps between them.
 */
export function tabs(view, items, current) {
    return `<div class="flex flex-wrap gap-0 sm:gap-1 mb-8 hairline-b" role="tablist" aria-label="Sections">
        ${items.map((t) => {
            const on = t.id === current;
            return `<button type="button" role="tab" aria-selected="${String(on)}" data-action="nav" data-target="${escapeHtml(view + '/' + t.id)}"
                class="relative min-h-[44px] px-2 sm:px-3 text-sm sm:text-[15px] font-medium whitespace-nowrap rounded-t-[6px] focus-visible:outline-offset-[-2px] ${on ? '' : 'ink-3 hover:text-[color:var(--ink)]'}">
                ${escapeHtml(t.label)}${t.count ? ` <span class="tabular-nums ink-3">${escapeHtml(String(t.count))}</span>` : ''}
                ${on ? '<span class="absolute left-2 right-2 bottom-0 h-0.5 rounded-full bg-[color:var(--action)]" aria-hidden="true"></span>' : ''}
            </button>`;
        }).join('')}
    </div>`;
}

/**
 * Page title with the current section as a switcher: "Planning / Budgets ▾".
 * The section opens a menu on desktop and a sheet from the bottom on phones.
 * Items go to `view/id` in the address, or run `action` with `data` when given
 * (Record switches the kind of entry without changing the address).
 * `[` and `]` step through the sections (wired in app.js).
 */
export function switchTitle(title, items, current, { view = '', subtitle = '', actions = '' } = {}) {
    const index = Math.max(0, items.findIndex((i) => i.id === current));
    const on = items[index] ?? items[0];
    const attrs = (i) => {
        if (i.action) {
            const data = Object.entries(i.data ?? {}).map(([k, v]) => ` data-${escapeHtml(k)}="${escapeHtml(String(v))}"`).join('');
            return `data-action="${escapeHtml(i.action)}"${data}`;
        }
        return `data-action="nav" data-target="${escapeHtml(view + '/' + i.id)}"`;
    };
    const chevron = '<svg viewBox="0 0 24 24" class="switch-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
    return `<div class="flex flex-wrap items-end justify-between gap-4 mb-8">
        <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                <h2 class="switch-title">${escapeHtml(title)}<span class="sr-only">: ${escapeHtml(on?.label ?? '')}</span></h2>
                <span class="switch-sep" aria-hidden="true">/</span>
                <details class="switcher" data-menu data-switcher>
                    <summary class="switch-btn" aria-label="${escapeHtml(`${on?.label ?? ''}, section ${index + 1} of ${items.length}. Change section`)}">
                        <span>${escapeHtml(on?.label ?? '')}</span>${chevron}
                    </summary>
                    <div class="menu-pop surface-overlay switch-menu" role="menu" aria-label="${escapeHtml(title)} sections">
                        <p class="switch-head">${escapeHtml(title)}</p>
                        ${items.map((i) => `<button type="button" role="menuitem" class="switch-item" ${attrs(i)}${i.id === on?.id ? ' aria-current="true"' : ''}>
                            <span>${escapeHtml(i.label)}</span>${i.count ? `<span class="switch-count">${escapeHtml(String(i.count))}</span>` : ''}
                        </button>`).join('')}
                        <p class="switch-hint"><kbd>[</kbd> and <kbd>]</kbd> to switch</p>
                    </div>
                </details>
                <span class="switch-of" aria-hidden="true">${index + 1} of ${items.length}</span>
            </div>
            ${subtitle ? `<p class="ink-2 mt-1 max-w-[70ch]">${escapeHtml(subtitle)}</p>` : ''}
        </div>
        ${actions ? `<div class="flex gap-2 flex-wrap">${actions}</div>` : ''}
    </div>`;
}

/** One Export button with a small menu. `first` adds items above the standard three. */
export function exportMenu({ first = [], label = 'Export' } = {}) {
    const items = [
        ...first,
        { action: 'export:workbook', label: 'Excel workbook' },
        { action: 'export:csv', label: 'CSV ledger' },
        { action: 'export:json', label: 'JSON backup' }
    ];
    return `<details class="relative inline-block" data-menu data-perm="data.export">
        <summary class="inline-flex items-center gap-2 min-h-[32px] px-3 rounded-[10px] border border-[color:var(--edge)] text-sm font-medium cursor-pointer hover:bg-[color:var(--hairline)]">
            ${escapeHtml(label)}<svg viewBox="0 0 24 24" class="w-4 h-4 ink-3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        </summary>
        <div class="menu-pop surface-overlay" role="menu">
            ${items.map((i) => `<button type="button" role="menuitem" data-action="${escapeHtml(i.action)}"
                class="w-full text-left min-h-[40px] px-4 text-[15px] hover:bg-[color:var(--hairline)]">${escapeHtml(i.label)}</button>`).join('')}
        </div>
    </details>`;
}

/**
 * A list row: title, faint details, and whatever sits on the right. With an
 * action, the whole row is the button.
 */
export function listRow({ title, details = '', right = '', action = '', data = {}, className = '', titleHtml = '' }) {
    const attrs = Object.entries(data).map(([k, v]) => ` data-${escapeHtml(k)}="${escapeHtml(v)}"`).join('');
    const inner = `<span class="min-w-0 flex-1">
            <span class="block text-[15px] font-semibold truncate">${titleHtml || escapeHtml(title)}</span>
            ${details ? `<span class="block text-[13px] ink-3 truncate">${details}</span>` : ''}
        </span>
        ${right ? `<span class="shrink-0 flex items-center gap-3">${right}</span>` : ''}`;
    return action
        ? `<li class="hairline-t ${className}"><button type="button" data-action="${escapeHtml(action)}"${attrs}
            class="w-[calc(100%+1rem)] -mx-2 px-2 py-3 min-h-[56px] text-left rounded-[10px] flex items-center gap-4 hover:bg-[color:var(--hairline)] focus-visible:outline-offset-[-2px]">${inner}</button></li>`
        : `<li class="hairline-t py-3 min-h-[56px] flex items-center gap-4 ${className}">${inner}</li>`;
}

/** "Show N archived" and the like: a quiet toggle under a list. */
export function showToggle(label, action, data = {}) {
    const attrs = Object.entries(data).map(([k, v]) => ` data-${escapeHtml(k)}="${escapeHtml(v)}"`).join('');
    return `<button type="button" data-action="${escapeHtml(action)}"${attrs}
        class="mt-4 min-h-[32px] text-[13px] font-medium text-[color:var(--action-ink)] hover:underline">${escapeHtml(label)}</button>`;
}

/** A faint one-liner under a page title or above a list. */
/** A dialog shown with openPanel: title, optional kicker, body, and footer buttons. */
export function panel({ title, kicker = '', body = '', footer = '', wide = false }) {
    return `<div class="surface-overlay rounded-[14px] w-full ${wide ? 'max-w-3xl' : 'max-w-lg'} p-6 my-auto" role="dialog" aria-modal="true" aria-labelledby="panel-title">
        <div class="flex items-start justify-between gap-4 mb-4">
            <div class="min-w-0">
                ${kicker ? `<p class="text-[13px] ink-3">${escapeHtml(kicker)}</p>` : ''}
                <h3 id="panel-title" class="text-lg font-semibold mt-0.5 break-words">${escapeHtml(title)}</h3>
            </div>
            <button type="button" data-action="panel:close" class="icon-btn shrink-0" aria-label="Close">
                <svg viewBox="0 0 24 24" class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button>
        </div>
        ${body}
        ${footer ? `<div class="flex flex-wrap justify-end gap-2 mt-6">${footer}</div>` : ''}
    </div>`;
}

/** A label and a value on one hairline row, for dialogs and summaries. */
export function factRow(label, value, { strong = false } = {}) {
    return `<div class="hairline-t py-2.5 flex items-baseline justify-between gap-4">
        <span class="text-[13px] ink-3">${escapeHtml(label)}</span>
        <span class="text-[15px] tabular-nums text-right ${strong ? 'font-semibold' : ''}">${escapeHtml(value)}</span></div>`;
}

/** A money statement: sections of rows with a total under each. */
export function statementBlock(title, rows, total, { totalLabel = 'Total' } = {}) {
    return `<h3 class="text-[15px] font-semibold mt-8 mb-1">${escapeHtml(title)}</h3>
        <ul>${rows.map((r) => `<li class="hairline-t py-2 flex items-baseline justify-between gap-4">
            <span class="text-[15px] min-w-0 truncate">${escapeHtml(r.label)}</span>
            <span class="text-[15px] tabular-nums">${escapeHtml(fmt(r.amountMinor))}</span></li>`).join('')
            || '<li class="hairline-t py-2 text-[13px] ink-3">None</li>'}
        <li class="hairline-t py-2 flex items-baseline justify-between gap-4 font-semibold">
            <span>${escapeHtml(totalLabel)}</span><span class="tabular-nums">${escapeHtml(fmt(total))}</span></li></ul>`;
}

/** Shown wherever a figure comes from tax rules that have not been checked against the law. */
export function unverifiedNote(text = 'Tax rates here are from published summaries and have not been checked against the official text. Check them before you file. These are calculations, not tax advice.') {
    return `<p class="text-[13px] mb-6 max-w-[70ch] flex gap-2 items-start">
        <span class="w-2 h-2 rounded-full shrink-0 bg-amber-500 mt-1.5" aria-hidden="true"></span>
        <span class="ink-2">${escapeHtml(text)}</span></p>`;
}

export function faint(text) {
    return `<p class="text-[13px] ink-3 mb-6 max-w-[70ch]">${escapeHtml(text)}</p>`;
}
