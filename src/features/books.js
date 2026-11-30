/**
 * The books: the full double-entry journal built from what Trea already
 * holds, and the writes for journals, accounts, exchange rates, payroll,
 * assets, loans, invoices and bank statements.
 *
 * The journal is derived on read. Entries, issued invoices, finished payroll
 * runs and depreciation each produce balanced journals; only manual journals
 * are stored as journals. Nothing old is rewritten.
 */
import { state } from '../core/state.js';
import { now, dayKey, monthKey, monthLabel } from '../core/time.js';
import { fmt, toMinor } from '../core/money.js';
import { logAudit, AUDIT_CATEGORY } from '../data/audit.js';
import { isCounted } from '../data/ledger.js';
import { createTransaction, ValidationError } from '../data/transactions.js';
import { recordReconciliation } from './records.js';
import { postingFor, stateOf } from './periods.js';
import { guard, addRecord, setRecord, patchRecord, byId } from './store.js';
import {
    chartOf, roleCode, categoryMapFrom, journalForEntry, journalFromManual, validateManualJournal,
    ACCOUNT_TYPES
} from '../calc/accounts.js';
import { fxPositions, revalue, revaluationLines, rateOn } from '../calc/fx.js';
import { payslip, runTotals, payrollJournalLines } from '../calc/payroll.js';
import { depreciationJournals } from '../calc/depreciation.js';
import { loanSchedule } from '../calc/loans.js';
import { invoiceTotals, invoiceJournal, nextInvoiceNumber } from '../calc/invoices.js';
import { findHeader, readStatement, matchLines, balanceBreaks, statementClosing } from '../calc/bankStatement.js';
import { vatReturn, whtSchedule, monthBounds } from '../calc/tax/engine.js';

/* ------------------------------------------------------------ The journal */

export function chart() {
    return chartOf(state.accounts ?? []);
}

export function codes(c = chart()) {
    const roles = ['bank', 'bankFx', 'receivable', 'vatOutput', 'vatInput', 'whtReceivable', 'whtPayable', 'sales',
        'salaries', 'employerPension', 'payePayable', 'pensionPayable', 'nhfPayable', 'nhisPayable', 'netPayPayable',
        'depreciation', 'accumDep', 'fxGain', 'otherIncome', 'otherExpense'];
    return Object.fromEntries(roles.map((r) => [r, roleCode(c, r)]));
}

let memo = { key: null, value: null };

/**
 * Every journal, oldest first. Cached until any of its inputs change
 * (state arrays are replaced, never mutated, on each update).
 */
export function allJournals() {
    const key = [state.transactions, state.journals, state.invoices, state.payrollRuns, state.assets, state.accounts];
    if (memo.key && memo.key.every((v, i) => v === key[i])) return memo.value;

    const c = chart();
    const k = codes(c);
    const customMap = categoryMapFrom(state.accounts ?? []);
    const out = [];

    for (const tx of state.transactions) {
        if (!isCounted(tx)) continue;
        const j = journalForEntry(tx, c, customMap);
        if (j) out.push(j);
    }
    for (const inv of state.invoices ?? []) {
        if (!['issued', 'paid'].includes(inv.status)) continue;
        const j = invoiceJournal(inv, k);
        if (j) out.push(j);
    }
    for (const run of state.payrollRuns ?? []) {
        if (run.status !== 'final' || !run.totals) continue;
        out.push({
            id: 'pay:' + run.id, source: 'payroll', sourceId: run.id,
            date: `${run.monthKey}-28`, monthKey: run.postedMonthKey || run.monthKey,
            memo: `Payroll for ${monthLabel(run.monthKey)}`,
            lines: payrollJournalLines(run.totals, k)
        });
    }
    // Depreciation for months that were already closed when the asset was
    // added counts in the month it was added, like any late entry.
    const throughMonth = monthKey();
    for (const j of depreciationJournals(state.assets ?? [], throughMonth, k)) {
        const asset = (state.assets ?? []).find((a) => a.id === j.sourceId);
        if (asset?.postingFrom && j.monthKey < asset.postingFrom) j.monthKey = asset.postingFrom;
        out.push(j);
    }
    for (const mj of state.journals ?? []) {
        const j = journalFromManual(mj);
        if (j) out.push(j);
    }
    out.sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id.localeCompare(b.id));
    memo = { key, value: out };
    return out;
}

