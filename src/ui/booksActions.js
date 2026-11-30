/**
 * Every action on the Books, Tax, Payroll, Invoices, Financials and Forecast
 * screens. Kept apart from app.js so that file stays readable; app.js passes
 * in its panel and render helpers.
 */
import { state } from '../core/state.js';
import { $, onAction } from '../core/dom.js';
import { fmt, toMinor } from '../core/money.js';
import { dayKey, monthKey, monthLabel } from '../core/time.js';
import { ok, warn, info, confirmDialog, formDialog } from './toast.js';
import { printDocument, printTable } from './print.js';

import * as booksView from './views/books.js';
import * as taxView from './views/tax.js';
import * as payrollView from './views/payroll.js';
import * as invoicesView from './views/invoices.js';
import * as reportsView from './views/reports.js';
import * as planningView from './views/planning.js';

import {
    chart, allJournals, postJournal, voidJournal, saveAccount, addFxRate, postRevaluation,
    saveEmployee, draftPayrollRun, finalisePayrollRun, voidPayrollRun, saveAsset, saveLoan, recordLoanPayment,
    saveInvoice, issueInvoice, markInvoicePaid, voidInvoice,
    readStatementFile, previewStatement, commitStatement, reconcileToStatement, exportFilingPack
} from '../features/books.js';
import { reopenMonth, closeAgain, lockMonth } from '../features/periods.js';
import { saveTaxProfile } from '../features/store.js';
import { ACCOUNT_TYPES } from '../calc/accounts.js';
import { trialBalance } from '../calc/accounts.js';
import { whtOn, whtTypes, payeAnnual } from '../calc/tax/engine.js';

const TYPE_OPTIONS = ACCOUNT_TYPES.map((t) => ({ value: t, label: t[0].toUpperCase() + t.slice(1) }));

async function askReason(title, label, hint = '') {
    const v = await formDialog({ title, submitLabel: 'Continue', fields: [{ name: 'reason', label, type: 'textarea', required: true, hint }] });
    return v?.reason ?? null;
}

const major = (minor) => (minor ? String(minor / 100) : '');

