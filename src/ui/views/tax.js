/**
 * Tax: VAT, withholding, PAYE, company tax, the monthly filing pack and the
 * rules behind every figure. Trea calculates; it does not file or advise.
 */
import { state } from '../../core/state.js';
import { escapeHtml } from '../../core/dom.js';
import { fmt } from '../../core/money.js';
import { monthLabel, monthKey } from '../../core/time.js';
import { can } from '../../core/rbac.js';
import { pageTitle, button, statusDot, listRow, switchTitle, faint, emptyState, panel, factRow, statementBlock, unverifiedNote, INPUT_CLASS } from '../components.js';
import { countedEntries, chart, allJournals } from '../../features/books.js';
import { stateOf } from '../../features/periods.js';
import { vatReturn, whtSchedule, companyTax, monthBounds } from '../../calc/tax/engine.js';
import { ALL_RULES } from '../../calc/tax/rules.js';
import { profitAndLoss } from '../../calc/financials.js';

const TABS = [
    { id: 'vat', label: 'VAT' },
    { id: 'wht', label: 'Withholding' },
    { id: 'paye', label: 'PAYE' },
    { id: 'company', label: 'Company tax' },
    { id: 'filing', label: 'Filing' },
    { id: 'rules', label: 'Rules' }
];

export function currentTab() {
    return TABS.some((t) => t.id === state.ui.sub) ? state.ui.sub : 'vat';
}

function prevMonth(mk) {
    const [y, m] = mk.split('-').map(Number);
    return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** Returns are for a month that has ended, so default to last month. */
export const taxMonth = () => state.ui.taxMonth ?? prevMonth(monthKey());

const monthPicker = () => `<input type="month" class="${INPUT_CLASS} max-w-[180px]" value="${taxMonth()}" data-change="tax:month" aria-label="Month">`;

function cited(rule) {
    if (!rule) return '';
    return `<p class="text-[13px] ink-3 mt-6">Rule set ${escapeHtml(rule.id)} · from ${rule.source?.url
        ? `<a class="underline" href="${escapeHtml(rule.source.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(rule.source.title)}</a>`
        : escapeHtml(rule.source?.title ?? '')}${checkedNote(rule)}</p>`;
}

function checkedNote(rule) {
    if (rule.basis === 'law') return ` · checked against the law on ${escapeHtml(rule.verifiedOn)}`;
    if (rule.basis === 'summary') return ` · checked against this summary on ${escapeHtml(rule.verifiedOn)}; the law's own text was not available`;
    return ' · not checked against the official text';
}

/* -------------------------------------------------------------------- VAT */

function vatTab() {
    const mk = taxMonth();
    const r = vatReturn({ entries: countedEntries(), invoices: state.invoices ?? [], ...monthBounds(mk) });
    const lines = [...r.output.lines.map((l) => ({ ...l, side: 'Charged' })), ...r.input.lines.map((l) => ({ ...l, side: 'Paid' }))];
    return `<div class="flex flex-wrap items-center justify-between gap-3 mb-6">
            <p class="text-[15px]">${r.payableMinor ? `${escapeHtml(fmt(r.payableMinor))} to pay by ${escapeHtml(r.dueDate)}` : r.refundableMinor ? `${escapeHtml(fmt(r.refundableMinor))} to claim back` : 'Nothing to pay'}</p>
            ${monthPicker()}</div>
        ${statementBlock('Sales', [
            { label: 'Standard-rated', amountMinor: r.output.standardMinor },
            { label: 'Zero-rated', amountMinor: r.output.zeroMinor },
            { label: 'Exempt', amountMinor: r.output.exemptMinor }
        ], r.output.vatMinor, { totalLabel: 'VAT charged' })}
        ${statementBlock('Purchases', [], r.input.vatMinor, { totalLabel: 'VAT paid on purchases' })}
        ${factRow(r.refundableMinor ? 'To claim back' : 'To pay', fmt(r.payableMinor || r.refundableMinor), { strong: true })}
        <h3 class="text-[15px] font-semibold mt-10 mb-1">Lines</h3>
        ${lines.length ? `<ul class="hairline-b">${lines.map((l) => listRow({
            title: l.who || l.ref,
            details: escapeHtml([l.date, l.ref, l.side, `net ${fmt(l.netMinor)}`].join(' · ')),
            right: `<span class="text-[15px] tabular-nums">${escapeHtml(fmt(l.vatMinor))}</span>`
        })).join('')}</ul>` : emptyState('No VAT recorded this month. Add VAT on an entry, or issue an invoice.')}
        ${cited(r.rule)}`;
}