/** Entries that count, for tax and forecasts. */
export const countedEntries = () => state.transactions.filter((tx) => isCounted(tx));

/* ------------------------------------------------------- Manual journals */

/**
 * Post a journal. lines: [{ account, debit, credit, memo }] in naira as typed.
 * The month it counts in follows the period rule.
 */
export async function postJournal({ date, memo, lines, kind = 'manual' }) {
    guard('journal.post');
    const signed = (lines ?? []).map((l) => ({
        account: String(l.account ?? '').trim(),
        amountMinor: (toMinor(l.debit) || 0) - (toMinor(l.credit) || 0),
        memo: String(l.memo ?? '').slice(0, 120)
    }));
    const check = validateManualJournal({ date, lines: signed, kind }, chart());
    if (!check.ok) throw new ValidationError(check.errors[0]);
    const { monthKey: mk, lateFrom } = postingFor(date);
    const total = check.lines.filter((l) => l.amountMinor > 0).reduce((s, l) => s + l.amountMinor, 0);
    return addRecord('journals', {
        date, monthKey: mk, lateFrom, kind,
        memo: String(memo ?? '').trim().slice(0, 300),
        lines: check.lines.map((l) => ({ account: l.account, amountMinor: Math.round(l.amountMinor), memo: l.memo ?? '' })),
        voidedAtMs: null, voidedBy: null, voidReason: null
    }, `Posted a journal of ${fmt(total)}${memo ? ': ' + String(memo).slice(0, 80) : ''}`);
}

/** Void keeps the journal for the record and stops it counting. */
export async function voidJournal(id, reason) {
    guard('journal.post');
    const j = byId('journals', id);
    if (!j) throw new ValidationError('That journal no longer exists.');
    if (j.voidedAtMs) throw new ValidationError('That journal is already void.');
    if (!String(reason ?? '').trim()) throw new ValidationError('Give a reason for voiding the journal.');
    const s = stateOf(j.monthKey);
    if (s === 'closed' || s === 'locked') {
        throw new ValidationError(`${monthLabel(j.monthKey)} is ${s}. Post a reversing journal in the current month instead.`);
    }
    await patchRecord('journals', id, { voidedAtMs: now(), voidedBy: state.session.email, voidReason: String(reason).slice(0, 300) },
        `Voided journal ${id}: ${String(reason).slice(0, 120)}`);
}

/* ----------------------------------------------------- Chart of accounts */

export async function saveAccount({ code, name, type, categories, archived }) {
    guard('journal.post');
    const clean = String(code ?? '').trim();
    if (!/^\d{3,6}$/.test(clean)) throw new ValidationError('An account code is 3 to 6 digits, for example 5150.');
    if (!String(name ?? '').trim()) throw new ValidationError('Give the account a name.');
    if (!ACCOUNT_TYPES.includes(type)) throw new ValidationError('Pick what kind of account it is.');
    const list = Array.isArray(categories) ? categories : String(categories ?? '').split(',');
    await setRecord('accounts', clean, {
        code: clean, name: String(name).trim().slice(0, 80), type,
        categories: list.map((c) => c.trim()).filter(Boolean).slice(0, 20),
        archived: Boolean(archived)
    }, `Saved account ${clean} ${String(name).trim()}`);
}

/* --------------------------------------------------------- Exchange rates */

