/**
 * Settings sections for passkeys (everyone) and connected apps (owner), the
 * app details dialog, and the approval screen an app sends the owner to.
 */
import { state } from '../../core/state.js';
import { escapeHtml } from '../../core/dom.js';
import { fmtDate } from '../../core/time.js';
import { button, statusDot, listRow, relativeTime } from '../components.js';
import { passkeysSupported, ensurePasskeys } from '../../features/passkeys.js';
import { liveGrants, waitingRequests } from '../../features/apps.js';
import { publicOrigin } from '../../features/apiKeys.js';

const closeIcon = `<svg viewBox="0 0 24 24" class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>`;
const plain = (html) => String(html).replace(/<[^>]+>/g, '');
const accessLabel = (g) => (g.access === 'write' ? 'Read and change' : 'Read only');
const daysLeft = (ms) => Math.max(0, Math.ceil((ms - Date.now()) / 86400000));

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

const dangerButton = (label, action, data) => `<button type="button" data-action="${action}" ${Object.entries(data).map(([k, v]) => `data-${k}="${escapeHtml(v)}"`).join(' ')}
    class="min-h-[40px] px-4 rounded-[10px] text-rose-700 dark:text-rose-400 hover:bg-[color:var(--hairline)]">${escapeHtml(label)}</button>`;

/* ------------------------------------------------------------ Passkeys */

export function renderPasskeysSection() {
    ensurePasskeys();
    const supported = passkeysSupported();
    const list = state.passkeys;
    const rows = (list ?? []).map((p) => `<li class="hairline-t flex items-center gap-3 min-h-[56px] py-2">
        <span class="min-w-0 flex-1">
            <span class="block text-[15px] font-semibold truncate">${escapeHtml(p.name || 'Passkey')}</span>
            <span class="block text-[13px] ink-3 truncate">${escapeHtml([
                p.createdAtMs ? 'Added ' + fmtDate(p.createdAtMs) : '',
                p.lastUsedAtMs ? 'last used ' + plain(relativeTime(p.lastUsedAtMs)) : 'not used yet',
                p.backedUp ? 'synced' : ''
            ].filter(Boolean).join(' · '))}</span>
        </span>
        ${button('Rename', { action: 'passkey:rename', data: { id: p.id, name: p.name ?? '' }, tone: 'ghost', size: 'sm' })}
        ${dangerButton('Remove', 'passkey:remove', { id: p.id })}
    </li>`).join('');

    let body;
    if (list === null) body = '<p class="hairline-t hairline-b py-4 text-[13px] ink-3" role="status">Loading your passkeys…</p>';
    else if (!list.length) body = '<p class="hairline-t hairline-b py-4 text-[13px] ink-3">No passkeys yet. Add one to approve apps and confirm sensitive steps.</p>';
    else body = `<ul class="hairline-b">${rows}</ul>`;

    return `
        <div class="flex flex-wrap items-center justify-between gap-3 mb-1">
            <h3 class="text-lg font-semibold">Passkeys</h3>
            ${supported && !state.session?.demo ? button('Add a passkey', { action: 'passkey:add', size: 'sm' }) : ''}
        </div>
        <p class="text-[13px] ink-3 mb-6">Your password manager (Google, Apple, Microsoft or another) saves your passkey and unlocks it with your fingerprint, face or PIN, wherever you are signed in. Trea asks for it before an app or key gets access or does anything sensitive.</p>
        ${!supported ? '<p class="text-[13px] text-amber-700 dark:text-amber-400 mb-4">This browser cannot use passkeys. Try a current version of Chrome, Safari, Edge or Firefox.</p>' : ''}
        ${state.session?.demo ? '<p class="text-[13px] ink-3 mb-4">Passkeys need a real organisation, not the demo.</p>' : ''}
        ${state.passkeysError ? '<p class="text-[13px] text-rose-700 dark:text-rose-400 mb-4">Could not load your passkeys. Close Settings and try again.</p>' : ''}
        ${body}`;
}

/* ------------------------------------------------------ Connected apps */

function grantState(g) {
    if (g.status === 'paused') return statusDot('Paused', 'danger');
    if (g.sensitiveUntilMs > Date.now()) return statusDot('Sensitive steps allowed', 'pending');
    return statusDot('Connected', 'active');
}

export function requestRow(r) {
    return `<li class="hairline-t py-3">
        <div class="flex flex-wrap items-center gap-3 min-h-[44px]">
            <span class="min-w-0 flex-1">
                <span class="block text-[15px] font-semibold break-words">${escapeHtml(r.summary || r.title)}</span>
                <span class="block text-[13px] ink-3 truncate">${escapeHtml(r.appName)} asked ${escapeHtml(plain(relativeTime(r.createdAtMs)))}</span>
            </span>
            <span class="flex gap-2">
                ${dangerButton('Refuse', 'appreq:refuse', { id: r.id })}
                ${button('Confirm', { action: 'appreq:confirm', data: { id: r.id }, size: 'sm' })}
            </span>
        </div>
    </li>`;
}

