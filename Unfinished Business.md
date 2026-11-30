# Unfinished Business

Open items, last updated 2026-11-30.

## Waiting on a decision

- **Write access for API keys.** Needs its own permission, separate from the three read permissions, so no existing read key gains write access. Every write is logged with the key's name and the person who created the key. Still to decide: which fields a key may write (entries, members, budgets and goals). Entries would still go through the correction window and the approval threshold.
- **Shared accounts with other projects.** Possible in two ways: one shared Firebase project (simplest, one login works everywhere) or linking separate projects server-side. Still to decide: whether the other projects are yours and already use Firebase. A new account would arrive with no organisation and no role, and roles must never come from another project.

## Before real use

- **Tax rules are unverified.** VAT, withholding, PAYE, company tax and the development levy use rates from published summaries. The official texts could not be read during the build. Each rule set in `src/calc/tax/rules.js` has `verified: false` until an accountant checks it against the Act.
- **Privacy notice and terms.** Drafted in `public/privacy.html` and `public/terms.html`. The owner's legal name, address, contact email and the data protection contact are placeholders marked `[[FILL: ...]]`. The terms also need the fees, the liability cap and the court. A lawyer should read both before launch.
- **Deploy the new Firestore rules.** `firestore.rules.v3` now covers the books, the accountant role and closed months. Deploy with `firebase deploy --only firestore:rules`.

## Known gaps

- **Approval wording.** The app says "Approve this spend" and "releases it into the balance", which suggests money moves. Decision so far: leave it as it is.
- **Apple sign-in.** Wired in the code, but it only works once Apple is enabled as a provider in the Firebase console (Services ID, team ID and key) and the domain is authorised.
- **Beta providers.** 12 of the 15 connections need a real first payment to confirm their signing and amount units.
- **Payments are not matched to members.** Connection payments are recorded to the organisation. Decision so far: do not build automatic matching.
- **Open banking.** Waits on CBN open banking going live.
- **Old rules file.** `firestore.rules` (v2) is not deployed and was not updated.