/* ------------------------------------------------------------- Withholding */

function whtTab() {
    const mk = taxMonth();
    const s = whtSchedule({ entries: countedEntries(), ...monthBounds(mk) });
    const rows = (list) => list.length ? `<ul class="hairline-b">${list.map((r) => listRow({
        title: r.who || r.ref,
        details: escapeHtml([r.date, r.type, r.tin ? `TIN ${r.tin}` : 'no TIN', `gross ${fmt(r.grossMinor)}`].join(' · ')),
        right: `<span class="text-[15px] tabular-nums">${escapeHtml(fmt(r.whtMinor))}</span>`
    })).join('')}</ul>` : emptyState('None this month.');
    return `<div class="flex flex-wrap items-center justify-between gap-3 mb-6">
            <p class="text-[15px]">${s.toRemitMinor ? `${escapeHtml(fmt(s.toRemitMinor))} to remit by ${escapeHtml(s.dueDate)}` : 'Nothing to remit'}</p>
            <div class="flex gap-2 items-center">${monthPicker()}${button('Work it out', { action: 'tax:wht-calc', tone: 'ghost', size: 'sm' })}</div></div>
        ${s.missingTin ? `<p class="text-[13px] mb-4">${statusDot(`${s.missingTin} payment${s.missingTin === 1 ? '' : 's'} without the recipient's TIN. The rate may be doubled.`, 'pending')}</p>` : ''}
        <h3 class="text-[15px] font-semibold mb-1">We withheld (to remit)</h3>${rows(s.deducted)}
        <h3 class="text-[15px] font-semibold mt-10 mb-1">Withheld from us (credits to collect)</h3>${rows(s.suffered)}
        ${cited(s.rule)}`;
}

export function renderWhtResult(result, gross) {
    return panel({
        kicker: 'Withholding tax', title: fmt(result.whtMinor),
        body: `${factRow('Payment', fmt(gross))}${factRow('Rate', `${(result.rate * 100).toFixed(1).replace(/\.0$/, '')}%`)}
            ${factRow('Pay the supplier', fmt(gross - result.whtMinor), { strong: true })}
            <p class="text-[13px] ink-3 mt-4">${escapeHtml(result.reason)}</p>${cited(result.rule)}`
    });
}

/* -------------------------------------------------------------------- PAYE */

function payeTab() {
    const runs = (state.payrollRuns ?? []).filter((r) => r.status === 'final').slice().sort((a, b) => b.monthKey.localeCompare(a.monthKey));
    return `<div class="flex flex-wrap items-center justify-between gap-3 mb-6">
            <p class="text-[13px] ink-3 max-w-[60ch]">PAYE comes from finished payroll runs. Use the calculator for one person.</p>
            ${button('Work out PAYE', { action: 'tax:paye-calc', tone: 'ghost', size: 'sm' })}</div>
        ${runs.length ? `<ul class="hairline-b">${runs.map((r) => listRow({
            title: monthLabel(r.monthKey),
            details: escapeHtml(`${r.totals.people} people · gross ${fmt(r.totals.grossMinor)} · pension ${fmt(r.totals.pensionMinor + r.totals.employerPensionMinor)}`),
            right: `<span class="text-[15px] tabular-nums">${escapeHtml(fmt(r.totals.payeMinor))}</span>`,
            action: 'nav', data: { target: 'payroll/runs' }
        })).join('')}</ul>` : emptyState('No finished payroll yet.', can('payroll.manage') ? button('Open payroll', { action: 'nav', data: { target: 'payroll' }, tone: 'ghost' }) : '')}`;
}

