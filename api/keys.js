/**
 * Manage API keys for an org.
 *
 *   POST   /api/keys   { orgId, name, scopes[] }                          -> { id, key }   (key shown once)
 *   POST   /api/keys   { orgId, name, scopes[], access: 'write', id, passkey } read-and-change key
 *   DELETE /api/keys   { orgId, id }                                      -> { ok }
 *
 * Auth: Firebase ID token, and the caller needs 'settings.manage' in that org.
 * A key belongs to the person who made it; the owner can revoke any key, anyone
 * else only their own. A read-and-change key is owner only and needs the
 * owner's passkey, answered for that one key ("key:<orgId>:<id>").
 * See api/_lib/apikeys.js.
 */
import { db } from './_lib/admin.js';
import { json, HttpError, caller, requireManageRole } from './_lib/http.js';
import { newApiKey, keyLookupId } from './_lib/apikeys.js';
import { appendAudit } from './_lib/audit.js';
import { API_SCOPES, API_SCOPE_IDS, KEY_ID_PATTERN } from '../shared/apiScopes.js';
import { verifyPasskey } from './_lib/passkeys.js';
import { MAX_ACTIVE_KEYS, canRevokeKey } from '../shared/apiKeyPolicy.js';

const scopeLabel = (id) => API_SCOPES.find((s) => s.id === id)?.label ?? id;

async function handle(request) {
    const user = await caller(request);
    let body;
    try { body = await request.json(); } catch { throw new HttpError(400, 'Bad request.'); }
    const { orgId } = body ?? {};
    const actor = await requireManageRole(orgId, user, 'manage API keys');
    const actorRole = actor.role;
    const actorEmail = (user.email ?? user.uid).toLowerCase();
    const firestore = db();
    const keys = firestore.collection('orgs').doc(orgId).collection('api_keys');
    const nowMs = Date.now();

    if (request.method === 'POST') {
        const name = String(body.name ?? '').trim().slice(0, 60);
        if (!name) throw new HttpError(400, 'Give the key a name, such as the app that will use it.');
        const scopes = [...new Set(Array.isArray(body.scopes) ? body.scopes : [])].filter((s) => API_SCOPE_IDS.includes(s));
        if (!scopes.length) throw new HttpError(400, 'Pick at least one thing the key can read.');

        const access = body.access === 'write' ? 'write' : 'read';

        const live = await keys.where('status', 'in', ['active', 'paused']).count().get();
        if (live.data().count >= MAX_ACTIVE_KEYS) throw new HttpError(400, `An organisation can have ${MAX_ACTIVE_KEYS} keys. Revoke one first.`);

        let metaRef = keys.doc();
        if (access === 'write') {
            if (actorRole !== 'owner') throw new HttpError(403, 'Only the owner can make a key that can change things.');
            const id = String(body.id ?? '');
            if (!KEY_ID_PATTERN.test(id)) throw new HttpError(400, 'Bad request.');
            await verifyPasskey(user.uid, body.passkey, `key:${orgId}:${id}`, request);
            metaRef = keys.doc(id);
        }

        const key = newApiKey();
        const lookupId = keyLookupId(key);
        const batch = firestore.batch();
        batch.create(firestore.collection('api_keys').doc(lookupId), {
            orgId, keyId: metaRef.id, scopes, access, active: true, createdByUid: user.uid, createdAtMs: nowMs, lastUsedAtMs: 0
        });
        batch.create(metaRef, {
            name, scopes, access, status: 'active', lookupId,
            hint: key.slice(0, 8) + '…' + key.slice(-4),
            createdBy: actorEmail, createdByUid: user.uid, createdAtMs: nowMs, lastUsedAtMs: null
        });
        await batch.commit();
        await appendAudit(orgId, {
            action: `Created API key "${name}" (${access === 'write' ? 'read and change; reads ' : ''}${scopes.map(scopeLabel).join(', ')})`,
            category: 'security', actorEmail, actorRole, targetId: metaRef.id,
            detail: access === 'write'
                ? 'Read and change, confirmed with a passkey. Sensitive steps still need a passkey each time. Works while its maker is the owner. Only a fingerprint of the key is stored.'
                : 'Read only. Works while its maker can manage settings. Only a fingerprint of the key is stored.'
        });
        return json(201, { id: metaRef.id, key });
    }

    if (request.method === 'DELETE') {
        const metaRef = keys.doc(String(body.id ?? ''));
        const meta = body.id ? await metaRef.get() : null;
        if (!meta?.exists || !['active', 'paused'].includes(meta.get('status'))) throw new HttpError(404, 'That key was already revoked.');
        if (!canRevokeKey({ uid: user.uid, email: user.email, role: actor }, meta.data())) {
            throw new HttpError(403, 'Only the owner or the person who made this key can revoke it.');
        }
        const batch = firestore.batch();
        batch.delete(firestore.collection('api_keys').doc(meta.get('lookupId')));
        batch.update(metaRef, { status: 'revoked', revokedAtMs: nowMs, revokedBy: actorEmail, sensitiveUntilMs: 0 });
        await batch.commit();
        // Anything the key asked the owner to confirm is refused.
        const waiting = await firestore.collection('orgs').doc(orgId).collection('app_requests')
            .where('grantId', '==', 'key:' + metaRef.id).where('status', '==', 'waiting').get();
        await Promise.all(waiting.docs.map((d) => d.ref.update({ status: 'refused', answeredAtMs: nowMs, answeredBy: actorEmail, error: 'The key was revoked.' })));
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
