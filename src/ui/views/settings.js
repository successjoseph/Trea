/**
 * The Settings window. It opens over the current page (?settings=section) with
 * sections: Organisation, Controls, Connections, App keys, Connected apps
 * (owner) and Passkeys.
 *
 * Each form section has one Save, active only once something has changed.
 * A live line under each control says what the value means in practice.
 */
import { state } from '../../core/state.js';
import { escapeHtml } from '../../core/dom.js';
import { fmt, toMajor, toMinor } from '../../core/money.js';
import { can, isOwner } from '../../core/rbac.js';
import { DEFAULT_SETTINGS } from '../../features/records.js';
import { renderConnectionsSection, renderKeysSection } from './connections.js';
import { renderPasskeysSection, renderAppsSection } from './apps.js';

export const SECTIONS = [
    { id: 'organisation', label: 'Organisation' },
    { id: 'controls', label: 'Controls' },
    { id: 'connections', label: 'Connections', perm: 'settings.manage' },
    { id: 'keys', label: 'App keys', perm: 'settings.manage' },
    { id: 'apps', label: 'Connected apps', owner: true },
    { id: 'passkeys', label: 'Passkeys' }
];

export const CURRENCIES = [
    { code: 'NGN', symbol: '₦', locale: 'en-NG', label: 'NGN, Nigerian naira' },
    { code: 'USD', symbol: '$', locale: 'en-US', label: 'USD, US dollar' },
    { code: 'GBP', symbol: '£', locale: 'en-GB', label: 'GBP, British pound' },
    { code: 'EUR', symbol: '€', locale: 'en-IE', label: 'EUR, Euro' },
    { code: 'GHS', symbol: 'GH₵', locale: 'en-GH', label: 'GHS, Ghanaian cedi' },
    { code: 'KES', symbol: 'KSh', locale: 'en-KE', label: 'KES, Kenyan shilling' }
];

export const visibleSections = () => SECTIONS.filter((s) => (!s.perm || can(s.perm)) && (!s.owner || isOwner()));

export function sectionOrDefault(id) {
    return visibleSections().find((s) => s.id === id)?.id ?? 'organisation';
}

const closeIcon = `<svg viewBox="0 0 24 24" class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>`;
const backIcon = `<svg viewBox="0 0 24 24" class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>`;

function row(label, control, help, id) {
    return `<div class="mb-5">
        <label for="${id}" class="block text-[15px] font-medium mb-1.5">${escapeHtml(label)}</label>
        ${control}
        ${help ? `<p id="${id}-help" class="text-[13px] ink-3 mt-1.5" data-live="${id}">${help}</p>` : ''}
    </div>`;
}

function inputHtml(id, value, { type = 'text', attrs = '', disabled = false } = {}) {
    return `<input id="${id}" type="${type}" value="${escapeHtml(value)}" class="control w-full max-w-[360px]" aria-describedby="${id}-help" ${attrs} ${disabled ? 'disabled' : ''}>`;
}

/** What a control's value means, in one line. Used on render and on every keystroke. */
export function liveLine(id, value) {
    const n = Number(value);
    switch (id) {
        case 'set-window':
            return Number.isFinite(n) && n >= 60 && n <= 300
                ? `Entries can be fixed for ${n} seconds, then they count and are locked.`
                : 'Between 60 and 300 seconds.';
        case 'set-threshold': {
            const minor = Math.abs(toMinor(value) || 0);
            return minor
                ? `Spending of ${fmt(minor)} or more waits for a second trustee.`
                : 'Zero means nothing waits for approval.';
        }
        case 'set-idle':
            return Number.isFinite(n) && n >= 1 && n <= 240
                ? `Signed out after ${n} minute${n === 1 ? '' : 's'} with no activity. A warning shows a minute before.`
                : 'Between 1 and 240 minutes.';
        case 'set-backfill':
            return value === 'off'
                ? 'A missed month is sealed when the next entry is recorded.'
                : 'Missed months are sealed as soon as anyone opens Trea.';
        case 'set-code': {
            const c = CURRENCIES.find((x) => x.code === value);
            return c ? `Amounts show as ${c.symbol}1,234.00. Exports use ${c.code}.` : '';
        }
        default: return '';
    }
}

function organisationSection(org, readOnly) {
    const known = CURRENCIES.some((c) => c.code === org.currencyCode);
    const options = [...CURRENCIES, ...(known ? [] : [{ code: org.currencyCode, label: org.currencyCode }])];
    return `
        <h3 class="text-lg font-semibold mb-6">Organisation</h3>
        ${row('Name', inputHtml('set-orgname', org.orgName, { disabled: readOnly, attrs: 'maxlength="80"' }), 'Shown in the sidebar and on exports.', 'set-orgname')}
        ${row('Currency', `<select id="set-code" class="control w-full max-w-[360px]" aria-describedby="set-code-help" ${readOnly ? 'disabled' : ''}>
            ${options.map((c) => `<option value="${escapeHtml(c.code)}"${c.code === org.currencyCode ? ' selected' : ''}>${escapeHtml(c.label)}</option>`).join('')}
        </select>`, escapeHtml(liveLine('set-code', org.currencyCode)), 'set-code')}
        <div class="grid grid-cols-2 gap-4 max-w-[360px]">
            ${row('Symbol', inputHtml('set-symbol', org.currencySymbol, { disabled: readOnly, attrs: 'maxlength="4"' }), '', 'set-symbol')}
            ${row('Number format', inputHtml('set-locale', org.locale, { disabled: readOnly, attrs: 'maxlength="12"' }), '', 'set-locale')}
        </div>
        <p class="text-[13px] ink-3 -mt-2 mb-5">Picking a currency fills these in.</p>`;
}

