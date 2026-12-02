/**
 * Apps the owner has approved (Claude, ChatGPT and other MCP clients).
 *
 * The approval belongs to the app, never to the agent inside it, and lasts
 * 30 days. The app holds two tokens:
 *   access  trea_at_...  1 hour. Sent on every call.
 *   refresh trea_rt_...  swapped for a new pair; the old one stops working.
 * Neither outlives the approval.
 *
 *   orgs/{org}/app_grants/{grantId}   the approval: app, access, status, expiry,
 *                                     the 5-minute window for sensitive steps,
 *                                     and the activity counters. Owner reads.
 *   orgs/{org}/app_requests/{id}      sensitive steps waiting for the owner.
 *   app_tokens/{sha256(token)}        routing for tokens. Server only.
 *
 * Suspicious activity pauses the approval: too many calls, many failures, or
 * an amount far above normal. A paused app gets nothing until the owner
 * resumes it with a passkey. A call from a new country is noted, not paused,
 * because these apps run in other countries' clouds.
 */
import crypto from 'node:crypto';
import { db } from './admin.js';
import { sha256 } from './crypto.js';
import { appendAudit } from './audit.js';
import { API_SCOPE_IDS } from '../../shared/apiScopes.js';
import { authenticate, keyFrom } from './apikeys.js';

export const GRANT_DAYS = 30;
export const GRANT_MS = GRANT_DAYS * 24 * 60 * 60 * 1000;
export const ACCESS_MS = 60 * 60 * 1000;
export const SENSITIVE_MS = 5 * 60 * 1000;
export const REQUEST_MS = 24 * 60 * 60 * 1000;

/** Limits inside one 10-minute window before the app is paused. */
export const WATCH = { windowMs: 10 * 60 * 1000, reads: 600, writes: 60, errors: 20 };

export const ACCESS_TOKEN = /^trea_at_[A-Za-z0-9_-]{43}$/;
export const REFRESH_TOKEN = /^trea_rt_[A-Za-z0-9_-]{43}$/;

export class AppAuthError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

const random = () => crypto.randomBytes(32).toString('base64url');
export const tokenId = (token) => sha256('app-token:' + token);

export const grantRef = (orgId, grantId) => db().collection('orgs').doc(orgId).collection('app_grants').doc(grantId);
/**
 * The document that holds a caller's pause state, 5-minute window and
 * counters: an app's approval, or a read-and-change key ("key:<keyId>").
 */
export const holderRef = (orgId, grantId) => String(grantId).startsWith('key:')
    ? db().collection('orgs').doc(orgId).collection('api_keys').doc(String(grantId).slice(4))
    : grantRef(orgId, grantId);

export const requestsOf = (orgId) => db().collection('orgs').doc(orgId).collection('app_requests');

/** What an approval lets the app call. */
export function scopesFor(access) {
    return access === 'write' ? [...API_SCOPE_IDS, 'app.write'] : [...API_SCOPE_IDS];
}

export const appActor = (grant) => 'app:' + String(grant.appName ?? 'App').slice(0, 60);

/** Issue a new access and refresh token for a grant. */
export async function issueTokens(orgId, grantId, clientId, grantExpiresAtMs, nowMs = Date.now()) {
    const access = 'trea_at_' + random();
    const refresh = 'trea_rt_' + random();
    const accessExpires = Math.min(nowMs + ACCESS_MS, grantExpiresAtMs);
    const batch = db().batch();
    const tokens = db().collection('app_tokens');
    batch.create(tokens.doc(tokenId(access)), { kind: 'access', orgId, grantId, clientId, expiresAtMs: accessExpires, createdAtMs: nowMs });
    batch.create(tokens.doc(tokenId(refresh)), { kind: 'refresh', orgId, grantId, clientId, expiresAtMs: grantExpiresAtMs, createdAtMs: nowMs });
    await batch.commit();
    return { access, refresh, expiresIn: Math.max(1, Math.floor((accessExpires - nowMs) / 1000)) };
}

/** Swap a refresh token for a new pair. The old refresh token is used up. */
export async function refreshTokens(refresh, clientId) {
    if (!REFRESH_TOKEN.test(String(refresh ?? ''))) throw new AppAuthError(400, 'invalid_grant');
    const firestore = db();
    const ref = firestore.collection('app_tokens').doc(tokenId(refresh));
    const row = await firestore.runTransaction(async (t) => {
        const snap = await t.get(ref);
        if (!snap.exists) return null;
        t.delete(ref);
        return snap.data();
    });
    const nowMs = Date.now();
    if (!row || row.kind !== 'refresh' || row.clientId !== clientId || nowMs > row.expiresAtMs) throw new AppAuthError(400, 'invalid_grant');
    const grant = (await grantRef(row.orgId, row.grantId).get()).data();
    if (!grant || grant.status === 'revoked' || nowMs > grant.expiresAtMs) throw new AppAuthError(400, 'invalid_grant');
    const tokens = await issueTokens(row.orgId, row.grantId, clientId, grant.expiresAtMs, nowMs);
    return { ...tokens, scope: grant.access === 'write' ? 'trea.read trea.write' : 'trea.read' };
}

/** Remove every token an approval has. */
export async function dropTokens(grantId) {
    const firestore = db();
    const snap = await firestore.collection('app_tokens').where('grantId', '==', grantId).get();
    for (let i = 0; i < snap.docs.length; i += 400) {
        const batch = firestore.batch();
        for (const d of snap.docs.slice(i, i + 400)) batch.delete(d.ref);
        await batch.commit();
    }
}

