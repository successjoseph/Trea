/**
 * Payment connections: one entry per provider.
 *
 * Shared by the browser (the Connections view and its attach guides) and the
 * server (api/_lib/adapters.js). Nothing here is secret.
 *
 * status:
 *   live    signature checked against the provider's published docs
 *   beta    works, but part of the provider's spec is unconfirmed; the first
 *           events are flagged for the owner to check against the provider
 *   import  no usable webhook; use statement import (Excel or CSV)
 *
 * Facts checked against each provider's docs on 2026-11-27.
 */

export const PROVIDERS = [
    {
        id: 'paystack',
        name: 'Paystack',
        kind: 'Payment gateway',
        status: 'live',
        records: 'Successful payments, Paystack fees, refunds and transfers.',
        fields: [
            {
                key: 'webhookSecret', label: 'Webhook signing secret', placeholder: 'whsec_...',
                where: 'Paystack dashboard > Developers > API configuration. Generate one if none is shown.'
            },
            {
                key: 'secretKey', label: 'Secret key (older accounts)', placeholder: 'sk_live_...', optional: true,
                where: 'Only if your events do not carry a signing secret yet. Settings > API Keys & Webhooks.'
            }
        ],
        steps: [
            'Open your Paystack dashboard and switch to Live mode.',
            'Go to Developers > API configuration (older dashboards: Settings > API Keys & Webhooks).',
            'Paste {link} into Live Webhook URL and save.',
            'Copy the webhook signing secret (starts with whsec_) and paste it into Trea with Add keys.'
        ],
        docs: 'https://paystack.com/docs/payments/webhooks/'
    },
    {
        id: 'flutterwave',
        name: 'Flutterwave',
        kind: 'Payment gateway',
        status: 'live',
        records: 'Successful payments and Flutterwave fees. Each payment is re-checked with Flutterwave when you add your secret key.',
        fields: [
            {
                key: 'secretHash', label: 'Secret hash', placeholder: 'Any long random phrase',
                where: 'You choose this. Type the same value in Flutterwave and here.', generate: true
            },
            {
                key: 'secretKey', label: 'Secret key', placeholder: 'FLWSECK-...', optional: true,
                where: 'Settings > API Keys. Lets Trea confirm each payment with Flutterwave before recording it.'
            }
        ],
        steps: [
            'Open your Flutterwave dashboard and go to Settings > Webhooks.',
            'Paste {link} into the URL field.',
            'Use the secret hash Trea shows under Add keys (or your own) in the Secret hash field.',
            'Tick every event box, turn on webhook retries and save.'
        ],
        docs: 'https://developer.flutterwave.com/docs/webhooks'
    },
    {
        id: 'monnify',
        name: 'Monnify (Moniepoint)',
        kind: 'Payment gateway',
        status: 'live',
        records: 'Successful collections, fees, refunds and disbursements.',
        fields: [
            {
                key: 'clientSecret', label: 'Client secret key', placeholder: 'Your Monnify secret key',
                where: 'Monnify dashboard > Developer > API Keys.'
            }
        ],
        steps: [
            'Open your Monnify dashboard and choose Developer in the left menu.',
            'In Webhook URLs, paste {link} into Transaction Completion, Refund Completion and Disbursement.',
            'Save.',
            'Copy your client secret key from API Keys and paste it into Trea with Add keys.'
        ],
        notes: 'Monnify signs live events only. Sandbox events are rejected.',
        docs: 'https://developers.monnify.com/docs/webhooks'
    },
    {
        id: 'squad',
        name: 'Squad (GTCO)',
        kind: 'Payment gateway',
        status: 'beta',
        records: 'Successful charges.',
        fields: [
            {
                key: 'secretKey', label: 'Secret key', placeholder: 'Your Squad secret key',
                where: 'Squad dashboard > Profile > API & Webhook.'
            }
        ],
        steps: [
            'Open your Squad dashboard and go to Profile > API & Webhook.',
            'Paste {link} into Webhook URL and save.',
            'Copy your secret key and paste it into Trea with Add keys.'
        ],
        notes: 'Squad does not state whether amounts are in naira or kobo. Trea flags your first payments so you can check one against your Squad dashboard.',
        docs: 'https://docs.squadco.com/webhook-direct-url/webhook-and-direct-url'
    },
    {
        id: 'interswitch',
        name: 'Interswitch (Quickteller Business)',
        kind: 'Payment gateway',
        status: 'beta',
        records: 'Completed transactions, payment links, invoices and subscriptions.',
        fields: [
            {
                key: 'webhookSecret', label: 'Webhook secret', placeholder: 'Secret from Developer Tools',
                where: 'Quickteller Business > Developer Tools > Webhooks.'
            }
        ],
        steps: [
            'Open Quickteller Business and go to Developer Tools.',
            'Under Webhooks, paste {link} and select Transaction, Link, Invoice and Subscription events.',
            'Click Save changes, then Create.',
            'Copy the webhook secret and paste it into Trea with Add keys.'
        ],
        notes: 'Interswitch does not state the amount unit. Trea flags your first payments for you to check.',
        docs: 'https://docs.interswitchgroup.com/docs/webhooks'
    },
    {
        id: 'opay',
        name: 'OPay Business',
        kind: 'Wallet and POS',
        status: 'beta',
        records: 'Successful checkout payments, POS payments and refunds.',
        fields: [
            {
                key: 'secretKey', label: 'Secret key', placeholder: 'OPAYPRV...', optional: true,
                where: 'OPay Business dashboard > Developer Tools. Needed for checkout payments.'
            }
        ],
        steps: [
            'Sign in to your OPay Business dashboard as Super Admin.',
            'Go to Developer Tool. For POS, open the POS & Others section. For online checkout, open the webhook URL setting.',
            'Paste {link} and save.',
            'For online checkout, copy your secret key and paste it into Trea with Add keys.'
        ],
        notes: 'OPay POS notifications carry no signature, so Trea trusts only your private link for them. Keep the link private.',
        docs: 'https://documentation.opayweb.com/doc/offline/pos-api.html'
    },
    {
        id: 'palmpay',
        name: 'PalmPay Business',
        kind: 'Wallet',
        status: 'beta',
        records: 'Successful pay-in orders.',
        fields: [
            {
                key: 'palmpayPublicKey', label: 'PalmPay platform public key', placeholder: 'MIIBIjANBg...',
                where: 'Provided by PalmPay when your merchant account is set up.', multiline: true
            }
        ],
        steps: [
            'PalmPay sends results to the notifyUrl given with each order.',
            'Ask whoever set up your PalmPay checkout to use {link} as notifyUrl.',
            'Paste the PalmPay platform public key into Trea with Add keys.'
        ],
        notes: 'PalmPay has no dashboard setting for this link. It is set by your developer when orders are created.',
        docs: 'https://docs.palmpay.com/en/pay-ins-common-apis-payment-result-notify'
    },
    {
        id: 'moniepoint',
        name: 'Moniepoint POS',
        kind: 'POS',
        status: 'beta',
        records: 'POS purchases, transfers and collections.',
        fields: [
            {
                key: 'webhookSecret', label: 'Webhook secret', placeholder: 'Secret for your subscription',
                where: 'Returned when the webhook subscription is created in the Moniepoint business console.'
            }
        ],
        steps: [
            'In the Moniepoint business console, open Settings > POS App Developers > Webhooks.',
            'Create a subscription with {link} and choose the POS transaction events.',
            'Copy the subscription secret and paste it into Trea with Add keys.'
        ],
        notes: 'Moniepoint\'s full signing guide is not public. Trea flags early events for you to check.',
        docs: 'https://teamapt.atlassian.net/wiki/spaces/EI/pages/1892974728/POS+as+a+Platform+Documentation'
    },
    {
        id: 'kora',
        name: 'Kora',
        kind: 'Payment gateway',
        status: 'beta',
        records: 'Successful charges, transfers and refunds.',
        fields: [
            {
                key: 'secretKey', label: 'Secret key', placeholder: 'sk_live_...',
                where: 'Kora dashboard > Settings > API Configuration.'
            }
        ],
        steps: [
            'Open your Kora dashboard and go to Settings > API Configuration.',
            'Paste {link} into Webhook URL and save.',
            'Copy your live secret key and paste it into Trea with Add keys.'
        ],
        notes: 'Kora does not state the amount unit. Trea flags your first payments for you to check.',
        docs: 'https://developers.korapay.com/docs/webhooks'
    },
    {
        id: 'fincra',
        name: 'Fincra',
        kind: 'Payment gateway',
        status: 'beta',
        records: 'Successful collections and payouts.',
        fields: [
            {
                key: 'webhookKey', label: 'Webhook encryption key', placeholder: 'Webhook key',
                where: 'Fincra > Account Settings > API keys and Webhook.'
            }
        ],
        steps: [
            'Open app.fincra.com and go to Account Settings > API keys and Webhook.',
            'Paste {link} into the webhook field and save.',
            'Generate or copy the webhook key and paste it into Trea with Add keys.'
        ],
        docs: 'https://docs.fincra.com/docs/webhooks'
    },
    {
        id: 'nomba',
        name: 'Nomba',
        kind: 'POS and payments',
        status: 'beta',
        records: 'Payments (card, transfer, POS), payouts, reversals and refunds.',
        fields: [
            {
                key: 'signatureKey', label: 'Signature key', placeholder: 'Key you set in Nomba',
                where: 'You choose this in Nomba > Developer > Webhook Setup.', generate: true
            }
        ],
        steps: [
            'Open your Nomba dashboard and go to Developer > Webhook Setup.',
            'Paste {link} as the live webhook URL.',
            'Use the signature key Trea shows under Add keys (or your own) as the signature key.',
            'Subscribe to payment and payout events and save.'
        ],
        docs: 'https://developer.nomba.com/docs/api-basics/webhook'
    },
    {
        id: 'payaza',
        name: 'Payaza',
        kind: 'Payment gateway',
        status: 'beta',
        records: 'Received collections and successful payouts.',
        fields: [
            {
                key: 'secretKey', label: 'Secret key', placeholder: 'Your Payaza secret key',
                where: 'Payaza dashboard > Settings > Developers.'
            }
        ],
        steps: [
            'Open your Payaza dashboard and go to Settings > Developers.',
            'Click Update Webhooks and paste {link} for collections and payouts in Live mode.',
            'Copy your secret key and paste it into Trea with Add keys.'
        ],
        docs: 'https://docs.payaza.africa/guides/webhooks'
    },
    {
        id: 'seerbit',
        name: 'SeerBit',
        kind: 'Payment gateway',
        status: 'beta',
        records: 'Successful payments and refunds.',
        fields: [
            {
                key: 'signingSecret', label: 'Webhook signing secret', placeholder: 'Signing secret',
                where: 'SeerBit dashboard > Account Settings > Webhook.'
            }
        ],
        steps: [
            'Open your SeerBit dashboard in Live mode and go to Account Settings > Webhook.',
            'Paste {link} and click Subscribe.',
            'Copy the webhook signing secret and paste it into Trea with Add keys.',
            'Keep webhook payload encryption off.'
        ],
        docs: 'https://doc.seerbit.com/online-payments/after-payments/webhook-events'
    },
    {
        id: 'paga',
        name: 'Paga',
        kind: 'Payments and wallet',
        status: 'beta',
        records: 'Paid virtual account requests and checkout payments.',
        fields: [
            {
                key: 'hashKey', label: 'Hash key', placeholder: 'Your Paga hash key',
                where: 'Paga business portal > API keys.'
            }
        ],
        steps: [
            'Paga sends results to the callBackUrl given with each payment request.',
            'Ask whoever set up Paga Collect or Checkout to use {link} as the callback URL.',
            'Copy your live hash key from the Paga business portal and paste it into Trea with Add keys.'
        ],
        docs: 'https://developer-docs.paga.com/'
    },
    {
        id: 'piggyvest',
        name: 'PiggyVest Business',
        kind: 'Savings and wallet',
        status: 'beta',
        records: 'Inflows, outflows, transfer fees and interest payouts (with withholding tax).',
        fields: [
            {
                key: 'secretKey', label: 'Secret key', placeholder: 'Your PiggyVest Business secret key',
                where: 'PiggyVest Business dashboard, once API access is approved.'
            }
        ],
        steps: [
            'API access to PiggyVest Business needs their approval first.',
            'Once approved, set your webhook URL in the dashboard to {link}.',
            'Copy your secret key and paste it into Trea with Add keys.'
        ],
        docs: 'https://www.piggyvest.business/docs/webhooks/payload'
    },
    {
        id: 'remita',
        name: 'Remita',
        kind: 'Payments',
        status: 'import',
        records: 'Use statement import for now.',
        notes: 'Remita\'s developer docs could not be reached to confirm how notifications are signed.',
        docs: 'https://www.remita.net/'
    },
    {
        id: 'cowrywise',
        name: 'Cowrywise',
        kind: 'Savings and investments',
        status: 'import',
        records: 'Use statement import for now.',
        notes: 'Cowrywise\'s webhook signature is not clearly documented, and there are no sample payloads.',
        docs: 'https://developers.cowrywise.com/guides/webhooks'
    },
    {
        id: 'kuda',
        name: 'Kuda Business',
        kind: 'Bank',
        status: 'import',
        records: 'Use statement import for now.',
        notes: 'No public webhook for business transaction alerts was found.',
        docs: 'https://kuda.com/business/'
    },
    {
        id: 'budpay',
        name: 'BudPay',
        kind: 'Payment gateway',
        status: 'import',
        records: 'Use statement import for now.',
        notes: 'BudPay\'s developer docs could not be read to confirm their webhook signature.',
        docs: 'https://devs.budpay.com/'
    }
];

export const STATUS_LABEL = {
    live: 'Ready',
    beta: 'Ready, check first payments',
    import: 'Statement import'
};

export function providerById(id) {
    return PROVIDERS.find((p) => p.id === id) ?? null;
}

/** Fields the browser may send for a provider, so the server can drop anything else. */
export function allowedFieldKeys(id) {
    return (providerById(id)?.fields ?? []).map((f) => f.key);
}
