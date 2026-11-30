/**
 * Chart of accounts and the double-entry journal.
 *
 * Every entry already in Trea becomes a balanced journal on read: money moves
 * between a bank account and the account its category maps to. Nothing is
 * rewritten in the database, so the migration is a mapping, not a copy (see
 * docs/ledger-migration.md).
 *
 * Journal lines are signed minor units: positive is a debit, negative a
 * credit. Every journal's lines sum to zero.
 *
 * Pure: no imports from the app, so tests and the server can use it.
 */

export const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'income', 'expense'];

/** Natural sign: assets and expenses grow with debits, the rest with credits. */
export const debitNormal = (type) => type === 'asset' || type === 'expense';

/**
 * Defaults for a Nigerian small business or association. `cash` says where a
 * movement through the account shows in the cash-flow statement.
 */
export const DEFAULT_ACCOUNTS = [
    // Assets
    { code: '1000', name: 'Bank (naira)', type: 'asset', role: 'bank', cash: 'cash' },
    { code: '1010', name: 'Bank (foreign currency)', type: 'asset', role: 'bankFx', cash: 'cash' },
    { code: '1050', name: 'Cash on hand', type: 'asset', role: 'pettyCash', cash: 'cash' },
    { code: '1100', name: 'Receivables', type: 'asset', role: 'receivable', cash: 'operating' },
    { code: '1200', name: 'VAT paid on purchases', type: 'asset', role: 'vatInput', cash: 'operating' },
    { code: '1210', name: 'Tax withheld by customers', type: 'asset', role: 'whtReceivable', cash: 'operating' },
    { code: '1300', name: 'Prepayments', type: 'asset', cash: 'operating' },
    { code: '1400', name: 'Loans given', type: 'asset', role: 'loanGiven', cash: 'investing' },
    { code: '1500', name: 'Equipment and other assets', type: 'asset', role: 'fixedAsset', cash: 'investing' },
    { code: '1590', name: 'Accumulated depreciation', type: 'asset', role: 'accumDep', cash: 'investing' },
    // Liabilities
    { code: '2000', name: 'Payables', type: 'liability', role: 'payable', cash: 'operating' },
    { code: '2100', name: 'VAT charged on sales', type: 'liability', role: 'vatOutput', cash: 'operating' },
    { code: '2150', name: 'Tax withheld, to remit', type: 'liability', role: 'whtPayable', cash: 'operating' },
    { code: '2200', name: 'PAYE to remit', type: 'liability', role: 'payePayable', cash: 'operating' },
    { code: '2210', name: 'Pension to remit', type: 'liability', role: 'pensionPayable', cash: 'operating' },
    { code: '2220', name: 'NHF to remit', type: 'liability', role: 'nhfPayable', cash: 'operating' },
    { code: '2230', name: 'Health insurance to remit', type: 'liability', role: 'nhisPayable', cash: 'operating' },
    { code: '2300', name: 'Net pay owed', type: 'liability', role: 'netPayPayable', cash: 'operating' },
    { code: '2400', name: 'Company income tax payable', type: 'liability', role: 'citPayable', cash: 'operating' },
    { code: '2500', name: 'Loans received', type: 'liability', role: 'loanReceived', cash: 'financing' },
    { code: '2600', name: 'Member deposits held', type: 'liability', cash: 'operating' },
    // Equity
    { code: '3000', name: "Owners' capital", type: 'equity', role: 'capital', cash: 'financing' },
    { code: '3100', name: 'Drawings', type: 'equity', role: 'drawings', cash: 'financing' },
    { code: '3200', name: 'Retained earnings', type: 'equity', role: 'retained', cash: 'operating' },
    { code: '3900', name: 'Opening balances', type: 'equity', role: 'opening', cash: 'operating' },
    // Income
    { code: '4000', name: 'Member dues', type: 'income', cash: 'operating' },
    { code: '4010', name: 'Sales', type: 'income', role: 'sales', cash: 'operating' },
    { code: '4100', name: 'Donations', type: 'income', cash: 'operating' },
    { code: '4200', name: 'Grants', type: 'income', cash: 'operating' },
    { code: '4300', name: 'Interest received', type: 'income', cash: 'operating' },
    { code: '4800', name: 'Exchange gains and losses', type: 'income', role: 'fxGain', cash: 'operating' },
    { code: '4900', name: 'Other income', type: 'income', role: 'otherIncome', cash: 'operating' },
    // Expenses
    { code: '5000', name: 'Supplies', type: 'expense', cash: 'operating' },
    { code: '5100', name: 'Events', type: 'expense', cash: 'operating' },
    { code: '5200', name: 'Transport', type: 'expense', cash: 'operating' },
    { code: '5300', name: 'Utilities', type: 'expense', cash: 'operating' },
    { code: '5400', name: 'Salaries and stipends', type: 'expense', role: 'salaries', cash: 'operating' },
    { code: '5410', name: 'Employer pension', type: 'expense', role: 'employerPension', cash: 'operating' },
    { code: '5500', name: 'Small equipment', type: 'expense', cash: 'operating' },
    { code: '5600', name: 'Bank and professional fees', type: 'expense', cash: 'operating' },
    { code: '5700', name: 'Welfare', type: 'expense', cash: 'operating' },
    { code: '5800', name: 'Rent', type: 'expense', cash: 'operating' },
    { code: '5900', name: 'Other expenses', type: 'expense', role: 'otherExpense', cash: 'operating' },
    { code: '6000', name: 'Depreciation', type: 'expense', role: 'depreciation', cash: 'operating' },
    { code: '6100', name: 'Interest paid', type: 'expense', role: 'interestExpense', cash: 'operating' },
    { code: '6200', name: 'Company income tax', type: 'expense', role: 'citExpense', cash: 'operating' }
];

