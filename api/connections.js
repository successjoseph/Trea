/**
 * Manage payment connections for an org.
 *
 *   POST   /api/connections   { orgId, provider, label?, secrets }  -> { id, hookUrl }
 *   PATCH  /api/connections   { orgId, id, secrets }                -> { ok }   (replace keys)
 *   DELETE /api/connections   { orgId, id }                         -> { ok }
 *
 * Auth: Firebase ID token in "Authorization: Bearer". The caller needs
 * 'settings.manage' in that org. Secrets are sealed before storage and are
 * never sent back.
 *
 * Storage:
 *   orgs/{org}/connections/{id}    metadata, readable by settings.manage holders
 *   connection_secrets/{hookId}    sealed keys and routing, no client access
 */
import { db, auth, FieldValue } from './_lib/admin.js';
import { seal, newConnectionId } from './_lib/crypto.js';
import { ADAPTERS } from './_lib/adapters.js';
import { appendAudit } from './_lib/audit.js';
import { providerById, allowedFieldKeys } from '../shared/providers.js';

const json = (status, body) => new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
});

class HttpError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

async function caller(request) {
    const header = request.headers.get('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) throw new HttpError(401, 'Sign in again.');
    try {
        return await auth().verifyIdToken(token);
    } catch {
        throw new HttpError(401, 'Sign in again.');
    }
}

/** Same rule as firestore.rules: role matrix, plus grants, minus denies. */
async function requireManage(orgId, user) {
    if (typeof orgId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(orgId)) throw new HttpError(400, 'Unknown organisation.');
    const roles = db().collection('orgs').doc(orgId).collection('roles');
    let snap = await roles.doc(user.uid).get();
    if (!snap.exists && user.email) snap = await roles.doc(user.email.toLowerCase()).get();
    if (!snap.exists) throw new HttpError(403, 'You are not a member of this organisation.');
    const role = snap.data();
    if (role.status === 'suspended') throw new HttpError(403, 'Your access is suspended.');
    const allowed = role.role === 'owner' || (role.grants ?? []).includes('settings.manage');
    if (!allowed || (role.denies ?? []).includes('settings.manage')) {
        throw new HttpError(403, 'Only someone who can change org settings can manage connections.');
    }
    return role.role;
}

function cleanSecrets(providerId, input, { requireAll }) {
    const provider = providerById(providerId);
    const out = {};
    for (const key of allowedFieldKeys(providerId)) {
        const value = typeof input?.[key] === 'string' ? input[key].trim() : '';
        if (value.length > 8192) throw new HttpError(400, 'A key is too long.');
        if (value) out[key] = value;
    }
    if (requireAll) {
        const required = provider.fields.filter((f) => !f.optional).map((f) => f.key);
        const missing = required.filter((k) => !out[k]);
        // Paystack accepts either key; the adapter needs at least one.
        if (providerId === 'paystack' && (out.webhookSecret || out.secretKey)) missing.length = 0;
        if (missing.length) throw new HttpError(400, 'Fill in: ' + missing.map((k) => provider.fields.find((f) => f.key === k).label).join(', ') + '.');
    }
    return out;
}

function hookUrl(request, hookId) {
    const base = process.env.TREA_PUBLIC_URL || new URL(request.url).origin;
    return base.replace(/\/$/, '') + '/api/hooks/' + hookId;
}

async function handle(request) {
    const user = await caller(request);
    let body;
    try { body = await request.json(); } catch { throw new HttpError(400, 'Bad request.'); }
    const { orgId } = body ?? {};
    const actorRole = await requireManage(orgId, user);
    const actorEmail = (user.email ?? user.uid).toLowerCase();
    const audit = (action, targetId) => appendAudit(orgId, { action, category: 'governance', actorEmail, actorRole, targetId, detail: 'Keys are stored encrypted and never shown.' });

    const firestore = db();
    const connections = firestore.collection('orgs').doc(orgId).collection('connections');
    const nowMs = Date.now();

    if (request.method === 'POST') {
        const provider = providerById(body.provider);
        if (!provider || !ADAPTERS[provider.id]) throw new HttpError(400, 'That provider is statement import only.');
        // Keys are optional here: most providers show the secret only after
        // the link is pasted in, so the link comes first and keys follow.
        const secrets = cleanSecrets(provider.id, body.secrets, { requireAll: false });
        const hasKeys = Object.keys(secrets).length > 0;
        const hookId = newConnectionId();
        const metaRef = connections.doc();
        const url = hookUrl(request, hookId);
        const batch = firestore.batch();
        batch.create(firestore.collection('connection_secrets').doc(hookId), {
            orgId, connectionId: metaRef.id, provider: provider.id, active: true,
            sealed: seal(secrets, hookId), createdAtMs: nowMs
        });
        batch.create(metaRef, {
            provider: provider.id,
            label: String(body.label ?? '').trim().slice(0, 80) || provider.name,
            hookId, hookUrl: url,
            savedKeys: Object.keys(secrets),
            status: hasKeys ? 'waiting' : 'needs_keys',
            createdBy: user.email ?? user.uid, createdAtMs: nowMs,
            eventCount: 0, recordedCount: 0, rejectedCount: 0,
            lastEventAtMs: null, lastError: null, lastErrorAtMs: null
        });
        await batch.commit();
        await audit(`Connected ${provider.name}`, metaRef.id);
        return json(201, { id: metaRef.id, hookUrl: url });
    }

    const metaRef = connections.doc(String(body.id ?? ''));
    const meta = body.id ? await metaRef.get() : null;
    if (!meta?.exists) throw new HttpError(404, 'That connection no longer exists.');
    const secretRef = firestore.collection('connection_secrets').doc(meta.get('hookId'));

    if (meta.get('status') === 'removed') throw new HttpError(404, 'That connection was removed.');

    if (request.method === 'PATCH') {
        const providerId = meta.get('provider');
        const secrets = cleanSecrets(providerId, body.secrets, { requireAll: true });
        const batch = firestore.batch();
        batch.update(secretRef, { sealed: seal(secrets, meta.get('hookId')), updatedAtMs: nowMs });
        batch.update(metaRef, {
            savedKeys: Object.keys(secrets),
            status: meta.get('lastEventAtMs') ? 'working' : 'waiting',
            lastError: null, lastErrorAtMs: null, keysUpdatedAtMs: nowMs
        });
        await batch.commit();
        await audit(`${(meta.get('savedKeys') ?? []).length ? 'Replaced' : 'Added'} keys for ${providerById(providerId)?.name ?? providerId}`, metaRef.id);
        return json(200, { ok: true });
    }

    if (request.method === 'DELETE') {
        // Entries already recorded stay in the ledger. Only the link and keys go.
        const batch = firestore.batch();
        batch.delete(secretRef);
        batch.update(metaRef, { status: 'removed', removedAtMs: nowMs, removedBy: user.email ?? user.uid, hookUrl: FieldValue.delete() });
        await batch.commit();
        await audit(`Removed the ${providerById(meta.get('provider'))?.name ?? meta.get('provider')} connection. Recorded entries were kept.`, metaRef.id);
        return json(200, { ok: true });
    }

    throw new HttpError(405, 'Method not allowed.');
}

async function wrapped(request) {
    try {
        return await handle(request);
    } catch (error) {
        if (error instanceof HttpError) return json(error.status, { error: error.message });
        console.error('connections failed', error?.message);
        return json(500, { error: 'Something went wrong. Try again.' });
    }
}

export const POST = wrapped;
export const PATCH = wrapped;
export const DELETE = wrapped;
