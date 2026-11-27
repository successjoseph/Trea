/**
 * Webhook receiver: POST /api/hooks/{hookId}
 *
 * hookId is a long random value given to one connection. It maps to the org
 * and provider server-side; the provider's signature is still checked on top.
 *
 * Replies:
 *   200  recorded, duplicate, or not a money event (so providers stop retrying)
 *   401  signature failed (logged on the connection for the owner to see)
 *   404  unknown or removed link
 *   500  our fault; the provider will retry
 */
import { db, FieldValue } from '../_lib/admin.js';
import { open } from '../_lib/crypto.js';
import { ADAPTERS, cleanMovements } from '../_lib/adapters.js';
import { recordMovements } from '../_lib/record.js';
import { providerById } from '../../shared/providers.js';

const MAX_BODY = 1024 * 1024;

function hookIdFrom(request) {
    const parts = new URL(request.url).pathname.split('/').filter(Boolean);
    const id = parts[parts.length - 1] ?? '';
    return /^[A-Za-z0-9_-]{32}$/.test(id) ? id : null;
}

const reply = (status, body = '', type = 'text/plain') =>
    new Response(body, { status, headers: { 'content-type': type, 'cache-control': 'no-store' } });

/** Some providers (PiggyVest) check the link answers GET before saving it. */
export async function GET(request) {
    return hookIdFrom(request) ? reply(200, 'ok') : reply(404, 'not found');
}

export async function POST(request) {
    const hookId = hookIdFrom(request);
    if (!hookId) return reply(404, 'not found');

    const raw = Buffer.from(await request.arrayBuffer());
    if (raw.length > MAX_BODY) return reply(413, 'too large');

    const firestore = db();
    const secretSnap = await firestore.collection('connection_secrets').doc(hookId).get();
    if (!secretSnap.exists || secretSnap.get('active') === false) return reply(404, 'not found');

    const { orgId, connectionId, provider: providerId, sealed } = secretSnap.data();
    const provider = providerById(providerId);
    const adapter = ADAPTERS[providerId];
    if (!provider || !adapter) return reply(404, 'not found');

    const metaRef = firestore.doc(`orgs/${orgId}/connections/${connectionId}`);
    const nowMs = Date.now();
    const headers = {};
    request.headers.forEach((value, key) => { headers[key.toLowerCase()] = value; });

    const text = raw.toString('utf8');
    let json = null;
    try { json = JSON.parse(text); } catch { /* adapters decide */ }

    let secrets;
    try {
        secrets = open(sealed, hookId);
    } catch {
        await metaRef.set({ lastError: 'Saved keys could not be read. Re-enter them.', lastErrorAtMs: nowMs }, { merge: true });
        return reply(500, 'error');
    }

    const ctx = { raw, text, json, headers, secrets, nowMs };
    const check = adapter.verify(ctx);
    if (!check.ok) {
        await metaRef.set({
            lastError: 'Rejected an event: ' + check.reason + '.',
            lastErrorAtMs: nowMs,
            rejectedCount: FieldValue.increment(1)
        }, { merge: true });
        return reply(401, 'unauthorised');
    }

    try {
        const moves = cleanMovements(adapter.events(ctx));
        if (moves.length && adapter.confirm) {
            const confirmed = await adapter.confirm(ctx, moves);
            if (!confirmed.ok) {
                await metaRef.set({ lastError: confirmed.reason + '.', lastErrorAtMs: nowMs }, { merge: true });
                return reply(500, 'retry');
            }
        }
        const result = moves.length
            ? await recordMovements({ orgId, connectionId, provider, moves, nowMs })
            : { recorded: 0, duplicates: 0 };

        await metaRef.set({
            status: 'working',
            lastEventAtMs: nowMs,
            eventCount: FieldValue.increment(1),
            recordedCount: FieldValue.increment(result.recorded)
        }, { merge: true });

        const ack = adapter.ack?.(ctx);
        return ack ? reply(ack.status, ack.body, ack.type) : reply(200, 'ok');
    } catch (error) {
        console.error('hook failed', providerId, error?.message);
        await metaRef.set({ lastError: 'Could not record an event. The provider will retry.', lastErrorAtMs: nowMs }, { merge: true })
            .catch(() => {});
        return reply(500, 'error');
    }
}