/** Category name -> account code. Categories not listed fall back by direction. */
export const CATEGORY_ACCOUNTS = {
    Dues: '4000', Sales: '4010', Donation: '4100', Grant: '4200', Interest: '4300',
    Refund: '4900',
    Supplies: '5000', Events: '5100', Transport: '5200', Utilities: '5300',
    Stipend: '5400', Salaries: '5400', Equipment: '5500', Fees: '5600',
    Welfare: '5700', Rent: '5800', Other: '5900',
    // Movements that settle a balance rather than earn or spend.
    'Customer payment': '1100', 'Supplier payment': '2000',
    'Net pay': '2300', PAYE: '2200', Pension: '2210', NHF: '2220', 'Health insurance': '2230',
    'VAT payment': '2100', 'WHT payment': '2150', 'Income tax payment': '2400',
    'Loan received': '2500', 'Loan repayment': '2500', 'Loan interest': '6100',
    'Loan given': '1400', 'Loan repaid to us': '1400',
    'Asset purchase': '1500', 'Asset sale': '1500',
    'Owner capital': '3000', Drawings: '3100', 'Opening balance': '3900'
};

/** Categories the Record form offers beyond the everyday ones. */
export const BOOK_CATEGORIES = Object.keys(CATEGORY_ACCOUNTS).filter(
    (c) => !['Dues', 'Donation', 'Grant', 'Interest', 'Refund', 'Supplies', 'Events', 'Transport', 'Utilities', 'Stipend', 'Equipment', 'Fees', 'Welfare', 'Other'].includes(c)
);

/** The org's chart: defaults, overridden or extended by its own accounts. */
export function chartOf(custom = []) {
    const map = new Map(DEFAULT_ACCOUNTS.map((a) => [a.code, { ...a, custom: false }]));
    for (const a of custom) {
        if (!a?.code || !ACCOUNT_TYPES.includes(a.type)) continue;
        map.set(String(a.code), { ...map.get(String(a.code)), ...a, code: String(a.code), custom: true });
    }
    return [...map.values()].filter((a) => a.archived !== true).sort((a, b) => a.code.localeCompare(b.code));
}

export const roleCode = (chart, role) => chart.find((a) => a.role === role)?.code;

/** Which account an entry's category lands in. */
export function counterAccount(tx, chart, customMap = {}) {
    if (tx.accountCode && chart.some((a) => a.code === tx.accountCode)) return tx.accountCode;
    const category = tx.category || '';
    const amount = Number(tx.amountMinor ?? Math.round((tx.amount ?? 0) * 100));
    // "Other" is used both ways; money in under "Other" is other income.
    const mapped = customMap[category] ?? (category === 'Other' && amount > 0 ? null : CATEGORY_ACCOUNTS[category]);
    if (mapped && chart.some((a) => a.code === mapped)) return mapped;
    return amount >= 0 ? roleCode(chart, 'otherIncome') : roleCode(chart, 'otherExpense');
}

/** Custom account -> categories mapping, from accounts that list categories. */
export function categoryMapFrom(custom = []) {
    const out = {};
    for (const a of custom) for (const c of a.categories ?? []) out[c] = String(a.code);
    return out;
}

/**
 * The journal for one counted entry.
 *
 * Money in, with VAT and tax withheld by the payer:
 *   Dr Bank (received)  Dr WHT receivable (withheld)
 *   Cr Income (received - VAT + withheld)  Cr VAT charged (VAT)
 * Money out, with VAT and tax we withheld:
 *   Dr Expense (paid - VAT + withheld)  Dr VAT paid (VAT)
 *   Cr Bank (paid)  Cr WHT to remit (withheld)
 */
