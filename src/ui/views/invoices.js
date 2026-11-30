/**
 * Invoices: what customers owe. Draft, issue, record payment, void. Trea
 * prints the invoice; it never collects the money.
 */
import { state } from '../../core/state.js';
import { escapeHtml } from '../../core/dom.js';
import { fmt, toMajor } from '../../core/money.js';
import { dayKey, monthLabel } from '../../core/time.js';
import { can } from '../../core/rbac.js';
import { pageTitle, button, statusDot, listRow, faint, emptyState, panel, factRow, INPUT_CLASS } from '../components.js';
import { invoiceTotals, invoiceState } from '../../calc/invoices.js';

const TONE = { draft: 'pending', issued: 'info', overdue: 'danger', paid: 'active', void: 'void' };
const LABEL = { draft: 'Draft', issued: 'Waiting', overdue: 'Overdue', paid: 'Paid', void: 'Void' };

export function render() {
    const today = dayKey();
    const list = (state.invoices ?? []).slice().sort((a, b) => String(b.issueDate).localeCompare(String(a.issueDate)) || String(b.number).localeCompare(String(a.number)));
    const open = list.filter((i) => ['issued'].includes(i.status));
    const owed = open.reduce((s, i) => s + (i.totals?.totalMinor ?? 0) - (i.payments ?? []).reduce((p, x) => p + x.receivedMinor + x.whtMinor, 0), 0);
    const overdue = open.filter((i) => invoiceState(i, today) === 'overdue').length;
    const actions = can('invoice.manage') && list.length ? button('New invoice', { action: 'invoice:new' }) : '';
    const summary = list.length
        ? `<p class="text-[13px] ink-3 mb-6">${list.length} invoices · ${escapeHtml(fmt(owed))} owed${overdue ? ` · <span class="text-amber-700 dark:text-amber-400">${overdue} overdue</span>` : ''}</p>`
        : '';
    const body = list.length ? `<ul class="hairline-b">${list.map((i) => {
        const s = invoiceState(i, today);
        return listRow({
            title: `${i.number} · ${i.customer}`,
            details: escapeHtml([`Issued ${i.issueDate}`, i.dueDate ? `due ${i.dueDate}` : '', i.totals?.vatMinor ? `VAT ${fmt(i.totals.vatMinor)}` : ''].filter(Boolean).join(' · ')),
            right: `<span class="flex items-center gap-3"><span class="text-[15px] tabular-nums hidden sm:inline">${escapeHtml(fmt(i.totals?.totalMinor ?? 0))}</span>${statusDot(LABEL[s], TONE[s])}</span>`,
            action: 'invoice:open', data: { id: i.id }
        });
    }).join('')}</ul>`
        : faint('Bill customers with VAT worked out, then record their payment when it arrives. Issuing an invoice counts the sale and the VAT.')
          + emptyState('No invoices yet.', can('invoice.manage') ? button('New invoice', { action: 'invoice:new' }) : '');
    return `${pageTitle('Invoices', '', actions)}${summary}${body}`;
}

export function renderInvoiceDialog(id) {
    const inv = (state.invoices ?? []).find((x) => x.id === id);
    if (!inv) return '';
    const s = invoiceState(inv, dayKey());
    const t = inv.totals ?? {};
    const paid = (inv.payments ?? []).reduce((p, x) => p + x.receivedMinor + x.whtMinor, 0);
    const footer = [button('Print', { action: 'invoice:print', data: { id }, tone: 'ghost' })];
    if (can('invoice.manage')) {
        if (inv.status === 'draft') {
            footer.push(button('Edit', { action: 'invoice:edit', data: { id }, tone: 'ghost' }));
            footer.push(button('Issue', { action: 'invoice:issue', data: { id } }));
        }
        if (inv.status === 'issued') footer.push(button('Record payment', { action: 'invoice:paid', data: { id } }));
        if (['draft', 'issued'].includes(inv.status)) footer.unshift(button('Void', { action: 'invoice:void', data: { id }, tone: 'ghost' }));
    }
    return panel({
        kicker: `Invoice ${inv.number} · ${LABEL[s]}`, title: inv.customer, wide: true,
        body: `<ul class="hairline-b">${(inv.lines ?? []).map((l) => `<li class="hairline-t py-2 flex items-baseline justify-between gap-4">
                <span class="min-w-0"><span class="block text-[15px]">${escapeHtml(l.description)}</span>
                <span class="block text-[13px] ink-3">${l.qty} × ${escapeHtml(fmt(l.unitPriceMinor))}${l.discountPct ? ` · ${l.discountPct}% off` : ''}${l.vatTreatment !== 'standard' ? ` · ${l.vatTreatment === 'zero' ? 'zero-rated' : 'exempt'}` : ''}</span></span>
                <span class="text-[15px] tabular-nums">${escapeHtml(fmt(Math.round(l.qty * l.unitPriceMinor * (1 - (l.discountPct || 0) / 100))))}</span></li>`).join('')}</ul>
            ${t.discountMinor ? factRow('Discounts', `− ${fmt(t.discountMinor)}`) : ''}
            ${factRow('Net', fmt(t.netMinor ?? 0))}
            ${factRow(`VAT${t.vatRate ? ` at ${(t.vatRate * 100).toFixed(1).replace(/\.0$/, '')}%` : ''}`, fmt(t.vatMinor ?? 0))}
            ${factRow('Total', fmt(t.totalMinor ?? 0), { strong: true })}
            ${t.whtMinor ? factRow('Tax the customer may withhold', fmt(t.whtMinor)) : ''}
            ${paid ? factRow('Settled so far', fmt(paid)) : ''}
            ${inv.lateFrom ? `<p class="text-[13px] ink-3 mt-3">Counts in ${escapeHtml(monthLabel(inv.monthKey))} because its own month was closed.</p>` : ''}`,
        footer: footer.join('')
    });
}

