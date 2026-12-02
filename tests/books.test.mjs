/**
 * The books: journals, periods, statements, tax, payroll, depreciation,
 * loans, invoices, financial statements and the forecast. All pure modules.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { chartOf, roleCode, journalForEntry, isBalanced, validateManualJournal, trialBalance } from '../src/calc/accounts.js';
import { periodIndex, periodState, postingMonth } from '../src/calc/periods.js';
import { findHeader, parseStatementDate, parseMoney, readStatement, balanceBreaks, matchLines } from '../src/calc/bankStatement.js';
import { vatOn, vatReturn, whtOn, whtSchedule, payeAnnual, companyTax, countsOn, dueDateAfter } from '../src/calc/tax/engine.js';
import { ALL_RULES, ruleFor } from '../src/calc/tax/rules.js';
import { payslip, runTotals, payrollJournalLines } from '../src/calc/payroll.js';
import { depreciationSchedule, depreciationJournals } from '../src/calc/depreciation.js';
import { loanSchedule, effectiveAnnualRate } from '../src/calc/loans.js';
import { invoiceTotals, invoiceJournal, nextInvoiceNumber, invoiceState } from '../src/calc/invoices.js';
import { profitAndLoss, balanceSheet, cashFlow, monthsBetween } from '../src/calc/financials.js';
import { forecast } from '../src/calc/forecast.js';
import { fxPositions, revalue, revaluationLines } from '../src/calc/fx.js';

const chart = chartOf();
const ROLES = ['bank', 'bankFx', 'receivable', 'vatOutput', 'vatInput', 'whtReceivable', 'whtPayable', 'sales',
    'salaries', 'employerPension', 'payePayable', 'pensionPayable', 'nhfPayable', 'nhisPayable', 'netPayPayable',
    'depreciation', 'accumDep', 'fxGain', 'otherIncome', 'otherExpense'];
const codes = Object.fromEntries(ROLES.map((r) => [r, roleCode(chart, r)]));
const sum = (lines) => lines.reduce((s, l) => s + l.amountMinor, 0);

/* ------------------------------------------------------------- Journal */

test('every kind of entry becomes a balanced journal', () => {
    const entries = [
        { id: 'a', amountMinor: 500000, category: 'Dues', effectiveDate: '2026-03-03', monthKey: '2026-03' },
        { id: 'b', amountMinor: -107500, category: 'Supplies', effectiveDate: '2026-03-04', monthKey: '2026-03', tax: { vatMinor: 7500, whtMinor: 5000 } },
        { id: 'c', amountMinor: 95000, category: 'Sales', effectiveDate: '2026-03-05', monthKey: '2026-03', tax: { vatMinor: 7500, whtMinor: 5000 } },
        { id: 'd', amountMinor: 1000, category: 'Other', effectiveDate: '2026-03-06', monthKey: '2026-03' },
        { id: 'e', amountMinor: -1000, category: 'Something new', effectiveDate: '2026-03-06', monthKey: '2026-03' }
    ];
    for (const e of entries) {
        const j = journalForEntry(e, chart);
        assert.ok(isBalanced(j), `entry ${e.id} balances`);
        assert.equal(sum(j.lines), 0);
    }
    // "Other" money in is other income, not an expense.
    const other = journalForEntry(entries[3], chart);
    assert.ok(other.lines.some((l) => l.account === codes.otherIncome));
    // Unknown category on money out goes to other expenses.
    assert.ok(journalForEntry(entries[4], chart).lines.some((l) => l.account === codes.otherExpense));
    // Supplies with VAT: the expense is net of VAT plus the tax we withheld.
    const supplies = journalForEntry(entries[1], chart);
    assert.equal(supplies.lines.find((l) => l.account === '5000').amountMinor, 107500 - 7500 + 5000);
});

test('manual journals must balance and may not touch the bank', () => {
    const good = validateManualJournal({ date: '2026-03-10', lines: [{ account: '5800', amountMinor: 1000 }, { account: '2000', amountMinor: -1000 }] }, chart);
    assert.ok(good.ok, good.errors.join(', '));
    const unbalanced = validateManualJournal({ date: '2026-03-10', lines: [{ account: '5800', amountMinor: 1000 }, { account: '2000', amountMinor: -900 }] }, chart);
    assert.equal(unbalanced.ok, false);
    const bank = validateManualJournal({ date: '2026-03-10', lines: [{ account: codes.bank, amountMinor: 1000 }, { account: '3000', amountMinor: -1000 }] }, chart);
    assert.equal(bank.ok, false);
});

