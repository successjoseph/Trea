/**
 * Provider adapters: check a webhook really came from the provider, then turn
 * its payload into plain money movements.
 *
 * Each adapter has:
 *   verify(ctx)  -> { ok: true } or { ok: false, reason }
 *   events(ctx)  -> Movement[]  (empty when the event is not a money movement)
 *   ack(ctx)     -> optional { status, body, type } when the provider needs a
 *                   specific reply; otherwise a bare 200 is sent
 *
 * ctx = { raw: Buffer, text: string, json: object|null, headers: {lowercase},
 *         secrets: {fieldKey: value}, nowMs: number }
 *
 * Movement = {
 *   key            unique per provider event, used for idempotency
 *   direction      'in' | 'out'
 *   amountMinor    positive integer, kobo
 *   currency       ISO code, e.g. 'NGN'
 *   occurredAtMs   when the provider says it happened
 *   reference      provider reference shown to the user
 *   description    short label
 *   category       Trea category
 *   needsReview    true when the provider's amount unit is unconfirmed
 * }
 *
 * Every adapter fails closed: a missing secret or header is a rejection.
 */
import crypto from 'node:crypto';

/* ------------------------------------------------------------- helpers */

export function hmac(alg, key, data, encoding = 'hex') {
    return crypto.createHmac(alg, key).update(data).digest(encoding);
}

/** Constant-time string compare. Unequal lengths are simply unequal. */
export function safeEqual(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && crypto.timingSafeEqual(left, right);
}

const lower = (s) => (typeof s === 'string' ? s.toLowerCase() : s);

/** Naira (major units, number or "1,234.50") to kobo. */
export function majorToMinor(value) {
    const n = Number(String(value ?? '').replace(/,/g, ''));
    if (!Number.isFinite(n)) return NaN;
    return Math.round(n * 100);
}

/** Already in minor units; must be a whole number. */
export function minorInt(value) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.round(n) : NaN;
}

/** Nigeria is UTC+1 all year. Times sent with no zone are read as Lagos time. */
export function parseTime(value, fallbackMs) {
    if (value === null || value === undefined || value === '') return fallbackMs;
    if (typeof value === 'number' || /^\d{10,13}$/.test(String(value))) {
        const n = Number(value);
        return n < 1e12 ? n * 1000 : n;
    }
    const text = String(value).trim();
    // dd/MM/yyyy h:mm:ss AM (Monnify)
    const dmy = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?$/i);
    if (dmy) {
        let hour = Number(dmy[4]);
        if (dmy[7]) hour = (hour % 12) + (dmy[7].toUpperCase() === 'PM' ? 12 : 0);
        return Date.UTC(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]), hour - 1, Number(dmy[5]), Number(dmy[6] ?? 0));
    }
    const hasZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(text);
    const iso = text.replace(' ', 'T');
    const ms = Date.parse(hasZone ? iso : iso + '+01:00');
    return Number.isFinite(ms) ? ms : fallbackMs;
}

const reject = (reason) => ({ ok: false, reason });
const ACCEPT = { ok: true };

function requireSecret(ctx, key) {
    const value = ctx.secrets?.[key];
    return typeof value === 'string' && value.length > 0 ? value : null;
}

/** Hash candidates for providers whose samples hash re-serialised JSON. */
function bodyCandidates(ctx, pick = (j) => j) {
    const out = [];
    if (pick === undefined || pick === null) return out;
    try {
        const picked = pick(JSON.parse(ctx.text));
        if (picked !== undefined) out.push(JSON.stringify(picked));
    } catch { /* not JSON */ }
    return out;
}

function movement(fields) {
    return {
        currency: 'NGN',
        description: '',
        category: 'Sales',
        needsReview: false,
        ...fields,
        currency: String(fields.currency || 'NGN').toUpperCase()
    };
}

/** A gateway fee charged on a payment, recorded as its own outgoing entry. */
function feeFor(base, feeMinor, providerName) {
    if (!Number.isFinite(feeMinor) || feeMinor <= 0) return [];
    return [movement({
        ...base,
        key: base.key + ':fee',
        direction: 'out',
        amountMinor: feeMinor,
        description: providerName + ' fee',
        category: 'Fees'
    })];
}

/* ------------------------------------------------------------- Paystack */

