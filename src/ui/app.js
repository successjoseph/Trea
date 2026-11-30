/**
 * The application shell: routing, navigation, and every user action.
 *
 * All interaction is delegated from one listener on `[data-action]`, which is
 * why views can be re-rendered wholesale without leaking listeners and why no
 * generated markup ever needs an inline `onclick`.
 */
import { state } from '../core/state.js';
import { $, $$, mount, escapeHtml, onAction, initActionDelegation, debounce } from '../core/dom.js';
import { on, emit, EVENTS } from '../core/bus.js';
import { can, applyPermissionsToDom, basePermissions, ROLE_LABELS, PERMISSIONS, ROLES } from '../core/rbac.js';
import { fmt, toMajor } from '../core/money.js';
import { monthLabel, monthKey, dayKey, fmtDateTime } from '../core/time.js';

import { ok, err, warn, info, toast, confirmDialog, formDialog, secretDialog } from './toast.js';
import { initTheme, setPreference, cycleTheme, currentPreference } from './theme.js';
import { icon } from './icons.js';
import { initShortcuts, registerCommand, openPalette } from './shortcuts.js';
import { badge, button, card, sectionHeader } from './components.js';

import {
    createTransaction, correctTransaction, discardPending, reverseTransaction,
    approveTransaction, ValidationError, DEFAULT_CATEGORIES
} from '../data/transactions.js';
import { verifyChain } from '../data/audit.js';
import { takeManualSnapshot } from '../features/snapshots.js';
import { initPendingRuntime } from '../features/pending.js';
import { addMember, updateMember, archiveMember, changeUserRole, setPermissionOverrides, suspendUser, revokeUser, ASSIGNABLE_ROLES } from '../features/people.js';
import { createInvite, issuableRoles, listPasscodes, revokePasscode } from '../features/join.js';
import { saveBudget, deleteBudget, saveGoal, archiveGoal, saveRecurring, toggleRecurring, deleteRecurring, runDueRecurring, recordReconciliation, saveSettings } from '../features/records.js';
import { exportWorkbook, exportCsv, exportJson, exportMemberStatement } from '../features/exports.js';
import { parseCsv, validateRows, summarise, commitImport, downloadTemplate } from '../features/importer.js';
import { applyFilters, knownCategories, EMPTY_FILTERS } from '../features/search.js';
import { signOutNow, requireRecentAuth } from '../features/session.js';
import { resetDemo } from '../features/demo.js';
import { integrityReport, initDerivedState } from '../features/analytics.js';

import * as overview from './views/overview.js';
import * as ledgerView from './views/ledger.js';
import * as recordView from './views/record.js';
import * as membersView from './views/members.js';
import * as planningView from './views/planning.js';
import * as governanceView from './views/governance.js';
import * as accessView from './views/people.js';
import * as reportsView from './views/reports.js';
import * as settingsView from './views/settings.js';
import * as connectionsView from './views/connections.js';
import * as booksView from './views/books.js';
import * as taxView from './views/tax.js';
import * as payrollView from './views/payroll.js';
import * as invoicesView from './views/invoices.js';
import { registerBooksActions } from './booksActions.js';
import { registerAppsActions } from './appsActions.js';
import { createConnection, saveConnectionKeys, removeConnection, generateSecret } from '../features/connections.js';
import { createApiKey, revokeApiKey } from '../features/apiKeys.js';
import { API_SCOPES } from '../../shared/apiScopes.js';
import { providerById } from '../../shared/providers.js';

const VIEWS = [
    { id: 'overview', label: 'Overview', key: 'o', module: overview },
    { id: 'record', label: 'Record', key: 'n', module: recordView, perm: 'tx.create' },
    { id: 'ledger', label: 'Ledger', key: 'l', module: ledgerView },
    { id: 'members', label: 'Members', key: 'm', module: membersView },
    { id: 'planning', label: 'Planning', key: 'p', module: planningView },
    { id: 'reports', label: 'Reports', key: 'r', module: reportsView },
    { id: 'invoices', label: 'Invoices', key: 'i', module: invoicesView },
    { id: 'books', label: 'Books', key: 'b', module: booksView },
    { id: 'payroll', label: 'Payroll', key: 'y', module: payrollView, perm: 'payroll.manage' },
    { id: 'tax', label: 'Tax', key: 't', module: taxView },
    { id: 'governance', label: 'Governance', key: 'g', module: governanceView },
    { id: 'access', label: 'Access', key: 'a', module: accessView }
];

// The sidebar's groups. Settings is not a page: it opens as a window.
const NAV_GROUPS = [
    [null, ['overview']],
    ['Money', ['record', 'ledger', 'planning', 'reports']],
    ['Books', ['invoices', 'books', 'payroll', 'tax']],
    ['People', ['members', 'access']],
    ['Oversight', ['governance']]
];

// Aliases so an alert can say `view: 'budgets'` without knowing the layout.
const VIEW_ALIASES = {
    budgets: 'planning/budgets', goals: 'planning/goals', recurring: 'planning/recurring',
    approvals: 'governance/approvals', audit: 'governance/audit', snapshots: 'reports/month-end',
    reconcile: 'reports/reconciliation', transactions: 'ledger'
};

/** '#planning/goals?x=1' becomes { id: 'planning', sub: 'goals', query: 'x=1' }. */
function parseTarget(target) {
    const [pathPart, query] = String(target).split('?');
    const [id, ...rest] = pathPart.split('/');
    return { id, sub: rest.length ? decodeURIComponent(rest.join('/')) : null, query };
}

let importCandidates = [];

/* ------------------------------------------------------------- Rendering */

/**
 * Render a view without touching browser history. Used both for the initial
 * page load and as the single handler for every `hashchange` - whether that
 * change came from a nav click, the back/forward buttons, or someone editing
 * the URL by hand. Keeping history changes and rendering in one place is what
 * makes the back button work: it never needs a second code path.
 */
function applyView(target) {
    const { id, sub, query } = parseTarget(target);
    // Settings and Connections are a window, not a page. An old link to either
    // opens the window over whatever page is showing.
    if (id === 'settings' || id === 'connections') {
        history.replaceState(history.state, '', '#' + (state.ui.view ?? 'overview') + (state.ui.sub ? '/' + encodeURIComponent(state.ui.sub) : ''));
        if (!$('#view-root')?.children.length) applyView(state.ui.view ?? 'overview');
        openSettings(id === 'connections' ? 'connections' : sub);
        return null;
    }
    if (id === 'ledger' && query !== undefined) state.ui.filters = ledgerView.filtersFromQuery(query);
    const requested = VIEWS.find((v) => v.id === id) ?? VIEWS[0];
    if (requested.perm && !can(requested.perm)) {
        warn('You do not have access to that section.');
        // Fall back to whatever was already showing rather than a blank view,
        // and correct the URL to match so a later back/forward stays sane.
        const fallback = VIEWS.find((v) => v.id === state.ui.view) ?? VIEWS[0];
        if (location.hash !== '#' + fallback.id) location.hash = fallback.id;
        return fallback;
    }
    state.ui.view = requested.id;
    state.ui.sub = requested.id === id ? sub : null;
    // Each page with sections reopens on the section last used on this device.
    const subKey = 'trea:section:' + requested.id;
    try {
        if (state.ui.sub) localStorage.setItem(subKey, state.ui.sub);
        else if (requested.id !== 'members' && requested.id !== 'ledger') state.ui.sub = localStorage.getItem(subKey) || null;
    } catch { /* storage blocked: start on the first section */ }
    renderCurrentView();
    emit(EVENTS.VIEW_CHANGED, requested.id);
    setDrawer(false);
    return requested;
}

/**
 * Go to a view. Setting `location.hash` (rather than `history.replaceState`)
 * is what gives every navigation a real back-button entry - the browser
 * treats a hash assignment as an ordinary navigation, pushes a history entry
 * for it on its own, and fires `hashchange`, which `applyView` is listening
 * for. `navigate` itself never renders directly, so a click and pressing the
 * back button both end up going through the exact same path.
 */
export function navigate(target) {
    const resolved = VIEW_ALIASES[target] ?? target;
    const { id, sub } = parseTarget(resolved);
    if (id === 'settings' || id === 'connections') {
        openSettings(id === 'connections' ? 'connections' : sub);
        return;
    }
    closePanel();
    if (location.hash === '#' + resolved) {
        // Already there (e.g. clicking the current nav item again) - no hash
        // change will fire, so render directly instead of doing nothing.
        applyView(resolved);
        return;
    }
    const requested = VIEWS.find((v) => v.id === id) ?? VIEWS[0];
    if (requested.perm && !can(requested.perm)) {
        warn('You do not have access to that section.');
        return;
    }
    location.hash = resolved;
}

export function renderCurrentView() {
    const view = VIEWS.find((v) => v.id === state.ui.view) ?? VIEWS[0];
    const root = $('#view-root');
    if (!root) return;
    root.innerHTML = `<div class="view-wrap"><div id="pending-strip">${overview.renderPendingStrip()}</div>${view.module.render()}</div>`;
    // Only a new page starts at the top; re-rendering the same one keeps the place.
    const place = view.id + '/' + (state.ui.sub ?? '');
    if (place !== lastPlace) root.scrollTop = 0;
    lastPlace = place;
    // Keep the ledger's filters in the address without adding history entries.
    if (view.id === 'ledger') {
        const hash = ledgerView.filtersToHash();
        if (location.hash !== hash) history.replaceState(null, '', hash);
    }
    renderSidebar();
    renderHeader();
    applyPermissionsToDom(root);
    if (settingsOpen() && !settingsDirty) renderSettingsWindow();
}

