/**
 * Invoice totals with discounts and tax. Trea calculates; it does not collect.
 *
 * Order of working, per line: quantity x unit price, less the line discount.
 * Then an invoice discount is shared across lines in proportion to their net.
 * VAT is charged on the discounted net of standard-rated lines. Withholding
 * tax the customer is expected to deduct is on the net before VAT.
 *
 * Pure. Amounts in kobo. Quantities may be fractional.
 */
import { VAT_RULES, ruleFor } from './tax/rules.js';

/**
 * inv: { issueDate, lines: [{ description, qty, unitPriceMinor, discountPct,
 *        vatTreatment: 'standard'|'zero'|'exempt' }], discountMinor,
 *        whtRatePct, vatRegistered }
 */
export function invoiceTotals(inv) {
    const rule = ruleFor(VAT_RULES, inv.issueDate ?? '2026-01-01');
    const rate = inv.vatRegistered === false ? 0 : (rule?.rate ?? 0);
    const lines = (inv.lines ?? []).map((l) => {
        const qty = Number(l.qty) || 0;
        const unit = Math.round(Number(l.unitPriceMinor) || 0);
        const gross = Math.round(qty * unit);
        const lineDiscount = Math.round(gross * Math.min(100, Math.max(0, Number(l.discountPct) || 0)) / 100);
        return { ...l, qty, unitPriceMinor: unit, grossMinor: gross, lineDiscountMinor: lineDiscount, netMinor: gross - lineDiscount, vatTreatment: l.vatTreatment ?? 'standard' };
    });
    const netBefore = lines.reduce((s, l) => s + l.netMinor, 0);
    const invoiceDiscount = Math.min(netBefore, Math.max(0, Math.round(Number(inv.discountMinor) || 0)));

    // Share the invoice discount; the last line takes the rounding.
    let given = 0;
    lines.forEach((l, i) => {
        const share = i === lines.length - 1 ? invoiceDiscount - given
            : netBefore ? Math.round(invoiceDiscount * l.netMinor / netBefore) : 0;
        given += share;
        l.sharedDiscountMinor = share;
        l.taxableMinor = l.netMinor - share;
        l.vatMinor = l.vatTreatment === 'standard' ? Math.round(l.taxableMinor * rate) : 0;
    });

    const sum = (pred, k) => lines.filter(pred).reduce((s, l) => s + l[k], 0);
    const subtotal = lines.reduce((s, l) => s + l.grossMinor, 0);
    const discounts = sum(() => true, 'lineDiscountMinor') + invoiceDiscount;
    const net = subtotal - discounts;
    const vat = sum(() => true, 'vatMinor');
    const total = net + vat;
    const wht = Math.round(net * Math.max(0, Number(inv.whtRatePct) || 0) / 100);
    return {
        lines,
        subtotalMinor: subtotal,
        discountMinor: discounts,
        netMinor: net,
        standardNetMinor: sum((l) => l.vatTreatment === 'standard', 'taxableMinor'),
        zeroNetMinor: sum((l) => l.vatTreatment === 'zero', 'taxableMinor'),
        exemptNetMinor: sum((l) => l.vatTreatment === 'exempt', 'taxableMinor'),
        vatRate: rate,
        vatMinor: vat,
        totalMinor: total,
        whtMinor: wht,
        expectedReceiptMinor: total - wht,
        vatRule: rule ? { id: rule.id, verified: rule.verified, source: rule.source } : null
    };
}

/** Journal when an invoice is issued: Dr Receivables, Cr Sales, Cr VAT charged. */
export function invoiceJournal(inv, codes) {
    const t = inv.totals ?? invoiceTotals(inv);
    if (!t.totalMinor) return null;
    return {
        id: 'inv:' + inv.id, source: 'invoice', sourceId: inv.id,
        date: inv.issueDate, monthKey: inv.monthKey || String(inv.issueDate).slice(0, 7),
        memo: `Invoice ${inv.number} to ${inv.customer}`,
        lines: [
            { account: codes.receivable, amountMinor: t.totalMinor },
            { account: inv.incomeAccount || codes.sales, amountMinor: -t.netMinor },
            ...(t.vatMinor ? [{ account: codes.vatOutput, amountMinor: -t.vatMinor }] : [])
        ]
    };
}

/** Next invoice number: the highest numeric suffix used, plus one. */
export function nextInvoiceNumber(invoices, prefix = 'INV-') {
    let max = 0;
    for (const i of invoices) {
        const m = String(i.number ?? '').match(/(\d+)\s*$/);
        if (m) max = Math.max(max, Number(m[1]));
    }
    return prefix + String(max + 1).padStart(4, '0');
}

export function invoiceState(inv, todayKey) {
    if (inv.status === 'void') return 'void';
    if (inv.status === 'paid') return 'paid';
    if (inv.status === 'draft') return 'draft';
    return inv.dueDate && inv.dueDate < todayKey ? 'overdue' : 'issued';
}
