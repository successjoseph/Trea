# Trea API

**Trea** · by TMC LTD · Version 1.1.0

Keep your organisation's money records accurate and let your apps and AI assistants read and update them.

---

## Overview

| | |
| --- | --- |
| **Name** | Trea |
| **Developer** | TMC LTD |
| **Version** | 1.1.0 (MCP server `trea`) |
| **Categories** | Finance & accounting · Reports & analytics · Records |
| **Region** | Nigeria. Amounts are in naira (₦), and dates and months use Lagos time (WAT, UTC+1). |
| **Authorization** | Sign-in required (OAuth 2.1) or an app key |
| **Can send data to** | trea-ten.vercel.app |
| **Listed** | December 2026 |

## Description

Trea is the treasury record for an organisation, such as a business, association, church or cooperative. It records money in and out, members and dues, invoices, payroll, assets and loans, and works out balances, monthly totals, budgets and runway.

Connect Trea to your agent or app to read those figures, and, with the owner's approval, to record and update them. Trea records and calculates. It never holds or moves money.

## Key features

- **Ask about your money.** Get the balance, monthly totals, spending by category, budgets, goals and alerts.
- **Turn chats into entries.** Record income and expenses, correct mistakes and import bank statement lines.
- **Run the back office.** Draft and issue invoices, manage members and dues, draft payroll, and track assets and loans.
- **Stay in control.** Sensitive steps wait for the owner to confirm with a passkey. Every change is labelled with the app that made it and logged.

## Links

| | |
| --- | --- |
| Website | https://trea-ten.vercel.app |
| Connector URL (MCP) | https://trea-ten.vercel.app/api/mcp |
| REST API | https://trea-ten.vercel.app/api/v1 |
| Documentation | https://trea-ten.vercel.app/docs/api.md |
| Privacy Policy | https://trea-ten.vercel.app/privacy.html |
| Terms | https://trea-ten.vercel.app/terms.html |

---

## Connection details

| | |
| --- | --- |
| **Base URL** | `https://trea-ten.vercel.app` |
| **MCP endpoint** | `POST /api/mcp`. Streamable HTTP, stateless, with one JSON reply per request and no stream. Batches of up to 20 messages. |
| **MCP protocol versions** | `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05` |
| **MCP capabilities** | `tools` |
| **REST endpoint** | `GET /api/v1/{resource}` (read only) |
| **OAuth discovery** | `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource` |
| **OAuth** | Authorization code with PKCE (S256), dynamic client registration, public clients (no secret), refresh tokens |
| **OAuth scopes** | `trea.read`, `trea.write` |
| **Content type** | `application/json` |

## Ways to connect

| | Connected app (OAuth) | App key |
| --- | --- | --- |
| **For** | Claude, ChatGPT and other MCP clients | Your own scripts, sites and assistants |
| **Token** | `trea_at_…`, which lasts 1 hour and is refreshed with `trea_rt_…` | `trea_sk_…`, which lasts until it is revoked |
| **Access** | Read, or read and change | Read only, or read and change |
| **Set up** | Add the connector URL. The owner approves in Trea. | Trea → Settings → App keys |
| **Lasts** | 30 days, then the owner approves it again | Until it is revoked, and only while the person who made it keeps their access |

Send the token on every call as `Authorization: Bearer <token>`. App keys can also go in `x-api-key`.

**Connected app:** add `https://trea-ten.vercel.app/api/mcp` as a custom connector. Your client finds the sign-in on its own. The owner signs in, chooses read or read-and-change access, and confirms with their passkey.

**App key:**

```
claude mcp add --transport http trea https://trea-ten.vercel.app/api/mcp --header "Authorization: Bearer trea_sk_YOUR_KEY"
```

A read-and-change key is made by the organisation's owner and confirmed with their passkey. It can change things through MCP only. Over REST, every key is read only.

---

## Read

Each read is available both as an MCP tool and as a REST path.

### Figures (permission `reports.read`)