export async function addFxRate({ currency, date, rate, source }) {
    guard('journal.post');
    const cur = String(currency ?? '').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(cur) || cur === 'NGN') throw new ValidationError('Enter a three-letter currency code, for example USD.');
    const r = Number(rate);
    if (!Number.isFinite(r) || r <= 0) throw new ValidationError('Enter the rate in naira per one unit.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw new ValidationError('Give the date of the rate.');
    return addRecord('fxRates', { currency: cur, date, rate: r, source: String(source ?? '').slice(0, 80) || null, voidedAtMs: null },
        `Added ${cur} rate ${r} for ${date}`);
}

/** Foreign money held, valued at the latest rate on or before `dateKey`. */
export function fxValuation(dateKey = dayKey()) {
    const revals = (state.journals ?? []).filter((j) => j.kind === 'fx' && !j.voidedAtMs && j.currency)
        .map((j) => ({ currency: j.currency, gainMinor: j.gainMinor ?? 0 }));
    return fxPositions(countedEntries(), revals).map((p) => {
        const r = rateOn(state.fxRates, p.currency, dateKey);
        return r ? { ...revalue(p, r.rate), rateDate: r.date, rateSource: r.source } : { ...p, closingRate: null };
    });
}

export async function postRevaluation(currency, dateKey = dayKey()) {
    guard('journal.post');
    const p = fxValuation(dateKey).find((x) => x.currency === currency);
    if (!p) throw new ValidationError(`Nothing is held in ${currency}.`);
    if (!p.closingRate) throw new ValidationError(`Add a ${currency} rate first.`);
    if (!p.gainMinor) throw new ValidationError('The books already match that rate.');
    const k = codes();
    const { monthKey: mk, lateFrom } = postingFor(dateKey);
    return addRecord('journals', {
        date: dateKey, monthKey: mk, lateFrom, kind: 'fx', currency, gainMinor: p.gainMinor,
        memo: `${currency} revalued at ${p.closingRate}`,
        lines: revaluationLines(p.gainMinor, k.bankFx, k.fxGain),
        voidedAtMs: null
    }, `Revalued ${currency}: ${p.gainMinor > 0 ? 'gain' : 'loss'} of ${fmt(Math.abs(p.gainMinor))}`);
}

/* ----------------------------------------------------------------- Payroll */

const minorOf = (v) => {
    const m = toMinor(v);
    return Number.isFinite(m) ? Math.abs(m) : 0;
};

export async function saveEmployee(values) {
    guard('payroll.manage');
    const name = String(values.name ?? '').trim();
    if (!name) throw new ValidationError("Enter the person's name.");
    const payload = {
        name: name.slice(0, 80),
        email: String(values.email ?? '').trim().toLowerCase().slice(0, 120) || null,
        role: String(values.role ?? '').slice(0, 80) || null,
        tin: String(values.tin ?? '').trim().slice(0, 20) || null,
        pensionPin: String(values.pensionPin ?? '').trim().slice(0, 30) || null,
        basicMinor: minorOf(values.basic), housingMinor: minorOf(values.housing),
        transportMinor: minorOf(values.transport), otherMinor: minorOf(values.other),
        nhisMinor: minorOf(values.nhis), rentAnnualMinor: minorOf(values.rentAnnual),
        pensionRate: values.pensionRate === '' || values.pensionRate == null ? null : Math.min(0.5, Math.max(0, Number(values.pensionRate) / 100)),
        nhf: Boolean(values.nhf),
        startDate: values.startDate || null,
        status: values.status === 'left' ? 'left' : 'active'
    };
    if (payload.pensionRate === null) delete payload.pensionRate;
    if (!payload.basicMinor) throw new ValidationError('Enter the monthly basic pay.');
    if (values.id) return patchRecord('employees', values.id, payload, `Updated ${name} on payroll`);
    return addRecord('employees', payload, `Added ${name} to payroll`);
}