export function renderPayeResult(a, monthly) {
    const pct = (r) => `${(r * 100).toFixed(1).replace(/\.0$/, '')}%`;
    return panel({
        kicker: 'PAYE for a year', title: `${fmt(a.taxMinor)} a year · ${fmt(Math.round(a.taxMinor / 12))} a month`,
        body: `${factRow('Gross pay for the year', fmt(a.grossMinor))}
            ${a.reliefs.map((r) => factRow(r.label, `− ${fmt(r.minor)}`)).join('')}
            ${factRow('Taxable income', fmt(a.chargeableMinor), { strong: true })}
            <h4 class="text-[13px] ink-3 font-medium mt-6 mb-1">Bands</h4>
            ${a.working.map((w) => factRow(`${fmt(w.sliceMinor)} at ${pct(w.rate)}`, fmt(w.taxMinor))).join('')}
            ${a.minimumApplied ? '<p class="text-[13px] mt-2">The minimum tax applied because the banded tax was lower.</p>' : ''}
            ${factRow('Effective rate', pct(a.effectiveRate), { strong: true })}
            ${factRow('Take-home a month (after PAYE, pension, NHF, health)', fmt(monthly), { strong: true })}
            ${cited(a.rule)}`,
        wide: true
    });
}

/* ------------------------------------------------------------ Company tax */

function companyTab() {
    const profile = state.taxProfile ?? {};
    const yearEndMonth = String(profile.yearEndMonth ?? '12').padStart(2, '0');
    const year = Number(state.ui.taxYear ?? (monthKey().slice(5) > yearEndMonth ? monthKey().slice(0, 4) : Number(monthKey().slice(0, 4)) - 1));
    const toMonth = `${year}-${yearEndMonth}`;
    const [y, m] = toMonth.split('-').map(Number);
    const fromMonth = m === 12 ? `${y}-01` : `${y - 1}-${String(m + 1).padStart(2, '0')}`;
    const pl = profitAndLoss(allJournals(), chart(), { fromMonth, toMonth });
    const fixedAssets = (state.assets ?? []).filter((a) => !a.disposedOn && String(a.acquiredOn).slice(0, 7) <= toMonth).reduce((s, a) => s + a.costMinor, 0);
    const t = companyTax({
        turnoverMinor: pl.income.totalMinor,
        assessableProfitMinor: pl.netMinor,
        fixedAssetsMinor: fixedAssets,
        professionalServices: Boolean(profile.professionalServices),
        nonResident: false
    }, { yearEndKey: `${toMonth}-28` });
    const yearOptions = Array.from({ length: 6 }, (_, i) => Number(monthKey().slice(0, 4)) - i)
        .map((yy) => `<option value="${yy}"${yy === year ? ' selected' : ''}>Year ending ${monthLabel(`${yy}-${yearEndMonth}`)}</option>`).join('');
    const notCompany = profile.entityType && profile.entityType !== 'company';
    return `<div class="flex flex-wrap items-center justify-between gap-3 mb-6">
            <p class="text-[15px]">${escapeHtml(t.classification ?? '')}${t.taxMinor ? ` · ${escapeHtml(fmt(t.taxMinor))}` : ' · no tax at this size'}</p>
            <select class="${INPUT_CLASS} max-w-[260px]" data-change="tax:year" aria-label="Year">${yearOptions}</select></div>
        ${notCompany ? `<p class="text-[13px] mb-4">${statusDot('Your tax profile says this is not a company. Company tax may not apply.', 'pending')}</p>` : ''}
        ${factRow('Turnover', fmt(t.turnoverMinor))}
        ${factRow('Profit in the books', fmt(pl.netMinor))}
        ${factRow('Fixed assets at cost', fmt(fixedAssets))}
        ${t.lines.map((l) => l.minor != null ? factRow(l.label, fmt(l.minor)) : factRow(l.label, l.note ?? '')).join('')}
        ${factRow('Total', fmt(t.taxMinor), { strong: true })}
        <p class="text-[13px] ink-3 mt-4 max-w-[70ch]">An estimate from book profit. The return starts from book profit and adjusts it: expenses the law does not allow, capital allowances instead of depreciation, and losses brought forward. ${t.note ? escapeHtml(t.note) : ''}</p>
        ${cited(t.rule)}`;
}