function paystackVerify(ctx) {
    const header = ctx.headers['paystack-signature'];
    const whsec = requireSecret(ctx, 'webhookSecret');
    if (header && whsec) {
        let t = null;
        const sigs = [];
        for (const part of header.split(',')) {
            const i = part.indexOf('=');
            if (i < 0) continue;
            const k = part.slice(0, i).trim();
            const v = part.slice(i + 1).trim();
            if (k === 't' && /^\d+$/.test(v)) t = Number(v);
            if (k === 'v1') {
                const j = v.indexOf(':');
                if (j > 0) sigs.push(v.slice(j + 1));
            }
        }
        if (t === null || sigs.length === 0) return reject('malformed Paystack-Signature');
        if (Math.abs(Math.floor(ctx.nowMs / 1000) - t) > 300) return reject('stale signature');
        const expected = crypto.createHmac('sha512', whsec).update(t + '.').update(ctx.raw).digest('hex');
        return sigs.some((s) => safeEqual(lower(s), expected)) ? ACCEPT : reject('bad signature');
    }
    const legacy = ctx.headers['x-paystack-signature'];
    const secretKey = requireSecret(ctx, 'secretKey');
    if (legacy && secretKey) {
        return safeEqual(lower(legacy), hmac('sha512', secretKey, ctx.raw)) ? ACCEPT : reject('bad signature');
    }
    return reject('no usable Paystack signature');
}

function paystackEvents(ctx) {
    const { event, data } = ctx.json ?? {};
    if (!data) return [];
    const occurredAtMs = parseTime(data.paid_at ?? data.paidAt ?? data.updated_at ?? data.createdAt, ctx.nowMs);
    if (event === 'charge.success') {
        const base = {
            key: 'charge:' + (data.id ?? data.reference),
            occurredAtMs,
            reference: data.reference ?? '',
            currency: data.currency
        };
        return [
            movement({
                ...base, direction: 'in', amountMinor: minorInt(data.amount),
                description: 'Paystack payment' + (data.channel ? ' (' + String(data.channel).replace(/_/g, ' ') + ')' : '')
            }),
            ...feeFor(base, minorInt(data.fees), 'Paystack')
        ];
    }
    if (event === 'refund.processed') {
        return [movement({
            key: 'refund:' + (data.id ?? data.refund_reference ?? data.transaction_reference),
            direction: 'out', amountMinor: minorInt(data.amount), currency: data.currency,
            occurredAtMs, reference: data.transaction_reference ?? data.refund_reference ?? '',
            description: 'Paystack refund', category: 'Refunds'
        })];
    }
    if (event === 'transfer.success') {
        return [movement({
            key: 'transfer:' + (data.id ?? data.reference),
            direction: 'out', amountMinor: minorInt(data.amount), currency: data.currency,
            occurredAtMs, reference: data.reference ?? '',
            description: 'Paystack transfer' + (data.recipient?.name ? ' to ' + data.recipient.name : ''),
            category: 'Transfers'
        })];
    }
    if (event === 'transfer.reversed') {
        return [movement({
            key: 'transfer-reversed:' + (data.id ?? data.reference),
            direction: 'in', amountMinor: minorInt(data.amount), currency: data.currency,
            occurredAtMs, reference: data.reference ?? '',
            description: 'Paystack transfer reversed', category: 'Transfers'
        })];
    }
    return [];
}

/* ---------------------------------------------------------- Flutterwave */

function flutterwaveVerify(ctx) {
    const hash = requireSecret(ctx, 'secretHash');
    if (!hash) return reject('no secret hash saved');
    return safeEqual(ctx.headers['verif-hash'], hash) ? ACCEPT : reject('bad verif-hash');
}

function flutterwaveEvents(ctx) {
    const { event, data } = ctx.json ?? {};
    if (!data) return [];
    if (event === 'charge.completed' && lower(data.status) === 'successful') {
        const base = {
            key: 'charge:' + data.id,
            occurredAtMs: parseTime(data.created_at, ctx.nowMs),
            reference: data.tx_ref ?? data.flw_ref ?? '',
            currency: data.currency
        };
        return [
            movement({
                ...base, direction: 'in', amountMinor: majorToMinor(data.amount),
                description: 'Flutterwave payment' + (data.payment_type ? ' (' + data.payment_type + ')' : '')
            }),
            ...feeFor(base, majorToMinor(data.app_fee), 'Flutterwave')
        ];
    }
    if (event === 'transfer.completed' && String(data.status).toUpperCase() === 'SUCCESSFUL') {
        const base = {
            key: 'transfer:' + data.id,
            occurredAtMs: parseTime(data.created_at, ctx.nowMs),
            reference: data.reference ?? '',
            currency: data.currency
        };
        return [
            movement({
                ...base, direction: 'out', amountMinor: majorToMinor(data.amount),
                description: 'Flutterwave transfer' + (data.full_name ? ' to ' + data.full_name : ''),
                category: 'Transfers', needsReview: true
            }),
            ...feeFor(base, majorToMinor(data.fee), 'Flutterwave')
        ];
    }
    return [];
}

/**
 * Flutterwave asks receivers to re-query the transaction before trusting it.
 * Runs only when the owner saved a secret key.
 */
