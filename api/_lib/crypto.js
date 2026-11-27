/**
 * Secret storage. Provider secrets are sealed with AES-256-GCM before they
 * reach Firestore. The key comes from env TREA_SECRETS_KEY (32 bytes, base64
 * or hex) and never leaves the server.
 */
import crypto from 'node:crypto';

function key() {
    const raw = process.env.TREA_SECRETS_KEY;
    if (!raw) throw new Error('TREA_SECRETS_KEY is not set');
    const buf = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
    if (buf.length !== 32) throw new Error('TREA_SECRETS_KEY must be 32 bytes');
    return buf;
}

/** Seal a plain object. Returns a string safe to store. */
export function seal(obj, aad = '') {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
    if (aad) cipher.setAAD(Buffer.from(aad));
    const body = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join('.');
}

/** Open a sealed string. Throws if it was tampered with or the key is wrong. */
export function open(sealed, aad = '') {
    const [version, iv, tag, body] = String(sealed).split('.');
    if (version !== 'v1') throw new Error('unknown secret format');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
    if (aad) decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    const text = Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8');
    return JSON.parse(text);
}

/** Unguessable id for a webhook link: 24 random bytes, URL safe. */
export function newConnectionId() {
    return crypto.randomBytes(24).toString('base64url');
}

/** A strong value for providers where the owner chooses the secret. */
export function generateSecret() {
    return crypto.randomBytes(32).toString('base64url');
}

export function sha256(text) {
    return crypto.createHash('sha256').update(text).digest('hex');
}