function controlsSection(org, readOnly) {
    const seconds = Math.round((Math.max(org.correctionWindowMs ?? 60000, 60000)) / 1000);
    const threshold = String(toMajor(org.approvalThresholdMinor ?? 0));
    const idle = Math.round((org.idleTimeoutMs ?? 1800000) / 60000);
    const backfill = org.autoSnapshotOnOpen === false ? 'off' : 'on';
    return `
        <h3 class="text-lg font-semibold mb-6">Controls</h3>
        ${row('Correction window (seconds)', inputHtml('set-window', String(seconds), { type: 'number', attrs: 'min="60" max="300"', disabled: readOnly }), escapeHtml(liveLine('set-window', seconds)), 'set-window')}
        ${row('Approval threshold', inputHtml('set-threshold', threshold, { type: 'number', attrs: 'min="0" step="0.01"', disabled: readOnly }), escapeHtml(liveLine('set-threshold', threshold)), 'set-threshold')}
        ${row('Idle sign-out (minutes)', inputHtml('set-idle', String(idle), { type: 'number', attrs: 'min="1" max="240"', disabled: readOnly }), escapeHtml(liveLine('set-idle', idle)), 'set-idle')}
        ${row('Seal missed months when the app opens', `<select id="set-backfill" class="control w-full max-w-[360px]" aria-describedby="set-backfill-help" ${readOnly ? 'disabled' : ''}>
            <option value="on"${backfill === 'on' ? ' selected' : ''}>Yes</option>
            <option value="off"${backfill === 'off' ? ' selected' : ''}>No, wait for the next entry</option>
        </select>`, escapeHtml(liveLine('set-backfill', backfill)), 'set-backfill')}`;
}

/** The window's markup. `phoneList` shows the section list on its own (phones). */
export function renderWindow(section, { phoneList = false } = {}) {
    const org = { ...DEFAULT_SETTINGS, ...(state.org ?? {}) };
    const readOnly = !can('settings.manage');
    const current = sectionOrDefault(section);
    const sections = visibleSections();
    const isForm = current === 'organisation' || current === 'controls';

    const nav = `<nav class="settings-nav ${phoneList ? '' : 'max-md:hidden'} md:w-[200px] shrink-0 md:border-r border-[color:var(--hairline)] p-3 overflow-y-auto" aria-label="Settings sections">
        ${sections.map((s) => `<button type="button" data-action="settings:section" data-section="${s.id}"
            ${s.id === current && !phoneList ? 'aria-current="page"' : ''}
            class="w-full text-left min-h-[44px] px-3 rounded-[10px] text-[15px] flex items-center justify-between
                ${s.id === current && !phoneList ? 'bg-[color:var(--hairline)] font-medium' : 'ink-2 hover:bg-[color:var(--hairline)]'}">
            ${escapeHtml(s.label)}<span class="md:hidden ink-3" aria-hidden="true">›</span></button>`).join('')}
    </nav>`;

    const body = {
        organisation: () => organisationSection(org, readOnly),
        controls: () => controlsSection(org, readOnly),
        connections: renderConnectionsSection,
        keys: renderKeysSection,
        apps: renderAppsSection,
        passkeys: renderPasskeysSection
    }[current]();

    const foot = isForm
        ? (readOnly
            ? '<p class="text-[13px] ink-3">Only an owner can change these.</p>'
            : `<div class="flex justify-end"><button type="button" id="settings-save" data-action="settings:save" data-section="${current}" disabled
                class="min-h-[40px] px-4 rounded-[10px] bg-[color:var(--action-fill)] text-white font-medium hover:brightness-90 disabled:opacity-40 disabled:cursor-not-allowed">Save</button></div>`)
        : '';

    const content = `<div class="flex-1 min-w-0 min-h-0 flex flex-col ${phoneList ? 'max-md:hidden' : ''}">
        <button type="button" data-action="settings:list" class="md:hidden inline-flex items-center gap-1 min-h-[40px] px-5 pt-2 text-[13px] font-medium text-[color:var(--action-ink)]">${backIcon}Settings</button>
        <div id="settings-body" class="flex-1 overflow-y-auto px-5 md:px-8 py-5 md:py-6">${body}</div>
        ${foot ? `<div class="hairline-t px-5 md:px-8 py-3">${foot}</div>` : ''}
    </div>`;

    return `<div class="sheet surface-overlay" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <div class="flex items-center gap-3 px-5 py-3 hairline-b">
            <h2 id="settings-title" class="text-[15px] font-semibold">Settings</h2>
            ${state.session?.demo ? '<span class="text-[13px] ink-3 truncate">Demo: changes stay in this browser</span>' : ''}
            <button type="button" data-action="settings:close" class="icon-btn ml-auto" aria-label="Close settings">${closeIcon}</button>
        </div>
        <div class="flex-1 min-h-0 flex flex-col md:flex-row">${nav}${content}</div>
    </div>`;
}

/** The values a section's Save sends; only that section's fields. */
export function readSection(section, $) {
    if (section === 'organisation') {
        return {
            orgName: $('#set-orgname')?.value,
            currencySymbol: $('#set-symbol')?.value,
            currencyCode: $('#set-code')?.value,
            locale: $('#set-locale')?.value
        };
    }
    return {
        correctionWindowSeconds: $('#set-window')?.value,
        approvalThreshold: $('#set-threshold')?.value,
        idleTimeoutMinutes: $('#set-idle')?.value,
        autoSnapshotOnOpen: $('#set-backfill')?.value === 'on'
    };
}