/** Work out a month's payslips for everyone active. Saved as a draft. */
export async function draftPayrollRun(mk) {
    guard('payroll.manage');
    if (!/^\d{4}-\d{2}$/.test(String(mk))) throw new ValidationError('Pick the month to pay.');
    const existing = (state.payrollRuns ?? []).find((r) => r.monthKey === mk && r.status !== 'void');
    if (existing?.status === 'final') throw new ValidationError(`${monthLabel(mk)} payroll is already finished.`);
    const people = (state.employees ?? []).filter((e) => e.status !== 'left' && (!e.startDate || e.startDate.slice(0, 7) <= mk));
    if (!people.length) throw new ValidationError('Add people to payroll first.');
    const slips = people.map((e) => {
        const s = payslip(e, mk);
        return {
            employeeId: e.id, name: e.name, tin: e.tin ?? null, earnings: s.earnings, deductions: s.deductions,
            grossMinor: s.grossMinor, payeMinor: s.payeMinor, pensionMinor: s.pensionMinor, nhfMinor: s.nhfMinor,
            nhisMinor: s.nhisMinor, netMinor: s.netMinor, employerPensionMinor: s.employerPensionMinor,
            ruleId: s.rule?.id ?? null
        };
    });
    const payload = { monthKey: mk, status: 'draft', slips, totals: runTotals(slips) };
    if (existing) return patchRecord('payrollRuns', existing.id, payload, `Recalculated ${monthLabel(mk)} payroll`);
    return addRecord('payrollRuns', payload, `Drafted ${monthLabel(mk)} payroll for ${slips.length} people`);
}

/** Finish a run: it now counts in the books. Paying people is then an entry. */
export async function finalisePayrollRun(id) {
    guard('payroll.manage');
    const run = byId('payrollRuns', id);
    if (!run) throw new ValidationError('That payroll run no longer exists.');
    if (run.status !== 'draft') throw new ValidationError('Only a draft can be finished.');
    const { monthKey: posted, lateFrom } = postingFor(`${run.monthKey}-28`);
    await patchRecord('payrollRuns', id, { status: 'final', postedMonthKey: posted, lateFrom, finalisedAtMs: now(), finalisedBy: state.session.email },
        `Finished ${monthLabel(run.monthKey)} payroll: net pay ${fmt(run.totals.netMinor)}, PAYE ${fmt(run.totals.payeMinor)}`);
}

export async function voidPayrollRun(id, reason) {
    guard('payroll.manage');
    const run = byId('payrollRuns', id);
    if (!run) throw new ValidationError('That payroll run no longer exists.');
    if (run.status === 'final') {
        const s = stateOf(run.postedMonthKey || run.monthKey);
        if (s === 'closed' || s === 'locked') throw new ValidationError(`${monthLabel(run.postedMonthKey || run.monthKey)} is ${s}. Reopen it first.`);
        if (!String(reason ?? '').trim()) throw new ValidationError('Give a reason for cancelling a finished run.');
    }
    await patchRecord('payrollRuns', id, { status: 'void', voidReason: String(reason ?? '').slice(0, 300), voidedAtMs: now() },
        `Cancelled ${monthLabel(run.monthKey)} payroll`);
}

/* ------------------------------------------------------------------ Assets */

