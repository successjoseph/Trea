/**
 * What an API key can read. A key is read only unless the owner made it with
 * "Read and change" access (KEY_ACCESS), confirmed with their passkey. No key
 * can move money.
 */
export const API_SCOPES = [
    { id: 'reports.read', label: 'Figures', hint: 'Balance, monthly totals, categories, budgets, goals, alerts and sealed months.' },
    { id: 'transactions.read', label: 'Entries', hint: 'Each ledger entry with its date, amount, category and reason.' },
    { id: 'members.read', label: 'Members', hint: 'Member names, emails, balances and dues owed.' }
];

export const API_SCOPE_IDS = API_SCOPES.map((s) => s.id);

/** How much a key may do. "write" keys are made by the owner, with a passkey. */
export const KEY_ACCESS = [
    { id: 'read', label: 'Read only', hint: 'Reads what you tick below. Cannot record or change anything.' },
    { id: 'write', label: 'Read and change', hint: 'Also records and updates, like a connected app. Sensitive steps still need your passkey. Owner only.' }
];

/** Ids of the keys' own Firestore documents, chosen by the browser before the passkey step. */
export const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{16,40}$/;

/** Keys look like trea_sk_<43 characters>. */
export const API_KEY_PATTERN = /^trea_sk_[A-Za-z0-9_-]{43}$/;
