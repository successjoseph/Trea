/**
 * Write provider movements into an org's ledger, exactly once.
 *
 * For each movement:
 *   1. create orgs/{org}/provider_events/{sha256(provider:key)}. create() fails
 *      if it exists, so a retried or duplicated webhook records nothing new.
 *   2. add the transaction in the same batch, so there is never an event
 *      marker without its entry or the other way round.
 *
 * Server entries skip the correction window (status 'active'): the provider is
 * the source of truth and the owner can still reverse an entry.
 *
 * Periods follow the same rule as manual records and imports (see
 * src/calc/periods.js): the entry keeps its real date, and if that month is
 * closed it counts in the current month, marked with `lateFrom`. A closed
 * month is one that is sealed or locked, unless it has been reopened.
 */
import { db, FieldValue } from './admin.js';
import { sha256 } from './crypto.js';

const LAGOS_OFFSET_MS = 60 * 60 * 1000;

export function lagosDay(ms) {
    return new Date(ms + LAGOS_OFFSET_MS).toISOString().slice(0, 10);
}

export const lagosMonth = (ms) => lagosDay(ms).slice(0, 7);

export function toTransaction(move, { provider, connectionId, nowMs, sealedMonths = new Set() }) {
    const realDay = lagosDay(move.occurredAtMs);
    const realMonth = realDay.slice(0, 7);
    const late = sealedMonths.has(realMonth);
    const countsIn = late ? lagosMonth(nowMs) : realMonth;
    const signed = move.direction === 'out' ? -move.amountMinor : move.amountMinor;
    const notes = [];
    if (late) notes.push(`Happened on ${realDay}, after that month was closed. Counted in ${countsIn}.`);
    if (move.currency !== 'NGN') notes.push(`Provider currency ${move.currency}. Convert before tax use.`);
    if (move.needsReview) notes.push('Check this amount against your ' + provider.name + ' dashboard.');

    return {
        type: move.direction === 'out' ? 'debit' : 'income',
        userId: 'org',
        amountMinor: signed,
        amount: signed / 100,
        currency: move.currency,
        category: move.category,
        tags: ['auto', provider.id],
        reason: move.description.slice(0, 400),
        source: provider.id,
        note: notes.join(' ').slice(0, 1000),
        reference: String(move.reference ?? '').slice(0, 300),
        effectiveDate: realDay,
        monthKey: countsIn,
        lateFrom: late ? realMonth : null,
        occurredAtMs: move.occurredAtMs,

        status: 'active',
        releaseAtMs: nowMs,
        releasedAtMs: nowMs,
        approvalRequired: false,
        approvedBy: null,
        approvedAtMs: null,
        needsReview: Boolean(move.needsReview),

        connectionId,
        createdBy: 'connection:' + provider.id,
        adminEmail: 'connection:' + provider.id,
        createdAtMs: nowMs,
        editCount: 0
    };
}

async function sealedMonthsFor(orgRef, moves, nowMs) {
    const current = lagosMonth(nowMs);
    const months = [...new Set(moves.map((m) => lagosMonth(m.occurredAtMs)))].filter((mk) => mk < current);
    const sealed = new Set();
    await Promise.all(months.map(async (mk) => {
        const [snap, period] = await Promise.all([
            orgRef.collection('snapshots').doc(mk).get(),
            orgRef.collection('periods').doc(mk).get()
        ]);
        const p = period.exists ? period.data() : {};
        const isSealed = snap.exists && snap.data()?.auto !== false;
        if (p.locked || (isSealed && !p.reopened)) sealed.add(mk);
    }));
    return sealed;
}

/** Returns { recorded, duplicates, written: [{ move, transactionId }] }. */
export async function recordMovements({ orgId, connectionId, provider, moves, nowMs }) {
    const firestore = db();
    const orgRef = firestore.collection('orgs').doc(orgId);
    const sealedMonths = await sealedMonthsFor(orgRef, moves, nowMs);
    let recorded = 0;
    let duplicates = 0;
    const written = [];

    for (const move of moves) {
        const eventRef = orgRef.collection('provider_events').doc(sha256(provider.id + ':' + move.key));
        const txRef = orgRef.collection('transactions').doc();
        const tx = toTransaction(move, { provider, connectionId, nowMs, sealedMonths });
        try {
            await firestore.runTransaction(async (t) => {
                const existing = await t.get(eventRef);
                if (existing.exists) throw Object.assign(new Error('duplicate'), { duplicate: true });
                t.create(eventRef, {
                    provider: provider.id, connectionId, key: move.key, transactionId: txRef.id,
                    direction: move.direction, amountMinor: move.amountMinor, currency: move.currency,
                    occurredAtMs: move.occurredAtMs, receivedAtMs: nowMs
                });
                t.create(txRef, { ...tx, createdAt: FieldValue.serverTimestamp(), timestamp: FieldValue.serverTimestamp() });
            });
            recorded += 1;
            written.push({ move, transactionId: txRef.id });
        } catch (error) {
            if (error.duplicate || error.code === 6 /* ALREADY_EXISTS */) duplicates += 1;
            else throw error;
        }
    }
    return { recorded, duplicates, written };
}
