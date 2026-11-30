# Ledger migration

How existing organisations move to double-entry books. Short version: **nothing has to be migrated**. The journal is worked out from the entries each time it is read.

## What changed

| Before | Now |
|---|---|
| One list of entries (Dues, Money In, Money Out) | Same list, plus a journal derived from it |
| A month sealed by its snapshot | Same, plus a `periods/{month}` record when a month is reopened or locked |
| No accounts | A chart of accounts. Defaults in `src/calc/accounts.js`; custom accounts in `orgs/{org}/accounts` |

## How an entry becomes a journal

`journalForEntry` in `src/calc/accounts.js`:

- Money in: debit Bank, credit the account its category maps to (Dues, Donations, Sales and so on).
- Money out: debit the expense account for its category, credit Bank.
- A category with no mapping goes to Other income or Other expenses, so the books always balance.
- Only counted entries take part (not pending, held or void).

Invoices, finished payroll runs, depreciation and manual journals are added beside them in `allJournals()` (`src/features/books.js`).

## Old entries

- **Two dates.** Old entries have `effectiveDate` and `monthKey` already. Entries without `lateFrom` are treated as on time.
- **Categories.** Old categories map by name. Anything unknown lands in Other income or Other expenses. To move it, add a custom account and list the category under it; the journal changes on the next read.
- **Sealed months stay sealed.** A month with a snapshot is closed. Nothing new goes in; late entries count in the current month with their real date kept.

## Rules to deploy

Deploy `firestore.rules.v3`. It adds the accountant role, blocks new entries in closed or locked months, and covers the new collections: `periods`, `journals`, `accounts`, `fx_rates`, `employees`, `payroll_runs`, `assets`, `loans`, `invoices` and `meta/tax`.

Run `migrations/bootstrap-roles-from-legacy-users.mjs` only for orgs still on v1 roles. It now knows the accountant role.

## Undoing it

Nothing in the entries was rewritten, so the old views keep working. Removing the books screens would leave the new collections unused and harmless.
