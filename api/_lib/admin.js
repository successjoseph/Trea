/**
 * firebase-admin, initialised once per warm function.
 * Credentials come from env FIREBASE_SERVICE_ACCOUNT (the service account
 * JSON, raw or base64). The admin SDK bypasses Firestore rules, so every
 * write here must do its own checks.
 */
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';

function credentials() {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT is not set');
    const text = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    return JSON.parse(text);
}

function app() {
    return getApps()[0] ?? initializeApp({ credential: cert(credentials()) });
}

export const db = () => getFirestore(app());
export const auth = () => getAuth(app());
export { FieldValue };