let lastPlace = '';

/* ------------------------------------------------------------- Sidebar */

const isPhone = () => window.matchMedia('(max-width: 767px)').matches;
const isRail = () => document.documentElement.dataset.sidebar === 'rail' && !isPhone();

function setSidebar(mode) {
    document.documentElement.dataset.sidebar = mode;
    try { localStorage.setItem('trea:sidebar', mode); } catch { /* storage blocked; lasts for this page */ }
    hideTip();
    renderSidebar();
}

function setDrawer(open) {
    hideTip();
    if (open) document.documentElement.dataset.drawer = 'open';
    else delete document.documentElement.dataset.drawer;
    $('#hamburger-btn')?.setAttribute('aria-expanded', String(open));
    if (open) $('#sidebar .nav-item[aria-current="page"], #sidebar .nav-item')?.focus();
}

const THEMES = [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']];

function renderSidebar() {
    const side = $('#sidebar');
    if (!side) return;
    const rail = document.documentElement.dataset.sidebar === 'rail';
    const pref = currentPreference();
    const pendingNote = state.totals.pendingCount
        ? `${fmt(state.totals.pendingMinor, { showSign: true })} waiting is not included`
        : 'Every entry counted';

    side.innerHTML = `
        <div class="side-top">
            <button class="icon-btn side-toggle" data-action="sidebar:toggle" data-tip="${rail ? 'Expand sidebar' : 'Collapse sidebar'} (Ctrl+B)"
                aria-label="${rail ? 'Expand sidebar' : 'Collapse sidebar'}" aria-expanded="${String(!rail)}" aria-controls="sidebar-nav">${icon('panel')}</button>
            <span class="side-brand">Trea</span>
            <span id="header-balance" class="side-balance" title="Balance · ${escapeHtml(pendingNote)}" aria-label="Balance ${escapeHtml(fmt(state.totals.balanceMinor))}">${escapeHtml(fmt(state.totals.balanceMinor))}</span>
            <button class="icon-btn menu-btn ml-auto" data-action="drawer:close" aria-label="Close menu">${icon('close')}</button>
        </div>

        <nav id="sidebar-nav" class="nav" aria-label="Sections">
            ${NAV_GROUPS.map(([group, ids]) => {
                const items = ids.map((id) => VIEWS.find((v) => v.id === id)).filter((v) => v && (!v.perm || can(v.perm)));
                if (!items.length) return '';
                return `${group ? `<p class="nav-group" role="presentation">${escapeHtml(group)}</p>` : ''}${items.map((v) => `
                <button class="nav-item" data-action="nav" data-target="${v.id}" data-tip="${escapeHtml(v.label)}"
                    ${state.ui.view === v.id ? 'aria-current="page"' : ''}>
                    ${icon(v.id)}<span class="nav-label">${escapeHtml(v.label)}</span><kbd class="nav-key">${v.key}</kbd>
                </button>`).join('')}`;
            }).join('')}
            ${can('settings.manage') ? `<button class="nav-item" data-action="settings:open" data-section="connections" data-tip="Connections (C)" aria-haspopup="dialog">
                ${icon('connections')}<span class="nav-label">Connections</span><kbd class="nav-key">c</kbd>
            </button>` : ''}
            <button class="nav-item" data-action="settings:open" data-tip="Settings (S)" aria-haspopup="dialog">
                ${icon('settings')}<span class="nav-label">Settings</span><kbd class="nav-key">s</kbd>
            </button>
        </nav>

        <div class="side-foot">
            ${state.session?.demo ? `<button class="foot-row" data-action="demo:reset" data-tip="Reset demo data" aria-label="Reset demo data">
                ${icon('reset')}<span class="foot-label">Reset demo data</span>
            </button>` : ''}
            <div class="foot-pair">
            <button class="foot-row" data-action="signout" data-tip="Sign out" aria-label="Sign out">
                ${icon('signout')}<span class="foot-label">Sign out</span>
            </button>
            <div class="theme-switch" role="group" aria-label="Theme">
                ${THEMES.map(([id, label]) => `<button class="icon-btn" data-action="theme:set" data-pref="${id}" aria-pressed="${String(pref === id)}"
                    aria-label="${label} theme" data-tip="${label}">${icon(id === 'system' ? 'system' : id === 'light' ? 'sun' : 'moon')}</button>`).join('')}
            </div>
            </div>
            <p class="foot-label text-[12px] ink-3 px-3 pt-2"><a href="/terms.html" target="_blank" rel="noopener" class="hover:underline">Terms</a> · <a href="/privacy.html" target="_blank" rel="noopener" class="hover:underline">Privacy</a></p>
        </div>`;
}

/* Tooltips for the icon rail: shown on hover and keyboard focus. */
let tipNode = null;
function showTip(target) {
    if (!isRail() || !target?.dataset.tip) return;
    hideTip();
    const box = target.getBoundingClientRect();
    tipNode = document.createElement('div');
    tipNode.className = 'tip';
    tipNode.setAttribute('role', 'tooltip');
    tipNode.textContent = target.dataset.tip;
    document.body.appendChild(tipNode);
    tipNode.style.left = (box.right + 10) + 'px';
    tipNode.style.top = (box.top + box.height / 2 - tipNode.offsetHeight / 2) + 'px';
}
function hideTip() { tipNode?.remove(); tipNode = null; }

function wireSidebar() {
    const side = $('#sidebar');
    side?.addEventListener('mouseover', (e) => showTip(e.target.closest('[data-tip]')));
    side?.addEventListener('mouseout', (e) => { if (!e.relatedTarget?.closest?.('[data-tip]')) hideTip(); });
    side?.addEventListener('focusin', (e) => showTip(e.target.closest('[data-tip]')));
    side?.addEventListener('focusout', hideTip);
    window.addEventListener('resize', hideTip);
    document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'b') {
            e.preventDefault();
            if (isPhone()) setDrawer(document.documentElement.dataset.drawer !== 'open');
            else setSidebar(isRail() ? 'open' : 'rail');
        } else if (e.key === 'Escape' && document.documentElement.dataset.drawer === 'open') {
            setDrawer(false);
            $('#hamburger-btn')?.focus();
        }
    });
}

function renderHeader() {
    const session = state.session;
    if (!session) return;

    const alertCount = state.alerts.filter((a) => a.level !== 'info').length;
    mount('#welcome-msg', '');
    const node = $('#welcome-msg');
    if (node) {
        node.innerHTML = `
            <span class="font-semibold truncate">${escapeHtml(session.name)}</span>
            ${badge(ROLE_LABELS[session.role] ?? session.role, 'neutral')}
            ${session.demo ? badge('Demo', 'neutral') : ''}`;
    }
    renderAlertDock();
}

/* ------------------------------------------------------- Settings window */

let settingsSection = null;
let settingsDirty = false;
let settingsPhoneList = false;
let settingsReturnFocus = null;
let settingsPushed = false;

const settingsOpen = () => Boolean($('#settings-window'));
const settingsFromUrl = () => new URLSearchParams(location.search).get('settings');

function settingsUrl(section) {
    const params = new URLSearchParams(location.search);
    if (section) params.set('settings', section); else params.delete('settings');
    const query = params.toString();
    return location.pathname + (query ? '?' + query : '') + location.hash;
}

function renderSettingsWindow() {
    const overlay = $('#settings-window');
    if (!overlay) return;
    const focusedId = document.activeElement?.closest?.('#settings-window') ? document.activeElement.id : null;
    overlay.innerHTML = settingsView.renderWindow(settingsSection, { phoneList: settingsPhoneList });
    applyPermissionsToDom(overlay);
    if (focusedId) $('#' + focusedId)?.focus();
}

function openSettings(section = null, { push = true } = {}) {
    if (!state.session) return;
    const resolved = settingsView.sectionOrDefault(section);
    settingsPhoneList = isPhone() && !section;
    if (settingsOpen()) {
        if (resolved !== settingsSection) { settingsSection = resolved; settingsDirty = false; }
        history.replaceState({ settings: true }, '', settingsUrl(settingsSection));
        renderSettingsWindow();
        return;
    }
    closePanel();
    setAlertsOpen(false);
    setDrawer(false);
    settingsSection = resolved;
    settingsDirty = false;
    settingsReturnFocus = document.activeElement;
    if (push) { history.pushState({ settings: true }, '', settingsUrl(settingsSection)); settingsPushed = true; }
    const overlay = document.createElement('div');
    overlay.id = 'settings-window';
    overlay.className = 'fixed inset-0 z-[90] bg-black/60 flex items-center justify-center p-4';
    overlay.addEventListener('click', (e) => { if (e.target === overlay) closeSettings(); });
    overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeSettings(); } });
    overlay.addEventListener('input', onSettingsInput);
    overlay.addEventListener('change', onSettingsInput);
    document.body.appendChild(overlay);
    renderSettingsWindow();
    (overlay.querySelector('[aria-current="page"]') ?? overlay.querySelector('[data-action="settings:section"]'))?.focus();
}