/** Editor with line rows; lines are added without a re-render. */
export function invoiceLineRow(i, l = {}) {
    const v = (x) => escapeHtml(x ?? '');
    return `<div class="grid grid-cols-2 sm:grid-cols-[1fr_70px_120px_70px_120px] gap-2 mb-2" data-line="${i}">
        <input class="${INPUT_CLASS} col-span-2 sm:col-span-1" data-k="description" placeholder="What it is" value="${v(l.description)}" aria-label="Description, line ${i + 1}">
        <input class="${INPUT_CLASS} text-right" data-k="qty" inputmode="decimal" placeholder="Qty" value="${v(l.qty ?? 1)}" aria-label="Quantity, line ${i + 1}">
        <input class="${INPUT_CLASS} text-right" data-k="unitPrice" inputmode="decimal" placeholder="Price" value="${l.unitPriceMinor != null ? toMajor(l.unitPriceMinor) : ''}" aria-label="Unit price, line ${i + 1}">
        <input class="${INPUT_CLASS} text-right" data-k="discountPct" inputmode="decimal" placeholder="% off" value="${v(l.discountPct || '')}" aria-label="Discount percent, line ${i + 1}">
        <select class="${INPUT_CLASS}" data-k="vatTreatment" aria-label="VAT, line ${i + 1}">
            ${[['standard', 'VAT'], ['zero', 'Zero-rated'], ['exempt', 'Exempt']].map(([val, lab]) => `<option value="${val}"${(l.vatTreatment ?? 'standard') === val ? ' selected' : ''}>${lab}</option>`).join('')}
        </select>
    </div>`;
}

export function renderInvoiceEditor(id = null) {
    const inv = id ? (state.invoices ?? []).find((x) => x.id === id) : null;
    const field = (k, label, value, type = 'text', extra = '') => `<label class="block"><span class="block text-[13px] ink-3 mb-1">${label}</span>
        <input id="inv-${k}" type="${type}" class="${INPUT_CLASS}" value="${escapeHtml(value ?? '')}" ${extra}></label>`;
    const lines = inv?.lines?.length ? inv.lines : [{}];
    const due = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
    return panel({
        kicker: inv ? `Draft ${inv.number}` : 'New invoice', title: inv ? 'Edit invoice' : 'Bill a customer', wide: true,
        body: `<input type="hidden" id="inv-id" value="${escapeHtml(id ?? '')}">
            <div class="grid sm:grid-cols-2 gap-3 mb-4">
                ${field('customer', 'Customer', inv?.customer)}
                ${field('customerEmail', 'Customer email', inv?.customerEmail, 'email')}
                ${field('customerTin', 'Customer TIN', inv?.customerTin)}
                ${field('customerAddress', 'Address', inv?.customerAddress)}
                ${field('issueDate', 'Date', inv?.issueDate ?? dayKey(), 'date')}
                ${field('dueDate', 'Due', inv?.dueDate ?? due, 'date')}
            </div>
            <div id="inv-lines">${lines.map((l, i) => invoiceLineRow(i, l)).join('')}</div>
            ${button('Add a line', { action: 'invoice:line', tone: 'ghost', size: 'sm' })}
            <div class="grid sm:grid-cols-2 gap-3 mt-4">
                ${field('discount', 'Discount on the whole invoice (₦)', inv?.discountMinor ? toMajor(inv.discountMinor) : '', 'text', 'inputmode="decimal"')}
                ${field('whtRatePct', 'Tax the customer will withhold (%)', inv?.whtRatePct || '', 'text', 'inputmode="decimal" placeholder="e.g. 5 for professional fees"')}
            </div>
            <label class="block mt-3"><span class="block text-[13px] ink-3 mb-1">Notes on the invoice</span>
                <textarea id="inv-notes" rows="2" class="${INPUT_CLASS}">${escapeHtml(inv?.notes ?? state.taxProfile?.invoiceNotes ?? '')}</textarea></label>
            <p id="inv-preview" class="text-[15px] mt-4 tabular-nums" aria-live="polite"></p>`,
        footer: button(inv ? 'Save draft' : 'Save as draft', { action: 'invoice:save' })
    });
}

