/**
 * Connections and app keys, shown as sections of the Settings window.
 *
 * Payment connections: create a private link, paste it into the provider,
 * then add the keys. Trea only reads events; it never moves money.
 * App keys: keys for apps and AI assistants. Read only, or (owner only, made
 * with a passkey) read and change, shown apart with their waiting requests.
 */
import { state } from '../../core/state.js';
import { escapeHtml } from '../../core/dom.js';
import { fmtDate } from '../../core/time.js';
import { PROVIDERS, providerById } from '../../../shared/providers.js';
import { button, statusDot, listRow, relativeTime, emptyState, badge } from '../components.js';
import { API_SCOPES } from '../../../shared/apiScopes.js';
import { MAX_ACTIVE_KEYS, canRevokeKey } from '../../../shared/apiKeyPolicy.js';
import { isOwner } from '../../core/rbac.js';
import { publicOrigin } from '../../features/apiKeys.js';
import { waitingRequests } from '../../features/apps.js';
import { requestRow } from './apps.js';

const betaTag = (p) => (p?.status === 'beta' ? ' ' + badge('Beta') : '');

const CONNECTION_STATUS = {
    needs_keys: ['Needs keys', 'pending'],
    waiting: ['Waiting for first payment', 'info'],
    working: ['Connected', 'active']
};

const closeIcon = `<svg viewBox="0 0 24 24" class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>`;

function panel(title, eyebrow, body) {
    return `<div class="surface-overlay rounded-[14px] w-full max-w-lg p-6 my-auto" role="dialog" aria-modal="true" aria-labelledby="panel-title">
        <div class="flex items-start justify-between gap-4 mb-4">
            <div class="min-w-0">
                ${eyebrow ? `<p class="text-[13px] ink-3">${escapeHtml(eyebrow)}</p>` : ''}
                <h3 id="panel-title" class="text-lg font-semibold mt-0.5 break-words">${escapeHtml(title)}</h3>
            </div>
            <button type="button" data-action="panel:close" class="icon-btn shrink-0" aria-label="Close">${closeIcon}</button>
        </div>
        ${body}
    </div>`;
}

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
    return `<ol class="list-decimal pl-5 space-y-1.5 text-[15px]">
        ${provider.steps.map((s) => `<li>${item(s)}</li>`).join('')}
    </ol>`;
}

const activeConnections = () => (state.connections ?? [])
    .filter((c) => c.status !== 'removed')
    .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));

const activeKeys = () => (state.apiKeys ?? [])
    .filter((k) => k.status === 'active' || k.status === 'paused')
    .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));

/* -------------------------------------------------------- Connections */

function connectionRow(c) {
    const provider = providerById(c.provider);
    if (!provider) return '';
    const [label, tone] = CONNECTION_STATUS[c.status] ?? ['Unknown', 'void'];
    const failing = c.lastError && (!c.lastEventAtMs || c.lastErrorAtMs > c.lastEventAtMs);
    const details = [
        provider.name,
        `${Number(c.recordedCount ?? 0)} recorded`,
        c.lastEventAtMs ? 'last ' + relativeTime(c.lastEventAtMs) : 'no payments yet'
    ].join(' · ');
    const open = `<button type="button" data-action="conn:open" data-id="${escapeHtml(c.id)}"
        class="flex-1 min-w-0 -ml-2 px-2 py-3 min-h-[56px] text-left rounded-[10px] flex items-center gap-4 hover:bg-[color:var(--hairline)] focus-visible:outline-offset-[-2px]">
        <span class="min-w-0 flex-1">
            <span class="flex items-center gap-2 min-w-0"><span class="text-[15px] font-semibold truncate">${escapeHtml(c.label || provider.name)}</span>${betaTag(provider)}</span>
            <span class="block text-[13px] ink-3 truncate">${failing ? `<span class="text-rose-700 dark:text-rose-400">${escapeHtml(c.lastError)}</span>` : details}</span>
        </span>
        ${failing ? statusDot('Failing', 'danger') : statusDot(label, tone)}
    </button>`;
    const keys = c.status === 'needs_keys' ? button('Add keys', { action: 'conn:keys', data: { id: c.id }, size: 'sm' }) : '';
    return `<li class="hairline-t flex items-center gap-3">${open}${keys}</li>`;
}