test('trial balance totals agree', () => {
    const js = [
        journalForEntry({ id: 'a', amountMinor: 500000, category: 'Dues', effectiveDate: '2026-03-03', monthKey: '2026-03' }, chart),
        journalForEntry({ id: 'b', amountMinor: -200000, category: 'Rent', effectiveDate: '2026-03-04', monthKey: '2026-03' }, chart)
    ];
    const tb = trialBalance(js, chart, { toMonth: '2026-03' });
    assert.ok(tb.balanced);
    assert.equal(tb.debitMinor, 500000);
});

/* ------------------------------------------------------------- Periods */

test('late entries count in the first open month and keep their real date', () => {
    const index = periodIndex({ snapshots: [{ id: '2026-01' }, { id: '2026-02' }], periods: [] });
    assert.equal(periodState('2026-01', index), 'closed');
    assert.deepEqual(postingMonth('2026-01-15', index, '2026-03'), { monthKey: '2026-03', lateFrom: '2026-01' });
    assert.deepEqual(postingMonth('2026-03-02', index, '2026-03'), { monthKey: '2026-03', lateFrom: null });
});

test('a reopened month takes entries; a locked one never does', () => {
    const index = periodIndex({ snapshots: [{ id: '2026-01' }, { id: '2026-02' }], periods: [{ id: '2026-01', reopened: true }, { id: '2026-02', locked: true, reopened: true }] });
    assert.equal(periodState('2026-01', index), 'reopened');
    assert.equal(postingMonth('2026-01-15', index, '2026-03').lateFrom, null);
    assert.equal(periodState('2026-02', index), 'locked');
    assert.equal(postingMonth('2026-02-15', index, '2026-03').monthKey, '2026-03');
});

test('a never-sealed month before a closed month takes nothing new', () => {
    // March was sealed while February had no entries. A February entry would
    // change March's sealed balance, so it counts late in the current month.
    const index = periodIndex({ snapshots: [{ id: '2026-03' }], periods: [] });
    assert.equal(periodState('2026-02', index), 'open');
    assert.deepEqual(postingMonth('2026-02-10', index, '2026-05'), { monthKey: '2026-05', lateFrom: '2026-02' });
    // A month after the last closed one is unaffected.
    assert.deepEqual(postingMonth('2026-04-10', index, '2026-05'), { monthKey: '2026-04', lateFrom: null });
    // Reopening March does not open February: March's opening balance is sealed.
    const reopened = periodIndex({ snapshots: [{ id: '2026-03' }], periods: [{ id: '2026-03', reopened: true }] });
    assert.deepEqual(postingMonth('2026-02-10', reopened, '2026-05'), { monthKey: '2026-05', lateFrom: '2026-02' });
    // March itself, reopened, still takes its own entries.
    assert.equal(postingMonth('2026-03-10', reopened, '2026-05').lateFrom, null);
});

test('tax returns use the month a late entry counts in', () => {
    assert.equal(countsOn({ effectiveDate: '2026-01-15', monthKey: '2026-03', lateFrom: '2026-01' }), '2026-03-01');
    assert.equal(countsOn({ effectiveDate: '2026-03-15', monthKey: '2026-03', lateFrom: null }), '2026-03-15');
});

/* ---------------------------------------------------------- Statements */

test('reads a Nigerian bank statement with title rows and Debit/Credit columns', () => {
    const rows = [
        ['Sample Bank Plc'],
        ['Account statement', '', '01/03/2026 to 31/03/2026'],
        [],
        ['Trans Date', 'Narration', 'Reference', 'Debit', 'Credit', 'Balance'],
        ['01/03/2026', 'Opening', '', '', '', '100,000.00'],
        ['02/03/2026', 'POS purchase', 'R1', '5,000.00', '', '95,000.00'],
        ['03-Mar-2026', 'Transfer from Ada', 'R2', '', '20,000.00', '115,000.00'],
        ['', 'Total', '', '5,000.00', '20,000.00', '']
    ];
    const h = findHeader(rows);
    assert.equal(h.index, 3);
    const lines = readStatement(rows, h.index, h.map);
    const money = lines.filter((l) => l.amountMinor);
    assert.deepEqual(money.map((l) => l.amountMinor), [-500000, 2000000]);
    assert.equal(money[1].date, '2026-03-03');
    assert.deepEqual(balanceBreaks(lines), []);
});