export async function flutterwaveConfirm(ctx, moves, fetchImpl = fetch) {
    const secretKey = requireSecret(ctx, 'secretKey');
    const { event, data } = ctx.json ?? {};
    if (!secretKey || event !== 'charge.completed' || !data?.id) return { ok: true, checked: false };
    const res = await fetchImpl(`https://api.flutterwave.com/v3/transactions/${encodeURIComponent(data.id)}/verify`, {
        headers: { Authorization: 'Bearer ' + secretKey }
    });
    if (!res.ok) return { ok: false, reason: 'Flutterwave verify returned ' + res.status };
    const body = await res.json();
    const tx = body?.data;
    const payment = moves.find((m) => m.direction === 'in');
    const same = tx && lower(tx.status) === 'successful'
        && String(tx.currency).toUpperCase() === payment?.currency
        && majorToMinor(tx.amount) === payment?.amountMinor;
    return same ? { ok: true, checked: true } : { ok: false, reason: 'Flutterwave verify did not match the webhook' };
}

/* -------------------------------------------------------------- Monnify */

function monnifyVerify(ctx) {
    const secret = requireSecret(ctx, 'clientSecret');
    if (!secret) return reject('no client secret saved');
    const sig = ctx.headers['monnify-signature'];
    if (!sig) return reject('no monnify-signature (sandbox events are not signed)');
    const expected = hmac('sha512', secret, ctx.raw);
    if (safeEqual(lower(sig), expected)) return ACCEPT;
    // Monnify's own sample hashes the re-serialised body.
    return bodyCandidates(ctx).some((s) => safeEqual(lower(sig), hmac('sha512', secret, s)))
        ? ACCEPT : reject('bad signature');
}

function monnifyEvents(ctx) {
    const { eventType, eventData: d } = ctx.json ?? {};
    if (!d) return [];
    const occurredAtMs = parseTime(d.paidOn ?? d.completedOn ?? d.createdOn, ctx.nowMs);
    if (eventType === 'SUCCESSFUL_TRANSACTION' && (d.paymentStatus ?? 'PAID') === 'PAID') {
        const gross = majorToMinor(d.amountPaid);
        const settled = majorToMinor(d.settlementAmount);
        const base = {
            key: 'txn:' + d.transactionReference,
            occurredAtMs, reference: d.paymentReference ?? d.transactionReference, currency: d.currency
        };
        return [
            movement({
                ...base, direction: 'in', amountMinor: gross,
                description: 'Monnify payment' + (d.paymentMethod ? ' (' + String(d.paymentMethod).toLowerCase() + ')' : '')
            }),
            ...(Number.isFinite(settled) && settled < gross ? feeFor(base, gross - settled, 'Monnify') : [])
        ];
    }
    if (eventType === 'SUCCESSFUL_REFUND') {
        return [movement({
            key: 'refund:' + (d.refundReference ?? d.transactionReference),
            direction: 'out', amountMinor: majorToMinor(d.refundAmount ?? d.amount), currency: d.currency,
            occurredAtMs, reference: d.transactionReference ?? '', description: 'Monnify refund',
            category: 'Refunds', needsReview: true
        })];
    }
    if (eventType === 'SUCCESSFUL_DISBURSEMENT') {
        const base = {
            key: 'disburse:' + (d.transactionReference ?? d.reference),
            occurredAtMs, reference: d.reference ?? d.transactionReference ?? '', currency: d.currency
        };
        return [
            movement({
                ...base, direction: 'out', amountMinor: majorToMinor(d.amount),
                description: 'Monnify disbursement' + (d.destinationAccountName ? ' to ' + d.destinationAccountName : ''),
                category: 'Transfers', needsReview: true
            }),
            ...feeFor(base, majorToMinor(d.fee), 'Monnify')
        ];
    }
    return [];
}

/* ---------------------------------------------------------------- Squad */

function squadVerify(ctx) {
    const secret = requireSecret(ctx, 'secretKey');
    if (!secret) return reject('no secret key saved');
    const sig = ctx.headers['x-squad-encrypted-body'] ?? ctx.headers['x-squad-signature'];
    if (!sig) return reject('no Squad signature');
    const candidates = [ctx.raw, ...bodyCandidates(ctx)];
    return candidates.some((c) => safeEqual(lower(sig), hmac('sha512', secret, c)))
        ? ACCEPT : reject('bad signature');
}

function squadEvents(ctx) {
    const j = ctx.json ?? {};
    const b = j.Body ?? j.body;
    if (!b || (j.Event ?? j.event) !== 'charge_successful') return [];
    if (b.transaction_status && lower(b.transaction_status) !== 'success') return [];
    return [movement({
        key: 'charge:' + (b.transaction_ref ?? j.TransactionRef),
        direction: 'in', amountMinor: minorInt(b.amount), currency: b.currency,
        occurredAtMs: parseTime(b.created_at, ctx.nowMs),
        reference: b.transaction_ref ?? j.TransactionRef ?? '',
        description: 'Squad payment' + (b.transaction_type ? ' (' + String(b.transaction_type).toLowerCase() + ')' : ''),
        needsReview: true
    })];
}

/* ---------------------------------------------------------- Interswitch */