async function closeSettings({ fromHistory = false } = {}) {
    if (!settingsOpen()) return;
    if (settingsDirty && !fromHistory) {
        const yes = await confirmDialog({ title: 'Discard your changes?', body: 'They have not been saved.', confirmLabel: 'Discard', tone: 'danger' });
        if (!yes) return;
    }
    $('#settings-window')?.remove();
    settingsDirty = false;
    if (!fromHistory) {
        if (settingsPushed && history.state?.settings) history.back();
        else history.replaceState(null, '', settingsUrl(null));
    }
    settingsPushed = false;
    if (settingsReturnFocus?.isConnected) settingsReturnFocus.focus();
    settingsReturnFocus = null;
    renderCurrentView();
}

function onSettingsInput(event) {
    const node = event.target;
    if (!node?.id?.startsWith('set-')) return;
    if (node.id === 'set-code' && event.type === 'change') {
        const c = settingsView.CURRENCIES.find((x) => x.code === node.value);
        if (c) {
            const symbol = $('#set-symbol'); const locale = $('#set-locale');
            if (symbol) symbol.value = c.symbol;
            if (locale) locale.value = c.locale;
        }
    }
    const live = document.querySelector(`[data-live="${node.id}"]`);
    const line = settingsView.liveLine(node.id, node.value);
    if (live && line) live.textContent = line;
    settingsDirty = true;
    const save = $('#settings-save');
    if (save) save.disabled = false;
}

async function switchSettingsSection(section) {
    if (settingsDirty && section !== settingsSection) {
        const yes = await confirmDialog({ title: 'Discard your changes?', body: 'They have not been saved.', confirmLabel: 'Discard', tone: 'danger' });
        if (!yes) return;
    }
    settingsSection = settingsView.sectionOrDefault(section);
    settingsDirty = false;
    settingsPhoneList = false;
    history.replaceState({ settings: true }, '', settingsUrl(settingsSection));
    renderSettingsWindow();
    $('#settings-body')?.querySelector('input, select, button')?.focus();
}

/* ----------------------------------------------------------- Panels */

let panelReturnFocus = null;

/** One dialog over the page for a row's details (a person, an audit entry, a key). */
function openPanel(markup, trigger = null) {
    if (!markup) return warn('That item is gone.');
    let overlay = $('#panel-dialog');
    if (!overlay) {
        panelReturnFocus = trigger ?? document.activeElement;
        overlay = document.createElement('div');
        overlay.id = 'panel-dialog';
        overlay.className = 'fixed inset-0 z-[100] bg-black/60 flex justify-center p-4 overflow-y-auto';
        overlay.addEventListener('click', (e) => { if (e.target === overlay) closePanel(); });
        overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closePanel(); } });
        document.body.appendChild(overlay);
    }
    overlay.innerHTML = markup;
    applyPermissionsToDom(overlay);
    overlay.querySelector('[data-action="panel:close"]')?.focus();
}

function closePanel() {
    const overlay = $('#panel-dialog');
    if (!overlay) return;
    overlay.remove();
    if (panelReturnFocus?.isConnected) panelReturnFocus.focus();
    panelReturnFocus = null;
}

/* ------------------------------------------------------------ ! button */

const ALERT_ORDER = { critical: 0, warn: 1, info: 2 };
const ALERT_TONE = { critical: 'danger', warn: 'pending', info: 'info' };
const FIX_LABEL = {
    ledger: 'Open ledger', planning: 'Open', 'governance/approvals': 'Review', governance: 'Open',
    members: 'See', reports: 'Open', settings: 'Open settings'
};
const fixLabel = (target) => FIX_LABEL[target] ?? FIX_LABEL[String(target).split('/')[0]] ?? 'Open';
let alertsOpen = false;

/** Everything that needs a look, in one fixed button. Hidden when nothing is pending. */
function renderAlertDock() {
    let dock = document.getElementById('alert-dock');
    if (!dock) {
        dock = document.createElement('div');
        dock.id = 'alert-dock';
        dock.className = 'alert-dock';
        document.body.appendChild(dock);
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && alertsOpen) { setAlertsOpen(false); $('#alert-btn')?.focus(); }
        });
        document.addEventListener('click', (e) => {
            if (alertsOpen && e.target.isConnected && !e.target.closest('#alert-dock')) setAlertsOpen(false);
        });
    }
    const alerts = (state.session ? state.alerts : [])
        .slice()
        .sort((a, b) => (ALERT_ORDER[a.level] ?? 3) - (ALERT_ORDER[b.level] ?? 3));
    if (!alerts.length) { alertsOpen = false; dock.innerHTML = ''; return; }

    const urgent = alerts.some((a) => a.level === 'critical');
    dock.innerHTML = `
        ${alertsOpen ? `<div id="alert-panel" class="alert-panel surface-overlay" role="dialog" aria-label="Needs a look">
            <p class="text-sm font-semibold px-4 pt-4 pb-2">Needs a look</p>
            <ul>${alerts.map((a) => `<li class="hairline-t px-4 py-3 flex items-start gap-3">
                <span class="mt-1.5 w-2 h-2 rounded-full shrink-0 ${a.level === 'critical' ? 'bg-rose-500' : a.level === 'warn' ? 'bg-amber-500' : 'bg-[color:var(--action)]'}" aria-hidden="true"></span>
                <div class="min-w-0 flex-1">
                    <p class="text-[15px] font-medium">${escapeHtml(a.title)}</p>
                    <p class="text-[13px] ink-3 mt-0.5">${escapeHtml(a.body)}</p>
                </div>
                ${a.view ? button(fixLabel(a.view), { action: 'alert:go', data: { target: a.view }, tone: 'ghost', size: 'sm' }) : ''}
            </li>`).join('')}</ul>
        </div>` : ''}
        <button id="alert-btn" type="button" class="alert-btn" data-action="alert:toggle"
            aria-expanded="${String(alertsOpen)}" aria-controls="alert-panel"
            aria-label="${alerts.length} thing${alerts.length === 1 ? '' : 's'} need${alerts.length === 1 ? 's' : ''} a look">
            <span aria-hidden="true" class="text-lg font-bold leading-none">!</span>
            <span class="alert-count" style="background:${urgent ? '#e11d48' : '#f59e0b'};color:${urgent ? '#fff' : '#111'}" aria-hidden="true">${alerts.length}</span>
        </button>`;
}

function setAlertsOpen(open) {
    alertsOpen = open;
    renderAlertDock();
    if (open) $('#alert-panel button')?.focus();
}

/** Re-render only the pending strip, so a ticking countdown is cheap. */
function refreshPendingStrip() {
    const host = $('#pending-strip');
    if (!host) return;
    host.innerHTML = overview.renderPendingStrip();
    applyPermissionsToDom(host);
}

/* ---------------------------------------------------------------- Errors */

/** Domain errors are the user's problem to fix; anything else is ours. */
function handle(error) {
    if (error instanceof ValidationError) {
        warn(error.message);
        return;
    }
    if (error?.code === 'permission-denied') {
        err('The database rejected that. Your role does not permit it.');
        return;
    }
    console.error('[app]', error);
    err(error?.message ?? 'Something went wrong. Check the console for details.');
}

async function run(fn) {
    try {
        await fn();
    } catch (error) {
        handle(error);
    }
}

/* -------------------------------------------------------------- Actions */