export function registerBooksActions({ openPanel, closePanel, run, renderCurrentView }) {
    const reopen = (markup, trigger) => openPanel(markup, trigger);

    /* ----------------------------------------------------------- Accounts */
    onAction('books:account', ({ code }, t) => reopen(booksView.renderAccountDialog(code), t));
    const accountDialog = async (code = null) => {
        const a = code ? chart().find((x) => x.code === code) : null;
        const v = await formDialog({
            title: a ? `Edit ${a.code}` : 'Add account',
            fields: [
                { name: 'code', label: 'Code', value: a?.code ?? '', required: true, hint: '3 to 6 digits. 1 assets, 2 owed, 3 equity, 4 income, 5 and 6 expenses.' },
                { name: 'name', label: 'Name', value: a?.name ?? '', required: true },
                { name: 'type', label: 'Kind', type: 'select', value: a?.type ?? 'expense', options: TYPE_OPTIONS },
                { name: 'categories', label: 'Categories that land here', value: (a?.categories ?? []).join(', '), hint: 'Optional, separated by commas.' },
                ...(a?.custom ? [{ name: 'archived', label: 'Hide this account', type: 'checkbox', value: false }] : [])
            ]
        });
        if (!v) return;
        await saveAccount(v);
        closePanel();
        ok('Account saved.');
    };
    onAction('books:account-new', () => run(() => accountDialog()));
    onAction('books:account-edit', ({ code }) => run(() => accountDialog(code)));

    /* ------------------------------------------------------------ Journal */
    onAction('books:journal', ({ id }, t) => reopen(booksView.renderJournalDialog(id), t));
    onAction('books:journal-new', (_, t) => reopen(booksView.renderJournalEditor(), t));
    onAction('books:journal-line', () => {
        const host = $('#je-lines');
        if (!host) return;
        host.insertAdjacentHTML('beforeend', booksView.journalLineRow(host.children.length));
        host.lastElementChild.querySelector('select')?.focus();
    });
    onAction('books:journal-post', () => run(async () => {
        const lines = [...document.querySelectorAll('#je-lines [data-line]')].map((row) => ({
            account: row.querySelector('[data-k="account"]').value,
            debit: row.querySelector('[data-k="debit"]').value,
            credit: row.querySelector('[data-k="credit"]').value
        }));
        await postJournal({ date: $('#je-date')?.value, memo: $('#je-memo')?.value, lines });
        closePanel();
        ok('Journal posted.');
    }));
    onAction('books:journal-void', ({ id }) => run(async () => {
        const reason = await askReason('Void journal', 'Why', 'The journal stays on record, marked void.');
        if (!reason) return;
        await voidJournal(id, reason);
        closePanel();
        ok('Journal voided.');
    }));
    document.addEventListener('input', (e) => {
        if (!e.target.closest?.('#je-lines')) return;
        let dr = 0, cr = 0;
        for (const row of document.querySelectorAll('#je-lines [data-line]')) {
            dr += toMinor(row.querySelector('[data-k="debit"]').value) || 0;
            cr += toMinor(row.querySelector('[data-k="credit"]').value) || 0;
        }
        const el = $('#je-check');
        if (el) el.textContent = dr === cr ? `Balanced at ${fmt(dr)}.` : `Debits ${fmt(dr)}, credits ${fmt(cr)}: ${fmt(Math.abs(dr - cr))} apart.`;
    });

    onAction('books:print-trial', () => {
        const mk = state.ui.bookMonth ?? monthKey();
        const tb = trialBalance(allJournals(), chart(), { toMonth: mk });
        printDocument(`Trial balance ${mk}`, `<h1>Trial balance</h1><p class="muted">${state.org?.orgName ?? ''} · at the end of ${monthLabel(mk)}</p>`
            + printTable(['Account', 'Debit', 'Credit'], tb.rows.map((r) => [`${r.code} ${r.name}`, r.debitMinor ? fmt(r.debitMinor) : '', r.creditMinor ? fmt(r.creditMinor) : '']),
                { numeric: [1, 2], totals: ['Total', fmt(tb.debitMinor), fmt(tb.creditMinor)] }));
    });

    /* ------------------------------------------------------------- Months */
    onAction('books:period', ({ month }, t) => reopen(booksView.renderPeriodDialog(month), t));
    onAction('books:period-reopen', ({ month }) => run(async () => {
        const reason = await askReason(`Reopen ${monthLabel(month)}`, 'Why it needs reopening', 'Your name, the time and this reason are kept in the month\'s history.');
        if (!reason) return;
        await reopenMonth(month, reason);
        reopen(booksView.renderPeriodDialog(month));
        ok(`${monthLabel(month)} reopened.`);
    }));
    onAction('books:period-close', ({ month }) => run(async () => {
        await closeAgain(month);
        reopen(booksView.renderPeriodDialog(month));
        ok(`${monthLabel(month)} closed again.`);
    }));
    onAction('books:period-lock', ({ month }) => run(async () => {
        const reason = await askReason(`Lock ${monthLabel(month)} for good`, 'What was filed', 'For example "VAT return filed 21 March". A locked month can never be reopened.');
        if (!reason) return;
        const sure = await confirmDialog({ title: 'Lock for good?', body: `${monthLabel(month)} can never be changed again. Later fixes go in the current month.`, confirmLabel: 'Lock', tone: 'danger' });
        if (!sure) return;
        await lockMonth(month, reason);
        closePanel();
        ok(`${monthLabel(month)} locked.`);
    }));

    /* --------------------------------------------------------- Currencies */
    onAction('books:rate-new', () => run(async () => {
        const v = await formDialog({
            title: 'Add exchange rate',
            fields: [
                { name: 'currency', label: 'Currency', value: 'USD', required: true },
                { name: 'rate', label: 'Naira per one unit', type: 'number', required: true },
                { name: 'date', label: 'Date', type: 'date', value: dayKey(), required: true },
                { name: 'source', label: 'Source', hint: 'Where the rate came from, for example your bank or the official window.' }
            ]
        });
        if (!v) return;
        await addFxRate(v);
        ok('Rate added.');
    }));
    onAction('books:revalue', ({ currency }) => run(async () => {
        const sure = await confirmDialog({ title: `Revalue ${currency}?`, body: 'This posts the gain or loss at the latest rate so the books show what the money is worth now.', confirmLabel: 'Post' });
        if (!sure) return;
        await postRevaluation(currency);
        ok('Revaluation posted.');
    }));

    /* ------------------------------------------------------------- Assets */
    onAction('books:asset', ({ id }, t) => reopen(booksView.renderAssetDialog(id), t));
    const assetDialog = async (id = null) => {
        const a = id ? (state.assets ?? []).find((x) => x.id === id) : null;
        const v = await formDialog({
            title: a ? `Edit ${a.name}` : 'Add asset',
            fields: [
                { name: 'name', label: 'Name', value: a?.name ?? '', required: true },
                { name: 'cost', label: 'Cost (₦)', type: 'number', value: major(a?.costMinor), required: true },
                { name: 'acquiredOn', label: 'Bought on', type: 'date', value: a?.acquiredOn ?? dayKey(), required: true },
                { name: 'method', label: 'Spread the cost', type: 'select', value: a?.method ?? 'straight', options: [{ value: 'straight', label: 'Evenly over its life' }, { value: 'reducing', label: 'A yearly % of what is left' }] },
                { name: 'usefulLifeYears', label: 'Useful life (years)', type: 'number', value: a ? a.usefulLifeMonths / 12 : 5 },
                { name: 'ratePct', label: 'Yearly % (for "what is left")', type: 'number', value: a?.ratePct ?? 25 },
                { name: 'residual', label: 'Worth at the end (₦)', type: 'number', value: major(a?.residualMinor) },
                { name: 'disposedOn', label: 'Sold or scrapped on', type: 'date', value: a?.disposedOn ?? '' }
            ]
        });
        if (!v) return;
        await saveAsset({ ...v, id });
        closePanel();
        ok(a ? 'Asset updated.' : 'Asset added. Record what you paid as an entry with the category "Asset purchase".');
    };
    onAction('books:asset-new', () => run(() => assetDialog()));
    onAction('books:asset-edit', ({ id }) => run(() => assetDialog(id)));

    /* -------------------------------------------------------------- Loans */
    onAction('books:loan', ({ id }, t) => reopen(booksView.renderLoanDialog(id), t));
    const loanDialog = async (id = null) => {
        const l = id ? (state.loans ?? []).find((x) => x.id === id) : null;
        const v = await formDialog({
            title: l ? `Edit ${l.name}` : 'Add loan',
            fields: [
                { name: 'name', label: 'Name', value: l?.name ?? '', required: true },
                { name: 'direction', label: 'Which way', type: 'select', value: l?.direction ?? 'received', options: [{ value: 'received', label: 'We borrowed' }, { value: 'given', label: 'We lent' }] },
                { name: 'counterparty', label: 'Lender or borrower', value: l?.counterparty ?? '' },
                { name: 'principal', label: 'Amount (₦)', type: 'number', value: major(l?.principalMinor), required: true },
                { name: 'annualRatePct', label: 'Yearly interest %', type: 'number', value: l?.annualRatePct ?? '' },
                { name: 'termMonths', label: 'Months', type: 'number', value: l?.termMonths ?? 12 },
                { name: 'startDate', label: 'Start date', type: 'date', value: l?.startDate ?? dayKey(), required: true },
                { name: 'method', label: 'Repayment', type: 'select', value: l?.method ?? 'amortising', options: [
                    { value: 'amortising', label: 'Equal monthly payments' },
                    { value: 'interest-only', label: 'Interest monthly, amount at the end' },
                    { value: 'flat', label: 'Flat rate (interest on the full amount)' }] },
                ...(l ? [{ name: 'closed', label: 'Loan is closed', type: 'checkbox', value: l.status === 'closed' }] : [])
            ]
        });
        if (!v) return;
        await saveLoan({ ...v, id, status: v.closed ? 'closed' : 'open', paidRows: l?.paidRows ?? [] });
        closePanel();
        ok(l ? 'Loan updated.' : 'Loan added. Record the money received or lent as an entry ("Loan received" or "Loan given").');
    };
    onAction('books:loan-new', () => run(() => loanDialog()));
    onAction('books:loan-edit', ({ id }) => run(() => loanDialog(id)));
    onAction('books:loan-pay', ({ id, n }) => run(async () => {
        const v = await formDialog({ title: `Record payment ${n}`, submitLabel: 'Record', fields: [{ name: 'date', label: 'Paid on', type: 'date', value: dayKey(), required: true }] });
        if (!v) return;
        await recordLoanPayment(id, Number(n), v.date);
        reopen(booksView.renderLoanDialog(id));
        ok('Payment recorded as two entries: principal and interest.');
    }));

    /* --------------------------------------------------------- Statements */
    let rows = null;
    const showPreview = (override = null) => {
        const s = booksView.getStatementState();
        booksView.setStatementState({ ...s, loading: false, preview: previewStatement(rows, override) });
        renderCurrentView();
    };
    document.addEventListener('change', (e) => {
        if (e.target?.id !== 'statement-file') return;
        const file = e.target.files?.[0];
        if (!file) return;
        booksView.setStatementState({ name: file.name, loading: true });
        renderCurrentView();
        run(async () => {
            try {
                const read = await readStatementFile(file);
                rows = read.rows;
                showPreview();
            } catch (error) {
                booksView.setStatementState(null);
                renderCurrentView();
                throw error;
            }
        });
    });
    onAction('statement:clear', () => { rows = null; booksView.setStatementState(null); renderCurrentView(); });
    onAction('statement:commit', () => run(async () => {
        const p = booksView.getStatementState()?.preview;
        if (!p) return;
        const sure = await confirmDialog({ title: `Record ${p.counts.fresh} lines?`, body: 'Each new line becomes an entry tagged "statement" with the bank\'s date, description and reference. Lines already in the ledger are skipped.', confirmLabel: 'Record' });
        if (!sure) return;
        const result = await commitStatement(p.lines, { onProgress: (d, n) => info(`Recorded ${d} of ${n}`, 900) });
        if (result.failed.length) warn(`${result.recorded} recorded. ${result.failed.length} failed, first: line ${result.failed[0].line}, ${result.failed[0].message}`);
        else ok(`${result.recorded} lines recorded.`);
        showPreview({ headerIndex: p.headerIndex, map: p.map });
    }));
    onAction('statement:reconcile', () => run(async () => {
        const closing = booksView.getStatementState()?.preview?.closing;
        const r = await reconcileToStatement(closing);
        if (r.diffMinor === 0) ok('Reconciled. The ledger and the statement agree.');
        else warn(`Recorded. The ledger and the statement differ by ${fmt(Math.abs(r.diffMinor))}.`);
    }));

    /* ---------------------------------------------------------------- Tax */
    onAction('tax:profile', () => run(async () => {
        const p = state.taxProfile ?? {};
        const v = await formDialog({
            title: 'Tax profile',
            fields: [
                { name: 'entityType', label: 'What the organisation is', type: 'select', value: p.entityType ?? 'company', options: [
                    { value: 'company', label: 'Company' }, { value: 'enterprise', label: 'Business name (sole trader or partnership)' },
                    { value: 'association', label: 'Association, club or cooperative' }, { value: 'ngo', label: 'Charity or NGO' }] },
                { name: 'tin', label: 'TIN', value: p.tin ?? '' },
                { name: 'vatNumber', label: 'VAT number', value: p.vatNumber ?? '' },
                { name: 'vatRegistered', label: 'Registered for VAT', type: 'checkbox', value: p.vatRegistered !== false },
                { name: 'professionalServices', label: 'Provides professional services', type: 'checkbox', value: Boolean(p.professionalServices), hint: 'Affects whether it counts as a small company.' },
                { name: 'yearEndMonth', label: 'Financial year ends in', type: 'select', value: String(p.yearEndMonth ?? '12'), options: Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1).padStart(2, '0'), label: monthLabel(`2026-${String(i + 1).padStart(2, '0')}`).split(' ')[0] })) },
                { name: 'address', label: 'Address on invoices', value: p.address ?? '' },
                { name: 'bankDetails', label: 'How customers pay you (on invoices)', type: 'textarea', value: p.bankDetails ?? '' },
                { name: 'invoicePrefix', label: 'Invoice number prefix', value: p.invoicePrefix ?? 'INV-' }
            ]
        });
        if (!v) return;
        await saveTaxProfile(v);
        ok('Tax profile saved.');
    }));
    onAction('tax:wht-calc', () => run(async () => {
        const v = await formDialog({
            title: 'Work out withholding tax',
            submitLabel: 'Work it out',
            fields: [
                { name: 'amount', label: 'Payment before VAT (₦)', type: 'number', required: true },
                { name: 'type', label: 'Paying for', type: 'select', value: 'services', options: whtTypes(dayKey()).map((t) => ({ value: t.id, label: t.label })) },
                { name: 'kind', label: 'Paid to', type: 'select', value: 'company', options: [{ value: 'company', label: 'A company' }, { value: 'individual', label: 'A person or business name' }] },
                { name: 'resident', label: 'Based in Nigeria', type: 'checkbox', value: true },
                { name: 'hasTin', label: 'They gave their TIN', type: 'checkbox', value: true },
                { name: 'small', label: 'Small supplier', type: 'checkbox', value: false, hint: 'Exempt for small payments when they have a TIN.' }
            ]
        });
        if (!v) return;
        const gross = toMinor(v.amount);
        const r = whtOn(gross, v.type, { kind: v.kind, resident: v.resident, hasTin: v.hasTin, smallSupplier: v.small }, { dateKey: dayKey() });
        openPanel(taxView.renderWhtResult(r, gross));
    }));
    onAction('tax:paye-calc', () => run(async () => {
        const v = await formDialog({
            title: 'Work out PAYE',
            submitLabel: 'Work it out',
            fields: [
                { name: 'basic', label: 'Basic pay a month (₦)', type: 'number', required: true },
                { name: 'housing', label: 'Housing a month (₦)', type: 'number' },
                { name: 'transport', label: 'Transport a month (₦)', type: 'number' },
                { name: 'other', label: 'Other allowances a month (₦)', type: 'number' },
                { name: 'rent', label: 'Rent paid a year (₦)', type: 'number', hint: 'Used for rent relief under the 2026 rules.' },
                { name: 'nhf', label: 'Pays into the National Housing Fund', type: 'checkbox', value: false }
            ]
        });
        if (!v) return;
        const m = (x) => toMinor(x) || 0;
        const monthly = m(v.basic) + m(v.housing) + m(v.transport) + m(v.other);
        const a = payeAnnual({ grossMinor: monthly * 12, basicMinor: m(v.basic) * 12, housingMinor: m(v.housing) * 12, transportMinor: m(v.transport) * 12, rentPaidMinor: m(v.rent), nhf: v.nhf }, { dateKey: dayKey() });
        const net = monthly - Math.round(a.taxMinor / 12) - Math.round(a.pensionMinor / 12) - Math.round(a.nhfMinor / 12);
        openPanel(taxView.renderPayeResult(a, net));
    }));
    onAction('tax:filing', ({ month }, t) => reopen(taxView.renderFilingDialog(month), t));
    onAction('tax:pack', ({ month }) => run(() => exportFilingPack(month)));

    /* ------------------------------------------------------------ Payroll */
    const personDialog = async (id = null) => {
        const e = id ? (state.employees ?? []).find((x) => x.id === id) : null;
        const v = await formDialog({
            title: e ? `Edit ${e.name}` : 'Add person to payroll',
            extraLabel: e && e.status !== 'left' ? 'Mark as left' : '',
            fields: [
                { name: 'name', label: 'Name', value: e?.name ?? '', required: true },
                { name: 'role', label: 'Job', value: e?.role ?? '' },
                { name: 'email', label: 'Email', type: 'email', value: e?.email ?? '' },
                { name: 'tin', label: 'TIN', value: e?.tin ?? '' },
                { name: 'pensionPin', label: 'Pension PIN', value: e?.pensionPin ?? '' },
                { name: 'basic', label: 'Basic a month (₦)', type: 'number', value: major(e?.basicMinor), required: true },
                { name: 'housing', label: 'Housing a month (₦)', type: 'number', value: major(e?.housingMinor) },
                { name: 'transport', label: 'Transport a month (₦)', type: 'number', value: major(e?.transportMinor) },
                { name: 'other', label: 'Other allowances a month (₦)', type: 'number', value: major(e?.otherMinor) },
                { name: 'nhis', label: 'Health insurance a month (₦)', type: 'number', value: major(e?.nhisMinor) },
                { name: 'rentAnnual', label: 'Rent they pay a year (₦)', type: 'number', value: major(e?.rentAnnualMinor), hint: 'For rent relief. Leave empty if not known.' },
                { name: 'nhf', label: 'Pays into the National Housing Fund', type: 'checkbox', value: Boolean(e?.nhf) },
                { name: 'startDate', label: 'Started on', type: 'date', value: e?.startDate ?? '' }
            ]
        });
        if (!v) return;
        if (v.__extra) {
            await saveEmployee({ ...e, basic: e.basicMinor / 100, housing: e.housingMinor / 100, transport: e.transportMinor / 100, other: e.otherMinor / 100, nhis: e.nhisMinor / 100, rentAnnual: e.rentAnnualMinor / 100, status: 'left', id });
            return ok(`${e.name} marked as left.`);
        }
        await saveEmployee({ ...v, id, status: e?.status });
        ok(e ? 'Saved.' : 'Added to payroll.');
    };
    onAction('payroll:person-new', () => run(() => personDialog()));
    onAction('payroll:person-edit', ({ id }) => run(() => personDialog(id)));
    onAction('payroll:run-new', () => run(async () => {
        const v = await formDialog({ title: 'Start a payroll run', submitLabel: 'Work it out', fields: [{ name: 'month', label: 'Month to pay', type: 'month', value: monthKey(), required: true }] });
        if (!v) return;
        const id = await draftPayrollRun(v.month);
        ok('Draft ready. Check the payslips, then finish the run.');
        const run_ = (state.payrollRuns ?? []).find((r) => r.id === id || r.monthKey === v.month);
        if (run_) openPanel(payrollView.renderRunDialog(run_.id));
    }));
    onAction('payroll:run', ({ id }, t) => reopen(payrollView.renderRunDialog(id), t));
    onAction('payroll:run-recalc', ({ month }) => run(async () => {
        await draftPayrollRun(month);
        const r = (state.payrollRuns ?? []).find((x) => x.monthKey === month && x.status === 'draft');
        if (r) reopen(payrollView.renderRunDialog(r.id));
        ok('Recalculated from the current pay details.');
    }));
    onAction('payroll:run-final', ({ id }) => run(async () => {
        const r = (state.payrollRuns ?? []).find((x) => x.id === id);
        const sure = await confirmDialog({ title: `Finish ${monthLabel(r.monthKey)} payroll?`, body: `Salaries of ${fmt(r.totals.grossMinor)} and PAYE of ${fmt(r.totals.payeMinor)} go into the books. A finished run can only be cancelled while its month is open.`, confirmLabel: 'Finish' });
        if (!sure) return;
        await finalisePayrollRun(id);
        reopen(payrollView.renderRunDialog(id));
        ok('Payroll finished.');
    }));
    onAction('payroll:run-void', ({ id }) => run(async () => {
        const r = (state.payrollRuns ?? []).find((x) => x.id === id);
        const reason = r?.status === 'final' ? await askReason('Cancel payroll run', 'Why') : '';
        if (reason === null) return;
        if (r?.status !== 'final' && !await confirmDialog({ title: 'Cancel this draft?', body: 'It can be drafted again.', confirmLabel: 'Cancel run', cancelLabel: 'Keep' })) return;
        await voidPayrollRun(id, reason);
        closePanel();
        ok('Run cancelled.');
    }));
    onAction('payroll:print', ({ id }) => {
        const r = (state.payrollRuns ?? []).find((x) => x.id === id);
        if (r) printDocument(`Payslips ${r.monthKey}`, payrollView.payslipsPrintHtml(r));
    });

    /* ----------------------------------------------------------- Invoices */
    onAction('invoice:open', ({ id }, t) => reopen(invoicesView.renderInvoiceDialog(id), t));
    onAction('invoice:new', (_, t) => { reopen(invoicesView.renderInvoiceEditor(), t); refreshInvoicePreview(); });
    onAction('invoice:edit', ({ id }) => { reopen(invoicesView.renderInvoiceEditor(id)); refreshInvoicePreview(); });
    onAction('invoice:line', () => {
        const host = $('#inv-lines');
        if (!host) return;
        host.insertAdjacentHTML('beforeend', invoicesView.invoiceLineRow(host.children.length));
        host.lastElementChild.querySelector('input')?.focus();
    });
    function refreshInvoicePreview() {
        const root = $('#panel-dialog');
        const out = $('#inv-preview');
        if (!root || !out) return;
        try { out.textContent = invoicesView.previewLine(invoicesView.readInvoiceEditor(root)); } catch { out.textContent = ''; }
    }
    document.addEventListener('input', (e) => { if (e.target.closest?.('#panel-dialog') && $('#inv-preview')) refreshInvoicePreview(); });
    document.addEventListener('change', (e) => { if (e.target.closest?.('#panel-dialog') && $('#inv-preview')) refreshInvoicePreview(); });
    onAction('invoice:save', () => run(async () => {
        const values = invoicesView.readInvoiceEditor($('#panel-dialog'));
        const id = await saveInvoice(values);
        reopen(invoicesView.renderInvoiceDialog(values.id || id));
        ok('Invoice saved as a draft.');
    }));
    onAction('invoice:issue', ({ id }) => run(async () => {
        await issueInvoice(id);
        reopen(invoicesView.renderInvoiceDialog(id));
        ok('Issued. The sale and its VAT now count.');
    }));
    onAction('invoice:paid', ({ id }) => run(async () => {
        const inv = (state.invoices ?? []).find((x) => x.id === id);
        const paid = (inv.payments ?? []).reduce((p, x) => p + x.receivedMinor + x.whtMinor, 0);
        const left = inv.totals.totalMinor - paid;
        const wht = Math.min(inv.totals.whtMinor, left);
        const v = await formDialog({
            title: `Payment for ${inv.number}`, submitLabel: 'Record payment',
            fields: [
                { name: 'receivedOn', label: 'Received on', type: 'date', value: dayKey(), required: true },
                { name: 'received', label: 'Amount received (₦)', type: 'number', value: major(left - wht), required: true },
                { name: 'wht', label: 'Tax the customer withheld (₦)', type: 'number', value: major(wht), hint: 'Ask the customer for the credit note so you can claim it.' }
            ]
        });
        if (!v) return;
        await markInvoicePaid(id, { receivedOn: v.receivedOn, received: v.received, whtWithheld: v.wht });
        reopen(invoicesView.renderInvoiceDialog(id));
        ok('Payment recorded as an entry.');
    }));
    onAction('invoice:void', ({ id }) => run(async () => {
        const inv = (state.invoices ?? []).find((x) => x.id === id);
        const reason = inv.status === 'issued' ? await askReason(`Void ${inv.number}`, 'Why', 'The invoice stays on record, marked void.') : '';
        if (reason === null) return;
        if (inv.status === 'draft' && !await confirmDialog({ title: `Void draft ${inv.number}?`, body: 'It stays on record, marked void.', confirmLabel: 'Void' })) return;
        await voidInvoice(id, reason);
        closePanel();
        ok('Invoice voided.');
    }));
    onAction('invoice:print', ({ id }) => {
        const inv = (state.invoices ?? []).find((x) => x.id === id);
        if (inv) printDocument(`Invoice ${inv.number}`, invoicesView.invoicePrintHtml(inv));
    });

    /* --------------------------------------------------------- Financials */
    onAction('fin:print', () => printDocument('Financial statement', reportsView.financialsPrintHtml()));
    onAction('fin:excel', () => run(async () => {
        if (!globalThis.XLSX) return warn('The spreadsheet library did not load.');
        const X = globalThis.XLSX;
        const s = reportsView.financialStatements();
        const naira = (m) => m / 100;
        const sec = (title, section) => [[title], ...section.rows.map((r) => [r.name, naira(r.amountMinor)]), ['Total', naira(section.totalMinor)], []];
        const wb = X.utils.book_new();
        X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet([[`Profit and loss ${s.from} to ${s.to}`], [], ...sec('Income', s.pl.income), ...sec('Expenses', s.pl.expenses), ['Surplus or deficit', naira(s.pl.netMinor)]]), 'Profit and loss');
        X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet([[`Balance sheet at ${s.to}`], [], ...sec('Assets', s.bs.assets), ...sec('Liabilities', s.bs.liabilities), ...sec('Equity', s.bs.equity)]), 'Balance sheet');
        X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet([[`Cash flow ${s.from} to ${s.to}`], ['Cash at the start', naira(s.cf.openingMinor)], [], ...sec('Operating', s.cf.operating), ...sec('Investing', s.cf.investing), ...sec('Financing', s.cf.financing), ['Exchange rate changes', naira(s.cf.fxEffectMinor)], ['Cash at the end', naira(s.cf.closingMinor)]]), 'Cash flow');
        X.writeFile(wb, `financials_${s.from}_${s.to}.xlsx`);
    }));

    /* ----------------------------------------------------------- Forecast */
    onAction('forecast:add', () => run(async () => {
        const v = await formDialog({
            title: 'Add a what-if', submitLabel: 'Add',
            fields: [
                { name: 'label', label: 'What', required: true, hint: 'For example "New hire" or "Big grant".' },
                { name: 'direction', label: 'Money', type: 'select', value: 'out', options: [{ value: 'out', label: 'Going out' }, { value: 'in', label: 'Coming in' }] },
                { name: 'amount', label: 'Amount (₦)', type: 'number', required: true },
                { name: 'kind', label: 'How often', type: 'select', value: 'monthly', options: [{ value: 'monthly', label: 'Every month' }, { value: 'once', label: 'Once' }] },
                { name: 'fromMonth', label: 'Starting', type: 'month', value: monthKey(), required: true }
            ]
        });
        if (!v) return;
        const m = Math.abs(toMinor(v.amount) || 0);
        const s = planningView.forecastSettings();
        planningView.setForecast({ adjustments: [...s.adjustments, { label: v.label, amountMinor: v.direction === 'in' ? m : -m, kind: v.kind, fromMonth: v.fromMonth }] });
        renderCurrentView();
    }));
    onAction('forecast:remove', ({ index }) => {
        const s = planningView.forecastSettings();
        planningView.setForecast({ adjustments: s.adjustments.filter((_, i) => i !== Number(index)) });
        renderCurrentView();
    });

    /* -------------------------------------------- Selects and pickers (change) */
    const CHANGE = {
        'books:source': (v) => { state.ui.bookSource = v; },
        'books:month': (v) => { if (v) state.ui.bookMonth = v; },
        'tax:month': (v) => { if (v) state.ui.taxMonth = v; },
        'tax:year': (v) => { state.ui.taxYear = v; },
        'fin:statement': (v) => { state.ui.finStatement = v; },
        'fin:from': (v) => { if (v) state.ui.finFrom = v; },
        'fin:to': (v) => { if (v) state.ui.finTo = v; },
        'forecast:months': (v) => planningView.setForecast({ months: Number(v) || 6 }),
        'forecast:income': (v) => planningView.setForecast({ incomeChangePct: Number(v) || 0 }),
        'forecast:spend': (v) => planningView.setForecast({ spendChangePct: Number(v) || 0 }),
        'statement:header': (v) => {
            const p = booksView.getStatementState()?.preview;
            if (!rows || !p) return;
            const idx = Math.max(0, Number(v) - 1);
            showPreview({ headerIndex: idx, map: p.map });
            return true;
        },
        'statement:map': (v, el) => {
            const p = booksView.getStatementState()?.preview;
            if (!rows || !p) return;
            const map = { ...p.map };
            if (v === '') delete map[el.dataset.field]; else map[el.dataset.field] = Number(v);
            showPreview({ headerIndex: Math.max(0, p.headerIndex), map });
            return true;
        }
    };
    document.addEventListener('change', (e) => {
        const el = e.target?.closest?.('[data-change]');
        const fn = el && CHANGE[el.dataset.change];
        if (!fn) return;
        const handled = fn(el.value, el);
        if (!handled) renderCurrentView();
        document.querySelector(`[data-change="${el.dataset.change}"]${el.dataset.field ? `[data-field="${el.dataset.field}"]` : ''}`)?.focus();
    });
}