function interswitchVerify(ctx) {
    const secret = requireSecret(ctx, 'webhookSecret');
    if (!secret) return reject('no webhook secret saved');
    const sig = ctx.headers['x-interswitch-signature'];
    if (!sig) return reject('no X-Interswitch-Signature');
    return safeEqual(lower(sig), hmac('sha512', secret, ctx.raw)) ? ACCEPT : reject('bad signature');
}

const INTERSWITCH_PAID = new Set([
    'TRANSACTION.COMPLETED', 'LINK.TRANSACTION_SUCCESSFUL',
    'INVOICE.TRANSACTION_SUCCESSFUL', 'SUBSCRIPTION.TRANSACTION_SUCCESSFUL'
]);

function interswitchEvents(ctx) {
    const { event, uuid, data } = ctx.json ?? {};
    if (!data || !INTERSWITCH_PAID.has(event)) return [];
    if (data.responseCode && data.responseCode !== '00') return [];
    // One payment can arrive as both TRANSACTION.COMPLETED and LINK.*, so the
    // key is the payment, not the event.
    const ref = data.paymentReference ?? data.merchantReference ?? uuid;
    return [movement({
        key: 'payment:' + ref,
        direction: 'in', amountMinor: minorInt(data.amount),
        currency: data.currencyCode === '566' ? 'NGN' : (data.currency ?? 'NGN'),
        occurredAtMs: parseTime(data.transactionDate ?? ctx.json.timestamp, ctx.nowMs),
        reference: data.merchantReference ?? ref,
        description: 'Interswitch payment' + (data.channel ? ' (' + String(data.channel).toLowerCase() + ')' : ''),
        needsReview: true
    })];
}

/* ----------------------------------------------------------------- OPay */

function opayCashierString(p) {
    const refunded = p.refunded === true || p.refunded === 'true' || p.refunded === 't' ? 't' : 'f';
    return `{Amount:"${p.amount}",Currency:"${p.currency}",Reference:"${p.reference}",Refunded:${refunded},`
        + `Status:"${p.status}",Timestamp:"${p.timestamp}",Token:"${p.token ?? ''}",TransactionID:"${p.transactionId}"}`;
}

function opayVerify(ctx) {
    const j = ctx.json ?? {};
    if (j.payload && j.sha512) {
        const secret = requireSecret(ctx, 'secretKey');
        if (!secret) return reject('checkout callback needs the secret key');
        const text = opayCashierString(j.payload);
        const sig = lower(String(j.sha512));
        // OPay's page says SHA3-512 in one place and SHA-512 in another.
        return ['sha3-512', 'sha512'].some((alg) => safeEqual(sig, hmac(alg, secret, text)))
            ? ACCEPT : reject('bad signature');
    }
    // POS and general payment notifications carry no documented signature.
    // The private link itself is the only proof; that is stated in the guide.
    if (j.data && ctx.headers['x-opay-tranid']) return ACCEPT;
    return reject('unrecognised OPay notification');
}

function opayEvents(ctx) {
    const j = ctx.json ?? {};
    if (j.payload) {
        const p = j.payload;
        if (p.status !== 'SUCCESS') return [];
        const refunded = p.refunded === true || p.refunded === 't' || p.refunded === 'true';
        return [movement({
            key: (refunded ? 'refund:' : 'checkout:') + p.transactionId,
            direction: refunded ? 'out' : 'in',
            amountMinor: minorInt(p.amount), currency: p.currency,
            occurredAtMs: parseTime(p.timestamp, ctx.nowMs), reference: p.reference ?? '',
            description: refunded ? 'OPay refund' : 'OPay checkout payment',
            category: refunded ? 'Refunds' : 'Sales', needsReview: true
        })];
    }
    const d = j.data;
    if (!d || d.status !== 'SUCCESS') return [];
    const base = {
        key: 'order:' + (d.orderNo ?? ctx.headers['x-opay-tranid']),
        occurredAtMs: parseTime(d.completedTime ?? d.transactionTime, ctx.nowMs),
        reference: d.outOrderNo ?? d.orderNo ?? '', currency: d.currency
    };
    return [
        movement({
            ...base, direction: 'in', amountMinor: majorToMinor(d.amount),
            description: 'OPay ' + (d.payType === 'POS' ? 'POS payment' : 'payment') + (d.senderName ? ' from ' + d.senderName : '')
        }),
        ...feeFor(base, majorToMinor(d.fee), 'OPay')
    ];
}

function opayAck(ctx) {
    if (ctx.json?.payload) return null;
    return { status: 200, type: 'application/json', body: JSON.stringify({ code: '00000', message: 'SUCCESSFUL' }) };
}

/* -------------------------------------------------------------- PalmPay */

