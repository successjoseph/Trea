/**
 * Passkeys and fresh sign-in, browser side.
 *
 * Sensitive steps need two things: the password (or sign-in provider) entered
 * in the last 5 minutes, and a passkey. The server checks both: the first from
 * the ID token's sign-in time, the second from the passkey answer.
 */
import { startRegistration, startAuthentication, browserSupportsWebAuthn } from '@simplewebauthn/browser';
import {
    auth, EmailAuthProvider, reauthenticateWithCredential, reauthenticateWithPopup, GoogleAuthProvider
} from '../core/fb.js';
import { state } from '../core/state.js';
import { formDialog } from '../ui/toast.js';
import { emit, EVENTS } from '../core/bus.js';

const FRESH_MS = 4.5 * 60 * 1000;

/** The browser's own reason a passkey step failed, in a short sentence. */
function reason(error) {
    const text = String(error?.message ?? '').trim();
    return text ? text.replace(/\.?$/, '.') : 'the browser gave no reason.';
}

export const passkeysSupported = () => browserSupportsWebAuthn();

/** POST to a Trea endpoint as the signed-in person. */
export async function post(path, body, { token } = {}) {
    if (state.session?.demo) throw new Error('This needs a real organisation, not the demo.');
    const user = auth.currentUser;
    if (!user) throw new Error('Sign in again.');
    const idToken = token ?? await user.getIdToken();
    let res;
    try {
        res = await fetch(path, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: 'Bearer ' + idToken },
            body: JSON.stringify(body ?? {})
        });
    } catch {
        throw new Error('Could not reach Trea. Check your connection.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.');
    return data;
}

/**
 * An ID token from a sign-in in the last few minutes. Asks for the password
 * (or the Google account) again when the last one is older.
 * Returns null if the person cancels.
 */
export async function freshIdToken() {
    const user = auth.currentUser;
    if (!user) throw new Error('Sign in again.');
    const result = await user.getIdTokenResult();
    const signedInAt = Date.parse(result.authTime);
    if (Date.now() - signedInAt < FRESH_MS) return result.token;

    const usesPassword = user.providerData?.some((p) => p.providerId === 'password');
    if (usesPassword) {
        const v = await formDialog({
            title: 'Enter your password',
            submitLabel: 'Continue',
            fields: [{ name: 'password', label: 'Password', type: 'password', required: true, hint: user.email ?? '' }]
        });
        if (!v) return null;
        try {
            await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, v.password));
        } catch (error) {
            if (error?.code === 'auth/wrong-password' || error?.code === 'auth/invalid-credential') throw new Error('That password is not right.');
            if (error?.code === 'auth/too-many-requests') throw new Error('Too many tries. Wait a few minutes and try again.');
            throw new Error('Could not check your password. Try again.');
        }
    } else {
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        try {
            await reauthenticateWithPopup(user, provider);
        } catch (error) {
            if (error?.code === 'auth/popup-closed-by-user' || error?.code === 'auth/cancelled-popup-request') return null;
            throw new Error('Could not confirm it is you. Try again.');
        }
    }
    return user.getIdToken(true);
}

export const listPasskeys = async () => (await post('/api/passkeys', { action: 'list' })).passkeys;

let loading = null;

/** Load the person's passkeys into state once, then on refresh. */
export function refreshPasskeys() {
    if (state.session?.demo) {
        state.passkeys = [];
        emit(EVENTS.PASSKEYS_CHANGED);
        return Promise.resolve();
    }
    loading ??= listPasskeys()
        .then((list) => { state.passkeys = list; })
        .catch(() => { state.passkeys = state.passkeys ?? []; state.passkeysError = true; })
        .finally(() => { loading = null; emit(EVENTS.PASSKEYS_CHANGED); });
    return loading;
}

export function ensurePasskeys() {
    if (state.passkeys === null && !loading) refreshPasskeys();
}

/** Create a passkey, saved by the password manager or device. Returns its name, or null if cancelled. */
export async function addPasskey(name) {
    if (!passkeysSupported()) throw new Error('This browser cannot use passkeys.');
    const token = await freshIdToken();
    if (!token) return null;
    const options = await post('/api/passkeys', { action: 'register-options' }, { token });
    let response;
    try {
        response = await startRegistration({ optionsJSON: options });
    } catch (error) {
        if (error?.name === 'NotAllowedError' || error?.name === 'AbortError') return null;
        if (error?.name === 'InvalidStateError') return { alreadySaved: true };
        throw new Error('The passkey was not created: ' + reason(error));
    }
    const saved = await post('/api/passkeys', { action: 'register', response, name }, { token });
    return { name: saved.name };
}

export const renamePasskey = (id, name) => post('/api/passkeys', { action: 'rename', id, name });

export async function removePasskey(id) {
    const token = await freshIdToken();
    if (!token) return false;
    await post('/api/passkeys', { action: 'remove', id }, { token });
    return true;
}

/** Ask for a passkey for one purpose. Returns the answer to send, or null if cancelled. */
export async function passkeyProof(purpose) {
    if (!passkeysSupported()) throw new Error('This browser cannot use passkeys.');
    const options = await post('/api/passkeys', { action: 'auth-options', purpose });
    try {
        return await startAuthentication({ optionsJSON: options });
    } catch (error) {
        if (error?.name === 'NotAllowedError' || error?.name === 'AbortError') return null;
        throw new Error('Your passkey was not accepted: ' + reason(error));
    }
}
