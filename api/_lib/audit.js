/**
 * Server-side writes to an org's audit log, on the same hash chain the
 * browser writes (src/data/audit.js). The canonical string and hash recipe
 * must match that file exactly, or verifyChain() will report a break.
 *
 * Every entry lives at audit_logs/seq-{n}. create() fails if that slot is
 * taken, so two writers can never both claim the same sequence number; the
 * loser re-reads the head and tries the next slot.
 */
import { db, FieldValue } from './admin.js';
import { sha256 } from './crypto.js';

const GENESIS = '0'.repeat(64);

export function canonical(entry) {
    return [
        entry.seq,
        entry.action,
        entry.category,
        entry.actorEmail,
        entry.actorRole,
        entry.targetId ?? '',
        entry.detail ?? '',
        entry.createdAtMs
    ].join('|');
}

export function buildEntry(head, { action, category, actorEmail, actorRole, targetId = null, detail = null, nowMs }) {
    const entry = {
        seq: head.seq + 1,
        action: String(action).slice(0, 500),
        category,
        detail: detail === null ? null : String(detail).slice(0, 1000),
        targetId,
        actorEmail,
        actorRole,
        prevHash: head.hash,
        createdAtMs: nowMs
    };
    entry.hash = sha256(entry.prevHash + '|' + canonical(entry));
    return entry;
}

/** Naira from kobo, for audit wording. */
export function naira(minor) {
    return '₦' + (minor / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * Append one entry. Never throws: a failed audit write must not undo or
 * retry the money record it describes. Returns the entry or null.
 */
export async function appendAudit(orgId, fields) {
    const firestore = db();
    const logs = firestore.collection('orgs').doc(orgId).collection('audit_logs');
    for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
            return await firestore.runTransaction(async (t) => {
                const top = await t.get(logs.orderBy('seq', 'desc').limit(1));
                const last = top.docs[0];
                const head = last ? { seq: Number(last.get('seq')), hash: last.get('hash') ?? GENESIS } : { seq: 0, hash: GENESIS };
                const entry = buildEntry(head, { ...fields, nowMs: Date.now() });
                t.create(logs.doc('seq-' + entry.seq), {
                    ...entry,
                    admin_email: entry.actorEmail,
                    source: 'server',
                    timestamp: FieldValue.serverTimestamp()
                });
                return entry;
            });
        } catch (error) {
            if (error?.code === 6 /* ALREADY_EXISTS: slot taken, re-read the head */) continue;
            console.error('audit append failed', error?.message);
            return null;
        }
    }
    console.error('audit append gave up after repeated slot clashes');
    return null;
}
