/**
 * Approving an app (OAuth 2.1 with PKCE, as MCP clients such as Claude and
 * ChatGPT expect).
 *
 *   GET  /.well-known/oauth-authorization-server  -> /api/oauth/server-metadata
 *   GET  /.well-known/oauth-protected-resource    -> /api/oauth/resource-metadata
 *   POST /api/oauth/register     the app registers itself (no secret; PKCE instead)
 *   GET  /api/oauth/authorize    the app sends the owner here; Trea opens its approval screen
 *   POST /api/oauth/request      the approval screen reads what is being asked   (signed in)
 *   POST /api/oauth/approve      password in the last 5 minutes + passkey, owner only
 *   POST /api/oauth/deny         the owner says no
 *   POST /api/oauth/token        code -> tokens, or refresh -> new tokens
 *   POST /api/oauth/revoke       the app gives a token back
 *
 * The approval lasts 30 days and belongs to the app. See api/_lib/apps.js.
 */
import crypto from 'node:crypto';
import { db } from '../_lib/admin.js';
import { json, HttpError, caller, requireRecentSignIn, requireOwner } from '../_lib/http.js';
import { CORS } from '../_lib/cors.js';
import { sha256 } from '../_lib/crypto.js';
import { appendAudit } from '../_lib/audit.js';
import { verifyPasskey, hasPasskey } from '../_lib/passkeys.js';
import {
    GRANT_DAYS, GRANT_MS, issueTokens, refreshTokens, dropTokens, tokenId, AppAuthError
} from '../_lib/apps.js';

const REQUEST_MS = 10 * 60 * 1000;
const CODE_MS = 2 * 60 * 1000;
const SCOPES = ['trea.read', 'trea.write'];

const base = (request) => (process.env.TREA_PUBLIC_ORIGIN || new URL(request.url).origin).replace(/\/$/, '');
const randomId = (bytes = 24) => crypto.randomBytes(bytes).toString('base64url');
const cors = (status, body, headers = {}) => json(status, body, { ...CORS, ...headers });
const oauthError = (status, error, description) => cors(status, { error, error_description: description });

/* -------------------------------------------------------------- Metadata */

function serverMetadata(request) {
    const b = base(request);
    return cors(200, {
        issuer: b,
        authorization_endpoint: b + '/api/oauth/authorize',
        token_endpoint: b + '/api/oauth/token',
        registration_endpoint: b + '/api/oauth/register',
        revocation_endpoint: b + '/api/oauth/revoke',
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        scopes_supported: SCOPES,
        service_documentation: b + '/docs/api.md'
    }, { 'cache-control': 'public, max-age=3600' });
}

function resourceMetadata(request) {
    const b = base(request);
    return cors(200, {
        resource: b + '/api/mcp',
        authorization_servers: [b],
        scopes_supported: SCOPES,
        bearer_methods_supported: ['header'],
        resource_name: 'Trea'
    }, { 'cache-control': 'public, max-age=3600' });
}

/* -------------------------------------------------------- Registration */

function goodRedirect(uri) {
    let u;
    try { u = new URL(uri); } catch { return false; }
    if (u.hash) return false;
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
}

async function register(request) {
    let body;
    try { body = await request.json(); } catch { return oauthError(400, 'invalid_client_metadata', 'Body must be JSON.'); }
    const uris = Array.isArray(body?.redirect_uris) ? body.redirect_uris.map(String) : [];
    if (!uris.length || uris.length > 5 || !uris.every(goodRedirect)) {
        return oauthError(400, 'invalid_redirect_uri', 'Give 1 to 5 redirect URIs, each https (or http on this computer).');
    }
    const name = String(body.client_name ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60) || new URL(uris[0]).hostname;
    const clientId = 'trea_app_' + randomId(18);
    const nowMs = Date.now();
    await db().collection('oauth_clients').doc(clientId).create({ name, redirectUris: uris, createdAtMs: nowMs });
    return cors(201, {
        client_id: clientId,
        client_id_issued_at: Math.floor(nowMs / 1000),
        client_name: name,
        redirect_uris: uris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none'
    });
}

/* ----------------------------------------------------------- Authorize */