/** Read the editor's fields. */
export function readInvoiceEditor(root) {
    const val = (k) => root.querySelector(`#inv-${k}`)?.value?.trim() ?? '';
    const lines = [...root.querySelectorAll('[data-line]')].map((row) => Object.fromEntries(
        [...row.querySelectorAll('[data-k]')].map((el) => [el.dataset.k, el.value.trim()])
    ));
    return {
        id: val('id') || null, customer: val('customer'), customerEmail: val('customerEmail'), customerTin: val('customerTin'),
        customerAddress: val('customerAddress'), issueDate: val('issueDate'), dueDate: val('dueDate'),
        discount: val('discount'), whtRatePct: val('whtRatePct'), notes: val('notes'), lines
    };
}

/** Live total under the editor. */
export function previewLine(values) {
    const t = invoiceTotals({
        issueDate: values.issueDate || dayKey(),
        vatRegistered: state.taxProfile?.vatRegistered !== false,
        discountMinor: Math.round((Number(String(values.discount).replace(/[^0-9.]/g, '')) || 0) * 100),
        whtRatePct: values.whtRatePct,
        lines: values.lines.map((l) => ({ ...l, unitPriceMinor: Math.round((Number(String(l.unitPrice).replace(/[^0-9.]/g, '')) || 0) * 100) }))
    });
    return `Net ${fmt(t.netMinor)} · VAT ${fmt(t.vatMinor)} · Total ${fmt(t.totalMinor)}${t.whtMinor ? ` · expect ${fmt(t.expectedReceiptMinor)} after withholding` : ''}`;
}

export function invoicePrintHtml(inv) {
    const org = state.org ?? {};
    const p = state.taxProfile ?? {};
    const t = inv.totals ?? {};
    const rows = (inv.lines ?? []).map((l) => {
        const net = Math.round(l.qty * l.unitPriceMinor * (1 - (l.discountPct || 0) / 100));
        return `<tr><td>${escapeHtml(l.description)}${l.vatTreatment !== 'standard' ? ` <span class="muted">(${l.vatTreatment === 'zero' ? 'zero-rated' : 'VAT exempt'})</span>` : ''}</td>
            <td class="n">${l.qty}</td><td class="n">${escapeHtml(fmt(l.unitPriceMinor))}</td><td class="n">${l.discountPct ? l.discountPct + '%' : ''}</td><td class="n">${escapeHtml(fmt(net))}</td></tr>`;
    }).join('');
    const sum = (label, v, cls = '') => `<tr class="${cls}"><td colspan="4">${escapeHtml(label)}</td><td class="n">${escapeHtml(v)}</td></tr>`;
    return `<div class="head">
        <div><h1>${inv.status === 'draft' ? 'Draft invoice' : 'Invoice'} ${escapeHtml(inv.number)}</h1>
            <p class="muted">${escapeHtml(org.orgName ?? '')}${p.address ? '<br>' + escapeHtml(p.address) : ''}${p.tin ? '<br>TIN ' + escapeHtml(p.tin) : ''}${p.vatNumber ? ' · VAT ' + escapeHtml(p.vatNumber) : ''}</p></div>
        <div style="text-align:right"><strong>Bill to</strong><br>${escapeHtml(inv.customer)}${inv.customerAddress ? '<br>' + escapeHtml(inv.customerAddress) : ''}${inv.customerTin ? '<br>TIN ' + escapeHtml(inv.customerTin) : ''}
            <p class="muted">Date ${escapeHtml(inv.issueDate)}${inv.dueDate ? '<br>Due ' + escapeHtml(inv.dueDate) : ''}</p></div></div>
        <table><thead><tr><th>Item</th><th class="n">Qty</th><th class="n">Price</th><th class="n">Discount</th><th class="n">Amount</th></tr></thead>
        <tbody>${rows}
            ${t.discountMinor ? sum('Discounts', '− ' + fmt(t.discountMinor)) : ''}
            ${sum('Net', fmt(t.netMinor ?? 0), 'sub')}
            ${sum(`VAT${t.vatRate ? ' at ' + (t.vatRate * 100).toFixed(1).replace(/\.0$/, '') + '%' : ''}`, fmt(t.vatMinor ?? 0))}
            ${sum('Total due', fmt(t.totalMinor ?? 0), 'total')}
        </tbody></table>
        ${p.bankDetails ? `<h2>How to pay</h2><p>${escapeHtml(p.bankDetails)}</p>` : ''}
        ${inv.notes ? `<p class="note">${escapeHtml(inv.notes)}</p>` : ''}`;
}

export const view = { id: 'invoices', label: 'Invoices', render };
