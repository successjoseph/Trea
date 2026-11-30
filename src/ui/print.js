/**
 * Print or save as PDF. The document is written into a hidden frame with its
 * own plain print styles, so the app's dark theme and background never reach
 * paper. The browser's print dialog offers "Save as PDF".
 */
import { escapeHtml } from '../core/dom.js';

const STYLES = `
    * { box-sizing: border-box; }
    body { font: 12px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #141414; margin: 0; padding: 28px 32px; }
    h1 { font-size: 20px; margin: 0 0 4px; letter-spacing: -0.01em; }
    h2 { font-size: 14px; margin: 22px 0 6px; }
    .muted { color: #5e5e5e; }
    .head { display: flex; justify-content: space-between; gap: 24px; margin-bottom: 18px; }
    table { width: 100%; border-collapse: collapse; margin-top: 6px; }
    th, td { text-align: left; padding: 6px 4px; border-bottom: 1px solid #e2e2e2; vertical-align: top; }
    th { font-weight: 600; color: #3d3d3d; font-size: 11px; }
    td.n, th.n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    tr.total td { font-weight: 700; border-top: 1.5px solid #141414; border-bottom: 0; }
    tr.sub td { font-weight: 600; }
    .note { margin-top: 22px; font-size: 10.5px; color: #5e5e5e; }
    @page { margin: 14mm; }
`;

export function printDocument(title, bodyHtml) {
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    doc.open();
    doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${STYLES}</style></head><body>${bodyHtml}</body></html>`);
    doc.close();
    const go = () => {
        frame.contentWindow.focus();
        frame.contentWindow.print();
        setTimeout(() => frame.remove(), 1000);
    };
    if (doc.readyState === 'complete') setTimeout(go, 50);
    else frame.addEventListener('load', go, { once: true });
}

/** A table for print: rows are arrays of cells; `numeric` marks right-aligned columns. */
export function printTable(headers, rows, { numeric = [], totals = null } = {}) {
    const cell = (v, i, tag = 'td') => `<${tag}${numeric.includes(i) ? ' class="n"' : ''}>${escapeHtml(v ?? '')}</${tag}>`;
    return `<table><thead><tr>${headers.map((h, i) => cell(h, i, 'th')).join('')}</tr></thead><tbody>
        ${rows.map((r) => `<tr${r.className ? ` class="${r.className}"` : ''}>${(r.cells ?? r).map((v, i) => cell(v, i)).join('')}</tr>`).join('')}
        ${totals ? `<tr class="total">${totals.map((v, i) => cell(v, i)).join('')}</tr>` : ''}
    </tbody></table>`;
}