function errorPage(message) {
    const safe = String(message).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Trea</title>
<body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 16px"><h1 style="font-size:20px">This app cannot connect</h1><p>${safe}</p></body>`,
    { status: 400, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

function redirectWith(uri, params) {
    const u = new URL(uri);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, v);
    return u.toString();
}

async function authorize(request) {
    const q = new URL(request.url).searchParams;
    const clientId = q.get('client_id') ?? '';
    const redirectUri = q.get('redirect_uri') ?? '';
    const client = clientId ? (await db().collection('oauth_clients').doc(clientId).get()).data() : null;
    if (!client) return errorPage('Trea does not know this app. Remove it in the app and add Trea again.');
    if (!client.redirectUris.includes(redirectUri)) return errorPage('The app sent an address Trea was not told about.');

    const state = q.get('state') ?? '';
    const back = (error, description) => Response.redirect(redirectWith(redirectUri, { error, error_description: description, state, iss: base(request) }), 302);
    if (q.get('response_type') !== 'code') return back('unsupported_response_type', 'Only "code" is supported.');
    const challenge = q.get('code_challenge') ?? '';
    if (q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) {
        return back('invalid_request', 'PKCE with S256 is required.');
    }
    const asked = String(q.get('scope') ?? '').split(/\s+/).filter(Boolean);
    if (asked.some((s) => !SCOPES.includes(s))) return back('invalid_scope', 'Trea offers trea.read and trea.write.');

    const requestId = randomId();
    const nowMs = Date.now();
    await db().collection('oauth_requests').doc(requestId).create({
        clientId, appName: client.name, redirectUri, codeChallenge: challenge, state: state.slice(0, 500),
        // No scope asked means the app wants what Trea offers; the owner picks.
        requested: asked.length && !asked.includes('trea.write') ? 'read' : 'write',
        resource: (q.get('resource') ?? '').slice(0, 300),
        status: 'open', createdAtMs: nowMs, expiresAtMs: nowMs + REQUEST_MS
    });
    return Response.redirect(`${base(request)}/?oauth=${requestId}`, 302);
}

/* ------------------------------------------------- The approval screen */

async function openRequest(requestId) {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(String(requestId ?? ''))) throw new HttpError(404, 'This approval link is not valid.');
    const ref = db().collection('oauth_requests').doc(requestId);
    const snap = await ref.get();
    const r = snap.data();
    if (!r) throw new HttpError(404, 'This approval link is not valid.');
    if (r.status !== 'open') throw new HttpError(410, 'This approval was already answered. Start again from the app.');
    if (Date.now() > r.expiresAtMs) throw new HttpError(410, 'This approval link expired. Start again from the app.');
    return { ref, r };
}

async function readBody(request) {
    try { return await request.json(); } catch { throw new HttpError(400, 'Bad request.'); }
}

async function describe(request) {
    const user = await caller(request);
    const body = await readBody(request);
    const { r } = await openRequest(body.requestId);
    return json(200, {
        appName: r.appName,
        sendsYouTo: new URL(r.redirectUri).host,
        requested: r.requested,
        days: GRANT_DAYS,
        hasPasskey: await hasPasskey(user.uid)
    });
}

async function approve(request) {
    const user = await caller(request);
    requireRecentSignIn(user);
    const body = await readBody(request);
    const orgId = String(body.orgId ?? '');
    const role = await requireOwner(orgId, user, 'approve apps');
    const { ref, r } = await openRequest(body.requestId);
    await verifyPasskey(user.uid, body.passkey, 'approve:' + body.requestId, request);

    const access = body.access === 'read' ? 'read' : 'write';
    const firestore = db();
    const nowMs = Date.now();
    const email = (user.email ?? user.uid).toLowerCase();
    const grants = firestore.collection('orgs').doc(orgId).collection('app_grants');

    // One approval per app per org: approving again replaces the old one.
    const old = await grants.where('clientId', '==', r.clientId).get();
    for (const d of old.docs.filter((x) => x.get('status') !== 'revoked')) {
        await d.ref.update({ status: 'revoked', revokedAtMs: nowMs, revokedBy: email, revokedWhy: 'Approved again' });
        await dropTokens(d.id);
    }

    const grant = grants.doc();
    const code = randomId(32);
    const batch = firestore.batch();
    batch.create(grant, {
        clientId: r.clientId, appName: r.appName, redirectHost: new URL(r.redirectUri).host,
        access, status: 'active',
        approvedBy: email, approvedByUid: user.uid, createdAtMs: nowMs, expiresAtMs: nowMs + GRANT_MS,
        sensitiveUntilMs: 0, lastUsedAtMs: null, lastCountry: null,
        activity: {}, counts: { reads: 0, writes: 0, errors: 0 }
    });
    batch.create(firestore.collection('oauth_codes').doc(sha256('code:' + code)), {
        clientId: r.clientId, redirectUri: r.redirectUri, codeChallenge: r.codeChallenge,
        orgId, grantId: grant.id, expiresAtMs: nowMs + CODE_MS
    });
    batch.update(ref, { status: 'approved', answeredAtMs: nowMs, orgId, grantId: grant.id });
    await batch.commit();

    await appendAudit(orgId, {
        action: `Approved ${r.appName} for ${GRANT_DAYS} days (${access === 'write' ? 'read and change' : 'read only'})`,
        category: 'security', actorEmail: email, actorRole: role.role, targetId: grant.id,
        detail: `Password and passkey checked. Returns to ${new URL(r.redirectUri).host}.`
    });
    return json(200, { redirect: redirectWith(r.redirectUri, { code, state: r.state, iss: base(request) }) });
}

