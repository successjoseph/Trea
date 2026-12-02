/**
 * API keys let another app read one org's figures.
 *
 * Only a sha256 of the key is stored, so a database leak does not leak usable
 * keys. The key itself is shown once, when it is created.
 *
 *   api_keys/{sha256(key)}          routing: orgId, keyId, scopes, maker. No client access.
 *   orgs/{org}/api_keys/{keyId}     name, scopes, maker, last used. The owner reads
 *                                   all; anyone else who can manage settings, their own.
 *
 * A key works only while the person who made it is still an active member who
 * can manage settings (shared/apiKeyPolicy.js). That is checked on every request.
 *
 * A read-and-change key (access "write") is made by the owner with a passkey
 * and works like a connected app: same tools, same owner requests for
 * sensitive steps, same automatic pause. Its pause state, 5-minute window and
 * counters live on its own document.
 */
import crypto from 'node:crypto';
import { db, auth } from './admin.js';
import { sha256 } from './crypto.js';
import { API_KEY_PATTERN } from '../../shared/apiScopes.js';
import { keyHolderProblem, writeKeyProblem } from '../../shared/apiKeyPolicy.js';

const USAGE_WRITE_GAP_MS = 60 * 1000;

export class AuthError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

export function newApiKey() {
    return 'trea_sk_' + crypto.randomBytes(32).toString('base64url');
}

export const keyLookupId = (key) => sha256('api-key:' + key);

/** The key from "Authorization: Bearer trea_sk_..." or "x-api-key". */
export function keyFrom(request) {
    const header = request.headers.get('authorization') ?? '';
    const key = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : (request.headers.get('x-api-key') ?? '').trim();
    return key || null;
}

/**
 * The role document of the person who made the key, or null. Keys made before
 * keys were tied to people carry only the maker's email: find them by it once,
 * then store their uid on the key.
 */
async function makerRole(firestore, routing) {
    const { orgId, keyId } = routing.data();
    const roles = firestore.collection('orgs').doc(orgId).collection('roles');
    let uid = routing.get('createdByUid');
    if (!uid) {
        const meta = await firestore.doc(`orgs/${orgId}/api_keys/${keyId}`).get();
        const email = String(meta.get('createdBy') ?? '').toLowerCase();
        if (!email) return null;
        const found = await roles.where('email', '==', email).limit(1).get();
        if (!found.empty) uid = found.docs[0].id;
        else {
            // Role documents without an email field: find the sign-in account.
            const account = await auth().getUserByEmail(email).catch(() => null);
            if (account && (await roles.doc(account.uid).get()).exists) uid = account.uid;
            else {
                // Very old orgs keyed roles by email.
                const legacy = await roles.doc(email).get();
                return legacy.exists ? legacy.data() : null;
            }
        }
        await Promise.all([
            routing.ref.update({ createdByUid: uid }),
            meta.ref.update({ createdByUid: uid })
        ]).catch(() => {});
    }
    const role = await roles.doc(uid).get();
    return role.exists ? role.data() : null;
}

/** Returns the call context ({ kind: 'key', orgId, keyId, scopes, access, ... }) or throws AuthError. */
export async function authenticate(request) {
    const key = keyFrom(request);
    if (!key) throw new AuthError(401, 'Add your Trea API key as "Authorization: Bearer trea_sk_...".');
    if (!API_KEY_PATTERN.test(key)) throw new AuthError(401, 'That is not a Trea API key.');

    const firestore = db();
    const snap = await firestore.collection('api_keys').doc(keyLookupId(key)).get();
    if (!snap.exists || snap.get('active') !== true) throw new AuthError(401, 'This API key was revoked or does not exist.');
    const { orgId, keyId, scopes = [], lastUsedAtMs = 0, access = 'read' } = snap.data();
    const writes = access === 'write';

    const maker = await makerRole(firestore, snap);
    const problem = writes ? writeKeyProblem(maker) : keyHolderProblem(maker);
    if (problem) throw new AuthError(403, problem + ' Make a new key.');

    let ctx = { kind: 'key', orgId, keyId, scopes, access: 'read' };
    if (writes) {
        const meta = (await firestore.doc(`orgs/${orgId}/api_keys/${keyId}`).get()).data();
        if (!meta || meta.status === 'revoked') throw new AuthError(401, 'This API key was revoked or does not exist.');
        if (meta.status === 'paused') {
            throw new AuthError(403, `Trea paused this key: ${meta.pausedReason ?? 'unusual activity'}. The owner can resume it in Trea, Settings, App keys.`);
        }
        ctx = {
            ...ctx,
            access: 'write',
            scopes: [...scopes, 'app.write'],
            grantId: 'key:' + keyId,
            appName: meta.name,
            actor: 'key:' + String(meta.name ?? 'Key').slice(0, 60),
            sensitiveUntilMs: Number(meta.sensitiveUntilMs) || 0,
            ownerEmail: meta.createdBy ?? null
        };
    }

    const nowMs = Date.now();
    if (nowMs - Number(lastUsedAtMs) > USAGE_WRITE_GAP_MS) {
        // Throttled so a busy app does not turn every read into a write.
        await Promise.all([
            snap.ref.update({ lastUsedAtMs: nowMs }),
            firestore.doc(`orgs/${orgId}/api_keys/${keyId}`).set({ lastUsedAtMs: nowMs }, { merge: true })
        ]).catch(() => {});
    }
    return ctx;
}