export function palmpaySignString(params) {
    return Object.keys(params)
        .filter((k) => k !== 'sign' && params[k] !== null && params[k] !== undefined && String(params[k]).trim() !== ''
            && typeof params[k] !== 'object')
        .sort()
        .map((k) => `${k}=${String(params[k]).trim()}`)
        .join('&');
}

function pemFromKey(key) {
    const clean = key.trim();
    if (clean.includes('BEGIN')) return clean;
    const body = clean.replace(/\s+/g, '').match(/.{1,64}/g).join('\n');
    return `-----BEGIN PUBLIC KEY-----\n${body}\n-----END PUBLIC KEY-----`;
}

function palmpayVerify(ctx) {
    const key = requireSecret(ctx, 'palmpayPublicKey');
    if (!key) return reject('no PalmPay public key saved');
    const j = ctx.json ?? {};
    if (!j.sign) return reject('no sign field');
    const md5 = crypto.createHash('md5').update(palmpaySignString(j), 'utf8').digest('hex').toUpperCase();
    try {
        const signature = Buffer.from(decodeURIComponent(j.sign), 'base64');
        const ok = crypto.verify('RSA-SHA1', Buffer.from(md5, 'utf8'), pemFromKey(key), signature);
        return ok ? ACCEPT : reject('bad signature');
    } catch (error) {
        return reject('signature check failed: ' + error.message);
    }
}

function palmpayEvents(ctx) {
    const j = ctx.json ?? {};
    if (Number(j.orderStatus) !== 2) return [];
    return [movement({
        key: 'order:' + (j.orderNo ?? j.orderId),
        direction: 'in', amountMinor: minorInt(j.amount), currency: j.currency,
        occurredAtMs: parseTime(j.completeTime, ctx.nowMs), reference: j.orderId ?? j.orderNo ?? '',
        description: 'PalmPay payment'
    })];
}

const palmpayAck = () => ({ status: 200, type: 'text/plain', body: 'success' });

/* ----------------------------------------------------------- Moniepoint */

function moniepointVerify(ctx) {
    const secret = requireSecret(ctx, 'webhookSecret');
    if (!secret) return reject('no webhook secret saved');
    const id = ctx.headers['moniepoint-webhook-id'];
    const ts = ctx.headers['moniepoint-webhook-timestamp'];
    const sig = ctx.headers['moniepoint-webhook-signature'];
    if (!id || !ts || !sig) return reject('missing Moniepoint signature headers');
    if (Math.abs(ctx.nowMs - Number(ts)) > 5 * 60 * 1000) return reject('stale signature');
    const expected = hmac('sha256', secret, `${id}__${ts}__${ctx.text}`, 'base64');
    return safeEqual(sig, expected) ? ACCEPT : reject('bad signature');
}

const MONIEPOINT_IN = new Set([
    'V1_POS_TRANSACTION', 'V1_POS_PURCHASE_TRANSACTION', 'V1_POS_COLLECTION_TRANSACTION',
    'V1_POS_PAY_CODE_TRANSACTION', 'V1_POS_CARD_TRANSFER_TRANSACTION'
]);

function moniepointEvents(ctx) {
    const j = ctx.json ?? {};
    const type = j.eventType ?? j.type;
    if (!MONIEPOINT_IN.has(type)) return [];
    const p = j.payload ?? j.data ?? {};
    if (p.status && !/success|completed|approved/i.test(String(p.status))) return [];
    const amount = p.actualAmount ?? p.amount ?? p.requestAmount;
    return [movement({
        key: 'event:' + (j.idempotentId ?? j.id ?? p.transactionReference),
        direction: 'in', amountMinor: minorInt(amount), currency: p.currency ?? 'NGN',
        occurredAtMs: parseTime(p.transactionTime ?? p.createdAt ?? j.createdAt, ctx.nowMs),
        reference: p.transactionReference ?? p.reference ?? '',
        description: 'Moniepoint POS' + (p.terminalSerial ? ' (' + p.terminalSerial + ')' : ''),
        needsReview: true
    })];
}

/* ----------------------------------------------------------------- Kora */

function koraVerify(ctx) {
    const secret = requireSecret(ctx, 'secretKey');
    if (!secret) return reject('no secret key saved');
    const sig = ctx.headers['x-korapay-signature'];
    if (!sig) return reject('no x-korapay-signature');
    // Kora signs JSON.stringify(body.data).
    return bodyCandidates(ctx, (b) => b.data).some((s) => safeEqual(lower(sig), hmac('sha256', secret, s)))
        ? ACCEPT : reject('bad signature');
}

