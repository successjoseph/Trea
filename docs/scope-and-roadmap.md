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
- **Books** (built 2026-11-30): double-entry journal worked out from every entry, chart of accounts, manual journals, trial balance, months that close, reopen with a reason and lock after filing, bank statement import from Excel or CSV with column mapping, other currencies with dated rates and revaluation, asset register with depreciation, loan schedules. See `ledger-migration.md`.
- **Tax** (built 2026-11-30): VAT, withholding tax, PAYE, company income tax and the development levy, filing pack per month as Excel. Rules are stored as data with dates and sources. **None is verified yet** against the official text.
- **Reports**: profit and loss, balance sheet and cash flow, printable as PDF and exported to Excel.
- **Seeing ahead**: cash-flow forecast, days of cash on hand, what-if changes.
- **Payroll** with payslips, and **invoices** with discounts, VAT and withholding. Trea calculates; it does not pay or collect.
- New **Accountant** role: keeps the books, runs payroll and tax, and can reopen or lock a month.
- Privacy notice and terms of use, with owner details still to fill in.

## Build order

A tax engine on a weak ledger gives confident wrong answers, so the ledger comes first. Items 1 to 4 and the other money calculations are now built (see above). What follows is the standard they were built to.

### 1. Ledger

- Double-entry: every entry moves value from one account to another and always balances.
- Chart of accounts with sensible Nigerian small-business defaults.
- Amounts in integer kobo. Naira as the base currency; other currencies recorded with the dated rate used, plus FX gains and losses.
- Bank statement import (CSV and Excel from Nigerian banks) and matching against entries.
- Keep what exists: month sealing, correction window, audit trail.
- Migration path from today's transaction model.
- **Periods.** The same rule for every source (manual records, imports, connections):
  - Every entry has two dates: the date it happened, which never changes, and the month it counts in.
  - When a month is closed, nothing new goes into it. A late entry counts in the current month and keeps its real date.
  - The owner or an accountant can unlock a closed month, with a reason. The unlock is logged with name and time.
  - Once taxes or reports for a month are filed, the month is locked for good. Later fixes go in the current month.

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

- Webhooks built for 15 providers (Paystack, Flutterwave and Monnify ready; 12 more to check on first payments). Remita, Cowrywise, Kuda and BudPay use statement import. See `adr-webhooks-and-product-hub.md`.
- **Open banking: not buildable yet.** Reading bank accounts directly needs the CBN open banking system to be live and Trea to be registered on it. Until then, bank statement import covers it.
- Read-only API for VenThrive and M8ion, returning calculated figures. Built. Write access from outside is undecided (see `Unfinished Business.md`).

## Open questions

- Who verifies the tax rules: an accountant review before each rule set goes live? Until then every screen says the rates are unverified.
- Statement import reads any layout by guessing columns and letting the person correct them. Saved layouts per bank could come later.
