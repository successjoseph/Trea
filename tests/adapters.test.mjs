import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { ADAPTERS, cleanMovements, parseTime, majorToMinor, palmpaySignString, nombaSignString, pagaHash } from '../api/_lib/adapters.js';
import { PROVIDERS, allowedFieldKeys } from '../shared/providers.js';

process.env.TREA_SECRETS_KEY = crypto.randomBytes(32).toString('base64');
const { seal, open, newConnectionId } = await import('../api/_lib/crypto.js');
const { toTransaction, lagosDay } = await import('../api/_lib/record.js');

const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);

function ctx(body, headers = {}, secrets = {}) {
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    let json = null;
    try { json = JSON.parse(text); } catch { /* raw */ }
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    return { raw: Buffer.from(text), text, json, headers: lower, secrets, nowMs: NOW };
}
const hmac = (alg, key, data, enc = 'hex') => crypto.createHmac(alg, key).update(data).digest(enc);

/* ------------------------------------------------------------- registry */

test('every webhook provider has an adapter, and import ones do not', () => {
    for (const p of PROVIDERS) {
        if (p.status === 'import') assert.equal(ADAPTERS[p.id], undefined, p.id);
        else {
            assert.ok(ADAPTERS[p.id], p.id);
            assert.ok(p.steps.length && p.fields.length && p.docs, p.id);
        }
    }
});

test('adapters reject when no key is saved', () => {
    for (const [id, a] of Object.entries(ADAPTERS)) {
        if (id === 'opay') continue; // POS notices have no signature by design
        assert.equal(a.verify(ctx({ data: {} }, {}, {})).ok, false, id);
    }
});

/* ------------------------------------------------------------- Paystack */

const paystackBody = {
    event: 'charge.success',
    data: { id: 302961, reference: 'qTPrJoy9Bx', amount: 1500000, currency: 'NGN', paid_at: '2026-11-20T10:00:00.000Z', fees: 32500, channel: 'card' }
};

test('Paystack signed header: accepts valid, rejects stale and tampered', () => {
    const whsec = 'whsec_' + 'a'.repeat(40);
    const text = JSON.stringify(paystackBody);
    const t = Math.floor(NOW / 1000);
    const sig = hmac('sha512', whsec, `${t}.${text}`);
    const good = ctx(text, { 'Paystack-Signature': `t=${t},v1=whk_1:${sig}` }, { webhookSecret: whsec });
    assert.deepEqual(ADAPTERS.paystack.verify(good), { ok: true });

    const twoKeys = ctx(text, { 'Paystack-Signature': `t=${t},v1=whk_0:${'0'.repeat(128)},v1=whk_1:${sig}` }, { webhookSecret: whsec });
    assert.equal(ADAPTERS.paystack.verify(twoKeys).ok, true);

    const stale = ctx(text, { 'Paystack-Signature': `t=${t - 301},v1=whk_1:${hmac('sha512', whsec, `${t - 301}.${text}`)}` }, { webhookSecret: whsec });
    assert.equal(ADAPTERS.paystack.verify(stale).ok, false);

    const tampered = ctx(text.replace('1500000', '9500000'), { 'Paystack-Signature': `t=${t},v1=whk_1:${sig}` }, { webhookSecret: whsec });
    assert.equal(ADAPTERS.paystack.verify(tampered).ok, false);
});

test('Paystack legacy header and movements in kobo with fee', () => {
    const text = JSON.stringify(paystackBody);
    const c = ctx(text, { 'x-paystack-signature': hmac('sha512', 'sk_live_x', text) }, { secretKey: 'sk_live_x' });
    assert.equal(ADAPTERS.paystack.verify(c).ok, true);
    const moves = cleanMovements(ADAPTERS.paystack.events(c));
    assert.equal(moves.length, 2);
    assert.equal(moves[0].direction, 'in');
    assert.equal(moves[0].amountMinor, 1500000);
    assert.equal(moves[1].category, 'Fees');
    assert.equal(moves[1].amountMinor, 32500);
});

/* ---------------------------------------------------------- Flutterwave */