export function renderConnectionsSection() {
    const list = activeConnections();
    return `
        <div class="flex flex-wrap items-center justify-between gap-3 mb-1">
            <h3 class="text-lg font-semibold">Connections</h3>
            ${button('Add a connection', { action: 'conn:add', size: 'sm' })}
        </div>
        <p class="text-[13px] ink-3 mb-6">Trea reads payments. It never moves money.</p>
        ${state.session?.demo ? '<p class="text-[13px] ink-3 mb-4">The demo cannot connect. Add a connection shows each provider\'s steps.</p>' : ''}
        ${list.length
            ? `<ul class="hairline-b">${list.map(connectionRow).join('')}</ul>`
            : emptyState('Nothing connected yet.')}`;
}

export function renderConnectionDialog(id) {
    const c = (state.connections ?? []).find((x) => x.id === id);
    const provider = c && providerById(c.provider);
    if (!provider) return '';
    const [label] = CONNECTION_STATUS[c.status] ?? ['Unknown'];
    const failing = c.lastError && (!c.lastEventAtMs || c.lastErrorAtMs > c.lastEventAtMs);
    return panel(c.label || provider.name, `${provider.name}${provider.status === 'beta' ? ' (beta)' : ''} · ${label}`, `
        ${provider.status === 'beta' ? `<p class="text-[13px] ink-3 mb-4">Beta: check the first few payments against your provider's dashboard.</p>` : ''}
        ${failing ? `<p class="text-[15px] text-rose-700 dark:text-rose-400 mb-4">${escapeHtml(c.lastError)} ${relativeTime(c.lastErrorAtMs)}</p>` : ''}
        <p class="text-[13px] ink-3 mb-1">Private link (click to copy)</p>
        ${linkChip(c.hookUrl ?? '')}
        <p class="text-[13px] ink-3 mt-1 mb-5">Paste it into ${escapeHtml(provider.name)} only.</p>
        <p class="text-[13px] ink-3 mb-2">How to attach</p>
        ${steps(provider, c.hookUrl)}
        ${provider.notes ? `<p class="text-[13px] ink-3 mt-3">${escapeHtml(provider.notes)}</p>` : ''}
        <a href="${escapeHtml(provider.docs)}" target="_blank" rel="noopener noreferrer" class="inline-block mt-3 text-[13px] text-[color:var(--action-ink)] hover:underline">${escapeHtml(provider.name)} docs</a>
        <p class="text-[13px] ink-3 mt-5">${Number(c.eventCount ?? 0)} events · ${Number(c.recordedCount ?? 0)} recorded${c.createdAtMs ? ' · created ' + escapeHtml(fmtDate(c.createdAtMs)) : ''}</p>
        <div class="flex flex-wrap gap-2 mt-5">
            <button type="button" data-action="conn:remove" data-id="${escapeHtml(c.id)}"
                class="min-h-[40px] px-4 rounded-[10px] text-rose-700 dark:text-rose-400 hover:bg-[color:var(--hairline)] mr-auto">Remove</button>
            ${button(c.status === 'needs_keys' ? 'Add keys' : 'Replace keys', { action: 'conn:keys', data: { id: c.id }, tone: c.status === 'needs_keys' ? 'primary' : 'ghost' })}
        </div>`);
}

export function renderAddConnectionDialog() {
    const groups = [
        ['Ready', PROVIDERS.filter((p) => p.status === 'live')],
        ['Beta: check the first payments', PROVIDERS.filter((p) => p.status === 'beta')],
        ['Statement import', PROVIDERS.filter((p) => p.status === 'import')]
    ].filter(([, list]) => list.length);
    const demo = state.session?.demo;
    const item = (p) => {
        const isImport = p.status === 'import';
        const action = isImport
            ? button('Import', { action: 'nav', data: { target: 'books/statements' }, tone: 'ghost', size: 'sm' })
            : demo ? '' : button('Connect', { action: 'conn:create', data: { provider: p.id }, size: 'sm' });
        return `<li class="hairline-t py-3">
            <div class="flex items-center gap-4 min-h-[44px]">
                <div class="min-w-0 flex-1">
                    <p class="flex items-center gap-2 min-w-0"><span class="text-[15px] font-semibold truncate">${escapeHtml(p.name)}</span>${betaTag(p)}</p>
                    <p class="text-[13px] ink-3 truncate" title="${escapeHtml(p.records)}">${escapeHtml(p.kind)} · ${escapeHtml(p.records)}</p>
                </div>
                ${action}
            </div>
            ${isImport ? '' : `<details class="mt-1">
                <summary class="inline-flex items-center min-h-[32px] cursor-pointer text-[13px] font-medium text-[color:var(--action-ink)]">Steps</summary>
                <div class="mt-2 mb-1">${steps(p)}${p.notes ? `<p class="text-[13px] ink-3 mt-2">${escapeHtml(p.notes)}</p>` : ''}</div>
            </details>`}
        </li>`;
    };
    return panel('Add a connection', 'Create a link, paste it into the provider, then add your keys', `
        <div class="max-h-[60vh] overflow-y-auto -mx-1 px-1">
            ${groups.map(([title, list]) => `
                <p class="text-[12px] font-medium uppercase tracking-[0.04em] ink-3 mt-6 mb-1 first:mt-0">${escapeHtml(title)}</p>
                <ul class="hairline-b">${list.map(item).join('')}</ul>`).join('')}
        </div>`);
}

/* ------------------------------------------------------------ App keys */

const scopeLabel = (id) => API_SCOPES.find((s) => s.id === id)?.label ?? id;

function codeBlock(text) {
    return `<pre class="mt-1 text-xs font-mono whitespace-pre-wrap break-all p-2 rounded-[6px] bg-slate-500/10">${escapeHtml(text)}</pre>`;
}

const madeByMe = (k) => (k.createdByUid ? k.createdByUid === state.session?.uid
    : String(k.createdBy ?? '').toLowerCase() === String(state.session?.email ?? '').toLowerCase());

const writes = (k) => k.access === 'write';

function keyState(k) {
    if (k.status === 'paused') return statusDot('Paused', 'danger');
    if (k.sensitiveUntilMs > Date.now()) return statusDot('Sensitive steps allowed', 'pending');
    return statusDot('Active', 'active');
}

export function renderKeysSection() {
    const keys = activeKeys();
    const origin = publicOrigin();
    const mcpUrl = origin + '/api/mcp';
    const row = (k) => listRow({
        title: k.name,
        details: escapeHtml([
            writes(k) ? (k.status === 'paused' ? 'Paused: ' + (k.pausedReason ?? 'unusual activity') : 'Read and change') : 'Read only',
            isOwner() && !madeByMe(k) && k.createdBy ? `Made by ${k.createdBy}` : '',
            k.createdAtMs ? `Created ${fmtDate(k.createdAtMs)}` : '',
            k.lastUsedAtMs ? 'Last used ' + relativeTime(k.lastUsedAtMs).replace(/<[^>]+>/g, '') : 'Not used yet'
        ].filter(Boolean).join(' · ')),
        right: writes(k) ? keyState(k) : `<span class="hidden sm:inline font-mono text-[13px] ink-3">${escapeHtml(k.hint ?? '')}</span>`,
        action: 'apikey:open',
        data: { id: k.id }
    });
    const rows = keys.filter((k) => !writes(k)).map(row).join('');
    const changeRows = keys.filter(writes).map(row).join('');
    const waiting = isOwner() ? waitingRequests('keys') : [];

    return `
        <div class="flex flex-wrap items-center justify-between gap-3 mb-1">
            <h3 class="text-lg font-semibold">App keys</h3>
            ${button('Create key', { action: 'apikey:create', size: 'sm' })}
        </div>
        <p class="text-[13px] ink-3 mb-6">A key works only while the person who made it can still manage settings. No key can move money. Up to ${MAX_ACTIVE_KEYS} keys per organisation.${isOwner() ? '' : ' You see the keys you made.'}</p>
        ${waiting.length ? `
            <p class="text-[12px] font-medium uppercase tracking-[0.04em] ink-3 mb-1">Waiting for you</p>
            <ul class="hairline-b mb-8">${waiting.map(requestRow).join('')}</ul>` : ''}
        <p class="text-[12px] font-medium uppercase tracking-[0.04em] ink-3 mb-1">Read only</p>
        ${rows ? `<ul class="hairline-b">${rows}</ul>` : '<p class="hairline-t hairline-b py-4 text-[13px] ink-3">No keys yet.</p>'}
        ${changeRows || isOwner() ? `
            <p class="text-[12px] font-medium uppercase tracking-[0.04em] ink-3 mt-8 mb-1">Read and change</p>
            <p class="text-[13px] ink-3 mb-2">Owner only, made with your passkey. Records and updates through MCP. Sensitive steps wait for your passkey. Trea pauses a key that acts strangely.</p>
            ${changeRows ? `<ul class="hairline-b">${changeRows}</ul>` : '<p class="hairline-t hairline-b py-4 text-[13px] ink-3">None yet.</p>'}` : ''}
        <details class="mt-6">
            <summary class="inline-flex items-center min-h-[32px] cursor-pointer text-[13px] font-medium text-[color:var(--action-ink)]">How to connect an app</summary>
            <div class="mt-3 space-y-4 text-[13px]">
                <div>
                    <p class="font-semibold text-[15px]">AI assistants (MCP)</p>
                    <div class="mt-1">${linkChip(mcpUrl)}</div>
                    <p class="ink-3 mt-2">Send the key as <span class="font-mono">Authorization: Bearer &lt;key&gt;</span>. In Claude Code:</p>
                    ${codeBlock(`claude mcp add --transport http trea ${mcpUrl} --header "Authorization: Bearer YOUR_KEY"`)}
                </div>
                <div>
                    <p class="font-semibold text-[15px]">Other apps (REST)</p>
                    <p class="ink-3 mt-1">The full list is at <span class="font-mono">${escapeHtml(origin)}/api/v1</span>.</p>
                    ${codeBlock(`curl -H "Authorization: Bearer YOUR_KEY" ${origin}/api/v1/summary`)}
                </div>
            </div>
        </details>`;
}

export function renderKeyDialog(id) {
    const k = (state.apiKeys ?? []).find((x) => x.id === id);
    if (!k) return '';
    const line = (label, value) => `<div class="hairline-t py-3"><p class="text-[13px] ink-3">${escapeHtml(label)}</p><p class="text-[15px] mt-0.5 break-words">${value}</p></div>`;
    const counts = k.counts ?? {};
    const sensitiveOpen = k.sensitiveUntilMs > Date.now();
    return panel(k.name, writes(k) ? 'App key · Read and change' : 'App key · Read only', `
        ${k.status === 'paused' ? `<p class="text-[15px] text-rose-700 dark:text-rose-400 mb-4">Paused: ${escapeHtml(k.pausedReason ?? 'unusual activity')}.</p>` : ''}
        ${line('Can read', escapeHtml((k.scopes ?? []).map(scopeLabel).join(', ') || 'Nothing'))}
        ${writes(k) ? line('Can change', 'Records and updates through MCP, like a connected app') : ''}
        ${writes(k) ? line('Calls so far', escapeHtml(`${counts.reads ?? 0} reads · ${counts.writes ?? 0} changes · ${counts.errors ?? 0} refused or failed`)) : ''}
        ${writes(k) ? line('Sensitive steps', sensitiveOpen
            ? `Allowed until ${escapeHtml(new Date(k.sensitiveUntilMs).toLocaleTimeString())}`
            : 'Need your passkey each time, then allowed for 5 minutes') : ''}
        ${line('Created', escapeHtml(`${k.createdAtMs ? fmtDate(k.createdAtMs) : ''}${k.createdBy ? ' by ' + k.createdBy : ''}`))}
        ${line('Last used', k.lastUsedAtMs ? relativeTime(k.lastUsedAtMs) : 'Not used yet')}
        ${k.hint ? line('Ends in', `<span class="font-mono">${escapeHtml(k.hint)}</span>`) : ''}
        <div class="hairline-t"></div>
        <div class="flex flex-wrap gap-2 mt-5">
            ${canRevokeKey({ uid: state.session?.uid, email: state.session?.email, role: state.session }, k) ? `<button type="button" data-action="apikey:revoke" data-id="${escapeHtml(k.id)}"
                class="min-h-[40px] px-4 rounded-[10px] text-rose-700 dark:text-rose-400 hover:bg-[color:var(--hairline)] mr-auto">Revoke</button>` : '<span class="mr-auto"></span>'}
            ${writes(k) && k.status === 'paused' && isOwner() ? button('Resume', { action: 'app:resume', data: { id: 'key:' + k.id } }) : ''}
            <button type="button" data-action="panel:close" class="min-h-[40px] px-4 rounded-[10px] border border-[color:var(--edge)] hover:bg-[color:var(--hairline)]">Close</button>
        </div>`);
}