| Tool | REST | Returns | Arguments |
| --- | --- | --- | --- |
| `get_summary` | `GET /api/v1/summary` | Balance and headline totals | none |
| `get_monthly_totals` | `GET /api/v1/months` | Money in and out per month | `from`, `to` (YYYY-MM) |
| `get_spending_by_category` | `GET /api/v1/categories` | Money out by category | `month` (YYYY-MM) |
| `get_budgets` | `GET /api/v1/budgets` | Budgets against spending | `month` |
| `get_goals` | `GET /api/v1/goals` | Savings goals | none |
| `get_alerts` | `GET /api/v1/alerts` | Current alerts | none |
| `get_sealed_months` | `GET /api/v1/sealed-months` | Closed months with closing balances | `from`, `to` |

### Entries (permission `transactions.read`)

| Tool | REST | Returns | Arguments |
| --- | --- | --- | --- |
| `list_transactions` | `GET /api/v1/transactions` | Ledger entries | `from`, `to` (YYYY-MM-DD), `type` (`income`, `credit`, `debit`), `category`, `status` (`active`, `pending`, `held`, `void`), `limit`, `cursor` |
| `check_integrity` | `GET /api/v1/integrity` | Integrity check of the ledger | none |

### Members (permission `members.read`)

| Tool | REST | Returns | Arguments |
| --- | --- | --- | --- |
| `get_member_balances` | `GET /api/v1/members` | Member names, emails and balances | none |
| `get_dues_arrears` | `GET /api/v1/arrears` | Dues owed per member | none |

The Members permission includes personal data such as emails. Ask for it only if your app needs it.

**REST example**

```
curl -H "Authorization: Bearer trea_sk_YOUR_KEY" "https://trea-ten.vercel.app/api/v1/months?from=2026-01&to=2026-06"
```

`GET /api/v1` lists every endpoint and needs no key.

---

## Change (read-and-change access, MCP only)

Give amounts in naira, for example `250000` or `1250.50`. Arguments marked * are required.

### Everyday tools: these run straight away

| Area | Tool | Arguments |
| --- | --- | --- |
| Entries | `record_entry` | `type`* (`income`, `credit`, `debit`), `amount`*, `category`, `reason` (required for a debit), `date`, `member` (required for a credit), `note`, `reference`, `tags`, `accountCode`, `tax`, `currency`, `foreignAmount`, `fxRate`, `fxRateDate`, `fxRateSource` |
| | `correct_entry` | `id`*, `amount`, `reason`, `category`, `note`, `reference`, `why` |
| | `save_recurring` | `id`, `label`*, `type`*, `amount`*, `category`, `dayOfMonth`* (1 to 28), `member`, `active` |
| Bank | `import_statement` | `lines`* |
| | `record_reconciliation` | `statementBalance`*, `asOf`, `note` |
| Members | `add_member` | `email`*, `name`*, `duesMonthly` |
| | `update_member` | `email`*, `name`, `duesMonthly` |
| Planning | `save_budget` | `id`, `category`*, `limit`* |
| | `save_goal` | `id`, `name`*, `target`*, `deadline`, `note` |
| Invoices | `save_invoice` | `id`, `number`, `customer`*, `customerEmail`, `customerTin`, `customerAddress`, `issueDate`, `dueDate`, `lines`*, `discount`, `whtRatePct`, `notes` |
| | `issue_invoice` | `id`* |
| | `mark_invoice_paid` | `id`*, `receivedOn`, `received`, `whtWithheld` |
| Payroll | `save_employee` | `id`, `name`*, `basic`*, `email`, `role`, `tin`, `pensionPin`, `housing`, `transport`, `other`, `nhis`, `rentAnnual`, `pensionRate`, `nhf`, `startDate`, `status` |
| | `draft_payroll_run` | `month`* |
| Books | `save_asset` | `id`, `name`*, `cost`*, `acquiredOn`*, `residual`, `usefulLifeYears`, `method`, `ratePct`, `disposedOn`, `location` |
| | `save_loan` | `id`, `name`*, `principal`*, `startDate`*, `counterparty`, `direction`, `annualRatePct`, `termMonths`, `method`, `status` |
| | `record_loan_payment` | `loanId`*, `n`*, `date` |
| | `post_journal` | `date`*, `lines`*, `memo` |
| | `save_account` | `code`*, `name`*, `type`*, `categories`, `archived` |
| | `add_fx_rate` | `currency`*, `date`*, `rate`*, `source` |

