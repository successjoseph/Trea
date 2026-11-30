/**
 * Payroll: gross to net for one month, and the journal a finished run makes.
 * PAYE is worked out on the yearly figure and spread evenly over twelve
 * months, the usual cumulative-free method for a stable salary.
 *
 * Pure. Amounts in kobo.
 */
import { payeAnnual } from './tax/engine.js';

/**
 * employee: { id, name, basicMinor, housingMinor, transportMinor, otherMinor
 *   (all monthly), pensionRate, nhf, nhisMinor (monthly), rentAnnualMinor,
 *   status }
 */
export function payslip(employee, monthKey) {
    const dateKey = `${monthKey}-15`;
    const basic = employee.basicMinor ?? 0;
    const housing = employee.housingMinor ?? 0;
    const transport = employee.transportMinor ?? 0;
    const other = employee.otherMinor ?? 0;
    const gross = basic + housing + transport + other;
    const annual = payeAnnual({
        grossMinor: gross * 12,
        basicMinor: basic * 12, housingMinor: housing * 12, transportMinor: transport * 12,
        rentPaidMinor: employee.rentAnnualMinor ?? 0,
        pensionRate: employee.pensionRate,
        nhf: Boolean(employee.nhf),
        nhisMinor: (employee.nhisMinor ?? 0) * 12
    }, { dateKey });

    const paye = Math.round(annual.taxMinor / 12);
    const pension = Math.round(annual.pensionMinor / 12);
    const nhf = Math.round(annual.nhfMinor / 12);
    const nhis = employee.nhisMinor ?? 0;
    const net = gross - paye - pension - nhf - nhis;
    return {
        employeeId: employee.id, name: employee.name, monthKey,
        earnings: [
            { label: 'Basic', minor: basic }, { label: 'Housing', minor: housing },
            { label: 'Transport', minor: transport }, { label: 'Other allowances', minor: other }
        ].filter((e) => e.minor),
        deductions: [
            { label: 'PAYE', minor: paye }, { label: 'Pension (employee)', minor: pension },
            { label: 'National Housing Fund', minor: nhf }, { label: 'Health insurance', minor: nhis }
        ].filter((d) => d.minor),
        grossMinor: gross, payeMinor: paye, pensionMinor: pension, nhfMinor: nhf, nhisMinor: nhis,
        netMinor: net,
        employerPensionMinor: Math.round(annual.employerPensionMinor / 12),
        annual,
        rule: annual.rule
    };
}

export function runTotals(slips) {
    const sum = (k) => slips.reduce((s, p) => s + (p[k] ?? 0), 0);
    return {
        people: slips.length,
        grossMinor: sum('grossMinor'), payeMinor: sum('payeMinor'), pensionMinor: sum('pensionMinor'),
        nhfMinor: sum('nhfMinor'), nhisMinor: sum('nhisMinor'), netMinor: sum('netMinor'),
        employerPensionMinor: sum('employerPensionMinor')
    };
}

/**
 * Accrual journal for a finished run, dated the last day of its month:
 *   Dr Salaries (gross)          Dr Employer pension
 *   Cr PAYE to remit  Cr Pension to remit (both shares)  Cr NHF  Cr Health insurance
 *   Cr Net pay owed
 * Paying people later is an entry with the category "Net pay"; remitting is
 * an entry with "PAYE", "Pension" or "NHF".
 */
export function payrollJournalLines(totals, codes) {
    const lines = [
        { account: codes.salaries, amountMinor: totals.grossMinor },
        { account: codes.employerPension, amountMinor: totals.employerPensionMinor },
        { account: codes.payePayable, amountMinor: -totals.payeMinor },
        { account: codes.pensionPayable, amountMinor: -(totals.pensionMinor + totals.employerPensionMinor) },
        { account: codes.nhfPayable, amountMinor: -totals.nhfMinor },
        { account: codes.nhisPayable, amountMinor: -totals.nhisMinor },
        { account: codes.netPayPayable, amountMinor: -totals.netMinor }
    ];
    return lines.filter((l) => l.amountMinor !== 0);
}
