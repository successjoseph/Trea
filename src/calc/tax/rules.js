/**
 * Nigerian tax rules, stored as data.
 *
 * Each rule set has the dates it applies to, the source it was taken from,
 * and a `verified` flag. A calculation always uses the set in force on the
 * date of the thing being taxed, so a 2025 entry uses 2025 rules.
 *
 * NONE OF THESE IS VERIFIED YET. They were compiled from published summaries
 * by tax firms, not from the gazetted text of the Acts, and the official
 * texts could not be read when this file was written. Every screen that shows
 * a figure from here says so. An accountant must check each set against the
 * official text and set `verified: true` with their name and the date.
 *
 * Amounts are in kobo. Rates are fractions (0.075 is 7.5%).
 */

const N = (naira) => naira * 100;

export const SOURCES = {
    nta2025: { title: 'Nigeria Tax Act 2025 (in force 1 January 2026)', url: 'https://assets.kpmg.com/content/dam/kpmg/ng/pdf/2025/06/The%20Nigeria%20Tax%20Act%20(NTA),%202025.pdf' },
    ntaKpmgUpdates: { title: 'KPMG: Updates to the Nigeria Tax Act', url: 'https://assets.kpmg.com/content/dam/kpmg/ng/pdf/2025/07/Updates%20to%20the%20Nigeria%20Tax%20Act.pdf' },
    ntaEy: { title: 'EY: Nigeria Tax Act 2025 highlights', url: 'https://www.ey.com/en_gl/technical/tax-alerts/nigeria-tax-act-2025-has-been-signed-highlights' },
    pitPwc: { title: 'PwC Worldwide Tax Summaries: Nigeria, individual', url: 'https://taxsummaries.pwc.com/nigeria/individual' },
    rentRelief: { title: 'Forvis Mazars: rent relief under the Nigeria Tax Act 2025', url: 'https://www.forvismazars.com/ng/en/services/tax/nigeria-s-tax-reform-in-focus/rent-relief-allowance-under-2025-nigeria-tax-act' },
    vatMazars: { title: 'Forvis Mazars: VAT changes under the Nigeria Tax Act 2025', url: 'https://www.forvismazars.com/ng/en/services/tax/nigeria-s-tax-reform-in-focus/2025-nta-vat-key-business-changes' },
    wht2024: { title: 'Deduction of Tax at Source (Withholding) Regulations 2024', url: 'https://pwc.com/ng/en/assets/pdf/highlights-of-the-deduction-at-source-regulations-2024.pdf' },
    pita: { title: 'Personal Income Tax Act (as amended to 2020), Sixth Schedule', url: 'https://taxsummaries.pwc.com/nigeria/individual/taxes-on-personal-income' },
    cita: { title: 'Companies Income Tax Act (as amended by the Finance Acts 2019 to 2023)', url: 'https://taxsummaries.pwc.com/nigeria/corporate/taxes-on-corporate-income' },
    vatAct: { title: 'Value Added Tax Act (as amended by the Finance Act 2019)', url: 'https://taxsummaries.pwc.com/nigeria/corporate/other-taxes' },
    pra2014: { title: 'Pension Reform Act 2014, section 4', url: 'https://www.pencom.gov.ng/' }
};

const UNVERIFIED = { verified: false, verifiedBy: null, verifiedOn: null };

/* ------------------------------------------------------------------ VAT */

export const VAT_RULES = [
    {
        id: 'vat-2020', from: '2020-02-01', to: '2025-12-31', ...UNVERIFIED,
        source: SOURCES.vatAct,
        rate: 0.075,
        // Businesses below this yearly turnover need not register or charge VAT.
        smallBusinessTurnoverMinor: N(25_000_000),
        filingDay: 21,
        notes: 'Monthly return by the 21st of the following month.'
    },
    {
        id: 'vat-2026', from: '2026-01-01', to: null, ...UNVERIFIED,
        source: SOURCES.vatMazars,
        rate: 0.075,
        // Small companies (see CIT) are exempt from charging and filing VAT; they may opt in.
        smallBusinessTurnoverMinor: N(50_000_000),
        filingDay: 21,
        zeroRated: ['Basic food items', 'Medical and pharmaceutical products', 'Educational books and tuition', 'Electricity', 'Exports'],
        notes: 'Standard rate unchanged at 7.5%. Basic food, medical items, education and electricity zero-rated. Check the zero-rated and exempt lists in the Act before use.'
    }
];

/* --------------------------------------------------- Withholding tax */

/**
 * Rates by payment type for a resident recipient, company or individual,
 * and for a non-resident. Under the 2024 Regulations the rate is doubled
 * when a recipient has no TIN (not for passive income), and a small supplier
 * is exempt below the per-transaction limit.
 */