test('dates and money in the shapes banks print', () => {
    assert.equal(parseStatementDate('05/01/2026'), '2026-01-05');
    assert.equal(parseStatementDate('5 Jan 2026'), '2026-01-05');
    assert.equal(parseStatementDate('2026-01-05 10:22'), '2026-01-05');
    assert.equal(parseStatementDate('31/02/2026'), null);
    assert.equal(parseMoney('₦1,234.50').minor, 123450);
    assert.equal(parseMoney('(500.00)').minor, -50000);
    assert.equal(parseMoney('2,000.00 DR').marker, 'dr');
    assert.equal(parseMoney(''), null);
});

test('statement lines match ledger entries once each', () => {
    const lines = [{ line: 1, date: '2026-03-02', amountMinor: -500000, reference: '', errors: [] }, { line: 2, date: '2026-03-02', amountMinor: -500000, reference: '', errors: [] }];
    const entries = [{ id: 'x', effectiveDate: '2026-03-01', amountMinor: -500000 }];
    const out = matchLines(lines, entries);
    assert.equal(out.filter((l) => l.match === 'x').length, 1);
});

/* ----------------------------------------------------------------- Tax */

test('every tax rule set is dated and sourced; sets in force now are checked', () => {
    for (const [name, list] of Object.entries(ALL_RULES)) {
        for (const r of list) {
            assert.ok(r.id && r.from && r.source?.url, `${name} ${r.id} has id, date and source`);
            if (r.verified) assert.ok(['law', 'summary'].includes(r.basis) && r.verifiedBy && r.verifiedOn, `${name} ${r.id} says how it was checked`);
            else assert.equal(r.basis, null);
        }
        assert.equal(ruleFor(list, '2026-12-01').verified, true, `${name} in force now is checked`);
        // Periods do not overlap.
        const sorted = [...list].sort((a, b) => a.from.localeCompare(b.from));
        for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i - 1].to && sorted[i - 1].to < sorted[i].from, `${name} rule dates do not overlap`);
    }
    assert.equal(ruleFor(ALL_RULES.VAT, '2025-06-01').id, 'vat-2020');
    assert.equal(ruleFor(ALL_RULES.VAT, '2026-06-01').id, 'vat-2026');
});

test('VAT inside an amount, and a month return nets output against input', () => {
    assert.equal(vatOn(107500, { dateKey: '2026-03-01' }).vatMinor, 7500);
    assert.equal(vatOn(100000, { dateKey: '2026-03-01', inclusive: false }).vatMinor, 7500);
    assert.equal(vatOn(100000, { dateKey: '2026-03-01', treatment: 'exempt' }).vatMinor, 0);
    const r = vatReturn({
        fromKey: '2026-03-01', toKey: '2026-03-31',
        entries: [
            { id: 's', amountMinor: 107500, effectiveDate: '2026-03-05', tax: { vatTreatment: 'standard', vatMinor: 7500 } },
            { id: 'p', amountMinor: -53750, effectiveDate: '2026-03-06', tax: { vatTreatment: 'standard', vatMinor: 3750 } },
            { id: 'cp', amountMinor: 107500, category: 'Customer payment', effectiveDate: '2026-03-07', tax: { vatTreatment: 'standard', vatMinor: 7500 } },
            { id: 'late', amountMinor: 107500, effectiveDate: '2026-02-10', monthKey: '2026-03', lateFrom: '2026-02', tax: { vatTreatment: 'standard', vatMinor: 7500 } }
        ],
        invoices: [{ status: 'issued', issueDate: '2026-03-10', number: 'INV-1', totals: { standardNetMinor: 100000, vatMinor: 7500 } }]
    });
    assert.equal(r.output.vatMinor, 7500 * 3);
    assert.equal(r.input.vatMinor, 3750);
    assert.equal(r.payableMinor, 7500 * 3 - 3750);
    assert.equal(r.dueDate, '2026-04-21');
});

