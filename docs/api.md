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

`POST /api/mcp`, Streamable HTTP, stateless (JSON replies, no stream, no session). The same tools as REST. `tools/list` shows only the tools the key may use, and every tool is marked read only.

Claude Code:

```
claude mcp add --transport http trea https://trea-ten.vercel.app/api/mcp --header "Authorization: Bearer YOUR_KEY"
```

Any client that lets you set a header works the same way.

## How it is built

- `api/_lib/tools.js` is the one list of tools. REST (`api/v1/[resource].js`) and MCP (`api/mcp.js`) both read it.
- The figures come from `src/data/ledger.js` and `src/features/analytics.js`, the same code the app uses on screen. The analytics functions take the org's data as an argument, so the server can call them.
- Each request loads the org's transactions, members, budgets, goals, snapshots and settings (cached for 30 seconds per warm instance, up to 50,000 transactions).

## Not built yet

- OAuth sign-in, so claude.ai and ChatGPT connectors can be added without pasting a key.
- Per-key rate limits.
- Write tools. Recording entries from outside would need its own permission, the correction window and the approval limit.