async function deny(request) {
    await caller(request);
    const body = await readBody(request);
    const { ref, r } = await openRequest(body.requestId);
    await ref.update({ status: 'denied', answeredAtMs: Date.now() });
    return json(200, { redirect: redirectWith(r.redirectUri, { error: 'access_denied', error_description: 'The owner did not approve.', state: r.state, iss: base(request) }) });
}

/* --------------------------------------------------------------- Tokens */

async function formOrJson(request) {
    const type = request.headers.get('content-type') ?? '';
    if (type.includes('application/json')) return request.json().catch(() => ({}));
    const text = await request.text();
    return Object.fromEntries(new URLSearchParams(text));
}

const pkce = (verifier) => crypto.createHash('sha256').update(verifier).digest('base64url');

async function token(request) {
    const p = await formOrJson(request);
    const clientId = String(p.client_id ?? '');
    if (p.grant_type === 'authorization_code') {
        const verifier = String(p.code_verifier ?? '');
        if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return oauthError(400, 'invalid_request', 'code_verifier is required.');
        const firestore = db();
        const ref = firestore.collection('oauth_codes').doc(sha256('code:' + String(p.code ?? '')));
        const row = await firestore.runTransaction(async (t) => {
            const snap = await t.get(ref);
            if (!snap.exists) return null;
            t.delete(ref);
            return snap.data();
        });
        const nowMs = Date.now();
        if (!row || nowMs > row.expiresAtMs || row.clientId !== clientId || row.redirectUri !== String(p.redirect_uri ?? '')
            || pkce(verifier) !== row.codeChallenge) {
            return oauthError(400, 'invalid_grant', 'The code is wrong, used or expired.');
        }
        const grant = (await firestore.collection('orgs').doc(row.orgId).collection('app_grants').doc(row.grantId).get()).data();
        if (!grant || grant.status !== 'active') return oauthError(400, 'invalid_grant', 'The approval was withdrawn.');
        const t = await issueTokens(row.orgId, row.grantId, clientId, grant.expiresAtMs, nowMs);
        return cors(200, {
            access_token: t.access, token_type: 'Bearer', expires_in: t.expiresIn, refresh_token: t.refresh,
            scope: grant.access === 'write' ? 'trea.read trea.write' : 'trea.read'
        });
    }
    if (p.grant_type === 'refresh_token') {
        try {
            const t = await refreshTokens(p.refresh_token, clientId);
            return cors(200, { access_token: t.access, token_type: 'Bearer', expires_in: t.expiresIn, refresh_token: t.refresh, scope: t.scope });
        } catch (error) {
            if (error instanceof AppAuthError) return oauthError(400, 'invalid_grant', 'Approve the app in Trea again.');
            throw error;
        }
    }
    return oauthError(400, 'unsupported_grant_type', 'Use authorization_code or refresh_token.');
}

async function revoke(request) {
    const p = await formOrJson(request);
    const t = String(p.token ?? '');
    if (t) await db().collection('app_tokens').doc(tokenId(t)).delete().catch(() => {});
    return cors(200, {});
}

/* --------------------------------------------------------------- Router */

const step = (request) => new URL(request.url).pathname.split('/').filter(Boolean).pop();

async function guarded(fn, request) {
    try {
        return await fn(request);
    } catch (error) {
        if (error instanceof HttpError) return json(error.status, { error: error.message });
        console.error('oauth failed', step(request), error?.message);
        return json(500, { error: 'Something went wrong. Try again.' });
    }
}

/**
 * A Vercel rewrite keeps the address the app asked for, so the discovery
 * documents arrive as /.well-known/oauth-*, sometimes with a path after them.
 */
function getStep(request) {
    const path = new URL(request.url).pathname;
    if (path.startsWith('/.well-known/oauth-authorization-server')) return 'server-metadata';
    if (path.startsWith('/.well-known/oauth-protected-resource')) return 'resource-metadata';
    return step(request);
}

export function GET(request) {
    switch (getStep(request)) {
        case 'server-metadata': return serverMetadata(request);
        case 'resource-metadata': return resourceMetadata(request);
        case 'authorize': return guarded(authorize, request);
        default: return json(404, { error: 'Not found.' });
    }
}

export function POST(request) {
    const handlers = { register, request: describe, approve, deny, token, revoke };
    const fn = handlers[step(request)];
    return fn ? guarded(fn, request) : json(404, { error: 'Not found.' });
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
