# Trea API and MCP server

Other apps and AI assistants can read an organisation's figures through a read-only key. No key can record, change or remove anything, and none can move money.

## Keys

- Created in the app under **Connections → Apps that read Trea**, by anyone with `settings.manage`.
- Shown once. Only a sha256 fingerprint is stored (`api_keys/{fingerprint}`, no client access). Metadata lives in `orgs/{org}/api_keys/{id}`.
- Each key has one or more permissions:

| Permission | Covers |
| --- | --- |
| `reports.read` | Balance, monthly totals, categories, budgets, goals, alerts, sealed months |
| `transactions.read` | Ledger entries and the integrity check |
| `members.read` | Member names, emails, balances, dues owed. Also adds the member to each ledger entry |

- Up to 20 active keys per organisation. Creating and revoking keys are written to the audit log. Revoking takes effect on the next request.
- Send the key as `Authorization: Bearer trea_sk_...` (or `x-api-key`).

## REST

`GET /api/v1` lists every endpoint (no key needed). Each endpoint takes its arguments as query parameters and returns JSON. Errors are `{ "error": "..." }` with status 400, 401, 403 or 404.

| Endpoint | Tool | Permission | Arguments |
| --- | --- | --- | --- |
| `/api/v1/summary` | `get_summary` | reports | |
| `/api/v1/months` | `get_monthly_totals` | reports | `from`, `to` (YYYY-MM) |
| `/api/v1/categories` | `get_spending_by_category` | reports | `month` |
| `/api/v1/budgets` | `get_budgets` | reports | `month` |
| `/api/v1/goals` | `get_goals` | reports | |
| `/api/v1/alerts` | `get_alerts` | reports | |
| `/api/v1/sealed-months` | `get_sealed_months` | reports | `from`, `to` |
| `/api/v1/transactions` | `list_transactions` | transactions | `from`, `to` (YYYY-MM-DD), `type`, `category`, `status`, `limit`, `cursor` |
| `/api/v1/integrity` | `check_integrity` | transactions | |
| `/api/v1/members` | `get_member_balances` | members | |
| `/api/v1/arrears` | `get_dues_arrears` | members | |

Each amount comes as `{ "minor": kobo, "naira": number, "text": "₦1,250.00" }`. Months are Lagos time. Entries still in the correction window or held for approval are not counted, the same as in the app.

```
curl -H "Authorization: Bearer YOUR_KEY" https://trea-ten.vercel.app/api/v1/summary
```

## MCP

`POST /api/mcp`, Streamable HTTP, stateless (JSON replies, no stream, no session). The same tools as REST. `tools/list` shows only the tools the caller may use. With an API key every tool is read only; an approved app with "read and change" access also gets the change tools (see Connected apps below).

Claude Code:

```
claude mcp add --transport http trea https://trea-ten.vercel.app/api/mcp --header "Authorization: Bearer YOUR_KEY"
```

Any client that lets you set a header works the same way.

## How it is built

- `api/_lib/tools.js` is the one list of tools. REST (`api/v1/[resource].js`) and MCP (`api/mcp.js`) both read it.
- The figures come from `src/data/ledger.js` and `src/features/analytics.js`, the same code the app uses on screen. The analytics functions take the org's data as an argument, so the server can call them.
- Each request loads the org's transactions, members, budgets, goals, snapshots and settings (cached for 30 seconds per warm instance, up to 50,000 transactions).

## Connected apps (OAuth)

Apps such as Claude and ChatGPT connect by address alone: add `https://trea-ten.vercel.app/api/mcp` as a custom connector. The app finds Trea's sign-in through `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`, registers itself, and sends the owner to Trea.

- **Approval.** Owner only. Password (entered in the last 5 minutes) plus a passkey. The owner picks "Read only" or "Read and change". The approval belongs to the app and lasts 30 days. Approving the same app again replaces the old approval.
- **Tokens.** Access token `trea_at_...` for 1 hour, refresh token `trea_rt_...` that is used up on each refresh. Neither outlives the approval. Only a hash of each is stored.
- **Read and change.** Adds the tools in `api/_lib/appTools.js`: entries (with tax, currency and notes), corrections, statement import, reconciliation, members, budgets, goals, recurring entries, invoices (draft, issue, paid), payroll people and draft runs, assets, loans and repayments, journals, accounts and exchange rates. New entries go through the correction window and the approval limit like anyone else's, and every write is labelled with the app's name in the audit log.
- **Sensitive tools** (reverse an entry, void an invoice, approve a held entry, finish payroll, reopen or close a month, change settings or the tax profile, remove a member, export all data). Outside the owner's 5-minute window they return `waiting_for_owner` and a `requestId`. The owner confirms with a passkey in Settings, Connected apps; Trea then runs it and allows sensitive steps for 5 minutes. The app checks with `get_app_request`. An app never approves an entry it recorded.
- **Never through an app.** Roles and the owner, API keys and connections, approving apps, locking a filed month, sign-in details and passkeys, the audit log, deleting the organisation.
- **Pausing.** In any 10 minutes: more than 60 changes, 600 reads or 20 refused calls, or one amount over five times the largest entry of the last 180 days (and over ₦1,000,000), pauses the app until the owner resumes it with a passkey. A call from a new country is only noted, since these apps run in cloud data centres.
- **REST.** App tokens work on `GET /api/v1/...`, and `POST /api/v1/{tool-name}` (JSON body) runs a change tool, for example `POST /api/v1/record-entry`.

Settings for the server: `TREA_PUBLIC_ORIGIN` (the public address, used in metadata and links) and `TREA_APP_ORIGINS` (comma-separated addresses allowed for passkeys, if more than the request's own).

## Not built yet

- Per-key rate limits for API keys.
- Write access for API keys. Changes come only through approved apps.