function koraEvents(ctx) {
    const { event, data: d } = ctx.json ?? {};
    if (!d || lower(d.status) !== 'success') return [];
    const occurredAtMs = parseTime(d.transaction_date ?? d.completion_date ?? d.refund_date, ctx.nowMs);
    const map = {
        'charge.success': { direction: 'in', label: 'Kora payment', category: 'Sales' },
        'transfer.success': { direction: 'out', label: 'Kora transfer', category: 'Transfers' },
        'refund.success': { direction: 'out', label: 'Kora refund', category: 'Refunds' }
    }[event];
    if (!map) return [];
    const base = { key: event + ':' + d.reference, occurredAtMs, reference: d.payment_reference ?? d.reference ?? '', currency: d.currency };
    return [
        movement({ ...base, direction: map.direction, amountMinor: majorToMinor(d.amount), description: map.label, category: map.category, needsReview: true }),
        ...feeFor(base, majorToMinor(d.fee), 'Kora')
    ];
}

/* --------------------------------------------------------------- Fincra */

function fincraVerify(ctx) {
    const secret = requireSecret(ctx, 'webhookKey');
    if (!secret) return reject('no webhook key saved');
    const sig = ctx.headers['signature'];
    if (!sig) return reject('no signature header');
    const candidates = [ctx.raw, ...bodyCandidates(ctx)];
    return candidates.some((c) => safeEqual(lower(sig), hmac('sha512', secret, c))) ? ACCEPT : reject('bad signature');
}

function fincraEvents(ctx) {
    const { event, data: d } = ctx.json ?? {};
    if (!d || lower(d.status) !== 'successful') return [];
    const occurredAtMs = parseTime(d.updatedAt ?? d.createdAt, ctx.nowMs);
    if (event === 'collection.successful') {
        const base = { key: 'collection:' + d.reference, occurredAtMs, reference: d.reference ?? '', currency: d.sourceCurrency ?? d.destinationCurrency };
        return [
            movement({ ...base, direction: 'in', amountMinor: majorToMinor(d.sourceAmount ?? d.amountReceived), description: 'Fincra collection' + (d.senderAccountName ? ' from ' + d.senderAccountName : ''), needsReview: true }),
            ...feeFor(base, majorToMinor(d.fee), 'Fincra')
        ];
    }
    if (event === 'payout.successful') {
        const base = { key: 'payout:' + d.reference, occurredAtMs, reference: d.customerReference ?? d.reference ?? '', currency: d.sourceCurrency ?? d.destinationCurrency };
        return [
            movement({ ...base, direction: 'out', amountMinor: majorToMinor(d.sourceAmount ?? d.amountCharged ?? d.destinationAmount), description: 'Fincra payout', category: 'Transfers', needsReview: true }),
            ...feeFor(base, majorToMinor(d.fee), 'Fincra')
        ];
    }
    return [];
}

/* ---------------------------------------------------------------- Nomba */

export function nombaSignString(j, timestamp) {
    const t = j?.data?.transaction ?? {};
    const m = j?.data?.merchant ?? {};
    const code = t.responseCode === null || t.responseCode === undefined || t.responseCode === 'null' ? '' : t.responseCode;
    return [j.event_type, j.requestId, m.userId, m.walletId, t.transactionId, t.type, t.time, code, timestamp]
        .map((v) => (v === undefined || v === null ? '' : String(v)))
        .join(':');
}

function nombaVerify(ctx) {
    const secret = requireSecret(ctx, 'signatureKey');
    if (!secret) return reject('no signature key saved');
    const sig = ctx.headers['nomba-signature'] ?? ctx.headers['nomba-sig-value'];
    const ts = ctx.headers['nomba-timestamp'];
    if (!sig || !ts || !ctx.json) return reject('missing Nomba signature headers');
    const expected = hmac('sha256', secret, nombaSignString(ctx.json, ts), 'base64');
    return safeEqual(lower(sig), lower(expected)) ? ACCEPT : reject('bad signature');
}

function nombaEvents(ctx) {
    const j = ctx.json ?? {};
    const t = j.data?.transaction;
    if (!t) return [];
    const map = {
        payment_success: { direction: 'in', label: 'Nomba payment', category: 'Sales' },
        payout_success: { direction: 'out', label: 'Nomba payout', category: 'Transfers' },
        payment_reversal: { direction: 'out', label: 'Nomba payment reversed', category: 'Refunds' },
        payout_refund: { direction: 'in', label: 'Nomba payout refunded', category: 'Transfers' }
    }[j.event_type];
    if (!map) return [];
    const base = {
        key: j.event_type + ':' + (t.transactionId ?? j.requestId),
        occurredAtMs: parseTime(t.time, ctx.nowMs), reference: t.merchantTxRef ?? t.transactionId ?? '', currency: 'NGN'
    };
    const fee = j.event_type === 'payment_success' || j.event_type === 'payout_success' ? feeFor(base, majorToMinor(t.fee), 'Nomba') : [];
    return [
        movement({
            ...base, direction: map.direction, amountMinor: majorToMinor(t.transactionAmount),
            description: map.label + (t.originatingFrom ? ' (' + t.originatingFrom + ')' : ''), category: map.category, needsReview: true
        }),
        ...fee
    ];
}

/* --------------------------------------------------------------- Payaza */

