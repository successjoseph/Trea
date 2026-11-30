# Trea: scope and roadmap

Goal: the best treasury tool for Nigerian businesses.

## What Trea is

- **The record.** Every naira in and out, documented and traceable.
- **The calculator.** Tax and other money calculations, worked out from the record.
- **Connected.** Reads payment events from the Nigerian tools that hold money (Paystack, Flutterwave, Moniepoint, OPay, PalmPay, Remita and others) and records them.
- **The source of numbers** for the owner's other products (VenThrive, M8ion).

## What Trea is not

- Not a payment processor. Trea never holds, receives or moves money.
- Not a controller of money. Trea never blocks, releases or moves a payment, and has no spending rules. It documents what happened; the business decides. One record-keeping check exists: an optional approval threshold holds a large Money Out entry out of the balance until a second person confirms it. It guards the record, not the payment.
- Not an adviser. Trea applies the law as written and shows its working. It does not tell anyone what to do.
- Not global. Nigeria first and only, until that changes.

## The one unavoidable minimum

Trea stores personal financial data, so the NDPA applies to Trea itself. That means a privacy notice and terms of use, including "calculations, not tax advice". This covers running the product, not product scope.

## Built today

- Manual records (Dues, Money Out, Money In) with a correction window, month sealing, an audit trail and an optional approval threshold.
- Members, dues and arrears; budgets and goals; runway and alerts.
- Charts, month-end reports, reconciliation records, CSV import with preview, and exports (Excel, CSV, JSON, member statements).
- Roles and permissions per organisation; sign-in with email, Google and Apple (Apple needs switching on in Firebase).
- Payment connections for 15 providers, and statement import for four more.
- Read-only API and MCP server with scoped keys (11 endpoints; see `API Guide.md`).

## Build order

A tax engine on a weak ledger gives confident wrong answers, so the ledger comes first.

### 1. Ledger

- Double-entry: every entry moves value from one account to another and always balances.
- Chart of accounts with sensible Nigerian small-business defaults.
- Amounts in integer kobo. Naira as the base currency; other currencies recorded with the dated rate used, plus FX gains and losses.
- Bank statement import (CSV and Excel from Nigerian banks) and matching against entries.
- Keep what exists: month sealing, correction window, audit trail.
- Migration path from today's transaction model.

### 2. Tax engine

Rules stored as data: versioned, dated by when they take effect, each linked to its source. A 2025 entry uses 2025 rules.

- VAT: output and input, net payable per period, exempt and zero-rated items.
- Withholding tax: by payment type and recipient, credit notes received and issued.
- PAYE: reliefs, bands, pension and NHF deductions.
- Company income tax: small-company tests, the development levy.
- Filing pack per period for an accountant to submit.

Every rate and threshold must be checked against the official text of the 2025 tax reform acts (in force from 2026) before use. None is to be taken from memory.

### 3. Reports

- Profit and loss, balance sheet, cash-flow statement.
- Tax summaries per period.
- Excel and PDF export.

### 4. Seeing ahead

- Budget against actual (reporting only, never enforcement).
- Cash-flow forecast, runway, days of cash on hand.
- What-if scenarios.

### Alongside: other money calculations

Built on the ledger as each is needed.

- Payroll gross to net, payslips.
- Depreciation schedules.
- Loan and interest schedules.
- Invoice totals with discounts and tax. Trea calculates; it does not collect.

### Alongside: connections

- Webhooks built for 15 providers (Paystack, Flutterwave and Monnify ready; 12 more to check on first payments). Remita, Cowrywise, Kuda and BudPay use statement import. Account aggregation once CBN open banking is live. See `adr-webhooks-and-product-hub.md`.
- Read-only API for VenThrive and M8ion, returning calculated figures. Built. Write access from outside is undecided (see `Unfinished Business.md`).

## Open questions

- Which Nigerian banks' statement formats to support first.
- Whether payroll belongs in phase 2 (PAYE needs it) or later.
- Who verifies the tax rules: an accountant review before each rule set goes live?