test('checked rates: 2026 PAYE bands, small company and withholding rows', () => {
    const d = '2026-06-01';
    assert.deepEqual(ruleFor(ALL_RULES.PAYE, d).bands.map(([, r]) => r), [0, 0.15, 0.18, 0.21, 0.23, 0.25]);
    assert.equal(ruleFor(ALL_RULES.CIT, d).small.maxTurnoverMinor, 50_000_000 * 100);
    const w = (type, r) => whtOn(1_000_000, type, r, { dateKey: d });
    assert.equal(w('services', { kind: 'individual', resident: true }).rate, 0.02);
    assert.equal(w('goods', { kind: 'company', resident: false }).whtMinor, 0);
    assert.equal(w('royalty', { kind: 'individual', resident: false }).rate, 0.05);
    assert.equal(w('royalty', { kind: 'company', resident: false }).rate, 0.10);
    // No TIN doubles the rate but never above 20%.
    assert.equal(w('directorFee', { kind: 'individual', resident: false, hasTin: false }).rate, 0.20);
    assert.equal(w('otherConstruction', { kind: 'company', resident: true, hasTin: false }).rate, 0.10);
    assert.equal(ruleFor(ALL_RULES.WHT, '2024-12-31'), null);
});

test('withholding tax doubles without a TIN and splits into deducted and suffered', () => {
    const types = Object.keys(ruleFor(ALL_RULES.WHT, '2026-03-01').types);
    const type = types[0];
    const withTin = whtOn(1000000, type, { kind: 'company', resident: true, hasTin: true }, { dateKey: '2026-03-01' });
    const noTin = whtOn(1000000, type, { kind: 'company', resident: true, hasTin: false }, { dateKey: '2026-03-01' });
    assert.ok(withTin.whtMinor > 0);
    if (!ruleFor(ALL_RULES.WHT, '2026-03-01').types[type].passive) assert.equal(noTin.whtMinor, withTin.whtMinor * 2);
    const s = whtSchedule({
        fromKey: '2026-03-01', toKey: '2026-03-31',
        entries: [
            { id: 'o', amountMinor: -95000, effectiveDate: '2026-03-02', tax: { whtMinor: 5000 } },
            { id: 'i', amountMinor: 95000, effectiveDate: '2026-03-03', tax: { whtMinor: 5000, counterpartyTin: '1' } }
        ]
    });
    assert.equal(s.toRemitMinor, 5000);
    assert.equal(s.creditsMinor, 5000);
    assert.equal(s.missingTin, 1);
});

test('PAYE is never negative and rises with pay', () => {
    const low = payeAnnual({ grossMinor: 60000000, basicMinor: 36000000, housingMinor: 12000000, transportMinor: 12000000 }, { dateKey: '2026-03-01' });
    const high = payeAnnual({ grossMinor: 2400000000, basicMinor: 1440000000, housingMinor: 480000000, transportMinor: 480000000 }, { dateKey: '2026-03-01' });
    assert.ok(low.taxMinor >= 0);
    assert.ok(high.taxMinor > low.taxMinor);
    assert.equal(high.pensionMinor, Math.round(2400000000 * 0.08));
    assert.ok(high.effectiveRate < 0.25 + 1e-9);
});

test('company tax: small companies pay none, others pay tax and the levy', () => {
    const small = companyTax({ turnoverMinor: 1000000000, assessableProfitMinor: 200000000, fixedAssetsMinor: 0 }, { yearEndKey: '2026-12-31' });
    assert.equal(small.taxMinor, 0);
    const big = companyTax({ turnoverMinor: 100000000000, assessableProfitMinor: 10000000000, fixedAssetsMinor: 0 }, { yearEndKey: '2026-12-31' });
    assert.ok(big.citMinor > 0);
    assert.ok(big.levyMinor > 0);
    assert.equal(big.taxMinor, big.citMinor + big.levyMinor);
});

test('due dates roll over the year end', () => {
    assert.equal(dueDateAfter('2026-12-31', 21), '2027-01-21');
});

/* ------------------------------------------------------------- Payroll */

