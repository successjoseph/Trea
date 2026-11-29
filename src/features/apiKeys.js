/**
 * API keys, browser side. Keys are created on the server (/api/keys) and shown
 * once. The browser only ever sees each key's name, permissions and last use.
 */
import { auth } from '../core/fb.js';
import { state } from '../core/state.js';

async function call(method, body) {
    if (state.session?.demo) throw new Error('API keys need a real organisation, not the demo.');
    const user = auth.currentUser;
    if (!user) throw new Error('Sign in again.');
    const token = await user.getIdToken();
    let res;
    try {
        res = await fetch('/api/keys', {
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

export const createApiKey = (name, scopes) => call('POST', { name, scopes });
export const revokeApiKey = (id) => call('DELETE', { id });

/** Where other apps reach Trea. The dev server proxies /api, so show the live address there. */
export function publicOrigin() {
    const { hostname, origin } = window.location;
    return hostname === 'localhost' || hostname === '127.0.0.1' ? 'https://trea-ten.vercel.app' : origin;
}