export const WHT_RULES = [
    {
        id: 'wht-2024', from: '2024-07-01', to: null, ...UNVERIFIED,
        source: SOURCES.wht2024,
        types: {
            dividend: { label: 'Dividends', company: 0.10, individual: 0.10, nonResident: 0.10, passive: true },
            interest: { label: 'Interest', company: 0.10, individual: 0.10, nonResident: 0.10, passive: true },
            rent: { label: 'Rent', company: 0.10, individual: 0.10, nonResident: 0.10, passive: true },
            royalty: { label: 'Royalties', company: 0.10, individual: 0.05, nonResident: 0.05, passive: true },
            professional: { label: 'Professional, consultancy, technical and management fees', company: 0.05, individual: 0.05, nonResident: 0.10 },
            commission: { label: 'Commission', company: 0.05, individual: 0.05, nonResident: 0.10 },
            directorFee: { label: "Directors' fees", company: 0.15, individual: 0.15, nonResident: 0.20 },
            goods: { label: 'Supply of goods', company: 0.02, individual: 0.02, nonResident: 0.05 },
            construction: { label: 'Construction of roads, bridges, buildings and power plants', company: 0.02, individual: 0.02, nonResident: 0.05 },
            services: { label: 'Other services and contracts', company: 0.02, individual: 0.05, nonResident: 0.10 },
            brokerage: { label: 'Brokerage fees', company: 0.05, individual: 0.05, nonResident: 0.10 }
        },
        noTinMultiplier: 2,
        smallSupplierExemptionMinor: N(2_000_000),
        filingDay: 21,
        notes: 'Remit by the 21st of the following month with a schedule of payees. Rates compiled from summaries; check every row against the gazetted First Schedule.'
    }
];

/* ------------------------------------------------------------------ PAYE */

/**
 * Bands are [width, rate] applied in order to chargeable income; a null width
 * is "everything above".
 */
export const PAYE_RULES = [
    {
        id: 'paye-pita', from: '2011-01-01', to: '2025-12-31', ...UNVERIFIED,
        source: SOURCES.pita,
        bands: [[N(300_000), 0.07], [N(300_000), 0.11], [N(500_000), 0.15], [N(500_000), 0.19], [N(1_600_000), 0.21], [null, 0.24]],
        // Consolidated relief allowance: the higher of N200,000 or 1% of gross, plus 20% of gross.
        cra: { fixedMinor: N(200_000), grossPct: 0.01, extraPct: 0.20 },
        // Minimum tax: 1% of gross when the band calculation comes out lower.
        minimumTaxPct: 0.01,
        rentRelief: null,
        pension: { employee: 0.08, employer: 0.10 },
        nhfRate: 0.025,
        notes: 'Personal Income Tax Act. Pension, NHF and health insurance contributions are deductible.'
    },
    {
        id: 'paye-2026', from: '2026-01-01', to: null, ...UNVERIFIED,
        source: SOURCES.nta2025,
        bands: [[N(800_000), 0], [N(2_200_000), 0.15], [N(9_000_000), 0.18], [N(13_000_000), 0.21], [N(25_000_000), 0.23], [null, 0.25]],
        cra: null,
        minimumTaxPct: 0,
        // Rent relief: 20% of annual rent paid, at most N500,000.
        rentRelief: { pct: 0.20, capMinor: N(500_000) },
        pension: { employee: 0.08, employer: 0.10 },
        nhfRate: 0.025,
        notes: 'Nigeria Tax Act 2025. The consolidated relief allowance is gone; rent relief replaces it. First N800,000 a year is taxed at 0%. The 23% band is reported by some summaries only; check it.'
    }
];

/* -------------------------------------------------- Company income tax */

export const CIT_RULES = [
    {
        id: 'cit-2020', from: '2020-01-01', to: '2025-12-31', ...UNVERIFIED,
        source: SOURCES.cita,
        tiers: [
            { label: 'Small company', maxTurnoverMinor: N(25_000_000), rate: 0 },
            { label: 'Medium company', maxTurnoverMinor: N(100_000_000), rate: 0.20 },
            { label: 'Large company', maxTurnoverMinor: null, rate: 0.30 }
        ],
        educationTax: 0.03,
        developmentLevy: null,
        notes: 'Companies Income Tax Act. Tertiary education tax of 3% of assessable profit (2.5% before 2023) applies to companies that are not small.'
    },
    {
        id: 'cit-2026', from: '2026-01-01', to: null, ...UNVERIFIED,
        source: SOURCES.ntaKpmgUpdates,
        small: { maxTurnoverMinor: N(50_000_000), maxFixedAssetsMinor: N(250_000_000), excludesProfessionalServices: true, rate: 0 },
        rate: 0.30,
        educationTax: null,
        // Development levy: 4% of assessable profits, not for small or non-resident companies.
        developmentLevy: 0.04,
        minimumEffectiveRate: { rate: 0.15, appliesTo: 'Companies in groups with turnover of N50 billion or more, or in multinational groups. Not calculated here.' },
        notes: 'Nigeria Tax Act 2025. A small company has turnover of N50m or less and fixed assets of N250m or less, and does not provide professional services. The draft said N100m; the final text says N50m according to KPMG. The development levy replaces tertiary education tax and other levies.'
    }
];

/** The rule set in force on `dateKey` (YYYY-MM-DD) from a list. */
export function ruleFor(list, dateKey) {
    const d = String(dateKey);
    return list.find((r) => r.from <= d && (r.to === null || d <= r.to)) ?? null;
}

export const ALL_RULES = { VAT: VAT_RULES, WHT: WHT_RULES, PAYE: PAYE_RULES, CIT: CIT_RULES };
