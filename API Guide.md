# API Guide

What other sites and AI assistants can read from Trea. Every key is read-only: no key can record, change or remove anything, and none can move money.

## Keys

- Created in the app under **Connections → Apps that read Trea**, by anyone with settings access.
- Shown once. Only a hash is stored.
- Up to 20 active keys per organisation. Creating and revoking a key is written to the audit log. Revoking takes effect on the next request.
- Send the key as `Authorization: Bearer trea_sk_...` or as `x-api-key`.
- Without a key, only the endpoint list at `GET /api/v1` is public.

## Permissions

| Permission | Name in the app | Covers |
| --- | --- | --- |
| `reports.read` | Figures | Balance, monthly totals, categories, budgets, goals, alerts, sealed months |
| `transactions.read` | Entries | Ledger entries and the integrity check |
| `members.read` | Members | Member names, emails, balances, dues owed. Also adds the member to each ledger entry |

Members includes personal data (emails). Give it only to apps that need it.

## Endpoints

Each endpoint has a REST path and a matching MCP tool.

### Figures (`reports.read`)

| Endpoint | Tool | Returns | Arguments |
| --- | --- | --- | --- |
| `/api/v1/summary` | `get_summary` | Balance and headline totals | none |
| `/api/v1/months` | `get_monthly_totals` | Money in and out per month | `from`, `to` (YYYY-MM) |
| `/api/v1/categories` | `get_spending_by_category` | Spending by category | `month` |
| `/api/v1/budgets` | `get_budgets` | Budgets | `month` |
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

## Good to know

- Amounts come as `{ "minor": kobo, "naira": number, "text": "₦1,250.00" }`.
- Months use Lagos time.
- Entries still in the correction window, or held for approval, are not counted. This matches the app.
- Errors are `{ "error": "..." }` with status 400, 401, 403 or 404.

```
curl -H "Authorization: Bearer YOUR_KEY" https://trea-ten.vercel.app/api/v1/summary
```

## MCP

`POST /api/mcp` (Streamable HTTP, stateless). It offers the same tools as REST, and the tool list shows only what the key may use.

```
claude mcp add --transport http trea https://trea-ten.vercel.app/api/mcp --header "Authorization: Bearer YOUR_KEY"
```

## Not built yet

- OAuth sign-in for claude.ai and ChatGPT connectors
- Per-key rate limits
- Write access
