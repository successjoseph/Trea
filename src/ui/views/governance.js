/**
 * Governance: approvals, the audit trail and data health, one tab each.
 *
 * This is the screen an auditor is shown. It answers three questions: what is
 * waiting on a second signature, has anything been tampered with, and does the
 * data itself hold together.
 */
import { state } from '../../core/state.js';
import { escapeHtml } from '../../core/dom.js';
import { fmt } from '../../core/money.js';
import { fmtDate, fmtDateTime, relative, monthKey, monthLabel } from '../../core/time.js';
import { can, ROLE_LABELS } from '../../core/rbac.js';
import { effectiveStatus, STATUS } from '../../data/ledger.js';
import { integrityReport } from '../../features/analytics.js';
import { approvalThresholdMinor } from '../../data/transactions.js';
import { providerById } from '../../../shared/providers.js';
import { pageTitle, button, statusDot, listRow, tabs, exportMenu, select } from '../components.js';

/** Server entries are written as 'connection:{provider}'. Show the provider's name. */
function actorLabel(actor) {
    const id = actor.startsWith('connection:') ? actor.slice(11) : null;
    return id ? (providerById(id)?.name ?? id) + ' connection' : actor;
}

function emptyLine(text, action = '') {
    return `<div class="hairline-t hairline-b py-4 flex flex-wrap items-center justify-between gap-3">
        <p class="text-[13px] ink-3">${escapeHtml(text)}</p>${action}</div>`;
}

const held = () => state.transactions.filter((tx) => effectiveStatus(tx) === STATUS.HELD);

export function currentTab() {
    const tabs = can('audit.view') ? ['approvals', 'audit', 'health'] : ['approvals', 'health'];
    return tabs.includes(state.ui.sub) ? state.ui.sub : 'approvals';
}

/* ------------------------------------------------------------ Approvals */

function approvalsTab() {
    const list = held();
    const threshold = approvalThresholdMinor();
    const rule = threshold
        ? `Spending of ${fmt(threshold)} or more waits for a second trustee.`
        : 'No approval threshold is set, so nothing waits.';
    if (!list.length) return `<p class="text-[13px] ink-3 mb-6">${escapeHtml(rule)}</p>${emptyLine('Nothing is waiting.')}`;

    const rows = list.map((tx) => {
        const own = tx.createdBy === state.session?.email;
        const by = tx.createdBy ?? tx.adminEmail ?? 'unknown';
        const action = !can('tx.approve')
            ? statusDot('Waiting for a trustee', 'held')
            : own
                ? `<span class="text-[13px] ink-3 whitespace-nowrap">Needs another trustee</span>`
                : button('Approve', { action: 'tx:approve', data: { id: tx.id }, size: 'sm' });
        return `<li class="hairline-t flex items-center gap-3">
            <button type="button" data-action="ledger:open" data-id="${escapeHtml(tx.id)}"
                class="flex-1 min-w-0 -ml-2 px-2 py-3 min-h-[56px] text-left rounded-[10px] flex items-center gap-4 hover:bg-[color:var(--hairline)] focus-visible:outline-offset-[-2px]">
                <span class="min-w-0 flex-1">
                    <span class="block text-[15px] font-semibold truncate">${escapeHtml(tx.reason || tx.category || tx.type)}</span>
                    <span class="block text-[13px] ink-3 truncate">Recorded by ${escapeHtml(by)} · ${escapeHtml(fmtDate(tx.createdAtMs))}</span>
                </span>
                <span class="text-[15px] font-semibold tabular-nums">${escapeHtml(fmt(tx.amountMinor ?? 0, { showSign: true }))}</span>
            </button>
            ${action}
        </li>`;
    }).join('');

    const total = list.reduce((s, tx) => s + Math.abs(tx.amountMinor ?? 0), 0);
    return `<p class="text-[13px] ink-3 mb-6">${escapeHtml(`${fmt(total)} is held out of the balance. ${rule}`)}</p>
        <ul class="hairline-b">${rows}</ul>`;
}

/* ---------------------------------------------------------- Audit trail */