export function renderAppsSection() {
    const grants = liveGrants();
    const waiting = waitingRequests('apps');
    const mcpUrl = publicOrigin() + '/api/mcp';
    const rows = grants.map((g) => listRow({
        title: g.appName,
        details: escapeHtml([
            accessLabel(g),
            g.status === 'paused' ? g.pausedReason : `${daysLeft(g.expiresAtMs)} days left`,
            g.lastUsedAtMs ? 'last used ' + plain(relativeTime(g.lastUsedAtMs)) : 'not used yet'
        ].filter(Boolean).join(' · ')),
        right: grantState(g),
        action: 'app:open',
        data: { id: g.id }
    })).join('');

    return `
        <h3 class="text-lg font-semibold mb-1">Connected apps</h3>
        <p class="text-[13px] ink-3 mb-6">Apps such as Claude or ChatGPT that you approved. Each approval lasts 30 days. Trea pauses an app that acts strangely.</p>
        ${waiting.length ? `
            <p class="text-[12px] font-medium uppercase tracking-[0.04em] ink-3 mb-1">Waiting for you</p>
            <ul class="hairline-b mb-8">${waiting.map(requestRow).join('')}</ul>` : ''}
        ${rows ? `<ul class="hairline-b">${rows}</ul>` : '<p class="hairline-t hairline-b py-4 text-[13px] ink-3">No apps connected yet.</p>'}
        <details class="mt-6">
            <summary class="inline-flex items-center min-h-[32px] cursor-pointer text-[13px] font-medium text-[color:var(--action-ink)]">How to connect an app</summary>
            <div class="mt-3 space-y-2 text-[13px] ink-2">
                <p>Add Trea to the app as a connector (custom MCP server) with this address:</p>
                <p class="font-mono break-all">${escapeHtml(mcpUrl)}</p>
                <p>The app opens Trea. Sign in, choose what it may do, then confirm with your password and passkey.</p>
            </div>
        </details>`;
}

export function renderAppDialog(id) {
    const g = (state.appGrants ?? []).find((x) => x.id === id);
    if (!g) return '';
    const line = (label, value) => `<div class="hairline-t py-3"><p class="text-[13px] ink-3">${escapeHtml(label)}</p><p class="text-[15px] mt-0.5 break-words">${value}</p></div>`;
    const counts = g.counts ?? {};
    const sensitiveOpen = g.sensitiveUntilMs > Date.now();
    return panel(g.appName, accessLabel(g), `
        ${g.status === 'paused' ? `<p class="text-[15px] text-rose-700 dark:text-rose-400 mb-4">Paused: ${escapeHtml(g.pausedReason ?? 'unusual activity')}.</p>` : ''}
        ${line('Approved', escapeHtml(`${fmtDate(g.createdAtMs)} by ${g.approvedBy ?? 'the owner'}`))}
        ${line('Ends', escapeHtml(`${fmtDate(g.expiresAtMs)} (${daysLeft(g.expiresAtMs)} days)`))}
        ${line('Returns to', `<span class="font-mono">${escapeHtml(g.redirectHost ?? '')}</span>`)}
        ${line('Calls so far', escapeHtml(`${counts.reads ?? 0} reads · ${counts.writes ?? 0} changes · ${counts.errors ?? 0} refused or failed`))}
        ${g.access === 'write' ? line('Sensitive steps', sensitiveOpen
            ? `Allowed until ${escapeHtml(new Date(g.sensitiveUntilMs).toLocaleTimeString())}`
            : 'Need your passkey each time, then allowed for 5 minutes') : ''}
        <div class="hairline-t"></div>
        <div class="flex flex-wrap gap-2 mt-5">
            <span class="mr-auto">${dangerButton('Disconnect', 'app:disconnect', { id: g.id })}</span>
            ${g.status === 'paused' ? button('Resume', { action: 'app:resume', data: { id: g.id } }) : ''}
            ${g.status === 'active' && g.access === 'write' && !sensitiveOpen ? button('Allow sensitive steps for 5 minutes', { action: 'app:unlock', data: { id: g.id }, tone: 'ghost' }) : ''}
        </div>`);
}

/* ------------------------------------------------- The approval screen */

export function renderConsent(requestId, info) {
    const hasPasskey = info.hasPasskey;
    const option = (value, title, hint, checked) => `<label class="hairline-t flex items-start gap-3 py-3 cursor-pointer">
        <input type="radio" name="oauth-access" value="${value}" ${checked ? 'checked' : ''} class="mt-1">
        <span><span class="block text-[15px] font-semibold">${escapeHtml(title)}</span><span class="block text-[13px] ink-3">${escapeHtml(hint)}</span></span>
    </label>`;
    return panel(`Connect ${info.appName} to Trea?`, 'An app is asking for access', `
        <p class="text-[15px] ink-2 mb-4">${escapeHtml(info.appName)} will work for you in ${escapeHtml(state.org?.orgName || 'this organisation')} for ${Number(info.days) || 30} days. You can disconnect it at any time in Settings.</p>
        <fieldset class="hairline-b mb-4">
            <legend class="text-[13px] ink-3 mb-1">What it may do</legend>
            ${option('read', 'Read only', 'See balances, entries, reports and members.', info.requested === 'read')}
            ${info.requested === 'write' ? option('write', 'Read and change', 'Also record entries, invoices, payroll drafts and more. Sensitive steps still need your passkey.', true) : ''}
        </fieldset>
        <p class="text-[13px] ink-3 mb-5">After approving, you return to <span class="font-mono">${escapeHtml(info.sendsYouTo)}</span>. Approve only if you started this from ${escapeHtml(info.appName)}.</p>
        ${hasPasskey ? '' : '<p class="text-[13px] text-amber-700 dark:text-amber-400 mb-4">You need a passkey first. Add one, then approve.</p>'}
        <div class="flex flex-wrap gap-2 justify-end">
            <button type="button" data-action="oauth:deny" data-id="${escapeHtml(requestId)}" class="min-h-[40px] px-4 rounded-[10px] border border-[color:var(--edge)] hover:bg-[color:var(--hairline)]">Don't allow</button>
            ${hasPasskey
                ? button('Approve with passkey', { action: 'oauth:approve', data: { id: requestId } })
                : button('Add a passkey', { action: 'oauth:addpasskey', data: { id: requestId } })}
        </div>`);
}