export async function saveAsset(values) {
    guard('asset.manage');
    const name = String(values.name ?? '').trim();
    if (!name) throw new ValidationError('Name the asset.');
    const cost = minorOf(values.cost);
    if (!cost) throw new ValidationError('Enter what it cost.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(values.acquiredOn))) throw new ValidationError('Give the date it was bought.');
    const payload = {
        name: name.slice(0, 80), costMinor: cost, residualMinor: Math.min(cost, minorOf(values.residual)),
        acquiredOn: values.acquiredOn,
        usefulLifeMonths: Math.max(1, Math.round(Number(values.usefulLifeYears || 5) * 12)),
        method: values.method === 'reducing' ? 'reducing' : 'straight',
        ratePct: Math.max(0, Math.min(100, Number(values.ratePct) || 25)),
        disposedOn: values.disposedOn || null,
        location: String(values.location ?? '').slice(0, 80) || null,
        archived: false
    };
    if (values.id) return patchRecord('assets', values.id, payload, `Updated asset ${name}`);
    payload.postingFrom = postingFor(values.acquiredOn).monthKey;
    return addRecord('assets', payload, `Added asset ${name} at ${fmt(cost)}`);
}

/* ------------------------------------------------------------------- Loans */

export async function saveLoan(values) {
    guard('loan.manage');
    const name = String(values.name ?? '').trim();
    if (!name) throw new ValidationError('Name the loan, for example "Bank of Industry loan".');
    const principal = minorOf(values.principal);
    if (!principal) throw new ValidationError('Enter the amount borrowed or lent.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(values.startDate))) throw new ValidationError('Give the start date.');
    const payload = {
        name: name.slice(0, 80),
        counterparty: String(values.counterparty ?? '').slice(0, 80) || null,
        direction: values.direction === 'given' ? 'given' : 'received',
        principalMinor: principal,
        annualRatePct: Math.max(0, Number(values.annualRatePct) || 0),
        startDate: values.startDate,
        termMonths: Math.max(1, Math.round(Number(values.termMonths) || 12)),
        method: ['amortising', 'interest-only', 'flat'].includes(values.method) ? values.method : 'amortising',
        status: values.status === 'closed' ? 'closed' : 'open',
        paidRows: values.paidRows ?? []
    };
    if (values.id) return patchRecord('loans', values.id, payload, `Updated loan ${name}`);
    return addRecord('loans', payload, `Added loan ${name} of ${fmt(principal)}`);
}

/**
 * Record one scheduled payment as two entries, principal and interest, so
 * each lands in its own account.
 */
export async function recordLoanPayment(loanId, n, effectiveDate = dayKey()) {
    guard('loan.manage');
    const loan = byId('loans', loanId);
    if (!loan) throw new ValidationError('That loan no longer exists.');
    const row = loanSchedule(loan).find((r) => r.n === Number(n));
    if (!row) throw new ValidationError('That payment is not on the schedule.');
    if ((loan.paidRows ?? []).includes(row.n)) throw new ValidationError('That payment is already recorded.');
    const given = loan.direction === 'given';
    const type = given ? 'income' : 'debit';
    const ref = `loan:${loanId}:${row.n}`;
    if (row.principalMinor) {
        await createTransaction({ type, amount: row.principalMinor / 100, category: given ? 'Loan repaid to us' : 'Loan repayment',
            reason: `${loan.name}: payment ${row.n} principal`, effectiveDate, reference: ref, tags: ['loan'] });
    }
    if (row.interestMinor) {
        await createTransaction({ type, amount: row.interestMinor / 100, category: given ? 'Interest' : 'Loan interest',
            reason: `${loan.name}: payment ${row.n} interest`, effectiveDate, reference: ref, tags: ['loan'] });
    }
    await patchRecord('loans', loanId, { paidRows: [...(loan.paidRows ?? []), row.n] }, null);
}

/* ---------------------------------------------------------------- Invoices */

function readInvoice(values) {
    const lines = (values.lines ?? []).map((l) => ({
        description: String(l.description ?? '').trim().slice(0, 200),
        qty: Number(l.qty) || 0,
        unitPriceMinor: minorOf(l.unitPrice ?? (l.unitPriceMinor != null ? l.unitPriceMinor / 100 : 0)),
        discountPct: Math.max(0, Math.min(100, Number(l.discountPct) || 0)),
        vatTreatment: ['standard', 'zero', 'exempt'].includes(l.vatTreatment) ? l.vatTreatment : 'standard'
    })).filter((l) => l.description && l.qty);
    const inv = {
        customer: String(values.customer ?? '').trim().slice(0, 120),
        customerEmail: String(values.customerEmail ?? '').trim().slice(0, 120) || null,
        customerTin: String(values.customerTin ?? '').trim().slice(0, 20) || null,
        customerAddress: String(values.customerAddress ?? '').trim().slice(0, 300) || null,
        issueDate: values.issueDate || dayKey(),
        dueDate: values.dueDate || null,
        lines,
        discountMinor: minorOf(values.discount),
        whtRatePct: Math.max(0, Math.min(20, Number(values.whtRatePct) || 0)),
        vatRegistered: state.taxProfile?.vatRegistered !== false,
        notes: String(values.notes ?? '').slice(0, 600)
    };
    if (!inv.customer) throw new ValidationError('Enter who the invoice is for.');
    if (!lines.length) throw new ValidationError('Add at least one line with a description and quantity.');
    inv.totals = stripLines(invoiceTotals(inv));
    return inv;
}

/** Totals without the per-line working, which is rebuilt when shown. */
function stripLines(t) {
    const { lines, ...rest } = t;
    return rest;
}

export async function saveInvoice(values) {
    guard('invoice.manage');
    const inv = readInvoice(values);
    if (values.id) {
        const old = byId('invoices', values.id);
        if (old && old.status !== 'draft') throw new ValidationError('Only a draft invoice can be changed. Void it and issue a new one.');
        return patchRecord('invoices', values.id, inv, `Updated draft invoice ${old?.number ?? ''}`);
    }
    const number = values.number?.trim() || nextInvoiceNumber(state.invoices ?? [], state.taxProfile?.invoicePrefix || 'INV-');
    if ((state.invoices ?? []).some((i) => i.number === number)) throw new ValidationError(`Invoice ${number} already exists.`);
    return addRecord('invoices', { ...inv, number, status: 'draft' }, `Drafted invoice ${number} to ${inv.customer} for ${fmt(inv.totals.totalMinor)}`);
}

/** Issuing counts the sale and the VAT in the month it counts in. */
export async function issueInvoice(id) {
    guard('invoice.manage');
    const inv = byId('invoices', id);
    if (!inv) throw new ValidationError('That invoice no longer exists.');
    if (inv.status !== 'draft') throw new ValidationError('That invoice is already issued.');
    const { monthKey: mk, lateFrom } = postingFor(inv.issueDate);
    await patchRecord('invoices', id, { status: 'issued', monthKey: mk, lateFrom, issuedAtMs: now() },
        `Issued invoice ${inv.number} to ${inv.customer} for ${fmt(inv.totals.totalMinor)}`);
}

/**
 * The customer paid. Records the money in as an entry against Receivables,
 * with any tax the customer withheld, so the invoice is settled in the books.
 */
export async function markInvoicePaid(id, { receivedOn = dayKey(), received, whtWithheld } = {}) {
    guard('invoice.manage');
    const inv = byId('invoices', id);
    if (!inv) throw new ValidationError('That invoice no longer exists.');
    if (inv.status !== 'issued') throw new ValidationError('Only an issued invoice can be marked paid.');
    const wht = whtWithheld === undefined || whtWithheld === '' ? inv.totals.whtMinor : minorOf(whtWithheld);
    const got = received === undefined || received === '' ? inv.totals.totalMinor - wht : minorOf(received);
    if (got + wht > inv.totals.totalMinor) throw new ValidationError('That is more than the invoice total.');
    const tx = await createTransaction({
        type: 'income', amount: got / 100, category: 'Customer payment', effectiveDate: receivedOn,
        reason: `Payment for invoice ${inv.number} from ${inv.customer}`, reference: inv.number, tags: ['invoice'],
        tax: wht ? { vatTreatment: 'none', whtMinor: wht, counterparty: inv.customer, counterpartyTin: inv.customerTin, counterpartyKind: 'company' } : null
    });
    const fully = got + wht === inv.totals.totalMinor;
    await patchRecord('invoices', id, {
        status: fully ? 'paid' : 'issued',
        payments: [...(inv.payments ?? []), { txId: tx.id, receivedOn, receivedMinor: got, whtMinor: wht }],
        paidAtMs: fully ? now() : null
    }, `${fully ? 'Settled' : 'Part payment on'} invoice ${inv.number}: ${fmt(got)} received${wht ? `, ${fmt(wht)} withheld` : ''}`);
}

export async function voidInvoice(id, reason) {
    guard('invoice.manage');
    const inv = byId('invoices', id);
    if (!inv) throw new ValidationError('That invoice no longer exists.');
    if (inv.status === 'paid') throw new ValidationError('A paid invoice cannot be voided. Issue a credit note as a journal instead.');
    if (inv.status === 'issued') {
        const s = stateOf(inv.monthKey);
        if (s === 'closed' || s === 'locked') throw new ValidationError(`${monthLabel(inv.monthKey)} is ${s}. Reopen it, or post a credit note journal in the current month.`);
        if (!String(reason ?? '').trim()) throw new ValidationError('Give a reason for voiding an issued invoice.');
    }
    await patchRecord('invoices', id, { status: 'void', voidReason: String(reason ?? '').slice(0, 300), voidedAtMs: now() },
        `Voided invoice ${inv.number}`);
}

/* ---------------------------------------------------------- Bank statements */

/** Read a statement file (Excel or CSV) into rows of cells. */
export async function readStatementFile(file) {
    if (!globalThis.XLSX) throw new ValidationError('The spreadsheet reader did not load. Refresh and try again.');
    if (file.size > 10 * 1024 * 1024) throw new ValidationError('That file is over 10 MB. Export a shorter period.');
    const buf = await file.arrayBuffer();
    const wb = globalThis.XLSX.read(buf, { type: 'array', cellDates: false, raw: false });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows = globalThis.XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' });
    if (!rows.length) throw new ValidationError('That file has no rows.');
    return { name: file.name, rows };
}

/**
 * Preview: where the header is, what each column holds, every line read,
 * which lines already match an entry, and whether the running balance holds.
 */
export function previewStatement(rows, override = null) {
    const found = findHeader(rows);
    const headerIndex = override?.headerIndex ?? found.index;
    const map = override?.map ?? found.map;
    if (headerIndex < 0) {
        return { ok: false, headerIndex: -1, map: {}, header: [], lines: [], message: 'Could not find the header row. Pick the columns yourself.' };
    }
    const lines = readStatement(rows, headerIndex, map);
    const matched = matchLines(lines, state.transactions);
    return {
        ok: true, headerIndex, map, header: rows[headerIndex] ?? [],
        lines: matched,
        counts: {
            total: matched.length,
            matched: matched.filter((l) => l.match).length,
            errors: matched.filter((l) => l.errors.length).length,
            fresh: matched.filter((l) => !l.match && !l.errors.length).length
        },
        breaks: balanceBreaks(matched),
        closing: statementClosing(matched)
    };
}

/**
 * Record the statement lines that are not in the ledger yet. Each becomes an
 * entry tagged "statement", keeping the bank's reference. The period rule
 * applies as for any entry.
 */
export async function commitStatement(lines, { onProgress } = {}) {
    guard('data.import');
    const fresh = lines.filter((l) => !l.match && !l.errors.length && !l.skip);
    let done = 0;
    const failed = [];
    for (const l of fresh) {
        try {
            await createTransaction({
                type: l.amountMinor > 0 ? 'income' : 'debit',
                amount: Math.abs(l.amountMinor) / 100,
                category: l.category || 'Other',
                effectiveDate: l.date,
                reason: (l.description || 'Bank statement line').slice(0, 400),
                reference: l.reference || '',
                tags: ['statement'],
                source: 'statement'
            });
        } catch (error) {
            failed.push({ line: l.line, message: error.message });
        }
        done += 1;
        onProgress?.(done, fresh.length);
    }
    await logAudit(`Imported ${done - failed.length} lines from a bank statement`, { category: AUDIT_CATEGORY.DATA, detail: failed.length ? `${failed.length} failed` : '' });
    return { recorded: done - failed.length, failed };
}

export async function reconcileToStatement(closing) {
    if (!closing) throw new ValidationError('The statement has no balance column.');
    return recordReconciliation({ statementBalance: closing.balanceMinor / 100, asOf: closing.date, note: 'From an imported bank statement' });
}

/* ------------------------------------------------------------- Filing pack */

/** A month's VAT, withholding and PAYE as one workbook for the filer. */
export async function exportFilingPack(mk) {
    guard('tax.manage');
    if (!globalThis.XLSX) throw new ValidationError('The spreadsheet library did not load.');
    const X = globalThis.XLSX;
    const { fromKey, toKey } = monthBounds(mk);
    const entries = countedEntries();
    const vat = vatReturn({ entries, invoices: state.invoices ?? [], fromKey, toKey });
    const wht = whtSchedule({ entries, fromKey, toKey });
    const run = (state.payrollRuns ?? []).find((r) => r.monthKey === mk && r.status === 'final');
    const naira = (m) => (m ?? 0) / 100;
    const wb = X.utils.book_new();
    const profile = state.taxProfile ?? {};

    X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet([
        ['Filing pack', monthLabel(mk)],
        ['Organisation', state.org?.orgName ?? ''],
        ['TIN', profile.tin ?? ''],
        ['Prepared', new Date(now()).toISOString().slice(0, 10)],
        [],
        ['These are calculations from the records in Trea, not tax advice. Check the rates against the current law before filing.'],
        [],
        ['VAT payable', naira(vat.payableMinor), 'due', vat.dueDate],
        ['VAT refundable', naira(vat.refundableMinor)],
        ['Withholding tax to remit', naira(wht.toRemitMinor), 'due', wht.dueDate],
        ['PAYE to remit', naira(run?.totals?.payeMinor), run ? '' : 'no finished payroll this month'],
        ['Pension to remit', naira((run?.totals?.pensionMinor ?? 0) + (run?.totals?.employerPensionMinor ?? 0))]
    ]), 'Summary');

    X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet([
        ['Output VAT', '', '', ''],
        ['Standard-rated sales', naira(vat.output.standardMinor)],
        ['Zero-rated sales', naira(vat.output.zeroMinor)],
        ['Exempt sales', naira(vat.output.exemptMinor)],
        ['VAT charged', naira(vat.output.vatMinor)],
        ['Input VAT', naira(vat.input.vatMinor)],
        ['Payable', naira(vat.payableMinor)],
        [],
        ['Date', 'Reference', 'Customer or supplier', 'Net', 'VAT', 'Side'],
        ...vat.output.lines.map((l) => [l.date, l.ref, l.who, naira(l.netMinor), naira(l.vatMinor), 'Output']),
        ...vat.input.lines.map((l) => [l.date, l.ref, l.who, naira(l.netMinor), naira(l.vatMinor), 'Input'])
    ]), 'VAT');

    X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet([
        ['Date', 'Reference', 'Paid to', 'TIN', 'Type', 'Gross', 'Withheld'],
        ...wht.deducted.map((r) => [r.date, r.ref, r.who, r.tin, r.type, naira(r.grossMinor), naira(r.whtMinor)]),
        [],
        ['Withheld from us (credit notes to collect)'],
        ['Date', 'Reference', 'Paid by', 'TIN', 'Type', 'Gross', 'Withheld'],
        ...wht.suffered.map((r) => [r.date, r.ref, r.who, r.tin, r.type, naira(r.grossMinor), naira(r.whtMinor)])
    ]), 'Withholding');

    if (run) {
        X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet([
            ['Name', 'TIN', 'Gross', 'PAYE', 'Pension (employee)', 'Pension (employer)', 'NHF', 'Health insurance', 'Net pay'],
            ...run.slips.map((s) => [s.name, s.tin ?? '', naira(s.grossMinor), naira(s.payeMinor), naira(s.pensionMinor),
                naira(s.employerPensionMinor), naira(s.nhfMinor), naira(s.nhisMinor), naira(s.netMinor)])
        ]), 'PAYE');
    }
    X.writeFile(wb, `filing_pack_${mk}.xlsx`);
    await logAudit(`Exported the ${monthLabel(mk)} filing pack`, { category: AUDIT_CATEGORY.DATA });
}
