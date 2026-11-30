/**
 * Loan and interest schedules.
 *
 * Methods:
 *   amortising     equal monthly payments; interest on the balance left
 *   interest-only  interest each month, the principal at the end
 *   flat           interest on the original principal for the whole term,
 *                  spread evenly (common for Nigerian microfinance loans;
 *                  its true rate is much higher than the quoted one)
 *
 * Pure. Amounts in kobo.
 */

function addMonths(dateKey, n) {
    const [y, m, d] = dateKey.split('-').map(Number);
    const total = (m - 1) + n;
    const ny = y + Math.floor(total / 12);
    const nm = (total % 12) + 1;
    const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
    return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/**
 * loan: { principalMinor, annualRatePct, startDate, termMonths, method }
 * Rows: { n, dueDate, paymentMinor, interestMinor, principalMinor, balanceMinor }
 */
export function loanSchedule(loan) {
    const P = Math.max(0, Math.round(loan.principalMinor ?? 0));
    const n = Math.max(1, Math.round(loan.termMonths ?? 12));
    const r = Math.max(0, Number(loan.annualRatePct ?? 0)) / 100 / 12;
    const start = /^\d{4}-\d{2}-\d{2}$/.test(String(loan.startDate)) ? loan.startDate : null;
    if (!P || !start) return [];
    const rows = [];
    let balance = P;

    if (loan.method === 'flat') {
        const totalInterest = Math.round(P * r * n);
        for (let i = 1; i <= n; i++) {
            const interest = Math.round(totalInterest * i / n) - Math.round(totalInterest * (i - 1) / n);
            const principal = i === n ? balance : Math.round(P * i / n) - Math.round(P * (i - 1) / n);
            balance -= principal;
            rows.push({ n: i, dueDate: addMonths(start, i), paymentMinor: interest + principal, interestMinor: interest, principalMinor: principal, balanceMinor: balance });
        }
        return rows;
    }
    if (loan.method === 'interest-only') {
        for (let i = 1; i <= n; i++) {
            const interest = Math.round(balance * r);
            const principal = i === n ? balance : 0;
            balance -= principal;
            rows.push({ n: i, dueDate: addMonths(start, i), paymentMinor: interest + principal, interestMinor: interest, principalMinor: principal, balanceMinor: balance });
        }
        return rows;
    }
    const payment = r === 0 ? Math.round(P / n) : Math.round(P * r / (1 - Math.pow(1 + r, -n)));
    for (let i = 1; i <= n; i++) {
        const interest = Math.round(balance * r);
        const principal = i === n ? balance : Math.min(balance, payment - interest);
        balance -= principal;
        rows.push({ n: i, dueDate: addMonths(start, i), paymentMinor: interest + principal, interestMinor: interest, principalMinor: principal, balanceMinor: balance });
    }
    return rows;
}

export function loanSummary(loan, todayKey) {
    const rows = loanSchedule(loan);
    const totalInterest = rows.reduce((s, x) => s + x.interestMinor, 0);
    const past = rows.filter((x) => x.dueDate <= todayKey);
    const next = rows.find((x) => x.dueDate > todayKey) ?? null;
    return {
        rows, totalInterestMinor: totalInterest,
        totalPaidMinor: rows.reduce((s, x) => s + x.paymentMinor, 0),
        scheduledBalanceMinor: past.length ? past[past.length - 1].balanceMinor : (rows.length ? loan.principalMinor : 0),
        next
    };
}

/**
 * Effective annual rate of a flat-rate loan: the rate an amortising loan
 * would need to cost the same. Found by bisection.
 */
export function effectiveAnnualRate(loan) {
    const rows = loanSchedule(loan);
    if (!rows.length) return 0;
    const pay = rows[0].paymentMinor;
    const n = rows.length, P = loan.principalMinor;
    if (pay * n <= P) return 0;
    let lo = 0, hi = 1;
    for (let i = 0; i < 80; i++) {
        const mid = (lo + hi) / 2;
        const pv = pay * (1 - Math.pow(1 + mid, -n)) / mid;
        if (pv > P) lo = mid; else hi = mid;
    }
    return Math.pow(1 + (lo + hi) / 2, 12) - 1;
}