test('payslip: net is gross less deductions, and the run journal balances', () => {
    const e = { id: 'e1', name: 'A', basicMinor: 15000000, housingMinor: 5000000, transportMinor: 3000000, otherMinor: 0, nhisMinor: 0, rentAnnualMinor: 120000000, nhf: true };
    const s = payslip(e, '2026-03');
    assert.equal(s.netMinor, s.grossMinor - s.payeMinor - s.pensionMinor - s.nhfMinor - s.nhisMinor);
    assert.equal(s.grossMinor, 23000000);
    const t = runTotals([s, payslip({ ...e, id: 'e2', nhf: false }, '2026-03')]);
    const lines = payrollJournalLines(t, codes);
    assert.equal(sum(lines), 0);
});

/* -------------------------------------------------------- Depreciation */

test('straight-line depreciation charges exactly cost less residual', () => {
    const a = { id: 'a', name: 'Laptop', costMinor: 1000000, residualMinor: 100000, acquiredOn: '2026-01-15', usefulLifeMonths: 36, method: 'straight' };
    const rows = depreciationSchedule(a, '2030-01');
    assert.equal(rows.reduce((s, r) => s + r.chargeMinor, 0), 900000);
    assert.equal(rows.at(-1).bookValueMinor, 100000);
    assert.equal(rows[0].monthKey, '2026-01');
    for (const j of depreciationJournals([a], '2026-06', codes)) assert.equal(sum(j.lines), 0);
});

test('reducing balance never goes below the residual', () => {
    const a = { id: 'b', costMinor: 1000000, residualMinor: 50000, acquiredOn: '2026-01-01', usefulLifeMonths: 60, method: 'reducing', ratePct: 25 };
    const rows = depreciationSchedule(a, '2040-12');
    assert.ok(rows.every((r) => r.bookValueMinor >= 50000));
});

test('a disposed asset stops depreciating', () => {
    const a = { id: 'c', costMinor: 1200000, residualMinor: 0, acquiredOn: '2026-01-01', usefulLifeMonths: 12, method: 'straight', disposedOn: '2026-03-10' };
    assert.ok(depreciationSchedule(a, '2026-12').every((r) => r.monthKey <= '2026-03'));
});

/* --------------------------------------------------------------- Loans */

test('every loan method repays the principal exactly', () => {
    for (const method of ['amortising', 'interest-only', 'flat']) {
        const rows = loanSchedule({ principalMinor: 100000000, annualRatePct: 24, startDate: '2026-01-15', termMonths: 12, method });
        assert.equal(rows.length, 12, method);
        assert.equal(rows.reduce((s, r) => s + r.principalMinor, 0), 100000000, method);
        assert.equal(rows.at(-1).balanceMinor, 0, method);
        for (const r of rows) assert.equal(r.paymentMinor, r.principalMinor + r.interestMinor, method);
    }
});

test('a flat-rate loan costs more than its quoted rate', () => {
    const eff = effectiveAnnualRate({ principalMinor: 100000000, annualRatePct: 24, startDate: '2026-01-15', termMonths: 12, method: 'flat' });
    assert.ok(eff > 0.24 && eff < 0.6, `effective ${eff}`);
});

/* ------------------------------------------------------------ Invoices */

test('invoice totals: line and invoice discounts, VAT on standard lines only', () => {
    const inv = {
        issueDate: '2026-03-01', vatRegistered: true, discountMinor: 10000, whtRatePct: 5,
        lines: [
            { description: 'A', qty: 2, unitPriceMinor: 50000, discountPct: 10, vatTreatment: 'standard' },
            { description: 'B', qty: 1, unitPriceMinor: 20000, discountPct: 0, vatTreatment: 'exempt' }
        ]
    };
    const t = invoiceTotals(inv);
    assert.equal(t.subtotalMinor, 120000);
    assert.equal(t.netMinor, 120000 - 10000 - 10000);
    assert.equal(t.standardNetMinor + t.exemptNetMinor, t.netMinor);
    assert.equal(t.vatMinor, Math.round(t.standardNetMinor * 0.075));
    assert.equal(t.totalMinor, t.netMinor + t.vatMinor);
    assert.equal(t.whtMinor, Math.round(t.netMinor * 0.05));
    const j = invoiceJournal({ ...inv, id: 'i1', number: 'INV-1', customer: 'C', totals: t, monthKey: '2026-03' }, codes);
    assert.equal(sum(j.lines), 0);
    assert.equal(invoiceTotals({ ...inv, vatRegistered: false }).vatMinor, 0);
});