export function journalForEntry(tx, chart, customMap = {}) {
    const amount = Number(tx.amountMinor ?? Math.round((tx.amount ?? 0) * 100));
    if (!Number.isFinite(amount) || amount === 0) return null;
    const bank = tx.currency && tx.currency !== 'NGN' ? roleCode(chart, 'bankFx') : roleCode(chart, 'bank');
    const counter = counterAccount(tx, chart, customMap);
    const vat = Math.abs(tx.tax?.vatMinor ?? 0);
    const wht = Math.abs(tx.tax?.whtMinor ?? 0);
    const lines = [{ account: bank, amountMinor: amount }];

    if (amount > 0) {
        if (wht) lines.push({ account: roleCode(chart, 'whtReceivable'), amountMinor: wht });
        if (vat) lines.push({ account: roleCode(chart, 'vatOutput'), amountMinor: -vat });
        lines.push({ account: counter, amountMinor: -(amount - vat + wht) });
    } else {
        const paid = -amount;
        if (wht) lines.push({ account: roleCode(chart, 'whtPayable'), amountMinor: -wht });
        if (vat) lines.push({ account: roleCode(chart, 'vatInput'), amountMinor: vat });
        lines.push({ account: counter, amountMinor: paid - vat + wht });
    }
    return {
        id: 'tx:' + tx.id,
        source: 'entry',
        sourceId: tx.id,
        date: tx.effectiveDate,
        monthKey: tx.monthKey || String(tx.effectiveDate ?? '').slice(0, 7),
        memo: tx.reason || tx.category || '',
        lines: lines.filter((l) => l.amountMinor !== 0)
    };
}

/** A posted manual journal, as stored. Voided ones are kept but not counted. */
export function journalFromManual(j) {
    if (j.voidedAtMs) return null;
    return {
        id: 'mj:' + j.id, source: 'manual', sourceId: j.id, kind: j.kind ?? 'manual',
        date: j.date, monthKey: j.monthKey || String(j.date ?? '').slice(0, 7), memo: j.memo ?? '',
        lines: (j.lines ?? []).map((l) => ({ account: String(l.account), amountMinor: Math.round(Number(l.amountMinor) || 0), memo: l.memo ?? '' }))
    };
}

export function isBalanced(journal) {
    return journal.lines.length >= 2 && journal.lines.reduce((s, l) => s + l.amountMinor, 0) === 0;
}

/**
 * Check a manual journal before it is posted. Manual journals may not touch a
 * bank account: money that moved is recorded as an entry, so the bank account
 * in the books always matches the ledger. Exchange revaluations are the one
 * exception (kind 'fx').
 */
export function validateManualJournal({ date, lines, kind = 'manual' }, chart) {
    const errors = [];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date ?? ''))) errors.push('Give the journal a date.');
    const clean = (lines ?? []).filter((l) => l && l.account && Number(l.amountMinor));
    if (clean.length < 2) errors.push('A journal needs at least two lines.');
    const total = clean.reduce((s, l) => s + Math.round(Number(l.amountMinor)), 0);
    if (total !== 0) errors.push(`Debits and credits differ by ${Math.abs(total) / 100}. They must be equal.`);
    for (const l of clean) {
        const a = chart.find((x) => x.code === String(l.account));
        if (!a) errors.push(`Account ${l.account} is not in the chart.`);
        else if ((a.role === 'bank' || a.role === 'bankFx' || a.role === 'pettyCash') && kind !== 'fx') {
            errors.push(`${a.name} moves only through recorded entries, not journals.`);
        }
    }
    return { ok: errors.length === 0, errors, lines: clean };
}

/** Balance per account over a set of journals, optionally up to a date. */
export function accountBalances(journals, { from = null, to = null } = {}) {
    const out = new Map();
    for (const j of journals) {
        if (from && j.date < from) continue;
        if (to && j.date > to) continue;
        for (const l of j.lines) out.set(l.account, (out.get(l.account) ?? 0) + l.amountMinor);
    }
    return out;
}

/** Same, but by the month each journal counts in (the period rule). */
export function accountBalancesByMonth(journals, { fromMonth = null, toMonth = null } = {}) {
    const out = new Map();
    for (const j of journals) {
        if (fromMonth && j.monthKey < fromMonth) continue;
        if (toMonth && j.monthKey > toMonth) continue;
        for (const l of j.lines) out.set(l.account, (out.get(l.account) ?? 0) + l.amountMinor);
    }
    return out;
}

/** Trial balance rows plus totals. Debits always equal credits when the books are whole. */
export function trialBalance(journals, chart, { toMonth = null } = {}) {
    const balances = accountBalancesByMonth(journals, { toMonth });
    const rows = chart
        .filter((a) => balances.get(a.code))
        .map((a) => {
            const b = balances.get(a.code);
            return { code: a.code, name: a.name, type: a.type, debitMinor: b > 0 ? b : 0, creditMinor: b < 0 ? -b : 0 };
        });
    // Lines on accounts no longer in the chart still count, so totals stay whole.
    for (const [code, b] of balances) {
        if (!b || chart.some((a) => a.code === code)) continue;
        rows.push({ code, name: `Unknown account ${code}`, type: 'asset', debitMinor: b > 0 ? b : 0, creditMinor: b < 0 ? -b : 0 });
    }
    const debit = rows.reduce((s, r) => s + r.debitMinor, 0);
    const credit = rows.reduce((s, r) => s + r.creditMinor, 0);
    return { rows, debitMinor: debit, creditMinor: credit, balanced: debit === credit };
}
