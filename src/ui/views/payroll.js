/**
 * Payroll: the people paid, and each month's run from draft to finished.
 * Payslips print or save as PDF. Paying people and remitting PAYE are then
 * recorded as entries ("Net pay", "PAYE", "Pension", "NHF").
 */
import { state } from '../../core/state.js';
import { escapeHtml } from '../../core/dom.js';
import { fmt } from '../../core/money.js';
import { monthLabel } from '../../core/time.js';
import { can } from '../../core/rbac.js';
import { pageTitle, button, statusDot, listRow, tabs, faint, emptyState, panel, factRow, unverifiedNote } from '../components.js';

const TABS = [{ id: 'people', label: 'People' }, { id: 'runs', label: 'Runs' }];

export function currentTab() {
    return TABS.some((t) => t.id === state.ui.sub) ? state.ui.sub : 'people';
}

const monthlyGross = (e) => (e.basicMinor ?? 0) + (e.housingMinor ?? 0) + (e.transportMinor ?? 0) + (e.otherMinor ?? 0);

function peopleTab() {
    const list = (state.employees ?? []).slice().sort((a, b) => (a.status === 'left') - (b.status === 'left') || a.name.localeCompare(b.name));
    if (!list.length) return faint('People paid a salary. Their PAYE, pension and NHF are worked out each month from what you enter here.')
        + emptyState('No one on payroll yet.', can('payroll.manage') ? button('Add person', { action: 'payroll:person-new' }) : '');
    return `<ul class="hairline-b">${list.map((e) => listRow({
        title: e.name,
        details: escapeHtml([e.role, `${fmt(monthlyGross(e))} a month`, e.tin ? `TIN ${e.tin}` : 'no TIN', e.pensionPin ? 'pension PIN on file' : ''].filter(Boolean).join(' · ')),
        right: statusDot(e.status === 'left' ? 'Left' : 'Active', e.status === 'left' ? 'void' : 'active'),
        action: can('payroll.manage') ? 'payroll:person-edit' : '',
        data: { id: e.id }
    })).join('')}</ul>`;
}

const RUN_TONE = { draft: 'pending', final: 'active', void: 'void' };
const RUN_LABEL = { draft: 'Draft', final: 'Finished', void: 'Cancelled' };

function runsTab() {
    const runs = (state.payrollRuns ?? []).slice().sort((a, b) => b.monthKey.localeCompare(a.monthKey));
    if (!runs.length) return faint('Each month: draft the run, check the payslips, then finish it. Finishing puts salaries and what is owed to the tax office in the books.')
        + emptyState('No payroll runs yet.', can('payroll.manage') ? button('Start a run', { action: 'payroll:run-new' }) : '');
    return `<ul class="hairline-b">${runs.map((r) => listRow({
        title: monthLabel(r.monthKey),
        details: escapeHtml([`${r.totals?.people ?? 0} people`, `net ${fmt(r.totals?.netMinor ?? 0)}`, `PAYE ${fmt(r.totals?.payeMinor ?? 0)}`, r.lateFrom ? `counts in ${monthLabel(r.postedMonthKey)}` : ''].filter(Boolean).join(' · ')),
        right: statusDot(RUN_LABEL[r.status] ?? r.status, RUN_TONE[r.status] ?? 'info'),
        action: 'payroll:run', data: { id: r.id }
    })).join('')}</ul>`;
}

