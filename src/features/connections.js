/**
 * Payment connections, browser side. All writes go through /api/connections
 * so provider keys are sealed on the server and never stored in the browser.
 */
import { auth } from '../core/fb.js';
import { state } from '../core/state.js';

async function call(method, body) {
    if (state.session?.demo) throw new Error('Connections need a real organisation, not the demo.');
    const user = auth.currentUser;
    if (!user) throw new Error('Sign in again.');
    const token = await user.getIdToken();
    let res;
    try {
        res = await fetch('/api/connections', {
            method,
            headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
            body: JSON.stringify({ orgId: state.session.orgId, ...body })
        });
    } catch {
        throw new Error('Could not reach Trea. Check your connection.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.');
    return data;
}

export const createConnection = (provider, label) => call('POST', { provider, label });
export const saveConnectionKeys = (id, secrets) => call('PATCH', { id, secrets });
export const removeConnection = (id) => call('DELETE', { id });

/** A strong random value for providers where the owner picks the secret. */
export function generateSecret() {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
