/**
 * Nigerian tax rules, stored as data.
 *
 * Each rule set has the dates it applies to, the source it was taken from,
 * and how it was checked. A calculation always uses the set in force on the
 * date of the thing being taxed, so a 2025 entry uses 2025 rules.
 *
 * `basis` says what a set was checked against:
 *   'law'     the gazetted text of the Act itself;
 *   'summary' a tax firm's summary, because the law's text was not available;
 *   null      not checked (older sets, used only for dates before 2026).
 *
 * Checked on 2026-12-01 against the Nigeria Tax Act 2025 (Act No. 7) and the
 * Nigeria Tax Administration Act 2025 (Act No. 5), both gazetted 26 June 2025.
 * The Withholding Regulations 2024 could not be read, so withholding was
 * checked against PwC's summary of them.
 *
 * Amounts are in kobo. Rates are fractions (0.075 is 7.5%).
 */

const N = (naira) => naira * 100;

export const SOURCES = {
    nta2025: { title: 'Nigeria Tax Act 2025 (Act No. 7), gazetted text', url: 'https://www.lirs.gov.ng/assets/docs/Gazette%20-%20NIGERIA%20TAX%20ACT,%202025.pdf' },
    ntaa2025: { title: 'Nigeria Tax Administration Act 2025 (Act No. 5), gazetted text', url: 'https://gazettengr.com/wp-content/uploads/NIGERIA-TAX-ADMINISTRATION-ACT-2025.pdf' },
    whtPwc: { title: 'PwC Worldwide Tax Summaries: Nigeria, withholding taxes (Withholding Regulations 2024)', url: 'https://taxsummaries.pwc.com/nigeria/corporate/withholding-taxes' },
    pita: { title: 'Personal Income Tax Act (as amended to 2020), Sixth Schedule', url: 'https://taxsummaries.pwc.com/nigeria/individual/taxes-on-personal-income' },
    cita: { title: 'Companies Income Tax Act (as amended by the Finance Acts 2019 to 2023)', url: 'https://taxsummaries.pwc.com/nigeria/corporate/taxes-on-corporate-income' },
    vatAct: { title: 'Value Added Tax Act (as amended by the Finance Act 2019)', url: 'https://taxsummaries.pwc.com/nigeria/corporate/other-taxes' }
};

const UNCHECKED = { verified: false, basis: null, verifiedBy: null, verifiedOn: null };
const LAW = { verified: true, basis: 'law', verifiedBy: 'Claude, against the gazetted text', verifiedOn: '2026-12-01' };
const SUMMARY = { verified: true, basis: 'summary', verifiedBy: "Claude, against PwC's summary (the Regulations' own text was not available)", verifiedOn: '2026-12-01' };

/* ------------------------------------------------------------------ VAT */

export const VAT_RULES = [
    {
        id: 'vat-2020', from: '2020-02-01', to: '2025-12-31', ...UNCHECKED,
        source: SOURCES.vatAct,
        rate: 0.075,
        // Businesses below this yearly turnover need not register or charge VAT.
        smallBusinessTurnoverMinor: N(25_000_000),
        filingDay: 21,
        notes: 'Monthly return by the 21st of the following month. Used only for dates before 2026.'
    },
    {
        id: 'vat-2026', from: '2026-01-01', to: null, ...LAW,
        source: SOURCES.nta2025,
        // NTA s.148.
        rate: 0.075,
        // NTAA s.22(4) and its "small business" definition: turnover of N50m or less,
        // fixed assets under N250m, not professional services. Need not file VAT returns; may opt in.
        smallBusinessTurnoverMinor: N(50_000_000),
        smallBusinessFixedAssetsMinor: N(250_000_000),
        // NTAA s.22(1): return by the 21st of the following month.
        filingDay: 21,
        // NTA s.187.
        zeroRated: [
            'Basic food items',
            'Medical and pharmaceutical products, including herbal medicine',
            'Medical services and medical equipment',
            'Educational books and materials',
            'Tuition (nursery, primary, secondary and tertiary)',
            'Fertilisers, local agricultural chemicals, veterinary medicine and animal feed',
            'Live cattle, goats, sheep and poultry; agricultural seeds and seedlings',
            'Electricity from generation companies to the grid, and from TCN to distribution companies',
            'Exported goods (not oil and gas), exported services and exported incorporeal property',
            'Electric vehicles and parts for assembling them'
        ],
        notes: 'Nigeria Tax Act 2025 s.148 (7.5%) and s.187 (zero rate); Tax Administration Act s.22 (return by the 21st; small businesses need not file). Electricity sold to consumers is not zero-rated.'
    }
];

/* --------------------------------------------------- Withholding tax */

/**
 * Rates by payment type for a resident company or individual, and for a
 * non-resident (nonResidentIndividual where it differs for individuals).
 * null means the type does not apply to that recipient. The rate is doubled,
 * up to noTinMaxRate, when a recipient has no TIN (not for passive income).
 * A small supplier with a TIN is exempt below the per-transaction limit.
 */