const AREA_LABELS = { money: 'Money', people: 'People', governance: 'Governance', data: 'Data', security: 'Security' };
let auditQuery = '';
let auditArea = 'all';
const openMonths = new Set();
const closedMonths = new Set();

export function setAuditSearch(value) { auditQuery = String(value ?? ''); }
export function setAuditArea(value) { auditArea = value in AREA_LABELS ? value : 'all'; }
export function toggleAuditMonth(mk) {
    const open = isOpen(mk);
    (open ? closedMonths : openMonths).add(mk);
    (open ? openMonths : closedMonths).delete(mk);
}
function isOpen(mk) {
    if (openMonths.has(mk)) return true;
    if (closedMonths.has(mk)) return false;
    return mk === monthKey() || Boolean(auditQuery.trim()) || auditArea !== 'all';
}

const entryMs = (e) => e.createdAtMs ?? e.timestamp?.toMillis?.() ?? 0;
const whoOf = (e) => {
    const actor = actorLabel(e.actorEmail ?? e.admin_email ?? '');
    return e.actorRole === 'system' ? 'Automatic' : actor || 'Unknown';
};

function auditRow(e) {
    const ms = entryMs(e);
    const details = [whoOf(e), AREA_LABELS[e.category] ?? 'Money', relative(ms)].join(' · ');
    return listRow({
        title: e.action ?? '',
        details: `<span title="${escapeHtml(fmtDateTime(ms))}">${escapeHtml(details)}</span>`,
        right: `<span class="hidden sm:inline text-[13px] ink-3 font-mono tabular-nums">#${escapeHtml(String(e.seq ?? '-'))} · ${escapeHtml((e.hash ?? '').slice(0, 8))}</span>`,
        action: 'audit:open',
        data: { seq: String(e.seq ?? '') }
    });
}

function auditTab() {
    const q = auditQuery.trim().toLowerCase();
    const all = state.auditLogs ?? [];
    const list = all.filter((e) => {
        if (auditArea !== 'all' && (e.category ?? 'money') !== auditArea) return false;
        if (!q) return true;
        return `${e.action ?? ''} ${e.detail ?? ''} ${e.actorEmail ?? ''}`.toLowerCase().includes(q);
    });

    const tools = `<div class="flex flex-wrap gap-2 mb-4 max-w-[560px]">
        <input id="audit-search" type="search" class="control flex-1 min-w-[12rem]" placeholder="Search actions or people"
            aria-label="Search the audit trail" value="${escapeHtml(auditQuery)}" autocomplete="off">
        <div class="w-[10rem]">${select({ id: 'audit-area', value: auditArea, attrs: 'aria-label="Area"', options: [
            { value: 'all', label: 'All areas' },
            ...Object.entries(AREA_LABELS).map(([value, label]) => ({ value, label }))
        ] })}</div>
    </div>
    <div id="audit-verify-result"></div>`;

    if (!all.length) return tools + emptyLine('Nothing logged yet.');
    if (!list.length) return tools + `<p class="hairline-t hairline-b py-4 text-[15px] ink-2">Nothing matches.</p>`;

    const groups = new Map();
    for (const e of list) {
        const mk = monthKey(entryMs(e));
        if (!groups.has(mk)) groups.set(mk, []);
        groups.get(mk).push(e);
    }

    return tools + [...groups.entries()].map(([mk, entries]) => {
        const open = isOpen(mk);
        return `<section class="mt-6">
            <button type="button" data-action="audit:fold" data-month="${mk}" aria-expanded="${String(open)}"
                class="w-full flex items-center gap-2 min-h-[40px] text-left rounded-[6px] focus-visible:outline-offset-[-2px]">
                <svg viewBox="0 0 24 24" class="w-4 h-4 ink-3 transition-transform ${open ? 'rotate-90' : ''}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
                <span class="text-[15px] font-semibold">${escapeHtml(monthLabel(mk))}</span>
                <span class="text-[13px] ink-3 tabular-nums">${entries.length}</span>
            </button>
            ${open ? `<ul class="hairline-b">${entries.map(auditRow).join('')}</ul>` : ''}
        </section>`;
    }).join('');
}

