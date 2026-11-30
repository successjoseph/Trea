# Unfinished Business

Open items from the working session on 2026-11-30. Nothing here is built yet.

## Waiting on a decision

- **Write access for API keys.** Needs its own permission, separate from the three read permissions, so no existing read key gains write access. Every write is logged with the key's name and the person who created the key. Still to decide: which fields a key may write (entries, members, budgets and goals). Entries would still go through the correction window and the approval threshold.
- **Shared accounts with other projects.** Possible in two ways: one shared Firebase project (simplest, one login works everywhere) or linking separate projects server-side. Still to decide: whether the other projects are yours and already use Firebase. A new account would arrive with no organisation and no role, and roles must never come from another project.

## Known gaps

- **Approval wording.** The app says "Approve this spend" and "releases it into the balance", which suggests money moves. Decision so far: leave it as it is.
- **Apple sign-in.** Wired in the code, but it only works once Apple is enabled as a provider in the Firebase console (Services ID, team ID and key) and the domain is authorised.
- **Beta providers.** 12 of the 15 connections need a real first payment to confirm their signing and amount units.
- **Payments are not matched to members.** Connection payments are recorded to the organisation. Decision so far: do not build automatic matching.
- **Privacy notice and terms of use.** The roadmap calls them the unavoidable minimum. None was found in the app.
