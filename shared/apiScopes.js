/**
 * What an API key can read. Every key is read only: no key can record,
 * change or remove anything, and none can move money.
 */
export const API_SCOPES = [
    { id: 'reports.read', label: 'Figures', hint: 'Balance, monthly totals, categories, budgets, goals, alerts and sealed months.' },
    { id: 'transactions.read', label: 'Entries', hint: 'Each ledger entry with its date, amount, category and reason.' },
    { id: 'members.read', label: 'Members', hint: 'Member names, emails, balances and dues owed.' }
];

export const API_SCOPE_IDS = API_SCOPES.map((s) => s.id);

/** Keys look like trea_sk_<43 characters>. */
export const API_KEY_PATTERN = /^trea_sk_[A-Za-z0-9_-]{43}$/;