/**
 * The approval behind "Authorization: Bearer trea_at_...". Returns the call
 * context, the same shape an API key gives plus the app's details.
 */
export async function authenticateApp(request, token) {
    if (!ACCESS_TOKEN.test(token)) throw new AppAuthError(401, 'That is not a Trea app token.');
    const nowMs = Date.now();
    const row = (await db().collection('app_tokens').doc(tokenId(token)).get()).data();
    if (!row || row.kind !== 'access' || nowMs > row.expiresAtMs) throw new AppAuthError(401, 'This app token has expired. The app should refresh it.');
    const ref = grantRef(row.orgId, row.grantId);
    const grant = (await ref.get()).data();
    if (!grant || grant.status === 'revoked') throw new AppAuthError(401, 'This app was disconnected from Trea.');
    if (nowMs > grant.expiresAtMs) throw new AppAuthError(401, `This app's approval ended after ${GRANT_DAYS} days. Approve it again in Trea.`);
    if (grant.status === 'paused') {
        throw new AppAuthError(403, `Trea paused this app: ${grant.pausedReason ?? 'unusual activity'}. The owner can resume it in Trea, Settings, Connected apps.`);
    }
    const ctx = {
        kind: 'app',
        orgId: row.orgId,
        grantId: row.grantId,
        clientId: row.clientId,
        appName: grant.appName,
        actor: appActor(grant),
        access: grant.access,
        scopes: scopesFor(grant.access),
        sensitiveUntilMs: Number(grant.sensitiveUntilMs) || 0,
        ownerEmail: grant.approvedBy ?? null
    };
    await noteCountry(ctx, grant, request.headers.get('x-vercel-ip-country'));
    return ctx;
}

async function noteCountry(ctx, grant, country) {
    const c = String(country ?? '').toUpperCase().slice(0, 2);
    if (!/^[A-Z]{2}$/.test(c) || c === grant.lastCountry) return;
    await grantRef(ctx.orgId, ctx.grantId).update({ lastCountry: c }).catch(() => {});
    if (grant.lastCountry) {
        await appendAudit(ctx.orgId, {
            action: `${ctx.appName} called Trea from a new country (${c}, before ${grant.lastCountry})`,
            category: 'security', actorEmail: ctx.actor, actorRole: 'app', targetId: ctx.grantId,
            detail: 'Noted only. These apps run in cloud data centres, so their country can change.'
        });
    }
}

/**
 * Who is calling: an approved app (trea_at_...) or an API key (trea_sk_...).
 * Errors carry a status either way.
 */
export async function authenticateAny(request) {
    const token = keyFrom(request);
    if (token?.startsWith('trea_at_')) return authenticateApp(request, token);
    return authenticate(request);
}

/** Stop the app or key until the owner resumes it. */
export async function pauseApp(ctx, reason) {
    const nowMs = Date.now();
    await holderRef(ctx.orgId, ctx.grantId).update({ status: 'paused', pausedAtMs: nowMs, pausedReason: reason, sensitiveUntilMs: 0 });
    await appendAudit(ctx.orgId, {
        action: `Paused ${ctx.appName}: ${reason}`,
        category: 'security', actorEmail: 'trea', actorRole: 'system', targetId: ctx.grantId,
        detail: 'The owner can resume it with a passkey.'
    });
}

/**
 * Count one call ('read', 'write' or 'error') in the current 10-minute window.
 * Pauses the app and returns the reason when a limit is passed.
 */
export async function countActivity(ctx, kind) {
    const firestore = db();
    const ref = holderRef(ctx.orgId, ctx.grantId);
    const nowMs = Date.now();
    const over = await firestore.runTransaction(async (t) => {
        const snap = await t.get(ref);
        if (!snap.exists) return null;
        const a = snap.get('activity') ?? {};
        const fresh = !a.windowStartMs || nowMs - a.windowStartMs > WATCH.windowMs;
        const next = fresh ? { windowStartMs: nowMs, reads: 0, writes: 0, errors: 0 } : { reads: 0, writes: 0, errors: 0, ...a };
        const field = kind === 'write' ? 'writes' : kind === 'error' ? 'errors' : 'reads';
        next[field] += 1;
        const counts = snap.get('counts') ?? {};
        t.update(ref, { activity: next, lastUsedAtMs: nowMs, counts: { ...counts, [field]: (counts[field] ?? 0) + 1 } });
        if (next.writes > WATCH.writes) return `more than ${WATCH.writes} changes in 10 minutes`;
        if (next.reads > WATCH.reads) return `more than ${WATCH.reads} reads in 10 minutes`;
        if (next.errors > WATCH.errors) return `more than ${WATCH.errors} refused or failed calls in 10 minutes`;
        return null;
    });
    if (over) await pauseApp(ctx, over);
    return over;
}

/** The largest counted entry in the last 180 days, for the "far above normal" check. */
export function usualCeilingMinor(transactions, nowMs = Date.now()) {
    const since = nowMs - 180 * 24 * 60 * 60 * 1000;
    let largest = 0;
    for (const tx of transactions) {
        const at = Number(tx.createdAtMs) || 0;
        if (at < since || tx.status === 'void') continue;
        largest = Math.max(largest, Math.abs(Number(tx.amountMinor) || 0));
    }
    // Five times the largest recent entry, and never below ₦1,000,000.
    return Math.max(largest * 5, 100000000);
}
