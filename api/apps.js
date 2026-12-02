/**
 * The owner's controls for connected apps. POST /api/apps { action, orgId, ... }
 *
 *   disconnect { grantId }            stop the app now. No passkey: stopping must be easy.
 *   resume     { grantId, passkey }   restart a paused app.
 *   unlock     { grantId, passkey }   let the app do sensitive steps for 5 minutes.
 *   confirm    { requestId, passkey } do a sensitive step the app asked for; also opens the 5 minutes.
 *   refuse     { requestId }          say no to it.
 *
 * The same resume, unlock, confirm and refuse work for a read-and-change app
 * key: its id is "key:<keyId>". Keys are revoked under App keys, not here.
 *
 * Auth: Firebase ID token, owner only. A passkey answer is tied to the one
 * thing it unlocks ("resume:<grantId>", "confirm:<requestId>"...).
 */
import { json, HttpError, caller, requireOwner } from './_lib/http.js';
import { verifyPasskey } from './_lib/passkeys.js';
import { appendAudit } from './_lib/audit.js';
import { holderRef, requestsOf, dropTokens, SENSITIVE_MS } from './_lib/apps.js';
import { runConfirmedRequest } from './_lib/appTools.js';
import { ToolError } from './_lib/tools.js';

const ID = /^(key:)?[A-Za-z0-9_-]{1,64}$/;

function idOf(body, key) {
    const id = String(body?.[key] ?? '');
    if (!ID.test(id)) throw new HttpError(400, 'Unknown app or request.');
    return id;
}

async function grantOf(orgId, grantId) {
    const ref = holderRef(orgId, grantId);
    const snap = await ref.get();
    if (!snap.exists) throw new HttpError(404, 'That app is not connected.');
    const grant = snap.data();
    // A key keeps its name in "name" and never expires on its own.
    if (grantId.startsWith('key:')) {
        if (grant.access !== 'write' || grant.status === 'revoked') throw new HttpError(404, 'That key is not active.');
        return { ref, grant: { ...grant, appName: grant.name, expiresAtMs: Infinity } };
    }
    return { ref, grant };
}

async function handle(request) {
    const user = await caller(request);
    let body;
    try { body = await request.json(); } catch { throw new HttpError(400, 'Bad request.'); }
    const orgId = String(body?.orgId ?? '');
    await requireOwner(orgId, user, 'manage connected apps');
    const email = (user.email ?? user.uid).toLowerCase();
    const nowMs = Date.now();
    const audit = (action, targetId, detail = null) => appendAudit(orgId, {
        action, category: 'security', actorEmail: email, actorRole: 'owner', targetId, detail
    });

    switch (String(body.action ?? '')) {
        case 'disconnect': {
            const grantId = idOf(body, 'grantId');
            if (grantId.startsWith('key:')) throw new HttpError(400, 'Revoke a key under App keys.');
            const { ref, grant } = await grantOf(orgId, grantId);
            if (grant.status !== 'revoked') {
                await ref.update({ status: 'revoked', revokedAtMs: nowMs, revokedBy: email, revokedWhy: 'Disconnected by the owner', sensitiveUntilMs: 0 });
            }
            await dropTokens(grantId);
            const waiting = await requestsOf(orgId).where('grantId', '==', grantId).where('status', '==', 'waiting').get();
            await Promise.all(waiting.docs.map((d) => d.ref.update({ status: 'refused', answeredAtMs: nowMs, answeredBy: email, error: 'The app was disconnected.' })));
            await audit(`Disconnected ${grant.appName}`, grantId);
            return json(200, { ok: true });
        }
        case 'resume': {
            const grantId = idOf(body, 'grantId');
            const { ref, grant } = await grantOf(orgId, grantId);
            if (grant.status !== 'paused') throw new HttpError(409, 'That app is not paused.');
            if (nowMs > grant.expiresAtMs) throw new HttpError(409, 'That approval has ended. Approve the app again.');
            await verifyPasskey(user.uid, body.passkey, 'resume:' + grantId, request);
            await ref.update({
                status: 'active', resumedAtMs: nowMs, resumedBy: email, pausedReason: null,
                activity: { windowStartMs: nowMs, reads: 0, writes: 0, errors: 0 }
            });
            await audit(`Resumed ${grant.appName}`, grantId, `It was paused because: ${grant.pausedReason ?? 'unusual activity'}.`);
            return json(200, { ok: true });
        }
        case 'unlock': {
            const grantId = idOf(body, 'grantId');
            const { ref, grant } = await grantOf(orgId, grantId);
            if (grant.status !== 'active' || nowMs > grant.expiresAtMs) throw new HttpError(409, 'That app is not active.');
            if (grant.access !== 'write') throw new HttpError(409, 'That app can only read.');
            await verifyPasskey(user.uid, body.passkey, 'unlock:' + grantId, request);
            const sensitiveUntilMs = nowMs + SENSITIVE_MS;
            await ref.update({ sensitiveUntilMs });
            await audit(`Let ${grant.appName} do sensitive steps for 5 minutes`, grantId);
            return json(200, { sensitiveUntilMs });
        }
        case 'confirm': {
            const requestId = idOf(body, 'requestId');
            const snap = await requestsOf(orgId).doc(requestId).get();
            if (!snap.exists) throw new HttpError(404, 'That request no longer exists.');
            if (snap.get('status') !== 'waiting') throw new HttpError(409, 'That request was already answered.');
            await verifyPasskey(user.uid, body.passkey, 'confirm:' + requestId, request);
            const outcome = await runConfirmedRequest(orgId, requestId, { email });
            await audit(`Confirmed for ${snap.get('appName')}: ${snap.get('summary')}`, requestId,
                outcome.status === 'done' ? 'Done. Sensitive steps allowed for 5 minutes.' : `It did not go through: ${outcome.error}`);
            return json(200, { status: outcome.status, error: outcome.error ?? null, sensitiveUntilMs: outcome.sensitiveUntilMs });
        }
        case 'refuse': {
            const requestId = idOf(body, 'requestId');
            const ref = requestsOf(orgId).doc(requestId);
            const snap = await ref.get();
            if (!snap.exists) throw new HttpError(404, 'That request no longer exists.');
            if (snap.get('status') !== 'waiting') throw new HttpError(409, 'That request was already answered.');
            await ref.update({ status: 'refused', answeredAtMs: nowMs, answeredBy: email });
            await audit(`Refused for ${snap.get('appName')}: ${snap.get('summary')}`, requestId);
            return json(200, { ok: true });
        }
        default:
            throw new HttpError(400, 'Unknown action.');
    }
}

export async function POST(request) {
    try {
        return await handle(request);
    } catch (error) {
        if (error instanceof HttpError || error instanceof ToolError) return json(error.status, { error: error.message });
        console.error('apps failed', error?.message);
        return json(500, { error: 'Something went wrong. Try again.' });
    }
}