function registerActions() {
    registerBooksActions({ openPanel, closePanel, run, renderCurrentView });
    registerAppsActions({ openPanel, closePanel, run });
    onAction('nav', ({ target }) => navigate(target));
    onAction('signout', () => run(async () => {
        if (state.session?.demo) return location.reload();
        const yes = await confirmDialog({ title: 'Sign out?', body: 'You can sign back in at any time.', confirmLabel: 'Sign out' });
        if (yes) await signOutNow();
    }));
    onAction('theme:set', ({ pref }) => { setPreference(pref); renderCurrentView(); });
    onAction('overview:chart', ({ mode }) => { overview.setChartMode(mode); renderCurrentView(); });
    onAction('alert:toggle', () => setAlertsOpen(!alertsOpen));
    onAction('alert:go', ({ target }) => { setAlertsOpen(false); navigate(target); });
    onAction('sidebar:toggle', () => setSidebar(isRail() ? 'open' : 'rail'));
    onAction('drawer:open', () => setDrawer(true));
    onAction('drawer:close', () => setDrawer(false));
    onAction('theme:cycle', () => { const next = cycleTheme(); info(`Theme: ${next}`); renderCurrentView(); });
    onAction('palette', () => openPalette());
    onAction('demo:reset', () => run(async () => {
        const yes = await confirmDialog({
            title: 'Reset the demo?', tone: 'danger',
            body: 'This wipes the sandbox in this browser and reseeds a year of sample data. Nothing outside this browser is touched.',
            confirmLabel: 'Reset'
        });
        if (!yes) return;
        resetDemo();
        ok('Demo reset.');
        renderCurrentView();
    }));

    /* --- transactions --- */
    onAction('tx:create', ({ type }, trigger) => run(async () => {
        trigger.disabled = true;
        try {
            const result = await createTransaction(recordView.readForm(type));
            recordView.clearForm(type);
            if (result.sealedMonths?.length) {
                toast(`${result.sealedMonths.map(monthLabel).join(' and ')} sealed automatically before this entry.`, 'info', 7000);
            }
            ok(`${recordView.typeLabel(type)} recorded.`);
            renderCurrentView();
            $('#rec-amount')?.focus();
        } finally {
            trigger.disabled = false;
        }
    }));

    onAction('tx:correct', ({ id }) => run(async () => {
        closeEntryDialog();
        const tx = state.transactions.find((t) => t.id === id);
        if (!tx) return warn('That entry is gone.');
        const values = await formDialog({
            title: 'Correct this entry',
            submitLabel: 'Save correction',
            fields: [
                { name: 'amount', label: 'Amount', type: 'number', value: String(Math.abs(toMajor(tx.amountMinor ?? 0))), required: true },
                { name: 'reason', label: 'Reason / description', value: tx.reason ?? '' },
                { name: 'category', label: 'Category', type: 'select', value: tx.category ?? '', options: knownCategories(DEFAULT_CATEGORIES).map((c) => ({ value: c, label: c })) },
                { name: 'note', label: 'Note', type: 'textarea', value: tx.note ?? '', hint: 'The window does not restart when you save - it runs from when the entry was first published.' }
            ]
        });
        if (!values) return;
        await correctTransaction(id, values);
        ok('Corrected. Still held out of the balance until the window closes.');
        refreshPendingStrip();
    }));

    onAction('tx:discard', ({ id }) => run(async () => {
        closeEntryDialog();
        const yes = await confirmDialog({
            title: 'Discard this entry?', tone: 'danger',
            body: 'It never reached the balance, so nothing needs unwinding. It will be removed and the discard recorded in the audit log.',
            confirmLabel: 'Discard'
        });
        if (!yes) return;
        await discardPending(id);
        ok('Discarded before it counted.');
        refreshPendingStrip();
    }));

    onAction('tx:reverse', ({ id }) => run(async () => {
        closeEntryDialog();
        const tx = state.transactions.find((t) => t.id === id);
        const values = await formDialog({
            title: 'Reverse this entry',
            submitLabel: 'Post reversal',
            fields: [{
                name: 'reason', label: 'Why is this being reversed?', required: true, type: 'textarea',
                hint: `The original ${fmt(tx?.amountMinor ?? 0, { showSign: true })} stays on the ledger. An equal and opposite entry is posted so the pair nets to zero.`
            }]
        });
        if (!values) return;
        await reverseTransaction(id, values.reason);
        ok('Reversal posted.');
        renderCurrentView();
    }));

    onAction('tx:approve', ({ id }) => run(async () => {
        closeEntryDialog();
        const tx = state.transactions.find((t) => t.id === id);
        const yes = await confirmDialog({
            title: 'Approve this spend?',
            body: `${fmt(tx?.amountMinor ?? 0)} - ${tx?.reason ?? ''}. Approving releases it into the balance.`,
            confirmLabel: 'Approve'
        });
        if (!yes) return;
        await approveTransaction(id);
        ok('Approved and released.');
        renderCurrentView();
    }));

    /* --- snapshots --- */
    onAction('snapshot:manual', () => run(async () => {
        const snap = await takeManualSnapshot();
        ok(`Checkpoint saved for ${monthLabel(snap.monthKey)} at ${fmt(snap.closingBalanceMinor)}.`);
        renderCurrentView();
    }));

    /* --- members --- */
    onAction('member:new', () => run(async () => {
        const values = await formDialog({
            title: 'Add member',
            submitLabel: 'Add member',
            fields: [
                { name: 'email', label: 'Email', type: 'email', required: true, hint: 'Email is the identifier.' },
                { name: 'name', label: 'Full name', required: true },
                { name: 'duesMonthly', label: 'Monthly dues', type: 'number', hint: 'Optional.' }
            ]
        });
        if (!values) return;
        await addMember(values);
        ok('Member added.');
        renderCurrentView();
    }));
    onAction('members:archived', () => { membersView.toggleArchived(); renderCurrentView(); });

    onAction('member:edit', ({ email }) => run(async () => {
        const member = state.members.find((m) => (m.email ?? m.id) === email);
        const values = await formDialog({
            title: 'Edit member',
            fields: [
                { name: 'name', label: 'Full name', value: member?.name ?? '', required: true },
                { name: 'duesMonthly', label: 'Monthly dues', type: 'number', value: String(toMajor(member?.duesMonthlyMinor ?? 0)) },
                { name: 'status', label: 'Status', type: 'select', value: member?.status ?? 'active', options: [{ value: 'active', label: 'Active' }, { value: 'archived', label: 'Archived' }] }
            ]
        });
        if (!values) return;
        await updateMember(email, values);
        ok('Member updated.');
        renderCurrentView();
    }));

    onAction('member:archive', ({ email }) => run(async () => {
        const hasHistory = state.transactions.some((tx) => tx.userId === email);
        const yes = await confirmDialog({
            title: hasHistory ? 'Archive this member?' : 'Remove this member?',
            tone: 'danger',
            body: hasHistory
                ? 'They have transactions, so their ledger history is kept and they are simply hidden from pickers. Deleting them would silently change historical totals.'
                : 'They have no transactions, so the record can be removed outright.',
            confirmLabel: hasHistory ? 'Archive' : 'Remove'
        });
        if (!yes) return;
        const outcome = await archiveMember(email);
        ok(outcome === 'archived' ? 'Member archived; ledger history kept.' : 'Member removed.');
        if (outcome === 'archived') renderCurrentView(); else navigate('members');
    }));

    onAction('member:statement', ({ email }) => run(() => exportMemberStatement(email)));

    /* --- budgets, goals, recurring --- */
    onAction('budget:new', () => run(() => budgetDialog()));
    onAction('budget:edit', ({ id }) => run(() => budgetDialog(state.budgets.find((b) => b.id === id))));
    onAction('budget:delete', ({ id }) => run(() => deleteBudgetFlow(id)));

    onAction('goal:new', () => run(() => goalDialog()));
    onAction('goal:edit', ({ id }) => run(() => goalDialog(state.goals.find((g) => g.id === id))));
    onAction('goal:archived', () => { planningView.toggleArchivedGoals(); renderCurrentView(); });
    onAction('goal:archive', ({ id }) => run(() => archiveGoalFlow(id)));

    onAction('recurring:new', () => run(() => recurringDialog()));
    onAction('recurring:edit', ({ id }) => run(() => recurringDialog(state.recurring.find((r) => r.id === id))));
    onAction('recurring:toggle', ({ id, active }) => run(async () => {
        await toggleRecurring(id, active === '1');
        renderCurrentView();
    }));
    onAction('recurring:delete', ({ id }) => run(() => deleteRecurringFlow(id)));
    onAction('recurring:run', () => run(async () => {
        const created = await runDueRecurring();
        ok(created.length ? `${created.length} recurring entr${created.length === 1 ? 'y' : 'ies'} recorded.` : 'Nothing was due.');
        renderCurrentView();
    }));

    /* --- reconciliation --- */
    onAction('reconcile:new', () => run(async () => {
        const values = await formDialog({
            title: 'Record reconciliation',
            submitLabel: 'Record',
            fields: [
                { name: 'statementBalance', label: 'Balance on the statement', type: 'number', required: true, hint: `The ledger says ${fmt(state.totals.balanceMinor)}.` },
                { name: 'asOf', label: 'As of', type: 'date', value: dayKey() },
                { name: 'note', label: 'Note', hint: 'Optional, such as the bank and page.' }
            ]
        });
        if (!values) return;
        const result = await recordReconciliation({ statementBalance: values.statementBalance, asOf: values.asOf || dayKey(), note: values.note });
        if (result.diffMinor === 0) ok('Reconciled. The ledger and the bank agree.');
        else warn(`Recorded a ${fmt(Math.abs(result.diffMinor))} difference.`);
        renderCurrentView();
    }));
    onAction('reconcile:record', () => run(async () => {
        const result = await recordReconciliation({
            statementBalance: $('#recon-balance')?.value,
            asOf: $('#recon-date')?.value || dayKey(),
            note: $('#recon-note')?.value
        });
        if (result.diffMinor === 0) ok('Reconciled - the ledger and the bank agree.');
        else warn(`Recorded a ${fmt(Math.abs(result.diffMinor))} discrepancy.`);
        renderCurrentView();
    }));

    /* --- data --- */
    onAction('export:workbook', () => run(() => exportWorkbook()));
    onAction('export:csv', () => run(() => exportCsv()));
    onAction('export:json', () => run(() => exportJson()));
    onAction('export:csv-filtered', () => run(() => exportCsv(applyFilters())));
    onAction('import:template', () => downloadTemplate());
    onAction('import:commit', () => run(async () => {
        const summary = summarise(importCandidates);
        const yes = await confirmDialog({
            title: `Import ${summary.valid} rows?`,
            body: `Net effect ${summary.netLabel} across ${summary.months.length} month(s). Each row gets its own correction window and audit entry.`,
            confirmLabel: 'Import',
            typeToConfirm: summary.valid > 50 ? 'IMPORT' : null
        });
        if (!yes) return;
        const result = await commitImport(importCandidates, {
            onProgress: (done, total) => {
                const node = $('#import-progress');
                if (node) node.textContent = `Importing ${done} of ${total}…`;
            }
        });
        importCandidates = [];
        if (result.failed.length) warn(`${result.created} imported, ${result.failed.length} rejected.`);
        else ok(`${result.created} transactions imported.`);
        renderCurrentView();
    }));
    onAction('import:cancel', () => { importCandidates = []; const node = $('#import-preview'); if (node) node.innerHTML = ''; });

    /* --- governance --- */
    onAction('audit:verify', () => run(async () => {
        const host = $('#audit-verify-result');
        if (host) host.innerHTML = '<p class="text-[13px] ink-3 mb-4">Checking every hash…</p>';
        const result = await verifyChain();
        if (host) {
            host.innerHTML = `<p class="text-[15px] mb-4 flex items-center gap-2">
                <span class="w-2 h-2 rounded-full shrink-0 ${result.ok ? 'bg-[color:var(--status)]' : 'bg-rose-500'}" aria-hidden="true"></span>
                <span><strong class="font-semibold">${result.ok ? 'Chain intact.' : `Chain broken at #${escapeHtml(String(result.brokenAt))}.`}</strong>
                <span class="ink-2">${escapeHtml(result.reason)}</span></span></p>`;
        }
        (result.ok ? ok : err)(result.ok ? 'Audit chain verified.' : 'Audit chain is broken.');
    }));

    onAction('integrity:run', () => run(async () => {
        const report = integrityReport();
        renderCurrentView();
        (report.clean ? ok : warn)(report.clean
            ? `No problems across ${report.checked} transactions.`
            : `${report.findings.length} finding${report.findings.length === 1 ? '' : 's'} to review.`);
    }));

    onAction('audit:open', ({ seq }, trigger) => openPanel(governanceView.renderAuditDialog(seq), trigger));
    onAction('audit:fold', ({ month }) => {
        governanceView.toggleAuditMonth(month);
        renderCurrentView();
        $(`[data-action="audit:fold"][data-month="${month}"]`)?.focus();
    });
    onAction('panel:close', () => closePanel());

    /* --- access control --- */
    onAction('person:open', ({ email }, trigger) => openPanel(accessView.renderPersonDialog(email), trigger));
    onAction('passcode:open', ({ hash }, trigger) => openPanel(accessView.renderPasscodeDialog(hash), trigger));
    onAction('access:mine', (_, trigger) => openPanel(accessView.renderMineDialog(), trigger));
    onAction('access:compare', (_, trigger) => openPanel(accessView.renderCompareDialog(), trigger));
    onAction('access:expired', () => { accessView.toggleExpired(); renderCurrentView(); });
    onAction('person:save', ({ email }) => run(async () => {
        const person = state.roles.find((r) => (r.email ?? r.id) === email);
        if (!person) return warn('That person no longer has access.');
        const role = $('#person-role')?.value ?? person.role;
        const base = new Set(basePermissions(role));
        const grants = [], denies = [];
        for (const box of document.querySelectorAll('#panel-dialog [data-perm-key]')) {
            const key = box.dataset.permKey;
            if (box.checked && !base.has(key)) grants.push(key);
            if (!box.checked && base.has(key)) denies.push(key);
        }
        const sameList = (a, b) => [...a].sort().join() === [...b].sort().join();
        const roleChanged = role !== person.role;
        const permsChanged = !sameList(grants, person.grants ?? []) || !sameList(denies, person.denies ?? []);
        if (!roleChanged && !permsChanged) return closePanel();
        if (roleChanged && !await requireRecentAuth('Confirm it is you before changing a role.')) return;
        closePanel();
        if (roleChanged) await changeUserRole(email, role);
        if (permsChanged) await setPermissionOverrides(email, { grants, denies });
        ok('Access updated.');
        renderCurrentView();
    }));

    onAction('people:invite', () => run(async () => {
        if (!await requireRecentAuth('Confirm it is you before issuing an invite.')) return;
        const options = issuableRoles(state.session.role);
        if (options.length === 0) return warn('Your role cannot invite anyone.');
        const values = await formDialog({
            title: 'Invite someone',
            submitLabel: 'Create passcode',
            fields: [
                { name: 'email', label: 'Their email address', type: 'email', required: true, hint: 'The passcode only works for this address. They must sign in with it and verify it.' },
                {
                    name: 'role', label: 'Role', type: 'select', value: options[options.length - 1],
                    options: options.map((r) => ({ value: r, label: ROLE_LABELS[r] })),
                    hint: 'You can only offer roles below your own.'
                }
            ]
        });
        if (!values) return;
        const invite = await createInvite(values);
        showPasscodeDialog(invite);
        await refreshPasscodes();
        renderCurrentView();
    }));

    onAction('passcode:revoke', ({ hash }) => run(async () => {
        closePanel();
        const yes = await confirmDialog({
            title: 'Revoke this passcode?', tone: 'danger',
            body: 'It stops working immediately. Nothing else changes.',
            confirmLabel: 'Revoke'
        });
        if (!yes) return;
        await revokePasscode(hash);
        ok('Passcode revoked.');
        await refreshPasscodes();
        renderCurrentView();
    }));

    onAction('people:role', ({ email }) => run(async () => {
        if (!await requireRecentAuth('Confirm it is you before changing a role.')) return;
        const person = state.roles.find((r) => (r.email ?? r.id) === email);
        const values = await formDialog({
            title: `Change role for ${email}`,
            submitLabel: 'Change role',
            fields: [{
                name: 'role', label: 'Role', type: 'select', value: person?.role,
                options: ASSIGNABLE_ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r] }))
            }]
        });
        if (!values) return;
        await changeUserRole(email, values.role);
        ok('Role updated.');
        renderCurrentView();
    }));

    onAction('people:perms', ({ email }) => run(async () => {
        const person = state.roles.find((r) => (r.email ?? r.id) === email);
        if (!person) return warn('That person no longer has access.');
        await permissionsDialog(person);
    }));

    onAction('people:suspend', ({ email, on: turnOn }) => run(async () => {
        closePanel();
        const suspend = turnOn === '1';
        const yes = await confirmDialog({
            title: suspend ? `Suspend ${email}?` : `Reinstate ${email}?`,
            body: suspend
                ? 'They keep their role and their audit history stays attributable, but they cannot do anything until reinstated.'
                : 'They regain everything their role allows.',
            tone: suspend ? 'danger' : 'default',
            confirmLabel: suspend ? 'Suspend' : 'Reinstate'
        });
        if (!yes) return;
        await suspendUser(email, suspend);
        ok(suspend ? 'Access suspended.' : 'Access restored.');
        renderCurrentView();
    }));

    onAction('people:revoke', ({ email }) => run(async () => {
        closePanel();
        if (!await requireRecentAuth('Confirm it is you before revoking access.')) return;
        const yes = await confirmDialog({
            title: `Revoke access for ${email}?`, tone: 'danger',
            body: 'They will not be able to sign in. Everything they recorded stays on the ledger and in the audit trail.',
            confirmLabel: 'Revoke', typeToConfirm: 'REVOKE'
        });
        if (!yes) return;
        await revokeUser(email);
        ok('Access revoked.');
        renderCurrentView();
    }));

    /* --- settings --- */
    onAction('settings:open', ({ section }) => openSettings(section));
    onAction('settings:close', () => closeSettings());
    onAction('settings:section', ({ section }) => switchSettingsSection(section));
    onAction('settings:list', () => { settingsPhoneList = true; renderSettingsWindow(); $('#settings-window [data-action="settings:section"]')?.focus(); });
    onAction('settings:save', ({ section }) => run(async () => {
        await saveSettings(settingsView.readSection(section, $));
        settingsDirty = false;
        ok('Saved.');
        renderCurrentView();
        renderSettingsWindow();
    }));

    /* --- connections --- */
    onAction('conn:create', ({ provider }, trigger) => run(async () => {
        const p = providerById(provider);
        if (!p) return;
        trigger.disabled = true;
        try {
            const { id } = await createConnection(p.id);
            ok(`${p.name} link created. Follow the steps, then add your keys.`);
            closePanel();
            renderSettingsWindow();
            openPanel(connectionsView.renderConnectionDialog(id), $(`[data-action="conn:open"][data-id="${id}"]`));
        } finally {
            if (trigger.isConnected) trigger.disabled = false;
        }
    }));
    onAction('conn:open', ({ id }, trigger) => openPanel(connectionsView.renderConnectionDialog(id), trigger));
    onAction('conn:add', (_, trigger) => openPanel(connectionsView.renderAddConnectionDialog(), trigger));
    onAction('apikey:open', ({ id }, trigger) => openPanel(connectionsView.renderKeyDialog(id), trigger));
    onAction('conn:copy', ({ url }) => run(async () => {
        if (!url) return;
        try {
            await navigator.clipboard.writeText(url);
            ok('Link copied.');
        } catch {
            warn('Could not copy automatically. Select the link and copy it.');
        }
    }));
    onAction('conn:keys', ({ id }) => run(async () => {
        closePanel();
        const c = state.connections.find((x) => x.id === id);
        const p = c && providerById(c.provider);
        if (!p) return;
        const values = await formDialog({
            title: `${p.name} keys`,
            submitLabel: 'Save keys',
            fields: p.fields.map((f) => ({
                name: f.key,
                label: f.label + (f.optional ? ' (optional)' : ''),
                type: f.multiline ? 'textarea' : f.generate ? 'text' : 'password',
                value: f.generate && !(c.savedKeys ?? []).includes(f.key) ? generateSecret() : '',
                hint: f.generate ? f.where + ' Copy this value into ' + p.name + ' before saving.' : f.where,
                required: !f.optional && p.id !== 'paystack'
            }))
        });
        if (!values) return;
        await saveConnectionKeys(id, values);
        ok('Keys saved. They are stored encrypted and never shown again.');
    }));
    onAction('conn:remove', ({ id }) => run(async () => {
        closePanel();
        const c = state.connections.find((x) => x.id === id);
        const p = c && providerById(c.provider);
        const yes = await confirmDialog({
            title: `Remove ${p?.name ?? 'this connection'}?`,
            tone: 'danger',
            body: 'The link stops working and the keys are deleted. Entries already recorded stay in the ledger. Remove the link in the provider too.',
            confirmLabel: 'Remove'
        });
        if (!yes) return;
        await removeConnection(id);
        ok('Connection removed.');
    }));

    /* --- API keys --- */
    onAction('apikey:create', () => run(async () => {
        const values = await formDialog({
            title: 'Create a read-only key',
            submitLabel: 'Create key',
            fields: [
                { name: 'name', label: 'Name', required: true, hint: 'The app that will use it, such as Claude or an accountant dashboard.' },
                ...API_SCOPES.map((s) => ({ name: 'scope_' + s.id.replace('.', '_'), label: s.label, type: 'checkbox', value: s.id === 'reports.read', hint: s.hint }))
            ]
        });
        if (!values) return;
        const scopes = API_SCOPES.filter((s) => values['scope_' + s.id.replace('.', '_')]).map((s) => s.id);
        if (!scopes.length) return err('Pick at least one thing the key can read.');
        const { key } = await createApiKey(values.name, scopes);
        await secretDialog({
            title: 'Copy your key now',
            body: 'This is the only time Trea shows it. Paste it into the app, then close this.',
            value: key
        });
    }));
    onAction('apikey:revoke', ({ id }) => run(async () => {
        closePanel();
        const k = state.apiKeys.find((x) => x.id === id);
        const yes = await confirmDialog({
            title: 'Revoke "' + (k?.name ?? 'this key') + '"?',
            tone: 'danger',
            body: 'Apps using this key lose access straight away. This cannot be undone.',
            confirmLabel: 'Revoke'
        });
        if (!yes) return;
        await revokeApiKey(id);
        ok('Key revoked.');
    }));

    /* --- ledger filters --- */
    onAction('ledger:filter', () => { readFilters(); ledgerView.resetMonths(); renderCurrentView(); });
    onAction('ledger:clear', () => { state.ui.filters = { ...EMPTY_FILTERS }; ledgerView.resetMonths(); renderCurrentView(); });
    onAction('ledger:unset', ({ key }) => {
        state.ui.filters = { ...state.ui.filters, [key]: EMPTY_FILTERS[key] };
        renderCurrentView();
    });
    onAction('ledger:filters', () => { ledgerView.toggleFiltersPanel(); renderCurrentView(); $('#filter-status')?.focus(); });
    onAction('ledger:fold', ({ month }) => {
        ledgerView.toggleFold(month);
        renderCurrentView();
        $(`[data-action="ledger:fold"][data-month="${month}"]`)?.focus();
    });
    onAction('ledger:more', () => { ledgerView.showMoreMonths(); renderCurrentView(); });
    onAction('ledger:open', ({ id }, trigger) => openEntryDialog(id, trigger));
    onAction('ledger:close', () => closeEntryDialog());

    /* --- record --- */
    onAction('record:type', ({ type }) => {
        recordView.setType(type);
        renderCurrentView();
        $('[data-switcher] .switch-btn')?.focus();
    });
    onAction('record:add-member', () => run(async () => {
        const values = await formDialog({
            title: 'Add a member',
            submitLabel: 'Add member',
            fields: [
                { name: 'name', label: 'Name', required: true },
                { name: 'email', label: 'Email', type: 'email', required: true },
                { name: 'duesMonthly', label: 'Monthly dues', type: 'number', hint: 'Optional.' }
            ]
        });
        if (!values) return;
        await addMember(values);
        ok('Member added.');
        renderCurrentView();
    }));
}

/** Read the filter controls on screen; any not shown keep their current value. */
function readFilters() {
    const current = { ...EMPTY_FILTERS, ...state.ui.filters };
    const value = (key) => {
        const node = $('#filter-' + key);
        if (!node) return current[key];
        return node.value || EMPTY_FILTERS[key];
    };
    state.ui.filters = {
        ...current,
        text: value('text'), type: value('type'), status: value('status'),
        category: value('category'), member: value('member'), from: value('from'), to: value('to')
    };
}

/* ------------------------------------------------------- Entry window */

let entryReturnFocus = null;

function closeEntryDialog() {
    const overlay = $('#entry-dialog');
    if (!overlay) return;
    overlay.remove();
    if (entryReturnFocus?.isConnected) entryReturnFocus.focus();
    entryReturnFocus = null;
}

function openEntryDialog(id, trigger) {
    const markup = ledgerView.renderEntryDialog(id);
    if (!markup) return warn('That entry is gone.');
    let overlay = $('#entry-dialog');
    if (!overlay) {
        entryReturnFocus = trigger;
        overlay = document.createElement('div');
        overlay.id = 'entry-dialog';
        overlay.className = 'fixed inset-0 z-[100] bg-black/60 flex justify-center p-4 overflow-y-auto';
        overlay.addEventListener('click', (e) => { if (e.target === overlay) closeEntryDialog(); });
        overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeEntryDialog(); } });
        document.body.appendChild(overlay);
    }
    overlay.innerHTML = markup;
    applyPermissionsToDom(overlay);
    overlay.querySelector('[data-action="ledger:close"]')?.focus();
}

/* ------------------------------------------------------------- Dialogs */

async function deleteBudgetFlow(id) {
    const yes = await confirmDialog({ title: 'Delete this budget?', body: 'Spending is unaffected. You stop getting warnings for this category.', tone: 'danger', confirmLabel: 'Delete' });
    if (!yes) return;
    await deleteBudget(id);
    ok('Budget deleted.');
    renderCurrentView();
}

async function archiveGoalFlow(id) {
    const yes = await confirmDialog({ title: 'Archive this goal?', body: 'It is kept on record under Show archived.', confirmLabel: 'Archive' });
    if (!yes) return;
    await archiveGoal(id);
    ok('Goal archived.');
    renderCurrentView();
}

async function deleteRecurringFlow(id) {
    const yes = await confirmDialog({ title: 'Delete this recurring entry?', body: 'Entries it already recorded are unaffected.', tone: 'danger', confirmLabel: 'Delete' });
    if (!yes) return;
    await deleteRecurring(id);
    ok('Recurring entry deleted.');
    renderCurrentView();
}

async function budgetDialog(existing) {
    const values = await formDialog({
        title: existing ? 'Edit budget' : 'New budget',
        submitLabel: 'Save budget',
        extraLabel: existing ? 'Delete' : '',
        fields: [
            { name: 'category', label: 'Category', type: 'select', value: existing?.category, options: knownCategories(DEFAULT_CATEGORIES).map((c) => ({ value: c, label: c })) },
            { name: 'limit', label: 'Monthly limit', type: 'number', required: true, value: existing ? String(toMajor(existing.limitMinor)) : '' }
        ]
    });
    if (!values) return;
    if (values.__extra) return deleteBudgetFlow(existing.id);
    await saveBudget({ id: existing?.id, ...values });
    ok('Budget saved.');
    renderCurrentView();
}

async function goalDialog(existing) {
    const values = await formDialog({
        title: existing ? 'Edit goal' : 'New savings goal',
        submitLabel: 'Save goal',
        extraLabel: existing && existing.status !== 'archived' ? 'Archive' : '',
        fields: [
            { name: 'name', label: 'Goal name', required: true, value: existing?.name ?? '' },
            { name: 'target', label: 'Target amount', type: 'number', required: true, value: existing ? String(toMajor(existing.targetMinor)) : '' },
            { name: 'deadline', label: 'Deadline', type: 'date', value: existing?.deadline ?? '' },
            { name: 'note', label: 'Note', value: existing?.note ?? '' }
        ]
    });
    if (!values) return;
    if (values.__extra) return archiveGoalFlow(existing.id);
    await saveGoal({ id: existing?.id, ...values });
    ok('Goal saved.');
    renderCurrentView();
}

async function recurringDialog(existing) {
    const values = await formDialog({
        title: existing ? 'Edit recurring entry' : 'New recurring entry',
        submitLabel: 'Save',
        extraLabel: existing ? 'Delete' : '',
        fields: [
            { name: 'label', label: 'Label', required: true, value: existing?.label ?? '' },
            { name: 'type', label: 'Type', type: 'select', value: existing?.type ?? 'debit', options: [
                { value: 'debit', label: 'Money out' }, { value: 'income', label: 'Money in' }, { value: 'credit', label: 'Member credit' }
            ] },
            { name: 'amount', label: 'Amount', type: 'number', required: true, value: existing ? String(Math.abs(toMajor(existing.amountMinor))) : '' },
            { name: 'category', label: 'Category', type: 'select', value: existing?.category, options: knownCategories(DEFAULT_CATEGORIES).map((c) => ({ value: c, label: c })) },
            { name: 'userId', label: 'Member email (credits only)', value: existing?.userId === 'org' ? '' : (existing?.userId ?? '') },
            { name: 'dayOfMonth', label: 'Day of month', type: 'number', value: String(existing?.dayOfMonth ?? 1), hint: 'Capped at 28 so it fires every month, February included.' }
        ]
    });
    if (!values) return;
    if (values.__extra) return deleteRecurringFlow(existing.id);
    await saveRecurring({ id: existing?.id, ...values });
    ok('Recurring entry saved.');
    renderCurrentView();
}

/**
 * Permission override editor. Renders the role's baseline as pre-ticked and
 * disabled-looking context, so the owner sees what they are adding *to*.
 */
async function permissionsDialog(person) {
    const base = new Set(basePermissions(person.role));
    const grants = new Set(person.grants ?? []);
    const denies = new Set(person.denies ?? []);

    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-[110] bg-black/60 flex items-center justify-center p-4 overflow-y-auto';
    overlay.innerHTML = `
        <div class="surface-overlay rounded-[14px] max-w-2xl w-full p-6 my-8">
            <h3 class="text-lg font-bold mb-1">Permissions for ${escapeHtml(person.name ?? person.email)}</h3>
            <p class="text-xs text-slate-500 dark:text-slate-400 mb-4">
                Ticked greyed rows come with the ${escapeHtml(ROLE_LABELS[person.role] ?? person.role)} role. Untick one to take it away; tick an extra to grant it.
            </p>
            <div class="max-h-80 overflow-y-auto border border-[color:var(--hairline)] rounded-[10px]">
                ${Object.entries(PERMISSIONS).map(([key, label]) => {
                    const inRole = base.has(key);
                    const checked = inRole ? !denies.has(key) : grants.has(key);
                    return `<label class="flex items-start gap-3 px-3 py-2 border-b dark:border-slate-700 last:border-0 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700/50">
                        <input type="checkbox" data-perm-key="${escapeHtml(key)}" ${checked ? 'checked' : ''} class="mt-1">
                        <span class="min-w-0">
                            <span class="text-sm block">${escapeHtml(label)}</span>
                            <span class="text-[11px] font-mono text-slate-400">${escapeHtml(key)}${inRole ? ' · from role' : ''}</span>
                        </span>
                    </label>`;
                }).join('')}
            </div>
            <div class="flex justify-end gap-2 mt-4">
                <button data-role="cancel" class="min-h-[40px] px-4 rounded-[10px] border border-[color:var(--edge)] hover:bg-[color:var(--hairline)]">Cancel</button>
                <button data-role="save" class="min-h-[40px] px-4 rounded-[10px] bg-[color:var(--action-fill)] text-white font-medium hover:brightness-90">Save permissions</button>
            </div>
        </div>`;

    document.body.appendChild(overlay);

    await new Promise((resolve) => {
        overlay.querySelector('[data-role="cancel"]').addEventListener('click', () => { overlay.remove(); resolve(); });
        overlay.addEventListener('click', (e) => { if (e.target === overlay) { overlay.remove(); resolve(); } });
        overlay.querySelector('[data-role="save"]').addEventListener('click', async () => {
            const nextGrants = [], nextDenies = [];
            for (const box of overlay.querySelectorAll('[data-perm-key]')) {
                const key = box.dataset.permKey;
                const inRole = base.has(key);
                if (box.checked && !inRole) nextGrants.push(key);
                if (!box.checked && inRole) nextDenies.push(key);
            }
            overlay.remove();
            resolve();
            await run(async () => {
                await setPermissionOverrides(person.email ?? person.id, { grants: nextGrants, denies: nextDenies });
                ok('Permissions updated.');
                renderCurrentView();
            });
        });
    });
}

/**
 * Show a new passcode exactly once. It is never stored in plain text, so this
 * dialog is the only place it can be copied from.
 */
function showPasscodeDialog({ code, email, role, expiresAtMs }) {
    const overlay = document.createElement('div');
    overlay.setAttribute('role', 'dialog');
    overlay.className = 'fixed inset-0 z-[110] bg-black/60 flex items-center justify-center p-4';
    overlay.innerHTML = `
        <div class="surface-overlay rounded-[14px] max-w-md w-full p-6">
            <h3 class="text-lg font-bold mb-1">Passcode for ${escapeHtml(email)}</h3>
            <p class="text-xs text-slate-500 dark:text-slate-400 mb-4">
                Joins as ${escapeHtml(ROLE_LABELS[role] ?? role)}. Works once, only for ${escapeHtml(email)}, until ${escapeHtml(fmtDateTime(expiresAtMs))}.
            </p>
            <div class="flex items-center justify-between gap-3 rounded-lg bg-slate-100 dark:bg-slate-900 px-4 py-3">
                <span id="passcode-value" class="font-mono text-2xl tracking-widest select-all">${escapeHtml(code)}</span>
                <button data-role="copy" class="min-h-[40px] px-4 rounded-[10px] bg-[color:var(--action-fill)] text-white font-medium hover:brightness-90 text-sm">Copy</button>
            </div>
            <p class="text-xs text-amber-700 dark:text-amber-300 mt-4">
                This is the only time the code is shown. Send it to them yourself. If it expires, create a new one.
            </p>
            <div class="flex justify-end mt-5">
                <button data-role="close" class="min-h-[40px] px-4 rounded-[10px] border border-[color:var(--edge)] hover:bg-[color:var(--hairline)]">Done</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector('[data-role="close"]').addEventListener('click', close);
    overlay.querySelector('[data-role="copy"]').addEventListener('click', async (event) => {
        try {
            await navigator.clipboard.writeText(code);
            event.currentTarget.textContent = 'Copied';
        } catch {
            warn('Could not copy automatically. Select the code and copy it.');
        }
    });
}

/** Passcodes are owner-only to list. Anyone else simply gets an empty list. */
export async function refreshPasscodes() {
    if (!state.session || state.session.demo || !can('roles.manage')) {
        state.passcodes = [];
        return;
    }
    try {
        state.passcodes = await listPasscodes(state.session.orgId);
    } catch (error) {
        console.error('[app] could not list passcodes', error);
        state.passcodes = [];
    }
}

/* ------------------------------------------------------------ Commands */

function registerCommands() {
    for (const v of VIEWS) {
        registerCommand({
            id: 'go:' + v.id, label: 'Go to ' + v.label, keys: v.key,
            perm: v.perm, run: () => navigate(v.id)
        });
    }
    registerCommand({ id: 'go:settings', label: 'Open settings', keys: 's', run: () => openSettings() });
    registerCommand({ id: 'go:connections', label: 'Open connections', keys: 'c', perm: 'settings.manage', run: () => openSettings('connections') });
    registerCommand({ id: 'tx.credit', label: 'Record a credit', perm: 'tx.create', run: () => navigate('record') });
    registerCommand({ id: 'snapshot', label: 'Take a balance checkpoint', perm: 'snapshot.create', run: () => run(async () => { const s = await takeManualSnapshot(); ok(`Checkpoint saved at ${fmt(s.closingBalanceMinor)}.`); }) });
    registerCommand({ id: 'export.xlsx', label: 'Export Excel workbook', perm: 'data.export', run: () => run(() => exportWorkbook()) });
    registerCommand({ id: 'export.csv', label: 'Export CSV ledger', perm: 'data.export', run: () => run(() => exportCsv()) });
    registerCommand({ id: 'export.json', label: 'Export JSON backup', perm: 'data.export', run: () => run(() => exportJson()) });
    registerCommand({ id: 'audit.verify', label: 'Verify the audit chain', perm: 'audit.view', run: () => { navigate('governance/audit'); setTimeout(() => $('[data-action="audit:verify"]')?.click(), 60); } });
    registerCommand({ id: 'member.add', label: 'Add a member', perm: 'member.manage', run: () => $('[data-action="member:new"]')?.click() ?? navigate('members') });
    registerCommand({ id: 'people.invite', label: 'Grant someone access', perm: 'roles.manage', run: () => { navigate('access'); setTimeout(() => $('[data-action="people:invite"]')?.click(), 60); } });
    registerCommand({ id: 'theme', label: 'Switch light / dark theme', run: () => { cycleTheme(); renderCurrentView(); } });
    registerCommand({ id: 'signout', label: 'Sign out', run: () => $('[data-action="signout"]')?.click() });
}

/* ------------------------------------------------------------- Wiring */

function wireImportInput() {
    document.addEventListener('change', async (event) => {
        if (event.target?.id !== 'import-file') return;
        const file = event.target.files?.[0];
        if (!file) return;
        if (file.size > 5 * 1024 * 1024) return warn('That file is larger than 5MB. Split it into smaller batches.');

        const text = await file.text();
        const { candidates, fatal } = validateRows(parseCsv(text));
        const host = $('#import-preview');
        if (!host) return;

        if (fatal) {
            importCandidates = [];
            host.innerHTML = `<div class="rounded-lg border border-rose-300 bg-rose-50 dark:bg-rose-950/30 p-3 text-sm text-rose-800 dark:text-rose-200">${escapeHtml(fatal)}</div>`;
            return;
        }

        importCandidates = candidates;
        const summary = summarise(candidates);
        const rows = candidates.slice(0, 100).map((c) => `
            <tr class="border-b border-slate-100 dark:border-slate-700/60 ${c.ok ? '' : 'bg-rose-50 dark:bg-rose-950/20'}">
                <td class="p-2 text-xs">${c.line}</td>
                <td class="p-2 text-xs">${escapeHtml(c.preview.effectiveDate ?? '-')}</td>
                <td class="p-2 text-xs uppercase">${escapeHtml(c.preview.type)}</td>
                <td class="p-2 text-xs tabular-nums">${escapeHtml(String(c.preview.amount))}</td>
                <td class="p-2 text-xs">${escapeHtml(c.preview.userId)}</td>
                <td class="p-2 text-xs">${escapeHtml(c.preview.reason)}</td>
                <td class="p-2 text-xs">
                    ${c.errors.map((e) => `<span class="block text-rose-600">${escapeHtml(e)}</span>`).join('')}
                    ${c.warnings.map((w) => `<span class="block text-amber-600">${escapeHtml(w)}</span>`).join('')}
                    ${c.ok && c.warnings.length === 0 ? '<span class="text-emerald-600">ok</span>' : ''}
                </td>
            </tr>`).join('');

        host.innerHTML = `
            <div class="rounded-lg border border-slate-200 dark:border-slate-700 p-3">
                <p class="text-sm mb-2">
                    <strong>${summary.valid}</strong> of ${summary.total} rows are importable
                    ${summary.invalid ? `· <span class="text-rose-600">${summary.invalid} rejected</span>` : ''}
                    ${summary.warnings ? `· <span class="text-amber-600">${summary.warnings} with warnings</span>` : ''}
                    · net ${escapeHtml(summary.netLabel)}
                </p>
                <div class="max-h-72 overflow-auto border border-[color:var(--hairline)] rounded-[10px]">
                    <table class="w-full text-left">
                        <thead class="text-[11px] uppercase text-slate-500 sticky top-0 bg-[color:var(--overlay)]">
                            <tr><th class="p-2">Line</th><th class="p-2">Date</th><th class="p-2">Type</th><th class="p-2">Amount</th><th class="p-2">Member</th><th class="p-2">Reason</th><th class="p-2">Notes</th></tr>
                        </thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>
                <div class="flex gap-2 items-center mt-3">
                    <button data-action="import:commit" class="min-h-[40px] px-4 rounded-[10px] bg-[color:var(--action-fill)] text-white font-medium hover:brightness-90">Import ${summary.valid} rows</button>
                    <button data-action="import:cancel" class="min-h-[40px] px-4 rounded-[10px] border border-[color:var(--edge)] hover:bg-[color:var(--hairline)]">Cancel</button>
                    <span id="import-progress" class="text-xs text-slate-500"></span>
                </div>
            </div>`;
    });
}

function wireLiveFilterInput() {
    const rerun = debounce(() => {
        if (state.ui.view !== 'ledger') return;
        const caret = $('#filter-text')?.selectionStart ?? null;
        readFilters();
        ledgerView.resetMonths();
        renderCurrentView();
        const box = $('#filter-text');
        if (box) { box.focus(); if (caret !== null) box.setSelectionRange(caret, caret); }
    }, 250);
    document.addEventListener('input', (event) => {
        if (event.target?.id === 'filter-text') rerun();
    });
    document.addEventListener('change', (event) => {
        if (state.ui.view !== 'ledger' || !/^filter-(type|status|category|member|from|to)$/.test(event.target?.id ?? '')) return;
        const id = event.target.id;
        readFilters();
        ledgerView.resetMonths();
        renderCurrentView();
        $('#' + id)?.focus();
    });
}

export function bootUi() {
    // Registered first so totals and alerts are already up to date by the time
    // any view re-renders in response to the same event.
    initDerivedState();
    initTheme();
    initActionDelegation();
    registerActions();
    registerCommands();
    wireImportInput();
    wireLiveFilterInput();
    recordView.wireRecordForm();

    initShortcuts({
        ...Object.fromEntries(VIEWS.map((v) => [v.key, () => navigate(v.id)])),
        s: () => openSettings(),
        c: () => { if (can('settings.manage')) openSettings('connections'); }
    });
    wireListControls();
    window.addEventListener('popstate', () => {
        const section = settingsFromUrl();
        if (section && state.session) openSettings(section, { push: false });
        else if (!section && settingsOpen()) closeSettings({ fromHistory: true });
    });

    wireSidebar();
    // The single place that turns a URL change - from a click, the back or
    // forward button, or a hand-edited address bar - into a rendered view.
    window.addEventListener('hashchange', () => applyView(location.hash.slice(1) || 'overview'));

    // Re-render on data changes, but never while a dialog is open - replacing
    // the DOM under a form the user is filling in loses their input.
    const rerender = debounce(() => {
        const dialogs = document.querySelectorAll('[role="dialog"]').length;
        if (dialogs === 1 && settingsOpen()) { if (!settingsDirty) renderSettingsWindow(); return; }
        if (dialogs) return;
        renderCurrentView();
    }, 140);

    for (const event of [
        EVENTS.TX_CHANGED, EVENTS.MEMBERS_CHANGED, EVENTS.SNAPSHOTS_CHANGED,
        EVENTS.ROLES_CHANGED, EVENTS.BUDGETS_CHANGED, EVENTS.GOALS_CHANGED,
        EVENTS.RECURRING_CHANGED, EVENTS.RECONCILE_CHANGED, EVENTS.SETTINGS_CHANGED,
        EVENTS.CONNECTIONS_CHANGED, EVENTS.API_KEYS_CHANGED, EVENTS.BOOKS_CHANGED,
        EVENTS.APPS_CHANGED, EVENTS.PASSKEYS_CHANGED
    ]) {
        on(event, rerender);
    }
    on(EVENTS.AUDIT_CHANGED, () => { if (state.ui.view === 'governance') rerender(); });
    on(EVENTS.PENDING_TICK, refreshPendingStrip);
    on(EVENTS.VIEW_CHANGED, (id) => {
        if (id !== 'access') return;
        refreshPasscodes().then(() => { if (state.ui.view === 'access') renderCurrentView(); });
    });

    initPendingRuntime();
    // Render whatever the URL already says (a deep link, or a reload on a
    // specific view) without pushing a history entry for it - the entry a
    // reload lands on should be the first one back takes you to, not a
    // duplicate of it.
    applyView(location.hash.slice(1) || 'overview');
    if (settingsFromUrl()) openSettings(settingsFromUrl(), { push: false });
}

/** Search boxes and filters on Members and the audit trail, plus Export menus. */
function wireListControls() {
    const keepCaret = (id) => {
        const box = $('#' + id);
        const caret = box?.selectionStart ?? null;
        renderCurrentView();
        const next = $('#' + id);
        if (next) { next.focus(); if (caret !== null) next.setSelectionRange(caret, caret); }
    };
    const memberSearch = debounce(() => { if (state.ui.view === 'members') keepCaret('member-search'); }, 200);
    const auditSearch = debounce(() => { if (state.ui.view === 'governance') keepCaret('audit-search'); }, 200);
    document.addEventListener('input', (event) => {
        const id = event.target?.id;
        if (id === 'member-search') { membersView.setSearch(event.target.value); memberSearch(); }
        if (id === 'audit-search') { governanceView.setAuditSearch(event.target.value); auditSearch(); }
    });
    document.addEventListener('change', (event) => {
        const id = event.target?.id;
        if (id === 'member-filter') { membersView.setFilter(event.target.value); renderCurrentView(); $('#member-filter')?.focus(); }
        if (id === 'audit-area') { governanceView.setAuditArea(event.target.value); renderCurrentView(); $('#audit-area')?.focus(); }
        if (id === 'person-role') {
            const email = event.target.dataset.email;
            openPanel(accessView.renderPersonDialog(email, event.target.value));
            $('#person-role')?.focus();
        }
    });
    // Export menus close on an outside click, on Escape, and once an item is picked.
    document.addEventListener('click', (event) => {
        for (const menu of document.querySelectorAll('details[data-menu][open]')) {
            if (!menu.contains(event.target) || event.target.closest('[role="menuitem"]')) menu.removeAttribute('open');
        }
    });
    // Title switcher: [ and ] step through sections; arrows move inside the open menu.
    document.addEventListener('keydown', (event) => {
        const switcher = document.querySelector('[data-switcher]');
        if (!switcher || event.ctrlKey || event.metaKey || event.altKey) return;
        const items = [...switcher.querySelectorAll('.switch-item')];
        if (switcher.open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            const at = items.indexOf(document.activeElement);
            const next = event.key === 'ArrowDown' ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
            items[at === -1 ? 0 : next]?.focus();
            return;
        }
        if (event.key !== '[' && event.key !== ']') return;
        if (event.target.closest?.('input, textarea, select, [contenteditable="true"]') || $('#panel-dialog')) return;
        const at = items.findIndex((i) => i.getAttribute('aria-current') === 'true');
        const next = items[at + (event.key === ']' ? 1 : -1)];
        if (!next) return;
        event.preventDefault();
        next.click();
    });
    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        for (const menu of document.querySelectorAll('details[data-menu][open]')) {
            menu.removeAttribute('open');
            menu.querySelector('summary')?.focus();
        }
    });
}

export { VIEWS, handle, run };
