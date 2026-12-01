/**
 * The tax engine. Applies the rules in ./rules.js to figures and shows its
 * working. It calculates; it does not advise. Every result carries the rule
 * set it used, with its source and whether that set has been verified.
 *
 * Pure. Amounts in kobo.
 */
import { VAT_RULES, WHT_RULES, PAYE_RULES, CIT_RULES, ruleFor } from './rules.js';

const cite = (rule) => (rule ? { id: rule.id, source: rule.source, verified: rule.verified, notes: rule.notes } : null);
const round = (x) => Math.round(x);

/* ------------------------------------------------------------------ VAT */

/** The VAT inside a VAT-inclusive amount, or on top of a net amount. */
export function vatOn(amountMinor, { dateKey, inclusive = true, treatment = 'standard' } = {}) {
    const rule = ruleFor(VAT_RULES, dateKey);
    if (!rule || treatment !== 'standard') return { vatMinor: 0, netMinor: amountMinor, rule: cite(rule) };
    const abs = Math.abs(amountMinor);
    const vat = inclusive ? round(abs * rule.rate / (1 + rule.rate)) : round(abs * rule.rate);
    return { vatMinor: vat, netMinor: inclusive ? abs - vat : abs, grossMinor: inclusive ? abs : abs + vat, rate: rule.rate, rule: cite(rule) };
}

/**
 * VAT for a period from entries and invoices.
 * Output VAT: from issued invoices dated in the period, plus VAT on money-in
 * entries that are not invoice payments. Input VAT: on money-out entries.
 */
/**
 * The date an entry counts on for a return. A late entry (its own month was
 * closed) goes in the return for the month it counts in, so a filed return
 * never changes.
 */
export function countsOn(e) {
    if (e.lateFrom && e.monthKey) return `${e.monthKey}-01`;
    return e.effectiveDate ?? null;
}

export function vatReturn({ entries = [], invoices = [], fromKey, toKey }) {
    const inRange = (d) => d && d >= fromKey && d <= toKey;
    const rule = ruleFor(VAT_RULES, toKey);
    const out = { standardMinor: 0, zeroMinor: 0, exemptMinor: 0, vatMinor: 0, lines: [] };
    const input = { vatMinor: 0, lines: [] };

    for (const inv of invoices) {
        if (!['issued', 'paid'].includes(inv.status) || !inRange(inv.issueDate)) continue;
        const t = inv.totals ?? {};
        out.standardMinor += t.standardNetMinor ?? 0;
        out.zeroMinor += t.zeroNetMinor ?? 0;
        out.exemptMinor += t.exemptNetMinor ?? 0;
        out.vatMinor += t.vatMinor ?? 0;
        out.lines.push({ date: inv.issueDate, ref: inv.number, who: inv.customer, netMinor: (t.standardNetMinor ?? 0), vatMinor: t.vatMinor ?? 0 });
    }
    for (const e of entries) {
        if (!inRange(countsOn(e)) || !e.tax) continue;
        const amount = Number(e.amountMinor);
        const vat = e.tax.vatMinor ?? 0;
        const net = Math.abs(amount) - vat + (e.tax.whtMinor ?? 0);
        if (amount > 0) {
            if (e.category === 'Customer payment') continue;
            if (e.tax.vatTreatment === 'standard') { out.standardMinor += net; out.vatMinor += vat; }
            else if (e.tax.vatTreatment === 'zero') out.zeroMinor += net;
            else if (e.tax.vatTreatment === 'exempt') out.exemptMinor += net;
            if (vat) out.lines.push({ date: e.effectiveDate, ref: e.reference || e.id, who: e.tax.counterparty ?? '', netMinor: net, vatMinor: vat });
        } else if (vat) {
            input.vatMinor += vat;
            input.lines.push({ date: e.effectiveDate, ref: e.reference || e.id, who: e.tax.counterparty ?? '', netMinor: net, vatMinor: vat });
        }
    }
    const payable = out.vatMinor - input.vatMinor;
    return {
        fromKey, toKey, output: out, input,
        payableMinor: payable > 0 ? payable : 0,
        refundableMinor: payable < 0 ? -payable : 0,
        dueDate: dueDateAfter(toKey, rule?.filingDay ?? 21),
        rule: cite(rule)
    };
}

/* -------------------------------------------------------- Withholding */

export function whtTypes(dateKey) {
    const rule = ruleFor(WHT_RULES, dateKey);
    return rule ? Object.entries(rule.types).map(([id, t]) => ({ id, label: t.label })) : [];
}

/**
 * Tax to withhold from a payment (gross, before VAT).
 * recipient: { kind: 'company'|'individual', resident: true, hasTin: true }
 */
