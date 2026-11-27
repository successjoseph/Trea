# ADR: payment connections and the product hub

Status: proposed. Scope: see `scope-and-roadmap.md`.

## Decision

- Trea connects to the Nigerian tools that hold money and records their payment events as ledger entries. Trea never holds, receives or moves money.
- Stripe is dropped. It has no direct Nigerian merchant accounts; Nigerian businesses reach it through Paystack, its subsidiary.

## Ways in, in order of effort

1. Statement import (CSV, Excel). Works for every bank and app on day one. Phase 1.
2. Direct webhooks, for providers that publish them (table below).
3. Account aggregation (Mono, now owned by Flutterwave). Covers accounts with no merchant API. Waits on CBN open banking, which had not confirmed a go-live as of late 2026.

## Provider findings (checked 2026-11-27 against each provider's docs)

Ready: signature confirmed. Check first: works, but part of the spec (usually the amount unit) is unconfirmed, so entries carry `needsReview` until the owner checks one.

| Provider | Status | Signature | Amounts |
| --- | --- | --- | --- |
| Paystack | Ready | `Paystack-Signature` t/v1, HMAC SHA512 over `t.` + body, 5 min tolerance. Legacy `x-paystack-signature` | kobo |
| Flutterwave | Ready | `verif-hash` equals the owner's secret hash; optional re-verify by API | naira |
| Monnify | Ready | `monnify-signature`, HMAC SHA512 of body with client secret. Live only | naira |
| Squad (GTCO) | Check first | `x-squad-encrypted-body`, HMAC SHA512, uppercase hex | unclear |
| Interswitch | Check first | `X-Interswitch-Signature`, HMAC SHA512 hex | unclear |
| OPay | Check first | Checkout: HMAC SHA3-512 over a fixed string. POS: none, private link only | checkout kobo, POS naira |
| PalmPay | Check first | MD5 of sorted params, then RSA SHA1 with PalmPay's public key | kobo |
| Moniepoint POS | Check first | HMAC SHA256 over `id__timestamp__body`, Base64. Full guide behind login | unclear |
| Kora | Check first | `x-korapay-signature`, HMAC SHA256 of `data` JSON | unclear |
| Fincra | Check first | `signature`, HMAC SHA512 of body | naira |
| Nomba | Check first | `nomba-signature`, HMAC SHA256 over a fixed field list, Base64 | naira |
| Payaza | Check first | `x-payaza-signature`, HMAC SHA512, Base64 | naira |
| SeerBit | Check first | `X-Webhook-Signature: sha256=`, must echo the ack reference | naira |
| Paga | Check first | SHA512 hash field in the body, keyed by the hash key | naira |
| PiggyVest Business | Check first | `x-pvb-signature`, HMAC SHA512. API access needs approval | kobo |
| Remita, Cowrywise, Kuda, BudPay | Statement import | Docs unreachable, unclear or no business webhook | |

Other products (VenThrive first, then M8ion) read calculated figures from Trea, such as sales, payments and repeat customers, instead of asking the owner to type them.

## How it is built

provider -> `/api/hooks/{link}` -> verify -> dedupe -> normalise -> ledger entry in the right org -> read API for products

- Vercel functions using firebase-admin: `api/hooks/[id].js` receives, `api/connections.js` lets an owner create a link, save keys and remove it.
- Each connection gets a 32-character random link. Keys are sealed with AES-256-GCM (bound to the link) in `connection_secrets`, which no client can read.
- Each movement writes an event marker and its ledger entry in one transaction, so retries record nothing twice. Fees, refunds and withholding tax become their own entries.
- An event from an already sealed month is booked to today, with the real date in the note.
- Provider details live in `shared/providers.js` (setup steps) and `api/_lib/adapters.js` (checks). Tests: `tests/adapters.test.mjs`.

Needed before it works live: Vercel env vars `FIREBASE_SERVICE_ACCOUNT` and `TREA_SECRETS_KEY` (optional `TREA_PUBLIC_URL`), and the rules deploy.

## Open questions

1. Signature checks
   - Per provider, see the table. The raw body must stay unparsed.
   - Where do per-org provider secrets live, and how are they rotated?
   - For providers with weak or unclear signatures, always confirm by calling the provider's status API.
2. Idempotency
   - Providers retry, duplicate and reorder events. Key each event by provider plus event id, store it before acting, and make ledger writes safe to repeat.
   - How refunds, chargebacks and partial payments are recorded without editing sealed months.
3. How products connect
   - Read-only API with per-product keys, scoped per org, hashed at rest, revocable, with usage logs.
   - Pull (products query) or push (Trea notifies)?
4. Multi-tenant separation
   - Mapping an event to one org: per-org webhook URL with a secret path, or the provider account id.
   - A product only reads orgs that granted it access. A per-org consent record for each connected product.
   - Align with the uid-keyed roles in `firestore.rules.v3`.
5. NDPA 2023 and GAID 2025
   - Payment events carry customer personal data. Store the minimum: amounts, dates, hashed customer refs.
   - Who is controller and who is processor between the business, Trea and VenThrive.
   - Hosting region and cross-border transfer, retention, breach notification, data subject requests, whether a DPIA is needed.
6. Amounts
   - Integer kobo with currency. Non-naira events record the rate used.
7. Failures
   - Dead-letter store for events that fail verification or mapping, and an alert to the owner.
8. Testing
   - Provider sandboxes and recorded fixtures for each signature scheme, plus replay tests for duplicates.
