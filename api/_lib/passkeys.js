/**
 * Passkeys (WebAuthn) for the owner's sensitive steps: approving an app,
 * confirming an app's sensitive request, resuming a paused app.
 *
 *   users/{uid}/passkeys/{credentialId}   public key, counter, name. Server only.
 *   webauthn_challenges/{uid}             the one open challenge, its purpose
 *                                         and expiry. Used once, then deleted.
 *
 * A challenge is bound to a purpose (for example "approve:<requestId>"), so a
 * passkey answer given for one thing can never be replayed for another.
 */
import {
    generateRegistrationOptions, verifyRegistrationResponse,
    generateAuthenticationOptions, verifyAuthenticationResponse
} from '@simplewebauthn/server';
import { db } from './admin.js';
import { HttpError } from './http.js';

const CHALLENGE_MS = 5 * 60 * 1000;
export const MAX_PASSKEYS = 10;
const RP_NAME = 'Trea';

/** Origins the app is served from. TREA_APP_ORIGINS adds more (comma separated). */
function allowedOrigin(origin, request) {
    if (!origin) return false;
    let url;
    try { url = new URL(origin); } catch { return false; }
    const extra = String(process.env.TREA_APP_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    if (extra.includes(url.origin)) return true;
    if (url.origin === new URL(request.url).origin) return true;
    return url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
}

/** The address passkeys belong to. TREA_RP_ID overrides it (for a custom domain). */
export const LIVE_RP_ID = () => String(process.env.TREA_RP_ID ?? '').trim() || 'trea-ten.vercel.app';

/**
 * The relying party for this request. Every Trea address uses the live one, so
 * a passkey saved in a password manager works from the live site, previews and
 * extra addresses alike (other addresses are listed at /.well-known/webauthn).
 * Local development keeps its own.
 */
export function relyingParty(request) {
    const origin = request.headers.get('origin') ?? '';
    if (!allowedOrigin(origin, request)) throw new HttpError(403, 'Open Trea from its own address to use a passkey.');
    const host = new URL(origin).hostname;
    if (host === 'localhost' || host === '127.0.0.1') return { origin, rpID: host };
    return { origin, rpID: LIVE_RP_ID() };
}

/** Other addresses allowed to use the live passkeys (WebAuthn related origins). */
export function relatedOrigins() {
    return String(process.env.TREA_APP_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

const passkeys = (uid) => db().collection('users').doc(uid).collection('passkeys');
const challengeRef = (uid) => db().collection('webauthn_challenges').doc(uid);

export async function listPasskeys(uid) {
    const snap = await passkeys(uid).get();
    return snap.docs.map((d) => {
        const p = d.data();
        return { id: d.id, name: p.name, createdAtMs: p.createdAtMs, lastUsedAtMs: p.lastUsedAtMs ?? null, backedUp: Boolean(p.backedUp) };
    }).sort((a, b) => a.createdAtMs - b.createdAtMs);
}

export async function hasPasskey(uid) {
    const snap = await passkeys(uid).limit(1).get();
    return !snap.empty;
}

async function saveChallenge(uid, challenge, kind, purpose, rpID) {
    await challengeRef(uid).set({ challenge, kind, purpose, rpID, expiresAtMs: Date.now() + CHALLENGE_MS });
}

/** Read and delete the open challenge. Throws unless it matches what is expected. */
async function takeChallenge(uid, kind, purpose) {
    const firestore = db();
    return firestore.runTransaction(async (t) => {
        const snap = await t.get(challengeRef(uid));
        if (!snap.exists) throw new HttpError(400, 'That passkey request has expired. Try again.');
        t.delete(challengeRef(uid));
        const c = snap.data();
        if (c.kind !== kind || c.purpose !== purpose || Date.now() > c.expiresAtMs) {
            throw new HttpError(400, 'That passkey request has expired. Try again.');
        }
        return c;
    });
}

export async function registrationOptions(uid, user, request) {
    const { rpID } = relyingParty(request);
    const existing = await passkeys(uid).get();
    if (existing.size >= MAX_PASSKEYS) throw new HttpError(400, `You can keep ${MAX_PASSKEYS} passkeys. Remove one first.`);
    const options = await generateRegistrationOptions({
        rpName: RP_NAME,
        rpID,
        userName: user.email ?? uid,
        userDisplayName: user.name ?? user.email ?? 'Trea user',
        userID: new TextEncoder().encode(uid),
        attestationType: 'none',
        excludeCredentials: existing.docs.map((d) => ({ id: d.id, transports: d.get('transports') ?? undefined })),
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' }
    });
    await saveChallenge(uid, options.challenge, 'register', 'register', rpID);
    return options;
}

export async function finishRegistration(uid, response, name, request) {
    const { origin, rpID } = relyingParty(request);
    const c = await takeChallenge(uid, 'register', 'register');
    let result;
    try {
        result = await verifyRegistrationResponse({
            response, expectedChallenge: c.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true
        });
    } catch {
        throw new HttpError(400, 'That passkey could not be checked. Try again.');
    }
    if (!result.verified || !result.registrationInfo) throw new HttpError(400, 'That passkey could not be checked. Try again.');
    const { credential, credentialBackedUp, credentialDeviceType } = result.registrationInfo;
    const nowMs = Date.now();
    const label = String(name ?? '').trim().slice(0, 40) || 'Passkey';
    await passkeys(uid).doc(credential.id).set({
        publicKey: Buffer.from(credential.publicKey).toString('base64url'),
        counter: credential.counter ?? 0,
        transports: credential.transports ?? [],
        deviceType: credentialDeviceType ?? null,
        backedUp: Boolean(credentialBackedUp),
        rpID,
        name: label,
        createdAtMs: nowMs,
        lastUsedAtMs: null
    });
    return { id: credential.id, name: label };
}

/** Options to sign in with a passkey for one purpose. */
export async function authenticationOptions(uid, purpose, request) {
    const { rpID } = relyingParty(request);
    const existing = await passkeys(uid).get();
    if (existing.empty) throw new HttpError(400, 'Add a passkey in Settings first.');
    const options = await generateAuthenticationOptions({
        rpID,
        userVerification: 'required',
        allowCredentials: existing.docs.map((d) => ({ id: d.id, transports: d.get('transports') ?? undefined }))
    });
    await saveChallenge(uid, options.challenge, 'auth', purpose, rpID);
    return options;
}

/**
 * Check a passkey answer for `purpose`. Throws an HttpError if it is missing,
 * stale, for something else, or does not verify. Returns the passkey's name.
 */
export async function verifyPasskey(uid, response, purpose, request) {
    if (!response || typeof response !== 'object' || typeof response.id !== 'string') {
        throw new HttpError(400, 'Confirm with your passkey.');
    }
    const { origin, rpID } = relyingParty(request);
    const c = await takeChallenge(uid, 'auth', purpose);
    const ref = passkeys(uid).doc(response.id);
    const snap = await ref.get();
    if (!snap.exists) throw new HttpError(400, 'That passkey is not on your account.');
    const p = snap.data();
    let result;
    try {
        result = await verifyAuthenticationResponse({
            response,
            expectedChallenge: c.challenge,
            expectedOrigin: origin,
            expectedRPID: rpID,
            requireUserVerification: true,
            credential: {
                id: snap.id,
                publicKey: new Uint8Array(Buffer.from(p.publicKey, 'base64url')),
                counter: p.counter ?? 0,
                transports: p.transports ?? undefined
            }
        });
    } catch {
        throw new HttpError(400, 'That passkey could not be checked. Try again.');
    }
    if (!result.verified) throw new HttpError(400, 'That passkey could not be checked. Try again.');
    await ref.update({ counter: result.authenticationInfo.newCounter ?? p.counter ?? 0, lastUsedAtMs: Date.now() });
    return p.name;
}

export async function removePasskey(uid, id) {
    const ref = passkeys(uid).doc(String(id ?? ''));
    const snap = id ? await ref.get() : null;
    if (!snap?.exists) throw new HttpError(404, 'That passkey was already removed.');
    await ref.delete();
    return snap.get('name');
}

export async function renamePasskey(uid, id, name) {
    const ref = passkeys(uid).doc(String(id ?? ''));
    const snap = id ? await ref.get() : null;
    if (!snap?.exists) throw new HttpError(404, 'That passkey no longer exists.');
    const label = String(name ?? '').trim().slice(0, 40);
    if (!label) throw new HttpError(400, 'Give the passkey a name.');
    await ref.update({ name: label });
}