export function whtOn(grossMinor, typeId, recipient = {}, { dateKey } = {}) {
    const rule = ruleFor(WHT_RULES, dateKey);
    const type = rule?.types?.[typeId];
    if (!type) return { whtMinor: 0, rate: 0, rule: cite(rule), reason: rule ? 'Unknown payment type.' : 'No withholding rules for that date.' };
    const kind = recipient.kind === 'individual' ? 'individual' : 'company';
    const nonResident = recipient.resident === false;
    let rate = nonResident
        ? (kind === 'individual' && type.nonResidentIndividual != null ? type.nonResidentIndividual : type.nonResident)
        : type[kind];
    const who = nonResident ? 'a non-resident' : 'a resident ' + kind;
    if (rate == null) return { whtMinor: 0, rate: 0, rule: cite(rule), reason: `${type.label}: no withholding for ${who}.` };
    const reasons = [`${type.label}: ${(rate * 100).toFixed(1).replace(/\.0$/, '')}% for ${who}`];
    if (recipient.hasTin === false && !type.passive && rule.noTinMultiplier) {
        rate = Math.min(rate * rule.noTinMultiplier, rule.noTinMaxRate ?? Infinity);
        reasons.push(`doubled because the recipient has no TIN`);
    }
    if (recipient.smallSupplier && Math.abs(grossMinor) <= rule.smallSupplierExemptionMinor && !type.passive) {
        return { whtMinor: 0, rate: 0, rule: cite(rule), reason: 'Small supplier with a TIN, payment within the exemption limit.' };
    }
    return { whtMinor: round(Math.abs(grossMinor) * rate), rate, rule: cite(rule), reason: reasons.join(', ') };
}

/** Withholding for a period: what we deducted (to remit) and what was deducted from us (credits). */
export function whtSchedule({ entries = [], fromKey, toKey }) {
    const rule = ruleFor(WHT_RULES, toKey);
    const deducted = [], suffered = [];
    for (const e of entries) {
        const on = countsOn(e);
        if (!e.tax?.whtMinor || !on || on < fromKey || on > toKey) continue;
        const row = {
            date: e.effectiveDate, ref: e.reference || e.id, who: e.tax.counterparty ?? '', tin: e.tax.counterpartyTin ?? '',
            type: e.tax.whtType ?? '', grossMinor: Math.abs(Number(e.amountMinor)) - (e.tax.vatMinor ?? 0) + e.tax.whtMinor, whtMinor: e.tax.whtMinor
        };
        (Number(e.amountMinor) < 0 ? deducted : suffered).push(row);
    }
    const sum = (rows) => rows.reduce((s, r) => s + r.whtMinor, 0);
    return {
        fromKey, toKey, deducted, suffered,
        toRemitMinor: sum(deducted), creditsMinor: sum(suffered),
        missingTin: deducted.filter((r) => !r.tin).length,
        dueDate: dueDateAfter(toKey, rule?.filingDay ?? 21),
        rule: cite(rule)
    };
}

/* ------------------------------------------------------------------ PAYE */

function applyBands(chargeableMinor, bands) {
    let left = Math.max(0, chargeableMinor);
    let tax = 0;
    const working = [];
    for (const [width, rate] of bands) {
        if (left <= 0) break;
        const slice = width === null ? left : Math.min(left, width);
        const t = round(slice * rate);
        working.push({ sliceMinor: slice, rate, taxMinor: t });
        tax += t;
        left -= slice;
    }
    return { taxMinor: tax, working };
}

/**
 * Yearly personal income tax on employment income.
 * pay: { grossMinor, basicMinor, housingMinor, transportMinor, rentPaidMinor,
 *        pensionRate, nhf (bool), nhisMinor, lifeAssuranceMinor }
 * All yearly. Pension is on basic + housing + transport (Pension Reform Act).
 */
