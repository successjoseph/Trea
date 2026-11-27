/**
 * Connections: attach the payment tools that hold the business's money.
 *
 * Flow per provider: create a private link, follow the provider's steps to
 * paste it in, then save the keys. Trea only reads events; it never moves money.
 */
import { state } from '../../core/state.js';
import { escapeHtml } from '../../core/dom.js';
import { can } from '../../core/rbac.js';
import { PROVIDERS, STATUS_LABEL, providerById } from '../../../shared/providers.js';
import { card, sectionHeader, pageTitle, button, badge, emptyState, relativeTime } from '../components.js';

const CONNECTION_STATUS = {
    needs_keys: ['Add keys', 'pending'],
    waiting: ['Waiting for first event', 'info'],
    working: ['Working', 'active']
};

/** The webhook link as a chip. Clicking it copies it. */
function linkChip(url) {
    return `<button type="button" data-action="conn:copy" data-url="${escapeHtml(url)}" title="Click to copy"
        class="inline-block max-w-full break-all text-left font-mono text-xs px-2 py-1 rounded-md bg-blue-50 text-blue-800 border border-blue-200 hover:bg-blue-100 dark:bg-blue-900/30 dark:text-blue-200 dark:border-blue-800 dark:hover:bg-blue-900/50">${escapeHtml(url)}</button>`;
}

/** Steps with {link} replaced by the real link, or by plain words before one exists. */
function steps(provider, url = null) {
    const item = (s) => s.split('{link}')
        .map((part) => escapeHtml(part))
        .join(url ? linkChip(url) : 'this link');
    return `<ol class="list-decimal pl-5 space-y-1.5 text-sm">
        ${provider.steps.map((s) => `<li>${item(s)}</li>`).join('')}
    </ol>`;
}

function connectionCard(c) {
    const provider = providerById(c.provider);
    if (!provider) return '';
    const [label, tone] = CONNECTION_STATUS[c.status] ?? ['Unknown', 'neutral'];
    const open = state.ui.connectionOpen === c.id;
    const error = c.lastError && (!c.lastEventAtMs || c.lastErrorAtMs > c.lastEventAtMs)
        ? `<p class="mt-3 text-sm text-rose-700 dark:text-rose-300">${escapeHtml(c.lastError)} ${relativeTime(c.lastErrorAtMs)}</p>`
        : '';

    return card(`
        <div class="flex flex-wrap items-start justify-between gap-3">
            <div>
                <h4 class="font-bold">${escapeHtml(c.label || provider.name)}</h4>
                <p class="text-xs text-slate-500 dark:text-slate-400">${escapeHtml(provider.name)} · ${escapeHtml(provider.kind)}</p>
            </div>
            <div class="flex gap-2 items-center">${badge(label, tone)}${provider.status === 'beta' ? badge('Check first payments', 'neutral') : ''}</div>
        </div>

        <div class="mt-4">
            <span class="block text-xs font-semibold mb-1 text-slate-600 dark:text-slate-300">Link (click to copy)</span>
            ${linkChip(c.hookUrl ?? '')}
            <p class="text-xs text-slate-500 dark:text-slate-400 mt-1">Paste it into ${escapeHtml(provider.name)} only. Keep it private.</p>
        </div>

        <div class="mt-4 grid grid-cols-3 gap-3 text-sm">
            <div><p class="text-xs text-slate-500 dark:text-slate-400">Events</p><p class="font-semibold tabular-nums">${Number(c.eventCount ?? 0)}</p></div>
            <div><p class="text-xs text-slate-500 dark:text-slate-400">Recorded</p><p class="font-semibold tabular-nums">${Number(c.recordedCount ?? 0)}</p></div>
            <div><p class="text-xs text-slate-500 dark:text-slate-400">Last event</p><p class="font-semibold">${c.lastEventAtMs ? relativeTime(c.lastEventAtMs) : 'None yet'}</p></div>
        </div>
        ${error}

        ${open ? `<div class="mt-4 border-t border-slate-200 dark:border-slate-700 pt-4">
            <p class="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-2">How to attach</p>
            ${steps(provider, c.hookUrl)}
            ${provider.notes ? `<p class="text-xs text-slate-500 dark:text-slate-400 mt-3">${escapeHtml(provider.notes)}</p>` : ''}
            <a href="${escapeHtml(provider.docs)}" target="_blank" rel="noopener noreferrer" class="inline-block mt-3 text-xs text-blue-600 dark:text-blue-400 hover:underline">${escapeHtml(provider.name)} docs</a>
        </div>` : ''}

        <div class="mt-4 flex flex-wrap gap-2">
            ${button(c.status === 'needs_keys' ? 'Add keys' : 'Replace keys', { action: 'conn:keys', data: { id: c.id }, tone: c.status === 'needs_keys' ? 'primary' : 'ghost' })}
            ${button(open ? 'Hide steps' : 'Show steps', { action: 'conn:toggle', data: { id: c.id }, tone: 'ghost' })}
            ${button('Remove', { action: 'conn:remove', data: { id: c.id }, tone: 'ghost' })}
        </div>`);
}