test('invoice numbers and states', () => {
    assert.equal(nextInvoiceNumber([{ number: 'INV-0009' }, { number: 'INV-0010' }]), 'INV-0011');
    assert.equal(invoiceState({ status: 'issued', dueDate: '2026-03-01' }, '2026-03-02'), 'overdue');
    assert.equal(invoiceState({ status: 'issued', dueDate: '2026-03-05' }, '2026-03-02'), 'issued');
    assert.equal(invoiceState({ status: 'paid', dueDate: '2026-03-01' }, '2026-04-01'), 'paid');
});

/* ---------------------------------------------------------- Statements */

function sampleBooks() {
    const entries = [
        { id: '1', amountMinor: 1000000, category: 'Owner capital', effectiveDate: '2025-12-01', monthKey: '2025-12' },
        { id: '2', amountMinor: 500000, category: 'Dues', effectiveDate: '2026-01-05', monthKey: '2026-01' },
        { id: '3', amountMinor: -200000, category: 'Rent', effectiveDate: '2026-01-06', monthKey: '2026-01' },
        { id: '4', amountMinor: -300000, category: 'Asset purchase', effectiveDate: '2026-02-01', monthKey: '2026-02' },
        { id: '5', amountMinor: 400000, category: 'Loan received', effectiveDate: '2026-02-02', monthKey: '2026-02' },
        { id: '6', amountMinor: 250000, category: 'Sales', effectiveDate: '2025-11-10', monthKey: '2025-11' }
    ];
    return entries.map((e) => journalForEntry(e, chart));
}

test('the balance sheet balances, with this year and earlier years split', () => {
    const js = sampleBooks();
    const bs = balanceSheet(js, chart, { toMonth: '2026-02', yearStartMonth: '01' });
    assert.ok(bs.balanced, `difference ${bs.differenceMinor}`);
    const pl = profitAndLoss(js, chart, { fromMonth: '2026-01', toMonth: '2026-02' });
    assert.equal(pl.netMinor, 300000);
});

test('cash flow explains the change in bank', () => {
    const js = sampleBooks();
    const cf = cashFlow(js, chart, { fromMonth: '2026-01', toMonth: '2026-02' });
    const moved = cf.operating.totalMinor + cf.investing.totalMinor + cf.financing.totalMinor + (cf.fxEffectMinor ?? 0);
    assert.equal(cf.closingMinor - cf.openingMinor, moved);
    assert.equal(cf.investing.totalMinor, -300000);
    assert.equal(cf.financing.totalMinor, 400000);
    assert.deepEqual(monthsBetween('2025-11', '2026-02'), ['2025-11', '2025-12', '2026-01', '2026-02']);
});

/* ------------------------------------------------------------ Forecast */

test('forecast rolls balances forward and finds the first short month', () => {
    const f = forecast({
        startBalanceMinor: 100000, fromMonth: '2026-03', months: 4, entries: [], includeUsual: false, todayKey: '2026-03-01',
        recurring: [{ label: 'Rent', amountMinor: -60000, active: true }],
        adjustments: [{ label: 'Grant', amountMinor: 50000, kind: 'once', fromMonth: '2026-04' }]
    });
    assert.equal(f.rows.length, 4);
    for (let i = 1; i < f.rows.length; i++) assert.equal(f.rows[i].openingMinor, f.rows[i - 1].closingMinor);
    assert.deepEqual(f.rows.map((r) => r.closingMinor), [40000, 30000, -30000, -90000]);
    assert.equal(f.firstShortMonth, '2026-05');
});

/* ------------------------------------------------------------------ FX */

test('revaluing foreign money posts a balanced gain', () => {
    const p = fxPositions([{ amountMinor: 150000000, currency: 'USD', foreignAmountMinor: 100000, fxRate: 1500 }]);
    const usd = p.find((x) => x.currency === 'USD');
    const r = revalue(usd, 1550);
    assert.equal(r.gainMinor, 5000000);
    assert.equal(sum(revaluationLines(r.gainMinor, codes.bankFx, codes.fxGain)), 0);
});
