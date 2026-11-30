/**
 * Other currencies. Naira is the base: every entry's `amountMinor` is in kobo.
 * An entry in another currency also keeps `foreignAmountMinor`, `currency` and
 * the dated `fxRate` (naira per unit) that turned it into naira.
 *
 * Exchange gains and losses: foreign money held is worth a different naira
 * amount when the rate moves. Revaluing at a closing rate shows the gain or
 * loss not yet realised; posting it moves the books to that value.
 *
 * Pure.
 */

/** Latest rate for `currency` on or before `dateKey`. */
export function rateOn(rates, currency, dateKey) {
    let best = null;
    for (const r of rates ?? []) {
        if (r.currency !== currency || r.voidedAtMs) continue;
        if (r.date > dateKey) continue;
        if (!best || r.date > best.date) best = r;
    }
    return best;
}

/** Naira kobo for a foreign amount in minor units at `rate` naira per unit. */
export const toNaira = (foreignMinor, rate) => Math.round(foreignMinor * rate);

/**
 * What is held in each foreign currency, from counted entries (and the naira
 * already booked for it, including earlier revaluations).
 */
export function fxPositions(transactions, revaluations = []) {
    const out = new Map();
    for (const tx of transactions) {
        if (!tx.currency || tx.currency === 'NGN' || !Number.isFinite(tx.foreignAmountMinor)) continue;
        const sign = Number(tx.amountMinor) < 0 ? -1 : 1;
        const p = out.get(tx.currency) ?? { currency: tx.currency, foreignMinor: 0, carryingMinor: 0, entries: 0 };
        p.foreignMinor += sign * Math.abs(tx.foreignAmountMinor);
        p.carryingMinor += Number(tx.amountMinor);
        p.entries += 1;
        out.set(tx.currency, p);
    }
    for (const r of revaluations) {
        const p = out.get(r.currency);
        if (p) p.carryingMinor += r.gainMinor;
    }
    return [...out.values()];
}

/** The gain (positive) or loss at a closing rate. */
export function revalue(position, closingRate) {
    const valueMinor = toNaira(position.foreignMinor, closingRate);
    return { ...position, closingRate, valueMinor, gainMinor: valueMinor - position.carryingMinor };
}

/** Journal lines for a revaluation: foreign bank against exchange gains. */
export function revaluationLines(gainMinor, bankFxCode, fxGainCode) {
    if (!gainMinor) return [];
    return [
        { account: bankFxCode, amountMinor: gainMinor },
        { account: fxGainCode, amountMinor: -gainMinor }
    ];
}
