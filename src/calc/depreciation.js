/**
 * Depreciation schedules for the asset register.
 *
 * Straight line: (cost - residual) spread evenly over the useful life.
 * Reducing balance: a fixed yearly rate on what is left, charged monthly,
 * never below the residual value.
 * Charging starts in the month the asset was acquired and stops when it is
 * disposed of or fully depreciated.
 *
 * Accounting depreciation only. Capital allowances for tax follow their own
 * schedule in the tax law and are not calculated here.
 *
 * Pure. Amounts in kobo.
 */

function nextMonth(mk) {
    const [y, m] = mk.split('-').map(Number);
    return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

/**
 * asset: { costMinor, residualMinor, acquiredOn (YYYY-MM-DD), usefulLifeMonths,
 *          method: 'straight'|'reducing', ratePct, disposedOn }
 * Returns rows { monthKey, chargeMinor, accumulatedMinor, bookValueMinor }
 * up to and including `throughMonth`.
 */
export function depreciationSchedule(asset, throughMonth) {
    const cost = Math.max(0, asset.costMinor ?? 0);
    const residual = Math.min(cost, Math.max(0, asset.residualMinor ?? 0));
    const start = String(asset.acquiredOn ?? '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(start) || cost === 0) return [];
    const stop = asset.disposedOn ? String(asset.disposedOn).slice(0, 7) : null;
    const life = Math.max(1, Math.round(asset.usefulLifeMonths ?? 60));
    const depreciable = cost - residual;
    const rows = [];
    let accumulated = 0;
    let mk = start;
    for (let i = 0; i < 600 && mk <= throughMonth; i++, mk = nextMonth(mk)) {
        if (stop && mk > stop) break;
        const left = cost - accumulated - residual;
        if (left <= 0) break;
        let charge;
        if (asset.method === 'reducing') {
            const monthly = (asset.ratePct ?? 25) / 100 / 12;
            charge = Math.round((cost - accumulated) * monthly);
        } else {
            // Spread the rounding so the total is exact over the life.
            charge = Math.round(depreciable * (i + 1) / life) - Math.round(depreciable * i / life);
        }
        charge = Math.min(charge, left);
        accumulated += charge;
        rows.push({ monthKey: mk, chargeMinor: charge, accumulatedMinor: accumulated, bookValueMinor: cost - accumulated });
    }
    return rows;
}

export function bookValueAt(asset, monthKey) {
    const rows = depreciationSchedule(asset, monthKey);
    return rows.length ? rows[rows.length - 1].bookValueMinor : (String(asset.acquiredOn ?? '').slice(0, 7) <= monthKey ? asset.costMinor ?? 0 : 0);
}

/** One journal per asset per month: Dr Depreciation, Cr Accumulated depreciation. */
export function depreciationJournals(assets, throughMonth, codes) {
    const out = [];
    for (const a of assets) {
        if (a.archived) continue;
        for (const r of depreciationSchedule(a, throughMonth)) {
            if (!r.chargeMinor) continue;
            out.push({
                id: `dep:${a.id}:${r.monthKey}`, source: 'depreciation', sourceId: a.id,
                date: `${r.monthKey}-28`, monthKey: r.monthKey, memo: `Depreciation: ${a.name}`,
                lines: [
                    { account: codes.depreciation, amountMinor: r.chargeMinor },
                    { account: codes.accumDep, amountMinor: -r.chargeMinor }
                ]
            });
        }
    }
    return out;
}
