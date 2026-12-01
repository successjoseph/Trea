# Unfinished Business

Open items, last updated 2026-12-01.

## Before real use

- **Privacy notice and terms.** Drafted in `public/privacy.html` and `public/terms.html`. The owner's legal name, address, contact email and the data protection contact are placeholders marked `[[FILL: ...]]`. The terms also need the fees, the liability cap and the court. The owner is taking both to a lawyer.
- **Connected apps: owner's first approval.** Checked live on 2026-12-01: the discovery documents, app registration and the sign-in challenge on `/api/mcp` all work (the discovery documents were broken and are fixed). Left for the owner, because it needs their sign-in and passkey: add a passkey, add Trea (`https://trea-ten.vercel.app/api/mcp`) as a connector in Claude and in ChatGPT, approve each, then check that a sensitive step waits for the passkey and that Disconnect stops the app at once.

## Known gaps

- **Old v1 records.** The app no longer writes the v1 fields (`amount`, `total_balance`, `admin_email`), but still reads them, because records from before September 2026 may lack the new fields. The one-off scripts were removed on 2026-12-01. To check, bring back the backfill script with `git checkout d0da098 -- migrations` and run `node migrations/backfill-legacy-fields.mjs` (a dry run, no writes). If it finds nothing to add, the read fallbacks can be removed too.
- **Beta providers.** Marked "Beta" in the app. 12 of the 15 connections need a real first payment to confirm their signing and amount units.
- **Payments are not matched to members.** Connection payments are recorded to the organisation. Decision so far: do not build automatic matching.
- **Open banking.** Waits on CBN open banking going live.