function providerTile(p) {
    const isImport = p.status === 'import';
    return `<div class="rounded-xl border border-slate-200 dark:border-slate-700 p-4 flex flex-col">
        <div class="flex items-start justify-between gap-2">
            <div>
                <h4 class="font-semibold text-sm">${escapeHtml(p.name)}</h4>
                <p class="text-xs text-slate-500 dark:text-slate-400">${escapeHtml(p.kind)}</p>
            </div>
            ${badge(STATUS_LABEL[p.status], p.status === 'live' ? 'active' : isImport ? 'neutral' : 'info')}
        </div>
        <p class="text-xs text-slate-600 dark:text-slate-300 mt-2 flex-1">${escapeHtml(p.records)}</p>
        ${isImport && p.notes ? `<p class="text-xs text-slate-500 dark:text-slate-400 mt-2">${escapeHtml(p.notes)}</p>` : ''}
        ${isImport ? '' : `<details class="mt-3 text-xs">
            <summary class="cursor-pointer font-semibold text-blue-600 dark:text-blue-400">How to attach</summary>
            <div class="mt-2">${steps(p)}
                ${p.notes ? `<p class="text-slate-500 dark:text-slate-400 mt-2">${escapeHtml(p.notes)}</p>` : ''}
            </div>
        </details>`}
        <div class="mt-3">
            ${isImport
                ? button('Import a statement', { action: 'nav', data: { target: 'reports' }, tone: 'ghost', size: 'sm' })
                : button('Connect', { action: 'conn:create', data: { provider: p.id }, size: 'sm' })}
        </div>
    </div>`;
}

export function render() {
    if (!can('settings.manage')) {
        return `${pageTitle('Connections')}
            ${card(emptyState('Only someone who can change org settings can manage connections.'))}`;
    }

    const active = (state.connections ?? [])
        .filter((c) => c.status !== 'removed')
        .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));

    const groups = [
        ['Ready', PROVIDERS.filter((p) => p.status === 'live')],
        ['Ready, check first payments', PROVIDERS.filter((p) => p.status === 'beta')],
        ['Statement import', PROVIDERS.filter((p) => p.status === 'import')]
    ];

    return `
        ${pageTitle('Connections', 'Record payments from the tools that hold your money. Trea reads events only. It never moves money.')}
        ${state.session?.demo ? card(emptyState('Connections need a real organisation. In the demo you can read the setup steps.'), { className: 'mb-6' }) : ''}

        ${active.length ? `<div class="grid grid-cols-1 xl:grid-cols-2 gap-6 mb-8">${active.map(connectionCard).join('')}</div>` : ''}

        ${card(`
            ${sectionHeader('Add a connection', 'Create a link, paste it into the provider, then add your keys.')}
            ${groups.map(([title, list]) => `
                <h4 class="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mt-5 mb-3 first:mt-0">${escapeHtml(title)}</h4>
                <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">${list.map(providerTile).join('')}</div>`).join('')}
        `)}`;
}

export const view = { id: 'connections', label: 'Connections', render };
