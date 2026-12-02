/**
 * Read-and-change app keys. Run with --experimental-test-module-mocks: the
 * Firestore admin module is swapped for an in-memory one.
 */
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeFirestore } from './fakeFirestore.mjs';

let fake = fakeFirestore();
mock.module(new URL('../api/_lib/admin.js', import.meta.url).href, {
    exports: {
        db: () => fake,
        auth: () => ({
            verifyIdToken: async (token) => ({ uid: token, email: token + '@example.com', auth_time: Math.floor(Date.now() / 1000) }),
            getUserByEmail: async () => { throw new Error('none'); }
        }),
        FieldValue: { serverTimestamp: () => new Date() }
    }
});

const { canWrite, runAppTool, appToolByName, runConfirmedRequest } = await import('../api/_lib/appTools.js');
const { countActivity, WATCH } = await import('../api/_lib/apps.js');
const { authenticate, keyLookupId, newApiKey } = await import('../api/_lib/apikeys.js');
const { ToolError } = await import('../api/_lib/tools.js');
const keysApi = await import('../api/keys.js');

const ORG = 'org1';
const OWNER = 'u-owner';

beforeEach(() => {
    fake = fakeFirestore();
    fake.doc(`orgs/${ORG}/roles/${OWNER}`).set({ role: 'owner', status: 'active', email: OWNER + '@example.com' });
    fake.doc(`orgs/${ORG}/settings/general`).set({});
});

/** A read-and-change key in the store, and the context it authenticates to. */
async function writeKey({ name = 'Bookkeeper', status = 'active', activity } = {}) {
    const key = newApiKey();
    const keyId = 'k1';
    await fake.collection('api_keys').doc(keyLookupId(key)).set({ orgId: ORG, keyId, scopes: ['reports.read'], access: 'write', active: true, createdByUid: OWNER, lastUsedAtMs: Date.now() });
    await fake.doc(`orgs/${ORG}/api_keys/${keyId}`).set({ name, scopes: ['reports.read'], access: 'write', status, createdBy: OWNER + '@example.com', createdByUid: OWNER, ...(activity ? { activity } : {}) });
    const ctx = {
        kind: 'key', orgId: ORG, keyId, access: 'write', scopes: ['reports.read', 'app.write'], grantId: 'key:' + keyId,
        appName: name, actor: 'key:' + name, sensitiveUntilMs: 0, ownerEmail: OWNER + '@example.com'
    };
    return { key, keyId, ctx };
}

function keysRequest(body) {
    return new Request('https://trea-ten.vercel.app/api/keys', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + OWNER, origin: 'https://trea-ten.vercel.app', 'content-type': 'application/json' },
        body: JSON.stringify({ orgId: ORG, ...body })
    });
}

const keyDocs = () => [...fake.docs.keys()].filter((p) => p.startsWith(`orgs/${ORG}/api_keys/`) || p.startsWith('api_keys/'));

test('a read-only key cannot change anything', async () => {
    const ctx = { kind: 'key', orgId: ORG, keyId: 'k0', access: 'read', scopes: ['reports.read'] };
    assert.equal(canWrite(ctx), false);
    await assert.rejects(runAppTool(appToolByName('save_goal'), { name: 'Roof', target: 1000 }, ctx),
        (e) => e instanceof ToolError && e.status === 403 && /key can only read/.test(e.message));
});

test('a read-and-change key cannot be made without a passkey for that key', async () => {
    const res = await keysApi.POST(keysRequest({ name: 'Bot', scopes: ['reports.read'], access: 'write', id: 'A'.repeat(20) }));
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /passkey/);
    assert.deepEqual(keyDocs(), []);
});

test('a passkey answer given for one key cannot make another', async () => {
    const forA = 'A'.repeat(20);
    await fake.doc(`webauthn_challenges/${OWNER}`).set({ challenge: 'c', kind: 'auth', purpose: `key:${ORG}:${forA}`, rpID: 'trea-ten.vercel.app', expiresAtMs: Date.now() + 60000 });
    const res = await keysApi.POST(keysRequest({ name: 'Bot', scopes: ['reports.read'], access: 'write', id: 'B'.repeat(20), passkey: { id: 'cred' } }));
    assert.equal(res.status, 400);
    assert.deepEqual(keyDocs(), []);
});

test('a sensitive step from a key becomes a request for the owner', async () => {
    const { ctx } = await writeKey();
    const out = await runAppTool(appToolByName('reopen_month'), { month: '2026-10', reason: 'Late bank charge' }, ctx);
    assert.equal(out.status, 'waiting_for_owner');
    const req = (await fake.collection(`orgs/${ORG}/app_requests`).doc(out.requestId).get()).data();
    assert.equal(req.grantId, 'key:k1');
    assert.equal(req.status, 'waiting');
    assert.match(out.message, /App keys/);
});

test('confirming a key\'s request opens the 5-minute window for that key', async () => {
    const { ctx } = await writeKey();
    const out = await runAppTool(appToolByName('reopen_month'), { month: '2026-10', reason: 'Late bank charge' }, ctx);
    const before = Date.now();
    const result = await runConfirmedRequest(ORG, out.requestId, { email: OWNER + '@example.com' });
    assert.ok(result.sensitiveUntilMs >= before + 5 * 60 * 1000 - 1000);
    const meta = (await fake.doc(`orgs/${ORG}/api_keys/k1`).get()).data();
    assert.equal(meta.sensitiveUntilMs, result.sensitiveUntilMs);
});

test('a key pauses when it passes the limits', async () => {
    const { ctx } = await writeKey({ activity: { windowStartMs: Date.now(), reads: 0, writes: WATCH.writes, errors: 0 } });
    const reason = await countActivity(ctx, 'write');
    assert.match(reason, /changes in 10 minutes/);
    const meta = (await fake.doc(`orgs/${ORG}/api_keys/k1`).get()).data();
    assert.equal(meta.status, 'paused');
});

test('a paused key is refused', async () => {
    const { key } = await writeKey({ status: 'paused' });
    const request = new Request('https://trea-ten.vercel.app/api/mcp', { headers: { authorization: 'Bearer ' + key } });
    await assert.rejects(authenticate(request), (e) => e.status === 403 && /paused this key/.test(e.message));
});

test('a key\'s changes are stamped with its name and audit-logged', async () => {
    const { key } = await writeKey({ name: 'Bookkeeper' });
    const ctx = await authenticate(new Request('https://trea-ten.vercel.app/api/mcp', { headers: { authorization: 'Bearer ' + key } }));
    assert.equal(ctx.actor, 'key:Bookkeeper');
    const { id } = await runAppTool(appToolByName('save_goal'), { name: 'Roof', target: 250000 }, ctx);
    const goal = (await fake.doc(`orgs/${ORG}/goals/${id}`).get()).data();
    assert.equal(goal.createdBy, 'key:Bookkeeper');
    assert.equal(goal.appGrantId, 'key:k1');
    const logs = (await fake.collection(`orgs/${ORG}/audit_logs`).get()).docs.map((d) => d.data());
    assert.ok(logs.some((l) => l.actorEmail === 'key:Bookkeeper' && l.actorRole === 'key'));
});
