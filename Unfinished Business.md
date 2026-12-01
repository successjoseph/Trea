# Unfinished Business

Open items, last updated 2026-12-01.

## Before real use

- **Privacy notice and terms.** Drafted in `public/privacy.html` and `public/terms.html`. The owner's legal name, address, contact email and the data protection contact are placeholders marked `[[FILL: ...]]`. The terms also need the fees, the liability cap and the court. The owner is taking both to a lawyer.
- **Connected apps: first live test.** Set `TREA_PUBLIC_ORIGIN` on Vercel, add a passkey, then add Trea as a connector in Claude and in ChatGPT and approve each. Check that a sensitive step waits for the passkey and that Disconnect stops the app at once.

## Known gaps

- **Approval wording.** The app says "Approve this spend" and "releases it into the balance", which suggests money moves. Decided: change it to "Approve record", after the obsolete-features clean-up.
- **Beta providers.** Marked "Beta" in the app. 12 of the 15 connections need a real first payment to confirm their signing and amount units.
- **Payments are not matched to members.** Connection payments are recorded to the organisation. Decision so far: do not build automatic matching.
- **Open banking.** Waits on CBN open banking going live.