### Sensitive tools: these need the owner's passkey

| Tool | Arguments |
| --- | --- |
| `reverse_entry` | `id`*, `reason`* |
| `void_invoice` | `id`*, `reason`* |
| `approve_entry` | `id`* |
| `finish_payroll_run` | `id`* |
| `reopen_month` | `month`*, `reason`* |
| `close_month` | `month`* |
| `change_settings` | `orgName`, `correctionWindowSeconds`, `approvalThreshold`, `idleTimeoutMinutes`, `autoSnapshotOnOpen` |
| `change_tax_profile` | `entityType`, `tin`, `vatNumber`, `vatRegistered`, `professionalServices`, `yearEndMonth`, `address`, `bankDetails`, `invoicePrefix` |
| `remove_member` | `email`* |
| `export_all_data` | none |

A sensitive call replies right away with:

```json
{ "status": "waiting_for_owner", "requestId": "abc123", "message": "..." }
```

The owner has 24 hours to confirm or refuse in Trea. Check the outcome with `get_app_request`, which returns `waiting`, `done` (with the result), `refused`, `failed` or `expired`.

| Tool | Arguments |
| --- | --- |
| `get_app_request` | `requestId`* |

Once the owner confirms, your app or key can run sensitive tools without asking for the next 5 minutes. Don't repeat a sensitive call while one is still waiting.

**MCP example**

```
curl -X POST https://trea-ten.vercel.app/api/mcp \
  -H "Authorization: Bearer YOUR_TOKEN" -H "content-type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"record_entry","arguments":{"type":"debit","amount":45000,"category":"Utilities","reason":"Diesel for generator"}}}'
```

`tools/list` shows only the tools your token can use.

---

## Rules your app should expect

- **New entries wait briefly.** A new entry waits in a short correction window, 1 to 5 minutes, before it counts. During that time it can be changed with `correct_entry`. After it, `correct_entry` posts a correcting entry instead.
- **Large entries can be held.** Entries over the organisation's approval limit are held until someone approves them.
- **Waiting entries aren't counted.** Entries that are waiting or held are left out of balances and totals.
- **Closed months stay closed.** An entry dated in a closed month is counted in the next open month.
- **Automatic pause.** Trea pauses a connected app or read-and-change key that makes more than 600 reads, 60 changes or 20 failed calls in 10 minutes, or that records an amount far above the organisation's usual. While paused, every call gets `403` until the owner resumes it.
- **What no app or key can do:** move money, change roles or the owner, manage keys or connections, lock a filed month, touch sign-in details or passkeys, edit the audit log, or delete the organisation.

## Formats

**Amounts in replies**

```json
{ "minor": 125000, "naira": 1250, "text": "₦1,250.00" }
```

`minor` is in kobo (1/100 of a naira).

**Dates:** `YYYY-MM-DD` for days and `YYYY-MM` for months, in Lagos time.

**REST errors**

```json
{ "error": "This API key was revoked or does not exist." }
```

| Status | Meaning |
| --- | --- |
| 400 | The request or an argument is invalid |
| 401 | Token missing, wrong, expired or revoked |
| 403 | No permission, the app or key is paused, or the person who made the key lost access |
| 404 | Not found |
| 429 | Too many requests are already waiting for the owner |

**MCP errors:** if authorization fails, the reply has JSON-RPC error `-32001` and a `WWW-Authenticate` header pointing to the protected-resource metadata. If a tool call fails, `result.isError` is `true` and the reason is given in `content[0].text`.

