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
import { card, sectionHeader, pageTitle, button, badge, statusDot, emptyState, relativeTime } from '../components.js';
import { API_SCOPES } from '../../../shared/apiScopes.js';
import { publicOrigin } from '../../features/apiKeys.js';

const CONNECTION_STATUS = {
    needs_keys: ['Add keys', 'pending'],
    waiting: ['Waiting for first event', 'info'],
    working: ['Working', 'active']
};

/** The webhook link as a chip. Clicking it copies it. */
function linkChip(url) {
    return `<button type="button" data-action="conn:copy" data-url="${escapeHtml(url)}" title="Click to copy"
        class="inline-block max-w-full break-all text-left font-mono text-xs px-2 py-1 rounded-[6px] bg-slate-500/10 text-[color:var(--action-ink)] hover:bg-slate-500/20">${escapeHtml(url)}</button>`;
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

    const details = [
        provider.name,
        `${Number(c.eventCount ?? 0)} events`,
        `${Number(c.recordedCount ?? 0)} recorded`,
        c.lastEventAtMs ? 'last ' + relativeTime(c.lastEventAtMs) : 'no events yet'
    ].join(' · ');
    return `<div class="hairline-t ${open ? 'bg-slate-500/[0.06] rounded-[10px]' : ''}">
        <button type="button" data-action="conn:toggle" data-id="${escapeHtml(c.id)}" aria-expanded="${String(open)}"
            class="w-full min-h-[64px] py-3 px-2 flex items-center gap-4 text-left rounded-[10px] hover:bg-slate-500/[0.06] focus-visible:outline-offset-[-2px]">
            <span class="min-w-0 flex-1">
                <span class="block text-[15px] font-semibold truncate">${escapeHtml(c.label || provider.name)}</span>
                <span class="block text-[13px] ink-3 truncate tabular-nums">${escapeHtml(details)}</span>
            </span>
            ${statusDot(label, tone)}
            <span class="hidden sm:inline text-[13px] ink-3 w-12 text-right">${open ? 'Close' : 'Open'}</span>
        </button>
        ${open ? `<div class="px-2 pb-5">${connectionBody(c, provider, error)}</div>` : (error ? `<div class="px-2 pb-3 -mt-1">${error}</div>` : '')}
    </div>`;
}

function connectionBody(c, provider, error) {
    return `
        ${provider.status === 'beta' ? `<p class="text-[13px] ink-3 mb-3">Check the first few payments against ${escapeHtml(provider.name)}.</p>` : ''}
        <div>
            <span class="block text-xs font-semibold mb-1 text-slate-600 dark:text-slate-300">Link (click to copy)</span>
            ${linkChip(c.hookUrl ?? '')}
            <p class="text-xs text-slate-500 dark:text-slate-400 mt-1">Paste it into ${escapeHtml(provider.name)} only. Keep it private.</p>
        </div>

        ${error}

        <div class="mt-4">
            <p class="text-xs font-medium uppercase tracking-[0.04em] ink-3 mb-2">How to attach</p>
            ${steps(provider, c.hookUrl)}
            ${provider.notes ? `<p class="text-xs text-slate-500 dark:text-slate-400 mt-3">${escapeHtml(provider.notes)}</p>` : ''}
            <a href="${escapeHtml(provider.docs)}" target="_blank" rel="noopener noreferrer" class="inline-block mt-3 text-xs text-[color:var(--action-ink)] hover:underline">${escapeHtml(provider.name)} docs</a>
        </div>

        <div class="mt-4 flex flex-wrap gap-2">
            ${button(c.status === 'needs_keys' ? 'Add keys' : 'Replace keys', { action: 'conn:keys', data: { id: c.id }, tone: c.status === 'needs_keys' ? 'primary' : 'ghost', size: 'sm' })}
            ${button('Remove', { action: 'conn:remove', data: { id: c.id }, tone: 'ghost', size: 'sm' })}
        </div>`;
}

function providerTile(p) {
    const isImport = p.status === 'import';
    const action = isImport
        ? button('Import', { action: 'nav', data: { target: 'reports' }, tone: 'ghost', size: 'sm' })
        : button('Connect', { action: 'conn:create', data: { provider: p.id }, size: 'sm' });
    return `<li class="hairline-t py-3">
        <div class="flex items-center gap-4 min-h-[48px]">
            <div class="min-w-0 flex-1">
                <p class="text-[15px] font-semibold truncate">${escapeHtml(p.name)}</p>
                <p class="text-[13px] ink-3 truncate" title="${escapeHtml(p.records)}">${escapeHtml(p.kind)} · ${escapeHtml(p.records)}</p>
            </div>
            ${action}
        </div>
        ${isImport
            ? (p.notes ? `<p class="text-[13px] ink-3 mt-1">${escapeHtml(p.notes)}</p>` : '')
            : `<details class="mt-1 text-sm">
                <summary class="inline-flex items-center min-h-[32px] cursor-pointer text-[13px] font-medium text-[color:var(--action-ink)]">How to attach</summary>
                <div class="mt-2 mb-1 max-w-[70ch]">${steps(p)}
                    ${p.notes ? `<p class="text-[13px] ink-3 mt-2">${escapeHtml(p.notes)}</p>` : ''}
                </div>
            </details>`}
    </li>`;
}