test('Flutterwave: verif-hash and major-unit amounts', async () => {
    const body = { event: 'charge.completed', data: { id: 285959875, tx_ref: 'Links-616626414629', amount: 100, app_fee: 1.4, currency: 'NGN', status: 'successful', created_at: '2026-11-20T10:00:00.000Z' } };
    const c = ctx(body, { 'verif-hash': 'my-hash' }, { secretHash: 'my-hash' });
    assert.equal(ADAPTERS.flutterwave.verify(c).ok, true);
    assert.equal(ADAPTERS.flutterwave.verify(ctx(body, { 'verif-hash': 'nope' }, { secretHash: 'my-hash' })).ok, false);
    const moves = cleanMovements(ADAPTERS.flutterwave.events(c));
    assert.equal(moves[0].amountMinor, 10000);
    assert.equal(moves[1].amountMinor, 140);

    const fakeFetch = async () => ({ ok: true, json: async () => ({ data: { status: 'successful', currency: 'NGN', amount: 100 } }) });
    const withKey = { ...c, secrets: { ...c.secrets, secretKey: 'FLWSECK-x' } };
    assert.deepEqual(await ADAPTERS.flutterwave.confirm(withKey, moves, fakeFetch), { ok: true, checked: true });
    const wrongFetch = async () => ({ ok: true, json: async () => ({ data: { status: 'successful', currency: 'NGN', amount: 1 } }) });
    assert.equal((await ADAPTERS.flutterwave.confirm(withKey, moves, wrongFetch)).ok, false);
});

/* -------------------------------------------------------------- Monnify */

test('Monnify: signature over body, fee from settlement, Lagos time', () => {
    const body = {
        eventData: {
            transactionReference: 'MNFY|76|20211117154810|000001', paymentReference: '0.01462650099228follow',
            paidOn: '17/11/2021 3:48:10 PM', amountPaid: '100.00', settlementAmount: '99.00', currency: 'NGN', paymentStatus: 'PAID'
        },
        eventType: 'SUCCESSFUL_TRANSACTION'
    };
    const text = JSON.stringify(body);
    const secret = '91MUDL9N6U3BQRXBQ2PJ9M0PW4J22M1Y';
    const c = ctx(text, { 'monnify-signature': hmac('sha512', secret, text) }, { clientSecret: secret });
    assert.equal(ADAPTERS.monnify.verify(c).ok, true);
    const moves = cleanMovements(ADAPTERS.monnify.events(c));
    assert.equal(moves[0].amountMinor, 10000);
    assert.equal(moves[1].amountMinor, 100);
    assert.equal(moves[0].occurredAtMs, Date.UTC(2021, 10, 17, 14, 48, 10));
});

/* ---------------------------------------------------------- Interswitch */

test('Interswitch: same payment through two events gives one key', () => {
    const data = { amount: 50000, paymentReference: 'FBN|WEB|1', merchantReference: 'm-1', responseCode: '00', currencyCode: '566', transactionDate: NOW };
    const a = ctx({ event: 'TRANSACTION.COMPLETED', uuid: 'u1', data });
    const b = ctx({ event: 'LINK.TRANSACTION_SUCCESSFUL', uuid: 'u2', data });
    assert.equal(ADAPTERS.interswitch.events(a)[0].key, ADAPTERS.interswitch.events(b)[0].key);
    assert.equal(ADAPTERS.interswitch.events(a)[0].needsReview, true);
});

/* ----------------------------------------------------------------- Kora */

test('Kora signs JSON of data only', () => {
    const body = { event: 'charge.success', data: { reference: 'KPY-1', amount: 2500, fee: 37.5, currency: 'NGN', status: 'success' } };
    const sig = hmac('sha256', 'sk_live_k', JSON.stringify(body.data));
    const c = ctx(body, { 'x-korapay-signature': sig }, { secretKey: 'sk_live_k' });
    assert.equal(ADAPTERS.kora.verify(c).ok, true);
    assert.equal(cleanMovements(ADAPTERS.kora.events(c))[0].amountMinor, 250000);
});

/* ---------------------------------------------------------------- Nomba */

