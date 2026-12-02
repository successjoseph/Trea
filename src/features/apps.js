/**
 * Connected apps, browser side: the owner approves, pauses, resumes and
 * answers apps such as Claude or ChatGPT. The server checks the owner role,
 * a recent sign-in where needed, and a passkey for anything that gives power.
 */
import { state } from '../core/state.js';
import { post, freshIdToken, passkeyProof } from './passkeys.js';

const orgId = () => state.session?.orgId;

/* ---------------------------------------------------------- Approval */

/** What an app is asking for (from the ?oauth= link). */
export const describeOauth = (requestId) => post('/api/oauth/request', { requestId });

/**
 * Approve: password (if not entered in the last few minutes), then passkey.
 * Returns the address to send the browser back to, or null if cancelled.
 */
export async function approveOauth(requestId, access) {
    const token = await freshIdToken();
    if (!token) return null;
    const passkey = await passkeyProof('approve:' + requestId);
    if (!passkey) return null;
    const { redirect } = await post('/api/oauth/approve', { requestId, orgId: orgId(), access, passkey }, { token });
    return redirect;
}

export async function denyOauth(requestId) {
    const { redirect } = await post('/api/oauth/deny', { requestId });
    return redirect;
}

/* ----------------------------------------------------------- Control */

export const disconnectApp = (grantId) => post('/api/apps', { action: 'disconnect', orgId: orgId(), grantId });

/** Each returns false if the passkey prompt was cancelled. */
async function withPasskey(purpose, body) {
    const passkey = await passkeyProof(purpose);
    if (!passkey) return false;
    return post('/api/apps', { ...body, orgId: orgId(), passkey });
}

export const resumeApp = (grantId) => withPasskey('resume:' + grantId, { action: 'resume', grantId });
export const unlockApp = (grantId) => withPasskey('unlock:' + grantId, { action: 'unlock', grantId });
export const confirmRequest = (requestId) => withPasskey('confirm:' + requestId, { action: 'confirm', requestId });
export const refuseRequest = (requestId) => post('/api/apps', { action: 'refuse', orgId: orgId(), requestId });

/* ------------------------------------------------------------ Reading */

export const liveGrants = () => (state.appGrants ?? [])
    .filter((g) => g.status !== 'revoked' && g.expiresAtMs > Date.now())
    .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));

const fromKey = (r) => String(r.grantId ?? '').startsWith('key:');

/** Requests waiting for the owner. `from`: 'apps' (connected apps), 'keys' (app keys) or 'all'. */
export const waitingRequests = (from = 'all') => (state.appRequests ?? [])
    .filter((r) => r.status === 'waiting' && r.expiresAtMs > Date.now())
    .filter((r) => from === 'all' || (from === 'keys') === fromKey(r))
    .sort((a, b) => (a.createdAtMs ?? 0) - (b.createdAtMs ?? 0));