/* ------------------------------------------------- apps that read Trea */

const scopeLabel = (id) => API_SCOPES.find((s) => s.id === id)?.label ?? id;

function codeBlock(text) {
    return `<pre class="mt-1 text-xs font-mono whitespace-pre-wrap break-all p-2 rounded-[6px] bg-slate-500/10">${escapeHtml(text)}</pre>`;
}

function keyRow(k) {
    return `<li class="hairline-t py-3 min-h-[64px] flex flex-wrap items-center justify-between gap-3">
        <div class="min-w-0">
            <p class="font-semibold text-sm">${escapeHtml(k.name)} <span class="font-mono text-xs text-slate-500 dark:text-slate-400">${escapeHtml(k.hint ?? '')}</span></p>
            <p class="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                ${(k.scopes ?? []).map((s) => escapeHtml(scopeLabel(s))).join(', ')} ·
                created ${relativeTime(k.createdAtMs)} by ${escapeHtml(k.createdBy ?? '')} ·
                ${k.lastUsedAtMs ? 'last used ' + relativeTime(k.lastUsedAtMs) : 'not used yet'}
            </p>
        </div>
        ${button('Revoke', { action: 'apikey:revoke', data: { id: k.id }, tone: 'ghost', size: 'sm' })}
    </li>`;
}

function appsCard() {
    const origin = publicOrigin();
    const mcpUrl = origin + '/api/mcp';
    const keys = (state.apiKeys ?? [])
        .filter((k) => k.status === 'active')
        .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));

    return card(`
        ${sectionHeader('Apps that read Trea', 'Give an app or AI assistant a read-only key. It sees your figures. It cannot record, change or move anything.', button('Create key', { action: 'apikey:create' }))}

        ${keys.length
            ? `<ul class="hairline-b">${keys.map(keyRow).join('')}</ul>`
            : emptyState('No keys yet. An app can read nothing until you create one.')}

        <details class="mt-4 text-sm">
            <summary class="inline-flex items-center min-h-[32px] cursor-pointer font-medium text-[color:var(--action-ink)]">How to connect an app</summary>
            <div class="mt-3 space-y-4">
                <div>
                    <p class="font-semibold">AI assistants (MCP)</p>
                    <p class="text-xs text-slate-500 dark:text-slate-400 mt-1">Server link (click to copy):</p>
                    <div class="mt-1">${linkChip(mcpUrl)}</div>
                    <p class="text-xs text-slate-500 dark:text-slate-400 mt-2">Send your key in the header <span class="font-mono">Authorization: Bearer &lt;key&gt;</span>. In Claude Code:</p>
                    ${codeBlock(`claude mcp add --transport http trea ${mcpUrl} --header "Authorization: Bearer YOUR_KEY"`)}
                </div>
                <div>
                    <p class="font-semibold">Other apps (REST)</p>
                    <p class="text-xs text-slate-500 dark:text-slate-400 mt-1">Every figure has its own address. The full list is at <span class="font-mono">${escapeHtml(origin)}/api/v1</span>.</p>
                    ${codeBlock(`curl -H "Authorization: Bearer YOUR_KEY" ${origin}/api/v1/summary`)}
                </div>
                <p class="text-xs text-slate-500 dark:text-slate-400">Treat a key like a password. If it leaks, revoke it here and the app loses access straight away.</p>
            </div>
        </details>`, { className: 'mt-8' });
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
        ${state.session?.demo ? `<p class="text-[15px] ink-2 -mt-4 mb-8">The demo cannot connect. You can read every provider's steps below.</p>` : ''}

        ${active.length ? `<div class="mb-12">${active.map(connectionCard).join('')}<div class="hairline-t"></div></div>` : ''}

        ${card(`
            ${sectionHeader('Add a connection', 'Create a link, paste it into the provider, then add your keys.')}
            ${groups.map(([title, list]) => `
                <h4 class="text-xs font-medium uppercase tracking-[0.04em] ink-3 mt-8 mb-2 first:mt-0">${escapeHtml(title)} <span class="tabular-nums">· ${list.length}</span></h4>
                <ul class="hairline-b">${list.map(providerTile).join('')}</ul>`).join('')}
        `)}

        ${appsCard()}`;
}

export const view = { id: 'connections', label: 'Connections', render };