/* ------------------------------------------------------------------ Filing */

function filingTab() {
    const entries = countedEntries();
    const months = [];
    let mk = prevMonth(monthKey());
    for (let i = 0; i < 12; i++) { months.push(mk); mk = prevMonth(mk); }
    const profile = state.taxProfile ?? {};
    return `${!profile.tin ? `<p class="text-[13px] mb-4">${statusDot('Add your TIN in the tax profile so it prints on the filing pack.', 'pending')}</p>` : ''}
        <ul class="hairline-b">${months.map((m) => {
            const b = monthBounds(m);
            const vat = vatReturn({ entries, invoices: state.invoices ?? [], ...b });
            const wht = whtSchedule({ entries, ...b });
            const run = (state.payrollRuns ?? []).find((r) => r.monthKey === m && r.status === 'final');
            const total = vat.payableMinor + wht.toRemitMinor + (run?.totals?.payeMinor ?? 0);
            const s = stateOf(m);
            return listRow({
                title: monthLabel(m),
                details: escapeHtml([`VAT ${fmt(vat.payableMinor)}`, `withholding ${fmt(wht.toRemitMinor)}`, `PAYE ${fmt(run?.totals?.payeMinor ?? 0)}`, `due ${vat.dueDate}`].join(' · ')),
                right: `<span class="flex items-center gap-3"><span class="text-[15px] tabular-nums hidden sm:inline">${escapeHtml(fmt(total))}</span>${statusDot(s === 'locked' ? 'Filed' : 'Not filed', s === 'locked' ? 'active' : 'pending')}</span>`,
                action: 'tax:filing', data: { month: m }
            });
        }).join('')}</ul>`;
}

export function renderFilingDialog(mk) {
    const s = stateOf(mk);
    return panel({
        kicker: 'Filing', title: monthLabel(mk),
        body: `<p class="text-[15px] ink-2 mb-4">Download the pack, file with the tax office, then lock the month so the filed figures never change.</p>
            ${factRow('Month', s === 'locked' ? 'Locked, filed' : s[0].toUpperCase() + s.slice(1))}`,
        footer: [
            can('tax.manage') ? button('Download filing pack', { action: 'tax:pack', data: { month: mk }, tone: 'ghost' }) : '',
            can('period.manage') && s !== 'locked' ? button('Mark filed and lock', { action: 'books:period-lock', data: { month: mk } }) : ''
        ].join('')
    });
}

/* ------------------------------------------------------------------- Rules */

function rulesTab() {
    const names = { VAT: 'Value added tax', WHT: 'Withholding tax', PAYE: 'PAYE (personal income tax)', CIT: 'Company income tax' };
    return faint('Every figure uses the rules in force on its date. Each set names where it came from.')
        + Object.entries(ALL_RULES).map(([k, list]) => `<h3 class="text-[13px] ink-3 font-medium mt-8 mb-1">${names[k]}</h3>
        <ul class="hairline-b">${list.map((r) => listRow({
            title: r.id,
            details: escapeHtml(`From ${r.from}${r.to ? ' to ' + r.to : ' onwards'} · ${r.source?.title ?? ''}`),
            right: statusDot(
                r.basis === 'law' ? 'Checked against the law' : r.basis === 'summary' ? 'Checked against a summary' : 'Not checked',
                r.basis === 'law' ? 'active' : 'pending')
        })).join('')}</ul>`).join('');
}

/* -------------------------------------------------------------------- Page */

export function render() {
    const tab = currentTab();
    const body = { vat: vatTab, wht: whtTab, paye: payeTab, company: companyTab, filing: filingTab, rules: rulesTab }[tab]();
    const actions = can('tax.manage') ? button('Tax profile', { action: 'tax:profile', tone: 'ghost' }) : '';
    return `${switchTitle('Tax', TABS, tab, { view: 'tax', actions })}${unverifiedNote()}${body}`;
}

export const view = { id: 'tax', label: 'Tax', render };