export function renderRunDialog(id) {
    const r = (state.payrollRuns ?? []).find((x) => x.id === id);
    if (!r) return '';
    const t = r.totals ?? {};
    const footer = [];
    if (r.status !== 'void') footer.push(button('Print payslips', { action: 'payroll:print', data: { id }, tone: 'ghost' }));
    if (can('payroll.manage')) {
        if (r.status === 'draft') {
            footer.push(button('Recalculate', { action: 'payroll:run-recalc', data: { month: r.monthKey }, tone: 'ghost' }));
            footer.push(button('Finish run', { action: 'payroll:run-final', data: { id } }));
        }
        if (r.status !== 'void') footer.unshift(button('Cancel run', { action: 'payroll:run-void', data: { id }, tone: 'ghost' }));
    }
    return panel({
        kicker: `Payroll · ${RUN_LABEL[r.status]}`, title: monthLabel(r.monthKey), wide: true,
        body: `${factRow('Gross pay', fmt(t.grossMinor ?? 0))}
            ${factRow('PAYE', fmt(t.payeMinor ?? 0))}
            ${factRow('Pension (employee + employer)', fmt((t.pensionMinor ?? 0) + (t.employerPensionMinor ?? 0)))}
            ${t.nhfMinor ? factRow('NHF', fmt(t.nhfMinor)) : ''}
            ${t.nhisMinor ? factRow('Health insurance', fmt(t.nhisMinor)) : ''}
            ${factRow('Net pay to people', fmt(t.netMinor ?? 0), { strong: true })}
            <h4 class="text-[13px] ink-3 font-medium mt-6 mb-1">Payslips</h4>
            <ul class="hairline-b">${(r.slips ?? []).map((s) => `<li class="hairline-t py-2.5 flex items-baseline justify-between gap-4">
                <span class="min-w-0"><span class="block text-[15px] truncate">${escapeHtml(s.name)}</span>
                <span class="block text-[13px] ink-3">Gross ${escapeHtml(fmt(s.grossMinor))} · PAYE ${escapeHtml(fmt(s.payeMinor))} · pension ${escapeHtml(fmt(s.pensionMinor))}</span></span>
                <span class="text-[15px] tabular-nums">${escapeHtml(fmt(s.netMinor))}</span></li>`).join('')}</ul>
            ${r.status === 'final' ? '<p class="text-[13px] ink-3 mt-4">Now record paying people as an entry with the category "Net pay", and remitting with "PAYE", "Pension" or "NHF".</p>' : ''}
            ${r.voidReason ? `<p class="text-[13px] ink-3 mt-4">Cancelled: ${escapeHtml(r.voidReason)}</p>` : ''}`,
        footer: footer.join('')
    });
}

/** Payslips for print: one per page. */
export function payslipsPrintHtml(run) {
    const org = escapeHtml(state.org?.orgName ?? '');
    return (run.slips ?? []).map((s, i) => `<section style="${i ? 'page-break-before:always' : ''}">
        <div class="head"><div><h1>Payslip</h1><p class="muted">${org} · ${escapeHtml(monthLabel(run.monthKey))}</p></div>
        <div style="text-align:right"><strong>${escapeHtml(s.name)}</strong>${s.tin ? `<br><span class="muted">TIN ${escapeHtml(s.tin)}</span>` : ''}</div></div>
        <h2>Earnings</h2><table><tbody>${s.earnings.map((e) => `<tr><td>${escapeHtml(e.label)}</td><td class="n">${escapeHtml(fmt(e.minor))}</td></tr>`).join('')}
            <tr class="sub"><td>Gross</td><td class="n">${escapeHtml(fmt(s.grossMinor))}</td></tr></tbody></table>
        <h2>Deductions</h2><table><tbody>${s.deductions.map((d) => `<tr><td>${escapeHtml(d.label)}</td><td class="n">${escapeHtml(fmt(d.minor))}</td></tr>`).join('')}</tbody></table>
        <table><tbody><tr class="total"><td>Net pay</td><td class="n">${escapeHtml(fmt(s.netMinor))}</td></tr></tbody></table>
        <p class="note">Employer pension contribution ${escapeHtml(fmt(s.employerPensionMinor))}. PAYE worked out on the yearly figure and spread over twelve months.</p>
    </section>`).join('');
}

export function render() {
    const tab = currentTab();
    const actions = can('payroll.manage')
        ? (tab === 'people' ? ((state.employees ?? []).length ? button('Add person', { action: 'payroll:person-new' }) : '')
            : (state.payrollRuns ?? []).length ? button('Start a run', { action: 'payroll:run-new' }) : '')
        : '';
    return `${pageTitle('Payroll', '', actions)}${unverifiedNote('PAYE uses rates from published summaries that have not been checked against the official text. Check before you pay. These are calculations, not tax advice.')}${tabs('payroll', TABS, tab)}${tab === 'people' ? peopleTab() : runsTab()}`;
}

export const view = { id: 'payroll', label: 'Payroll', render };