export function payeAnnual(pay, { dateKey }) {
    const rule = ruleFor(PAYE_RULES, dateKey);
    if (!rule) return { taxMinor: 0, rule: null, working: [], reliefs: [] };
    const gross = Math.max(0, pay.grossMinor ?? 0);
    const pensionBase = (pay.basicMinor ?? 0) + (pay.housingMinor ?? 0) + (pay.transportMinor ?? 0);
    const pension = round(pensionBase * (pay.pensionRate ?? rule.pension.employee));
    const nhf = pay.nhf ? round((pay.basicMinor ?? 0) * rule.nhfRate) : 0;
    const nhis = Math.max(0, pay.nhisMinor ?? 0);
    const life = Math.max(0, pay.lifeAssuranceMinor ?? 0);
    const reliefs = [
        { label: 'Pension contribution', minor: pension },
        { label: 'National Housing Fund', minor: nhf },
        { label: 'Health insurance', minor: nhis },
        { label: 'Life assurance', minor: life }
    ];
    if (rule.cra) {
        const cra = Math.max(rule.cra.fixedMinor, round(gross * rule.cra.grossPct)) + round(gross * rule.cra.extraPct);
        reliefs.push({ label: 'Consolidated relief allowance', minor: cra });
    }
    if (rule.rentRelief && pay.rentPaidMinor) {
        reliefs.push({ label: 'Rent relief', minor: Math.min(rule.rentRelief.capMinor, round(pay.rentPaidMinor * rule.rentRelief.pct)) });
    }
    const totalRelief = reliefs.reduce((s, r) => s + r.minor, 0);
    const chargeable = Math.max(0, gross - totalRelief);
    const banded = applyBands(chargeable, rule.bands);
    let tax = banded.taxMinor;
    let minimumApplied = false;
    if (rule.minimumTaxPct && tax < round(gross * rule.minimumTaxPct)) {
        tax = round(gross * rule.minimumTaxPct);
        minimumApplied = true;
    }
    return {
        grossMinor: gross, pensionMinor: pension, nhfMinor: nhf, nhisMinor: nhis,
        reliefs: reliefs.filter((r) => r.minor), totalReliefMinor: totalRelief,
        chargeableMinor: chargeable, taxMinor: tax, working: banded.working, minimumApplied,
        effectiveRate: gross ? tax / gross : 0,
        employerPensionMinor: round(pensionBase * rule.pension.employer),
        rule: cite(rule)
    };
}

/* -------------------------------------------------- Company income tax */

/**
 * Company income tax and levies for one accounting year.
 * c: { turnoverMinor, assessableProfitMinor, fixedAssetsMinor,
 *      professionalServices, nonResident }
 */
export function companyTax(c, { yearEndKey }) {
    const rule = ruleFor(CIT_RULES, yearEndKey);
    if (!rule) return { taxMinor: 0, rule: null };
    const profit = Math.max(0, c.assessableProfitMinor ?? 0);
    const turnover = Math.max(0, c.turnoverMinor ?? 0);
    const lines = [];
    let classification, rate;

    if (rule.tiers) {
        const tier = rule.tiers.find((t) => t.maxTurnoverMinor === null || turnover <= t.maxTurnoverMinor);
        classification = tier.label;
        rate = tier.rate;
    } else {
        const s = rule.small;
        const small = turnover <= s.maxTurnoverMinor
            && (c.fixedAssetsMinor ?? 0) <= s.maxFixedAssetsMinor
            && !(s.excludesProfessionalServices && c.professionalServices);
        classification = small ? 'Small company' : 'Company';
        rate = small ? s.rate : rule.rate;
        if (!small) {
            const why = [];
            if (turnover > s.maxTurnoverMinor) why.push('turnover above the limit');
            if ((c.fixedAssetsMinor ?? 0) > s.maxFixedAssetsMinor) why.push('fixed assets above the limit');
            if (s.excludesProfessionalServices && c.professionalServices) why.push('provides professional services');
            lines.push({ label: 'Not a small company', note: why.join(', ') });
        }
    }
    const cit = round(profit * rate);
    lines.push({ label: `Company income tax at ${(rate * 100).toFixed(0)}%`, minor: cit });
    let levy = 0;
    const isSmall = rate === 0;
    if (rule.developmentLevy && !isSmall && !c.nonResident) {
        levy = round(profit * rule.developmentLevy);
        lines.push({ label: `Development levy at ${(rule.developmentLevy * 100).toFixed(0)}%`, minor: levy });
    }
    if (rule.educationTax && !isSmall) {
        levy = round(profit * rule.educationTax);
        lines.push({ label: `Tertiary education tax at ${(rule.educationTax * 100).toFixed(1).replace(/\.0$/, '')}%`, minor: levy });
    }
    return {
        classification, rate, citMinor: cit, levyMinor: levy, taxMinor: cit + levy,
        assessableProfitMinor: profit, turnoverMinor: turnover, lines,
        note: rule.minimumEffectiveRate?.appliesTo ?? null,
        rule: cite(rule)
    };
}

/* --------------------------------------------------------------- Dates */

/** The `day` of the month after `dateKey`'s month, as YYYY-MM-DD. */
export function dueDateAfter(dateKey, day) {
    const [y, m] = String(dateKey).slice(0, 7).split('-').map(Number);
    const ny = m === 12 ? y + 1 : y;
    const nm = m === 12 ? 1 : m + 1;
    return `${ny}-${String(nm).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function monthBounds(mk) {
    const [y, m] = mk.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { fromKey: `${mk}-01`, toKey: `${mk}-${String(last).padStart(2, '0')}` };
}