/** The full record of one audit entry, for its dialog. */
export function renderAuditDialog(seq) {
    const e = (state.auditLogs ?? []).find((x) => String(x.seq) === String(seq));
    if (!e) return '';
    const ms = entryMs(e);
    const line = (label, value, mono = false) => value ? `<div class="hairline-t py-3">
        <p class="text-[13px] ink-3">${escapeHtml(label)}</p>
        <p class="mt-0.5 break-all ${mono ? 'font-mono text-[13px]' : 'text-[15px]'}">${escapeHtml(value)}</p></div>` : '';
    return `<div class="surface-overlay rounded-[14px] w-full max-w-lg p-6 my-auto" role="dialog" aria-modal="true" aria-labelledby="panel-title">
        <div class="flex items-start justify-between gap-4 mb-4">
            <div class="min-w-0">
                <p class="text-[13px] ink-3">Audit entry #${escapeHtml(String(e.seq ?? '-'))}</p>
                <h3 id="panel-title" class="text-lg font-semibold mt-0.5 break-words">${escapeHtml(e.action ?? '')}</h3>
            </div>
            <button type="button" data-action="panel:close" class="icon-btn shrink-0" aria-label="Close">
                <svg viewBox="0 0 24 24" class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button>
        </div>
        ${line('Detail', e.detail)}
        ${line('Who', `${whoOf(e)}${e.actorRole && e.actorRole !== 'system' ? ' · ' + (ROLE_LABELS[e.actorRole] ?? e.actorRole) : ''}`)}
        ${line('Area', AREA_LABELS[e.category] ?? 'Money')}
        ${line('When', fmtDateTime(ms))}
        ${line('Hash', e.hash, true)}
        ${line('Previous hash', e.prevHash ?? e.previousHash, true)}
        <div class="hairline-t"></div>
    </div>`;
}

/* --------------------------------------------------------- Data health */

function healthTab() {
    const report = integrityReport();
    const summary = report.clean
        ? `${report.checked} entries checked, no problems`
        : `${report.checked} entries checked, ${report.findings.length} problem${report.findings.length === 1 ? '' : 's'}`;
    const head = `<div class="flex flex-wrap items-center justify-between gap-3 mb-4">
        <p class="text-[15px]">${statusDot(summary, report.clean ? 'active' : report.findings.some((f) => f.level === 'critical') ? 'danger' : 'pending')}</p>
        ${button('Re-run', { action: 'integrity:run', tone: 'ghost', size: 'sm' })}
    </div>`;
    if (report.clean) return head;

    const rows = report.findings.slice(0, 100).map((f) => {
        const tx = state.transactions.find((t) => t.id === f.id);
        return listRow({
            title: f.message,
            details: escapeHtml(`${f.level === 'critical' ? 'Problem' : 'Warning'} · ${f.id ?? ''}`),
            right: statusDot(f.level === 'critical' ? 'Bad' : 'Check', f.level === 'critical' ? 'danger' : 'pending'),
            action: tx ? 'ledger:open' : '',
            data: tx ? { id: tx.id } : {}
        });
    }).join('');
    return `${head}<ul class="hairline-b">${rows}</ul>`;
}

/* ---------------------------------------------------------------- Page */

export function render() {
    const tab = currentTab();
    const count = held().length;
    const actions = tab === 'audit'
        ? `${button('Verify chain', { action: 'audit:verify', tone: 'ghost' })}${exportMenu()}`
        : '';
    const items = [
        { id: 'approvals', label: 'Approvals', count: count || '' },
        ...(can('audit.view') ? [{ id: 'audit', label: 'Audit trail' }] : []),
        { id: 'health', label: 'Data health' }
    ];
    const body = { approvals: approvalsTab, audit: auditTab, health: healthTab }[tab]();
    return `
        ${pageTitle('Governance', '', actions)}
        ${tabs('governance', items, tab)}
        ${body}`;
}

export const view = { id: 'governance', label: 'Governance', render };
