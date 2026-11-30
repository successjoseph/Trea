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

/** Nothing to list yet: one row, left-aligned, with the first step beside it. */
export function emptyState(message, action = '') {
    return `<div class="hairline-t hairline-b py-4 flex flex-wrap items-center justify-between gap-3">
        <p class="text-[15px] ink-2 max-w-[70ch]">${escapeHtml(message)}</p>
        ${action ? `<div class="shrink-0">${action}</div>` : ''}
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
