/**
 * Manage API keys for an org.
 *
 *   POST   /api/keys   { orgId, name, scopes[] }  -> { id, key }   (key shown once)
 *   DELETE /api/keys   { orgId, id }              -> { ok }
 *
 * Auth: Firebase ID token, and the caller needs 'settings.manage' in that org.
 * Every key is read only. See api/_lib/apikeys.js for storage.
 */
import { db } from './_lib/admin.js';
import { json, HttpError, caller, requireManage } from './_lib/http.js';
import { newApiKey, keyLookupId } from './_lib/apikeys.js';
import { appendAudit } from './_lib/audit.js';
import { API_SCOPES, API_SCOPE_IDS } from '../shared/apiScopes.js';

const MAX_ACTIVE_KEYS = 20;
const scopeLabel = (id) => API_SCOPES.find((s) => s.id === id)?.label ?? id;

async function handle(request) {
    const user = await caller(request);
    let body;
    try { body = await request.json(); } catch { throw new HttpError(400, 'Bad request.'); }
    const { orgId } = body ?? {};
    const actorRole = await requireManage(orgId, user, 'manage API keys');
    const actorEmail = (user.email ?? user.uid).toLowerCase();
    const firestore = db();
    const keys = firestore.collection('orgs').doc(orgId).collection('api_keys');
    const nowMs = Date.now();

    if (request.method === 'POST') {
        const name = String(body.name ?? '').trim().slice(0, 60);
        if (!name) throw new HttpError(400, 'Give the key a name, such as the app that will use it.');
        const scopes = [...new Set(Array.isArray(body.scopes) ? body.scopes : [])].filter((s) => API_SCOPE_IDS.includes(s));
        if (!scopes.length) throw new HttpError(400, 'Pick at least one thing the key can read.');

        const active = await keys.where('status', '==', 'active').count().get();
        if (active.data().count >= MAX_ACTIVE_KEYS) throw new HttpError(400, `An organisation can have ${MAX_ACTIVE_KEYS} keys. Revoke one first.`);

        const key = newApiKey();
        const lookupId = keyLookupId(key);
        const metaRef = keys.doc();
        const batch = firestore.batch();
        batch.create(firestore.collection('api_keys').doc(lookupId), {
            orgId, keyId: metaRef.id, scopes, active: true, createdAtMs: nowMs, lastUsedAtMs: 0
        });
        batch.create(metaRef, {
            name, scopes, status: 'active', lookupId,
            hint: key.slice(0, 8) + '…' + key.slice(-4),
            createdBy: actorEmail, createdAtMs: nowMs, lastUsedAtMs: null
        });
        await batch.commit();
        await appendAudit(orgId, {
            action: `Created API key "${name}" (${scopes.map(scopeLabel).join(', ')})`,
            category: 'security', actorEmail, actorRole, targetId: metaRef.id,
            detail: 'Read only. Only a fingerprint of the key is stored.'
        });
        return json(201, { id: metaRef.id, key });
    }

    if (request.method === 'DELETE') {
        const metaRef = keys.doc(String(body.id ?? ''));
        const meta = body.id ? await metaRef.get() : null;
        if (!meta?.exists || meta.get('status') !== 'active') throw new HttpError(404, 'That key was already revoked.');
        const batch = firestore.batch();
        batch.delete(firestore.collection('api_keys').doc(meta.get('lookupId')));
        batch.update(metaRef, { status: 'revoked', revokedAtMs: nowMs, revokedBy: actorEmail });
        await batch.commit();
        await appendAudit(orgId, {
            action: `Revoked API key "${meta.get('name')}"`,
            category: 'security', actorEmail, actorRole, targetId: metaRef.id,
            detail: 'Apps using it lose access straight away.'
        });
        return json(200, { ok: true });
    }

    throw new HttpError(405, 'Method not allowed.');
}

async function wrapped(request) {
    try {
        return await handle(request);
    } catch (error) {
        if (error instanceof HttpError) return json(error.status, { error: error.message });
        console.error('keys failed', error?.message);
        return json(500, { error: 'Something went wrong. Try again.' });
    }
}

export const POST = wrapped;
export const DELETE = wrapped;
