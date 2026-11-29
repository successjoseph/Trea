/**
 * API keys let another app read one org's figures.
 *
 * Only a sha256 of the key is stored, so a database leak does not leak usable
 * keys. The key itself is shown once, when it is created.
 *
 *   api_keys/{sha256(key)}          routing: orgId, keyId, scopes. No client access.
 *   orgs/{org}/api_keys/{keyId}     name, scopes, last used. settings.manage can read.
 */
import crypto from 'node:crypto';
import { db } from './admin.js';
import { sha256 } from './crypto.js';
import { API_KEY_PATTERN } from '../../shared/apiScopes.js';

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

/** Returns { orgId, keyId, scopes } or throws AuthError. */
export async function authenticate(request) {
    const key = keyFrom(request);
    if (!key) throw new AuthError(401, 'Add your Trea API key as "Authorization: Bearer trea_sk_...".');
    if (!API_KEY_PATTERN.test(key)) throw new AuthError(401, 'That is not a Trea API key.');

    const firestore = db();
    const snap = await firestore.collection('api_keys').doc(keyLookupId(key)).get();
    if (!snap.exists || snap.get('active') !== true) throw new AuthError(401, 'This API key was revoked or does not exist.');
    const { orgId, keyId, scopes = [], lastUsedAtMs = 0 } = snap.data();

    const nowMs = Date.now();
    if (nowMs - Number(lastUsedAtMs) > USAGE_WRITE_GAP_MS) {
        // Throttled so a busy app does not turn every read into a write.
        await Promise.all([
            snap.ref.update({ lastUsedAtMs: nowMs }),
            firestore.doc(`orgs/${orgId}/api_keys/${keyId}`).set({ lastUsedAtMs: nowMs }, { merge: true })
        ]).catch(() => {});
    }
    return { orgId, keyId, scopes };
}