test('Nomba: signature string and Base64 HMAC', () => {
    const body = {
        event_type: 'payment_success', requestId: 'req-1',
        data: {
            merchant: { userId: 'u-1', walletId: 'w-1' },
            transaction: { transactionId: 'POS-1', type: 'purchase', time: '2026-11-20T10:00:00Z', responseCode: null, transactionAmount: 1200, fee: 6 }
        }
    };
    const ts = '2026-11-27T12:00:00Z';
    assert.equal(nombaSignString(body, ts), `payment_success:req-1:u-1:w-1:POS-1:purchase:2026-11-20T10:00:00Z::${ts}`);
    const sig = hmac('sha256', 'nomba-key', nombaSignString(body, ts), 'base64');
    const c = ctx(body, { 'nomba-signature': sig, 'nomba-timestamp': ts }, { signatureKey: 'nomba-key' });
    assert.equal(ADAPTERS.nomba.verify(c).ok, true);
    const moves = cleanMovements(ADAPTERS.nomba.events(c));
    assert.equal(moves[0].amountMinor, 120000);
    assert.equal(moves[1].amountMinor, 600);
});

/* ----------------------------------------------------------------- Paga */

test('Paga: SHA-512 hash in body, balance to 2dp', () => {
    const body = {
        event: 'PAYMENT_COMPLETE', notificationId: 'n-1', statusCode: '0', externalReferenceNumber: 'ext-1',
        state: 'CONSUMED', outstandingBalance: 0, paymentAmount: 5000, collectionFee: 50
    };
    body.hash = pagaHash(body, 'hk');
    const expected = crypto.createHash('sha512').update('n-10ext-1CONSUMED0.00hk').digest('hex');
    assert.equal(body.hash, expected);
    const c = ctx(body, {}, { hashKey: 'hk' });
    assert.equal(ADAPTERS.paga.verify(c).ok, true);
    assert.equal(ADAPTERS.paga.verify(ctx({ ...body, paymentAmount: 9000, statusCode: '1' }, {}, { hashKey: 'hk' })).ok, false);
    assert.equal(cleanMovements(ADAPTERS.paga.events(c))[0].amountMinor, 500000);
});

/* -------------------------------------------------------------- PalmPay */

test('PalmPay: MD5 then RSA-SHA1, plain success reply', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
    const body = { orderId: 'o-1', orderNo: 'p-1', appId: 'a', currency: 'NGN', amount: 250000, orderStatus: 2, completeTime: NOW, empty: '' };
    assert.equal(palmpaySignString(body), `amount=250000&appId=a&completeTime=${NOW}&currency=NGN&orderId=o-1&orderNo=p-1&orderStatus=2`);
    const md5 = crypto.createHash('md5').update(palmpaySignString(body)).digest('hex').toUpperCase();
    body.sign = encodeURIComponent(crypto.sign('RSA-SHA1', Buffer.from(md5), privateKey).toString('base64'));
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const bare = pem.replace(/-----[^-]+-----|\s/g, '');
    const c = ctx(body, {}, { palmpayPublicKey: bare });
    assert.equal(ADAPTERS.palmpay.verify(c).ok, true);
    assert.equal(ADAPTERS.palmpay.verify(ctx({ ...body, amount: 1 }, {}, { palmpayPublicKey: pem })).ok, false);
    assert.equal(ADAPTERS.palmpay.ack(c).body, 'success');
});

/* -------------------------------------------------------------- SeerBit */

test('SeerBit: sha256= header and ack echoes the reference', () => {
    const body = { notificationItems: [{ notificationRequestItem: { eventType: 'transaction', eventId: 'e-1', eventDate: '2026-11-20T10:00:00Z', data: { code: '00', amount: 300, fee: 4.5, currency: 'NGN', reference: 'r-1' } } }] };
    const text = JSON.stringify(body);
    const c = ctx(text, { 'X-Webhook-Signature': 'sha256=' + hmac('sha256', 'ss', text), 'X-Expected-Ack-Reference': 'ack-9' }, { signingSecret: 'ss' });
    assert.equal(ADAPTERS.seerbit.verify(c).ok, true);
    assert.deepEqual(JSON.parse(ADAPTERS.seerbit.ack(c).body), { ackReference: 'ack-9', status: 'processed' });
    assert.equal(cleanMovements(ADAPTERS.seerbit.events(c)).length, 2);
});

/* ------------------------------------------------------------ PiggyVest */