function payazaVerify(ctx) {
    const secret = requireSecret(ctx, 'secretKey');
    if (!secret) return reject('no secret key saved');
    const sig = ctx.headers['x-payaza-signature'];
    if (!sig) return reject('no x-payaza-signature');
    return safeEqual(sig, hmac('sha512', secret, ctx.raw, 'base64')) ? ACCEPT : reject('bad signature');
}

function payazaEvents(ctx) {
    const j = ctx.json ?? {};
    const d = j.data && typeof j.data === 'object' ? j.data : j;
    const ref = d.transaction_reference;
    if (!ref) return [];
    const occurredAtMs = parseTime(d.current_status_date ?? d.initiated_date, ctx.nowMs);
    if (d.transaction_status === 'Funds Received' || (d.status === 'Completed' && d.amount_received !== undefined && !d.sent_to)) {
        return [movement({
            key: 'collection:' + ref, direction: 'in', amountMinor: majorToMinor(d.amount_received ?? d.request_amount),
            currency: d.currency_code ?? d.currency, occurredAtMs, reference: ref,
            description: 'Payaza collection', needsReview: true
        })];
    }
    if (d.transaction_status === 'NIP_SUCCESS') {
        return [movement({
            key: 'payout:' + ref, direction: 'out', amountMinor: majorToMinor(d.amount_received ?? d.amount),
            currency: d.currency ?? d.currency_code, occurredAtMs, reference: ref,
            description: 'Payaza payout', category: 'Transfers', needsReview: true
        })];
    }
    return [];
}

/* -------------------------------------------------------------- SeerBit */

function seerbitVerify(ctx) {
    const secret = requireSecret(ctx, 'signingSecret');
    if (!secret) return reject('no signing secret saved');
    if (ctx.headers['x-webhook-encrypted'] === 'true') return reject('turn off SeerBit payload encryption');
    const header = String(ctx.headers['x-webhook-signature'] ?? '');
    const sig = header.startsWith('sha256=') ? header.slice(7) : header;
    if (!sig) return reject('no X-Webhook-Signature');
    const hex = hmac('sha256', secret, ctx.raw);
    const b64 = hmac('sha256', secret, ctx.raw, 'base64');
    return safeEqual(lower(sig), hex) || safeEqual(sig, b64) ? ACCEPT : reject('bad signature');
}

function seerbitEvents(ctx) {
    const items = ctx.json?.notificationItems ?? [];
    const out = [];
    for (const wrapper of items) {
        const item = wrapper?.notificationRequestItem;
        const d = item?.data;
        if (!item || !d) continue;
        if (item.eventType === 'transaction' && d.code === '00') {
            const base = {
                key: 'event:' + item.eventId, occurredAtMs: parseTime(d.updatedAt ?? item.eventDate, ctx.nowMs),
                reference: d.reference ?? '', currency: d.currency
            };
            out.push(
                movement({ ...base, direction: 'in', amountMinor: majorToMinor(d.amount), description: 'SeerBit payment' + (d.channelType ? ' (' + d.channelType + ')' : ''), needsReview: true }),
                ...feeFor(base, majorToMinor(d.fee), 'SeerBit')
            );
        } else if (item.eventType === 'refund') {
            out.push(movement({
                key: 'event:' + item.eventId, direction: 'out', amountMinor: majorToMinor(d.amount), currency: d.currency ?? 'NGN',
                occurredAtMs: parseTime(d.updatedAt ?? item.eventDate, ctx.nowMs), reference: d.transactionRef ?? '',
                description: 'SeerBit refund', category: 'Refunds', needsReview: true
            }));
        }
    }
    return out;
}

function seerbitAck(ctx) {
    return {
        status: 200, type: 'application/json',
        body: JSON.stringify({ ackReference: ctx.headers['x-expected-ack-reference'] ?? '', status: 'processed' })
    };
}

/* ----------------------------------------------------------------- Paga */

export function pagaHash(j, hashKey) {
    if (j.notificationId !== undefined) {
        const balance = j.outstandingBalance === null || j.outstandingBalance === undefined
            ? '' : Number(j.outstandingBalance).toFixed(2);
        const text = `${j.notificationId}${j.statusCode}${j.externalReferenceNumber}${j.state}${balance}${hashKey}`;
        return crypto.createHash('sha512').update(text, 'utf8').digest('hex');
    }
    const text = `${j.amount}${j.timeStamp}${j.paymentReference}${hashKey}`;
    return crypto.createHash('sha512').update(text, 'utf8').digest('hex');
}

function pagaVerify(ctx) {
    const key = requireSecret(ctx, 'hashKey');
    if (!key) return reject('no hash key saved');
    const j = ctx.json ?? {};
    if (!j.hash) return reject('no hash field');
    return safeEqual(lower(j.hash), pagaHash(j, key)) ? ACCEPT : reject('bad hash');
}

