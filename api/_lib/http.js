/**
 * Shared request helpers for the signed-in API (Firebase ID token callers).
 */
import { db, auth } from './admin.js';

export const json = (status, body, headers = {}) => new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers }
});

export class HttpError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

/** The signed-in Firebase user behind "Authorization: Bearer <ID token>". */
export async function caller(request) {
    const header = request.headers.get('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) throw new HttpError(401, 'Sign in again.');
    try {
        return await auth().verifyIdToken(token);
    } catch {
        throw new HttpError(401, 'Sign in again.');
    }
}

/** How long a fresh password sign-in counts as "just entered" for sensitive steps. */
export const RECENT_SIGN_IN_MS = 5 * 60 * 1000;

/** The caller signed in (typed their password, or used their sign-in provider) in the last 5 minutes. */
export function requireRecentSignIn(user) {
    const at = Number(user.auth_time) * 1000;
    if (!Number.isFinite(at) || Date.now() - at > RECENT_SIGN_IN_MS) {
        throw new HttpError(401, 'Enter your password again to continue.');
    }
}

function checkOrgId(orgId) {
    if (typeof orgId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(orgId)) throw new HttpError(400, 'Unknown organisation.');
}

/** Only the owner. Returns the role document. */
export async function requireOwner(orgId, user, what = 'do that') {
    checkOrgId(orgId);
    const snap = await db().collection('orgs').doc(orgId).collection('roles').doc(user.uid).get();
    const role = snap.exists ? snap.data() : null;
    if (!role || role.status === 'suspended' || role.role !== 'owner') throw new HttpError(403, `Only the owner can ${what}.`);
    return role;
}

/** Same rule as firestore.rules.v3: role matrix, plus grants, minus denies. Returns the role name. */
export async function requireManage(orgId, user, what = 'manage connections') {
    return (await requireManageRole(orgId, user, what)).role;
}

/** As requireManage, but returns the whole role document. */
export async function requireManageRole(orgId, user, what = 'manage connections') {
    if (typeof orgId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(orgId)) throw new HttpError(400, 'Unknown organisation.');
    const roles = db().collection('orgs').doc(orgId).collection('roles');
    let snap = await roles.doc(user.uid).get();
    if (!snap.exists && user.email) snap = await roles.doc(user.email.toLowerCase()).get();
    if (!snap.exists) throw new HttpError(403, 'You are not a member of this organisation.');
    const role = snap.data();
    if (role.status === 'suspended') throw new HttpError(403, 'Your access is suspended.');
    const allowed = role.role === 'owner' || (role.grants ?? []).includes('settings.manage');
    if (!allowed || (role.denies ?? []).includes('settings.manage')) {
        throw new HttpError(403, `Only someone who can change org settings can ${what}.`);
    }
    return role;
}