export const WHT_RULES = [
    {
        id: 'wht-2025', from: '2025-01-01', to: null, ...SUMMARY,
        source: SOURCES.whtPwc,
        types: {
            dividend: { label: 'Dividends', company: 0.10, individual: 0.10, nonResident: 0.10, passive: true },
            interest: { label: 'Interest', company: 0.10, individual: 0.10, nonResident: 0.10, passive: true },
            rent: { label: 'Rent', company: 0.10, individual: 0.10, nonResident: 0.10, passive: true },
            royalty: { label: 'Royalties', company: 0.10, individual: 0.05, nonResident: 0.10, nonResidentIndividual: 0.05, passive: true },
            professional: { label: 'Professional, consultancy, technical and management fees', company: 0.05, individual: 0.05, nonResident: 0.10 },
            commission: { label: 'Commission', company: 0.05, individual: 0.05, nonResident: 0.10 },
            directorFee: { label: "Directors' fees", company: null, individual: 0.15, nonResident: 0.20 },
            goods: { label: 'Supply of goods', company: 0.02, individual: 0.02, nonResident: null },
            construction: { label: 'Construction of roads, bridges, buildings and power plants', company: 0.02, individual: 0.02, nonResident: 0.05 },
            otherConstruction: { label: 'Other construction', company: 0.05, individual: 0.05, nonResident: 0.10 },
            telecom: { label: 'Telecom tower co-location and similar', company: 0.02, individual: 0.02, nonResident: 0.05 },
            services: { label: 'Other services and contracts', company: 0.02, individual: 0.02, nonResident: 0.05 },
            brokerage: { label: 'Brokerage fees', company: 0.05, individual: 0.05, nonResident: 0.10 }
        },
        noTinMultiplier: 2,
        noTinMaxRate: 0.20,
        smallSupplierExemptionMinor: N(2_000_000),
        // NTAA: amounts withheld are due by the 21st of the following month.
        filingDay: 21,
        notes: 'Withholding Regulations 2024, in force 1 January 2025. Remit by the 21st of the following month with a schedule of payees.'
    }
];

/* ------------------------------------------------------------------ PAYE */

/**
 * Bands are [width, rate] applied in order to chargeable income; a null width
 * is "everything above".
 */
export const PAYE_RULES = [
    {
        id: 'paye-pita', from: '2011-01-01', to: '2025-12-31', ...UNCHECKED,
        source: SOURCES.pita,
        bands: [[N(300_000), 0.07], [N(300_000), 0.11], [N(500_000), 0.15], [N(500_000), 0.19], [N(1_600_000), 0.21], [null, 0.24]],
        // Consolidated relief allowance: the higher of N200,000 or 1% of gross, plus 20% of gross.
        cra: { fixedMinor: N(200_000), grossPct: 0.01, extraPct: 0.20 },
        // Minimum tax: 1% of gross when the band calculation comes out lower.
        minimumTaxPct: 0.01,
        rentRelief: null,
        pension: { employee: 0.08, employer: 0.10 },
        nhfRate: 0.025,
        notes: 'Personal Income Tax Act. Used only for dates before 2026.'
    },
    {
        id: 'paye-2026', from: '2026-01-01', to: null, ...LAW,
        source: SOURCES.nta2025,
        // NTA Fourth Schedule.
        bands: [[N(800_000), 0], [N(2_200_000), 0.15], [N(9_000_000), 0.18], [N(13_000_000), 0.21], [N(25_000_000), 0.23], [null, 0.25]],
        cra: null,
        minimumTaxPct: 0,
        // NTA s.30(2)(a)(vi): 20% of annual rent paid, at most N500,000.
        rentRelief: { pct: 0.20, capMinor: N(500_000) },
        // Rates set by the Pension Reform Act 2014 and the NHF Act; NTA s.30 makes the contributions deductible.
        pension: { employee: 0.08, employer: 0.10 },
        nhfRate: 0.025,
        notes: 'Nigeria Tax Act 2025, s.30 and Fourth Schedule. No consolidated relief allowance and no minimum tax. Deductible: pension, NHF and health insurance contributions, mortgage interest on an owner-occupied home, life insurance, and rent relief. Minimum wage earners pay no income tax (s.58).'
    }
];

/* -------------------------------------------------- Company income tax */

export const CIT_RULES = [
    {
        id: 'cit-2020', from: '2020-01-01', to: '2025-12-31', ...UNCHECKED,
        source: SOURCES.cita,
        tiers: [
            { label: 'Small company', maxTurnoverMinor: N(25_000_000), rate: 0 },
            { label: 'Medium company', maxTurnoverMinor: N(100_000_000), rate: 0.20 },
            { label: 'Large company', maxTurnoverMinor: null, rate: 0.30 }
        ],
        educationTax: 0.03,
        developmentLevy: null,
        notes: 'Companies Income Tax Act. Used only for years ending before 2026.'
    },
    {
        id: 'cit-2026', from: '2026-01-01', to: null, ...LAW,
        source: SOURCES.nta2025,
        // NTA s.56 and its "small company" definition.
        small: { maxTurnoverMinor: N(50_000_000), maxFixedAssetsMinor: N(250_000_000), excludesProfessionalServices: true, rate: 0 },
        rate: 0.30,
        educationTax: null,
        // NTA s.59: 4% of assessable profits, not for small or non-resident companies.
        developmentLevy: 0.04,
        // NTA s.57.
        minimumEffectiveRate: { rate: 0.15, appliesTo: 'A 15% minimum effective rate applies to companies in multinational groups and to companies with turnover of N20 billion or more. Not calculated here.' },
        notes: 'Nigeria Tax Act 2025 s.56, s.57 and s.59. A small company has turnover of N50m or less and fixed assets of N250m or less, and does not provide professional services. The development levy replaces tertiary education tax.'
    }
];

/** The rule set in force on `dateKey` (YYYY-MM-DD) from a list. */
export function ruleFor(list, dateKey) {
    const d = String(dateKey);
    return list.find((r) => r.from <= d && (r.to === null || d <= r.to)) ?? null;
}

export const ALL_RULES = { VAT: VAT_RULES, WHT: WHT_RULES, PAYE: PAYE_RULES, CIT: CIT_RULES };
