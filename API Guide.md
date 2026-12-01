# API Guide

How other sites and AI assistants work with Trea. Trea records and calculates. No key and no app can move money.

There are two ways in:

| | App keys | Connected apps |
| --- | --- | --- |
| For | Scripts, sites, assistants you set up yourself | Claude, ChatGPT and other MCP apps |
| Token | `trea_sk_...` | `trea_at_...` (from Trea's sign-in) |
| Can | Read only | Read, or read and change |
| Set up in | Settings → App keys | The app asks; the owner approves in Trea |

## App keys

- Created under **Settings → App keys** by anyone with settings access.
- Shown once. Only a hash is stored.
- Up to 20 active keys per organisation. Creating and revoking a key is written to the audit log. Revoking takes effect on the next request.
- Send the key as `Authorization: Bearer trea_sk_...` or as `x-api-key`.
- Without a key, only the endpoint list at `GET /api/v1` is public.

### Permissions

| Permission | Name in the app | Covers |
| --- | --- | --- |
| `reports.read` | Figures | Balance, monthly totals, categories, budgets, goals, alerts, sealed months |
| `transactions.read` | Entries | Ledger entries and the integrity check |
| `members.read` | Members | Member names, emails, balances, dues owed. Also adds the member to each ledger entry |

Members includes personal data (emails). Give it only to apps that need it.

## Connected apps

- Add `https://trea-ten.vercel.app/api/mcp` as a connector in the app. The app finds Trea's sign-in by itself (OAuth, with discovery at `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource`).
- The owner signs in and approves the app with **read** or **read and change** access. The approval belongs to the app and lasts 30 days.
- The app's access token lasts 1 hour and is refreshed by the app. Neither token outlives the approval.
- Every change an app makes is stamped with its name and written to the audit log.
- The owner sees and disconnects apps in **Settings → Connected apps**. Disconnecting stops the app at once.

### Sensitive steps

Some changes need the owner's passkey. When an app asks for one, the reply says `waiting_for_owner` with a `requestId`. The owner confirms or refuses in Settings → Connected apps within 24 hours. The app checks the outcome with `get_app_request`. After a confirmation, the app can do sensitive steps for 5 minutes without asking.

### Automatic pause

Trea pauses an app that makes over 600 reads, 60 changes or 20 failed calls in 10 minutes, or records an amount far above the organisation's usual. A paused app gets nothing until the owner resumes it with a passkey.

### What an app can never do

Change roles or the owner, manage keys, connections or apps, lock a filed month, touch sign-in details or passkeys, edit the audit log, or delete the organisation.

## Reading

Each read has a REST path and a matching MCP tool. Connected apps get all of them.

### Figures (`reports.read`)

| Endpoint | Tool | Returns | Arguments |
| --- | --- | --- | --- |
| `/api/v1/summary` | `get_summary` | Balance and headline totals | none |
| `/api/v1/months` | `get_monthly_totals` | Money in and out per month | `from`, `to` (YYYY-MM) |
| `/api/v1/categories` | `get_spending_by_category` | Money out by category | `month` |
| `/api/v1/budgets` | `get_budgets` | Budgets (for reports only) | `month` |
| `/api/v1/goals` | `get_goals` | Savings goals | none |
| `/api/v1/alerts` | `get_alerts` | Current alerts | none |
| `/api/v1/sealed-months` | `get_sealed_months` | Sealed months with closing balances | `from`, `to` |

### Entries (`transactions.read`)

| Endpoint | Tool | Returns | Arguments |
| --- | --- | --- | --- |
| `/api/v1/transactions` | `list_transactions` | Ledger entries with date, amount, category and reason | `from`, `to` (YYYY-MM-DD), `type`, `category`, `status`, `limit`, `cursor` |
| `/api/v1/integrity` | `check_integrity` | Integrity check of the ledger | none |

### Members (`members.read`)

| Endpoint | Tool | Returns | Arguments |
| --- | --- | --- | --- |
| `/api/v1/members` | `get_member_balances` | Member names, emails and balances | none |
| `/api/v1/arrears` | `get_dues_arrears` | Dues owed per member | none |

## Changing (connected apps with read and change access)

MCP only. Give amounts in naira.

**Everyday:** run straight away.

| Area | Tools |
| --- | --- |
| Entries | `record_entry`, `correct_entry`, `save_recurring` |
| Bank | `import_statement`, `record_reconciliation` |
| Members | `add_member`, `update_member` |
| Planning | `save_budget`, `save_goal` |
| Invoices | `save_invoice`, `issue_invoice`, `mark_invoice_paid` |
| Payroll | `save_employee`, `draft_payroll_run` |
| Books | `save_asset`, `save_loan`, `record_loan_payment`, `post_journal`, `save_account`, `add_fx_rate` |

**Sensitive:** need the owner's passkey.

`reverse_entry`, `void_invoice`, `approve_entry`, `finish_payroll_run`, `reopen_month`, `close_month`, `change_settings`, `change_tax_profile`, `remove_member`, `export_all_data`

A new entry waits in the correction window like a person's. Inside it the app can change its own entry with `correct_entry`. After it, the app posts a correcting entry.

## Good to know

- Amounts come back as `{ "minor": kobo, "naira": number, "text": "₦1,250.00" }`.
- Months use Lagos time.
- Entries still in the correction window, or held for approval, are not counted. This matches the app.
- Errors are `{ "error": "..." }` with status 400, 401, 403 or 404.

```
curl -H "Authorization: Bearer YOUR_KEY" https://trea-ten.vercel.app/api/v1/summary
```

## MCP

`POST /api/mcp` (Streamable HTTP, stateless). The tool list shows only what the key or app may use.

With an app key:

```
claude mcp add --transport http trea https://trea-ten.vercel.app/api/mcp --header "Authorization: Bearer YOUR_KEY"
```

As a connected app: add the URL as a connector and approve it in Trea.

## Not built yet

- Per-key rate limits for app keys
- Changes through app keys (only connected apps can change)
