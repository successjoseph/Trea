/**
 * Access: who can sign in, and what they may do.
 *
 * People and their invite passcodes share one list. Clicking a person opens a
 * dialog with their role, their permission switches, Suspend and Revoke. The
 * role matrix sits behind "Compare roles".
 */
import { state } from '../../core/state.js';
import { escapeHtml } from '../../core/dom.js';
import { fmtDate, fmtDateTime } from '../../core/time.js';
import {
    ROLES, ROLE_LABELS, ROLE_DESCRIPTIONS, PERMISSIONS,
    basePermissions, effectivePermissions, can, isOwner
} from '../../core/rbac.js';
import { ASSIGNABLE_ROLES } from '../../features/people.js';
import { pageTitle, button, statusDot, listRow, showToggle } from '../components.js';

let showExpired = false;
export function toggleExpired() { showExpired = !showExpired; }

const ROLE_ORDER = { owner: 0, admin: 1, trustee: 2, viewer: 3 };
const closeIcon = `<svg viewBox="0 0 24 24" class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>`;

function panel(title, eyebrow, body, width = 'max-w-lg') {
    return `<div class="surface-overlay rounded-[14px] w-full ${width} p-4 sm:p-6 my-auto" role="dialog" aria-modal="true" aria-labelledby="panel-title">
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

const overrideCount = (p) =>
    (p.grants ?? []).filter((g) => PERMISSIONS[g]).length + (p.denies ?? []).filter((d) => PERMISSIONS[d]).length;

const passcodeLive = (p) => p.status === 'pending' && p.expiresAtMs > Date.now();

/* --------------------------------------------------------------- List */

function personRow(p) {
    const email = p.email ?? p.id;
    const self = email === state.session?.email;
    const suspended = p.status === 'suspended';
    const n = overrideCount(p);
    const details = [
        ROLE_LABELS[p.role] ?? p.role,
        p.createdAtMs ? `Added ${fmtDate(p.createdAtMs)}` : '',
        n ? `${n} override${n === 1 ? '' : 's'}` : '',
        p.name ? email : ''
    ].filter(Boolean).join(' · ');
    return listRow({
        title: (p.name ?? email) + (self ? ' (you)' : ''),
        details: escapeHtml(details),
        right: statusDot(suspended ? 'Suspended' : 'Active', suspended ? 'danger' : 'active'),
        action: isOwner() && !self ? 'person:open' : '',
        data: { email },
        className: suspended ? 'opacity-60' : ''
    });
}

function passcodeRow(p) {
    const live = passcodeLive(p);
    const [word, tone] = p.status === 'used' ? ['Joined', 'active']
        : p.status === 'revoked' ? ['Revoked', 'void']
            : live ? ['Waiting', 'pending'] : ['Expired', 'void'];
    return listRow({
        title: p.boundEmail ?? '',
        details: escapeHtml(`${ROLE_LABELS[p.role] ?? p.role} · Passcode · ${live ? 'Expires' : 'Expired'} ${fmtDateTime(p.expiresAtMs)}`),
        right: statusDot(word, tone),
        action: live ? 'passcode:open' : '',
        data: { hash: p.hash },
        className: live ? '' : 'opacity-60'
    });
}

function selfLine() {
    const role = ROLE_LABELS[state.session?.role] ?? 'unknown role';
    return `<p class="text-[15px] ink-2 mb-8">You're ${/^[aeiou]/i.test(role) ? 'an' : 'a'} ${escapeHtml(role)} ·
        <button type="button" data-action="access:mine" class="font-medium text-[color:var(--action-ink)] hover:underline">See what you can do</button>
        · <button type="button" data-action="access:compare" class="font-medium text-[color:var(--action-ink)] hover:underline">Compare roles</button></p>`;
}

export function render() {
    if (!can('roles.manage')) {
        return `${pageTitle('Access')}${selfLine()}`;
    }

    const people = state.roles.slice().sort((a, b) =>
        (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9)
        || String(a.name ?? a.email).localeCompare(String(b.name ?? b.email)));
    const passcodes = (state.passcodes ?? []).slice().sort((a, b) => (b.expiresAtMs ?? 0) - (a.expiresAtMs ?? 0));
    const waiting = passcodes.filter(passcodeLive);
    const old = passcodes.filter((p) => !passcodeLive(p));

    const rows = [...waiting.map(passcodeRow), ...people.map(personRow)].join('');
    const tail = old.length
        ? (showExpired
            ? `<ul class="hairline-b mt-6">${old.map(passcodeRow).join('')}</ul>${showToggle('Hide old passcodes', 'access:expired')}`
            : showToggle(`Show ${old.length} expired or used`, 'access:expired'))
        : '';

    const summary = [
        `${people.length} ${people.length === 1 ? 'person' : 'people'}`,
        waiting.length ? `${waiting.length} invite${waiting.length === 1 ? '' : 's'} waiting` : ''
    ].filter(Boolean).join(' · ');

    return `
        ${pageTitle('Access', summary, isOwner() ? button('Grant access', { action: 'people:invite' }) : '')}
        ${selfLine()}
        ${rows ? `<ul class="hairline-b">${rows}</ul>` : `<p class="hairline-t hairline-b py-4 text-[13px] ink-3">Nobody else has access yet.</p>`}
        ${tail}`;
}

/* ------------------------------------------------------------ Dialogs */

/** Role select, permission switches, then Suspend and Revoke. `role` previews a different role. */
export function renderPersonDialog(email, role = null) {
    const p = state.roles.find((r) => (r.email ?? r.id) === email);
    if (!p) return '';
    const currentRole = role ?? p.role;
    const base = new Set(basePermissions(currentRole));
    const grants = new Set(p.grants ?? []);
    const denies = new Set(p.denies ?? []);
    const suspended = p.status === 'suspended';

    const switches = Object.entries(PERMISSIONS).map(([key, label]) => {
        const inRole = base.has(key);
        const checked = inRole ? !denies.has(key) : grants.has(key);
        return `<label class="hairline-t flex items-center justify-between gap-4 min-h-[44px] py-2 cursor-pointer">
            <span class="min-w-0">
                <span class="block text-[15px]">${escapeHtml(label)}</span>
                ${inRole ? '' : '<span class="block text-[13px] ink-3">Not in this role</span>'}
            </span>
            <input type="checkbox" role="switch" data-perm-key="${escapeHtml(key)}" ${checked ? 'checked' : ''} class="w-5 h-5 shrink-0 accent-[color:var(--action)]">
        </label>`;
    }).join('');

    const body = `
        <label for="person-role" class="block text-[13px] ink-3 mb-1">Role</label>
        <select id="person-role" data-email="${escapeHtml(email)}" class="control w-full mb-1">
            ${ASSIGNABLE_ROLES.map((r) => `<option value="${r}"${r === currentRole ? ' selected' : ''}>${escapeHtml(ROLE_LABELS[r])}</option>`).join('')}
        </select>
        <p class="text-[13px] ink-3 mb-5">${escapeHtml(ROLE_DESCRIPTIONS[currentRole] ?? '')}</p>
        <p class="text-[13px] ink-3 mb-1">Permissions</p>
        <div class="max-h-[40vh] overflow-y-auto hairline-b mb-5">${switches}</div>
        <div class="flex flex-wrap gap-2">
            <button type="button" data-action="people:suspend" data-email="${escapeHtml(email)}" data-on="${suspended ? '0' : '1'}"
                class="min-h-[40px] px-4 rounded-[10px] border border-[color:var(--edge)] hover:bg-[color:var(--hairline)]">${suspended ? 'Reinstate' : 'Suspend'}</button>
            <button type="button" data-action="people:revoke" data-email="${escapeHtml(email)}"
                class="min-h-[40px] px-4 rounded-[10px] text-rose-700 dark:text-rose-400 hover:bg-[color:var(--hairline)] mr-auto">Revoke</button>
            <button type="button" data-action="panel:close" class="min-h-[40px] px-4 rounded-[10px] border border-[color:var(--edge)] hover:bg-[color:var(--hairline)]">Cancel</button>
            <button type="button" data-action="person:save" data-email="${escapeHtml(email)}"
                class="min-h-[40px] px-4 rounded-[10px] bg-[color:var(--action-fill)] text-white font-medium hover:brightness-90">Save</button>
        </div>`;
    const status = suspended ? 'Suspended' : 'Active';
    return panel(p.name ?? email, `${p.name ? email + ' · ' : ''}${status}`, body);
}

export function renderPasscodeDialog(hash) {
    const p = (state.passcodes ?? []).find((x) => x.hash === hash);
    if (!p) return '';
    return panel(p.boundEmail ?? 'Passcode', 'Invite passcode', `
        <p class="text-[15px] ink-2 mb-5">Joins as ${escapeHtml(ROLE_LABELS[p.role] ?? p.role)}. Works once, until ${escapeHtml(fmtDateTime(p.expiresAtMs))}.</p>
        <div class="flex flex-wrap gap-2 justify-end">
            <button type="button" data-action="passcode:revoke" data-hash="${escapeHtml(hash)}"
                class="min-h-[40px] px-4 rounded-[10px] text-rose-700 dark:text-rose-400 hover:bg-[color:var(--hairline)] mr-auto">Revoke</button>
            <button type="button" data-action="panel:close" class="min-h-[40px] px-4 rounded-[10px] border border-[color:var(--edge)] hover:bg-[color:var(--hairline)]">Close</button>
        </div>`);
}

export function renderMineDialog() {
    const mine = Array.from(effectivePermissions());
    return panel('What you can do', ROLE_LABELS[state.session?.role] ?? '', mine.length
        ? `<ul class="hairline-b max-h-[60vh] overflow-y-auto pr-2">${mine.map((k) => `<li class="hairline-t py-2 text-[15px]">${escapeHtml(PERMISSIONS[k] ?? k)}</li>`).join('')}</ul>`
        : '<p class="text-[15px] ink-2">You can look but not change anything.</p>');
}

export function renderCompareDialog() {
    const roles = Object.values(ROLES);
    const head = roles.map((r) => `<th scope="col" class="px-1 sm:px-2 py-2 text-[12px] sm:text-[13px] font-medium text-center">${escapeHtml(ROLE_LABELS[r])}</th>`).join('');
    const rows = Object.entries(PERMISSIONS).map(([key, label]) => `<tr class="hairline-t">
        <th scope="row" class="py-2 pr-2 sm:pr-3 text-[13px] sm:text-[15px] font-normal text-left">${escapeHtml(label)}</th>
        ${roles.map((r) => {
            const has = basePermissions(r).includes(key);
            return `<td class="px-1 sm:px-2 text-center ${has ? 'text-[color:var(--status)]' : 'ink-3'}">
                <span aria-hidden="true">${has ? '&#10003;' : '&middot;'}</span><span class="sr-only">${has ? 'Yes' : 'No'}</span></td>`;
        }).join('')}
    </tr>`).join('');
    return panel('Compare roles', '', `
        <div class="max-h-[60vh] overflow-auto pr-3">
            <table class="w-full">
                <thead class="sticky top-0 bg-[color:var(--overlay)]"><tr><th></th>${head}</tr></thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
        <p class="text-[13px] ink-3 mt-4">The server enforces the same table.</p>`, 'max-w-2xl');
}

export const view = { id: 'access', label: 'Access', render };