function pagaEvents(ctx) {
    const j = ctx.json ?? {};
    if (String(j.statusCode) !== '0') return [];
    if (j.notificationId !== undefined) {
        if (j.state && j.state !== 'CONSUMED' && j.event !== 'PAYMENT_COMPLETE') return [];
        const base = { key: 'notification:' + j.notificationId, occurredAtMs: ctx.nowMs, reference: j.externalReferenceNumber ?? '', currency: 'NGN' };
        return [
            movement({ ...base, direction: 'in', amountMinor: majorToMinor(j.paymentAmount), description: 'Paga payment' + (j.fundingDetails?.payerName ? ' from ' + j.fundingDetails.payerName : ''), needsReview: true }),
            ...feeFor(base, majorToMinor(j.collectionFee), 'Paga')
        ];
    }
    return [movement({
        key: 'checkout:' + j.paymentReference, direction: 'in', amountMinor: majorToMinor(j.amount), currency: j.currency,
        occurredAtMs: parseTime(j.timeStamp, ctx.nowMs), reference: j.paymentReference ?? '',
        description: 'Paga checkout payment', needsReview: true
    })];
}

/* ------------------------------------------------------------ PiggyVest */

function piggyvestVerify(ctx) {
    const secret = requireSecret(ctx, 'secretKey');
    if (!secret) return reject('no secret key saved');
    const sig = ctx.headers['x-pvb-signature'];
    if (!sig) return reject('no x-pvb-signature');
    const candidates = [ctx.raw, ...bodyCandidates(ctx)];
    return candidates.some((c) => safeEqual(lower(sig), hmac('sha512', secret, c))) ? ACCEPT : reject('bad signature');
}

function piggyvestEvents(ctx) {
    const j = ctx.json ?? {};
    const d = j.eventData ?? {};
    const base = {
        occurredAtMs: parseTime(d.timestamp ?? d.updated_at ?? d.created_at, ctx.nowMs),
        reference: d.reference ?? d.transaction_id ?? j.pvb_reference ?? '', currency: d.currency ?? 'NGN'
    };
    const key = 'event:' + j.eventId;
    switch (j.eventType) {
        case 'bank-transfer.inflow.success':
            return [movement({ ...base, key, direction: 'in', amountMinor: minorInt(d.amount), description: 'PiggyVest inflow' + (d.sender_name ? ' from ' + d.sender_name : ''), category: 'Transfers', needsReview: true })];
        case 'bank-transfer.outflow.success':
        case 'wallet-transfer.outflow.success':
            return [
                movement({ ...base, key, direction: 'out', amountMinor: minorInt(d.amount), description: 'PiggyVest outflow' + (d.narration ? ': ' + d.narration : ''), category: 'Transfers', needsReview: true }),
                ...feeFor({ ...base, key }, minorInt(d.fee), 'PiggyVest')
            ];
        case 'interest-payout.success': {
            const gross = minorInt(d.break_down?.gross_interest_payout ?? d.amount);
            const wht = minorInt(d.break_down?.withholding_tax ?? 0);
            const out = [movement({ ...base, key, direction: 'in', amountMinor: gross, description: 'PiggyVest interest', category: 'Interest', needsReview: true })];
            if (Number.isFinite(wht) && wht > 0) {
                out.push(movement({ ...base, key: key + ':wht', direction: 'out', amountMinor: wht, description: 'Withholding tax on interest', category: 'Tax', needsReview: true }));
            }
            return out;
        }
        default:
            return [];
    }
}

/* ---------------------------------------------------------------- table */

export const ADAPTERS = {
    paystack: { verify: paystackVerify, events: paystackEvents },
    flutterwave: { verify: flutterwaveVerify, events: flutterwaveEvents, confirm: flutterwaveConfirm },
    monnify: { verify: monnifyVerify, events: monnifyEvents },
    squad: { verify: squadVerify, events: squadEvents },
    interswitch: { verify: interswitchVerify, events: interswitchEvents },
    opay: { verify: opayVerify, events: opayEvents, ack: opayAck },
    palmpay: { verify: palmpayVerify, events: palmpayEvents, ack: palmpayAck },
    moniepoint: { verify: moniepointVerify, events: moniepointEvents },
    kora: { verify: koraVerify, events: koraEvents },
    fincra: { verify: fincraVerify, events: fincraEvents },
    nomba: { verify: nombaVerify, events: nombaEvents },
    payaza: { verify: payazaVerify, events: payazaEvents },
    seerbit: { verify: seerbitVerify, events: seerbitEvents, ack: seerbitAck },
    paga: { verify: pagaVerify, events: pagaEvents },
    piggyvest: { verify: piggyvestVerify, events: piggyvestEvents }
};

/** Drop movements that cannot be recorded (bad amount, zero) rather than guess. */
export function cleanMovements(moves) {
    return moves.filter((m) => Number.isInteger(m.amountMinor) && m.amountMinor > 0 && m.amountMinor < 1e13 && m.key);
}