test('PiggyVest: interest payout records withholding tax', () => {
    const body = { eventId: 'ev-1', eventType: 'interest-payout.success', eventData: { currency: 'NGN', break_down: { gross_interest_payout: 100000, withholding_tax: 10000, net_interest_payout: 90000 } } };
    const text = JSON.stringify(body);
    const c = ctx(text, { 'x-pvb-signature': hmac('sha512', 'pv', text) }, { secretKey: 'pv' });
    assert.equal(ADAPTERS.piggyvest.verify(c).ok, true);
    const moves = cleanMovements(ADAPTERS.piggyvest.events(c));
    assert.deepEqual(moves.map((m) => [m.direction, m.amountMinor, m.category]), [['in', 100000, 'Interest'], ['out', 10000, 'Tax']]);
});

/* -------------------------------------------------------------- helpers */

test('helpers: amounts and times', () => {
    assert.equal(majorToMinor('1,234.50'), 123450);
    assert.equal(majorToMinor(0.1 + 0.2), 30);
    assert.ok(Number.isNaN(majorToMinor('abc')));
    assert.equal(parseTime('2026-11-20 10:00:00', 0), Date.UTC(2026, 10, 20, 9, 0, 0));
    assert.equal(parseTime(1763632800, 0), 1763632800000);
    assert.equal(cleanMovements([{ key: 'a', amountMinor: NaN }, { key: 'b', amountMinor: 0 }, { key: 'c', amountMinor: 5 }]).length, 1);
});

test('sealed secrets round-trip and are bound to their link', () => {
    const id = newConnectionId();
    assert.match(id, /^[A-Za-z0-9_-]{32}$/);
    const sealed = seal({ secretKey: 'sk' }, id);
    assert.ok(!sealed.includes('sk"'));
    assert.deepEqual(open(sealed, id), { secretKey: 'sk' });
    assert.throws(() => open(sealed, newConnectionId()));
});

test('entries from closed months keep their real date and count in the current month', () => {
    const provider = { id: 'paystack', name: 'Paystack' };
    const move = { key: 'k', direction: 'out', amountMinor: 500, currency: 'NGN', occurredAtMs: Date.UTC(2026, 9, 31, 23, 30), reference: 'r', description: 'Fee', category: 'Fees', needsReview: false };
    // 23:30 UTC on 31 Oct is 00:30 on 1 Nov in Lagos.
    assert.equal(lagosDay(move.occurredAtMs), '2026-11-01');
    const open1 = toTransaction(move, { provider, connectionId: 'c', nowMs: NOW });
    assert.equal(open1.effectiveDate, '2026-11-01');
    assert.equal(open1.amountMinor, -500);
    assert.equal(open1.type, 'debit');

    const late = toTransaction({ ...move, occurredAtMs: Date.UTC(2026, 9, 15) }, { provider, connectionId: 'c', nowMs: NOW, sealedMonths: new Set(['2026-10']) });
    assert.equal(late.effectiveDate, '2026-10-15');
    assert.equal(late.monthKey, '2026-11');
    assert.equal(late.lateFrom, '2026-10');
    assert.match(late.note, /2026-10-15/);
    assert.equal(open1.lateFrom, null);
});

test('browser can only send known key names', () => {
    assert.deepEqual(allowedFieldKeys('paystack'), ['webhookSecret', 'secretKey']);
    assert.deepEqual(allowedFieldKeys('remita'), []);
});

/* ----------------------------------------------------------- audit chain */

test('server audit entries chain the way the browser checker expects', async () => {
    const { buildEntry, naira } = await import('../api/_lib/audit.js');
    // Same recipe as verifyChain() in src/data/audit.js.
    const recompute = (e) => crypto.createHash('sha256')
        .update(e.prevHash + '|' + [e.seq, e.action, e.category, e.actorEmail, e.actorRole, e.targetId ?? '', e.detail ?? '', e.createdAtMs].join('|'))
        .digest('hex');
    const genesis = { seq: 0, hash: '0'.repeat(64) };
    const first = buildEntry(genesis, { action: 'Connected Paystack', category: 'governance', actorEmail: 'owner@example.com', actorRole: 'owner', targetId: 'c1', nowMs: NOW });
    const second = buildEntry({ seq: first.seq, hash: first.hash }, { action: 'Recorded from Paystack: Paystack payment +' + naira(1500000), category: 'money', actorEmail: 'connection:paystack', actorRole: 'system', nowMs: NOW + 1 });
    assert.equal(first.hash, recompute(first));
    assert.equal(second.prevHash, first.hash);
    assert.equal(second.seq, 2);
    assert.equal(second.hash, recompute(second));
    assert.match(second.action, /15,000\.00/);
});
