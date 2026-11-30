/**
 * Reading real bank statements.
 *
 * Nigerian bank and fintech exports differ: separate Debit and Credit
 * columns or one signed Amount, "DR"/"CR" markers, day-first dates in several
 * shapes, Excel date serials, a few title rows above the header, and a running
 * balance. This module finds the header, guesses the columns, turns each row
 * into a dated, signed amount, and matches rows against entries already in
 * the ledger. The person checks the column mapping in the preview before
 * anything is written.
 *
 * Pure: takes rows as arrays of cells (from CSV or from SheetJS).
 */

const norm = (h) => String(h ?? '').toLowerCase().replace(/[^a-z]/g, '');

export const COLUMN_SYNONYMS = {
    date: ['date', 'transdate', 'transactiondate', 'trandate', 'txndate', 'valuedate', 'postingdate', 'posteddate', 'bookingdate', 'datetime', 'createdat', 'entrydate', 'paymentdate'],
    description: ['narration', 'description', 'details', 'transactiondetails', 'remarks', 'remark', 'particulars', 'narrative', 'memo', 'transactiondescription', 'beneficiary', 'note'],
    debit: ['debit', 'debits', 'debitamount', 'withdrawal', 'withdrawals', 'withdrawalamount', 'dr', 'moneyout', 'paidout', 'amountout', 'outflow', 'debitngn'],
    credit: ['credit', 'credits', 'creditamount', 'deposit', 'deposits', 'lodgement', 'lodgements', 'lodgment', 'cr', 'moneyin', 'paidin', 'amountin', 'inflow', 'creditngn'],
    amount: ['amount', 'transactionamount', 'amt', 'value', 'amountngn', 'sum'],
    direction: ['type', 'drcr', 'crdr', 'direction', 'transactiontype', 'debitcredit', 'entrytype'],
    balance: ['balance', 'runningbalance', 'closingbalance', 'availablebalance', 'balanceafter', 'ledgerbalance', 'bookbalance'],
    reference: ['reference', 'ref', 'referenceno', 'refno', 'transactionref', 'transactionreference', 'transactionid', 'chequeno', 'chequenumber', 'sessionid', 'documentno']
};

export const MAPPABLE = ['date', 'description', 'debit', 'credit', 'amount', 'direction', 'balance', 'reference'];

/** Guess which column holds what, from one header row. */
export function guessColumns(header) {
    const cells = header.map(norm);
    const used = new Set();
    const map = {};
    for (const field of MAPPABLE) {
        const pos = cells.findIndex((c, i) => !used.has(i) && COLUMN_SYNONYMS[field].includes(c));
        if (pos >= 0) { map[field] = pos; used.add(pos); }
    }
    // Looser second pass: a header that contains a synonym ("Debit Amount (NGN)").
    for (const field of MAPPABLE) {
        if (map[field] !== undefined) continue;
        const pos = cells.findIndex((c, i) => !used.has(i) && c && COLUMN_SYNONYMS[field].some((s) => s.length > 2 && c.includes(s)));
        if (pos >= 0) { map[field] = pos; used.add(pos); }
    }
    return map;
}

function headerScore(map) {
    let score = 0;
    if (map.date !== undefined) score += 2;
    if (map.debit !== undefined && map.credit !== undefined) score += 3;
    else if (map.amount !== undefined) score += 2;
    if (map.description !== undefined) score += 1;
    if (map.balance !== undefined) score += 1;
    return score;
}

/** Banks put titles, account numbers and periods above the header. Find it. */
export function findHeader(rows, scan = 30) {
    let best = { index: -1, map: {}, score: 0 };
    for (let i = 0; i < Math.min(rows.length, scan); i++) {
        const map = guessColumns(rows[i] ?? []);
        const score = headerScore(map);
        if (score > best.score) best = { index: i, map, score };
    }
    return best.score >= 4 ? best : { index: -1, map: {}, score: best.score };
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');

function validDay(y, m, d) {
    if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCMonth() !== m - 1) return null;
    return `${y}-${pad(m)}-${pad(d)}`;
}

/**
 * Parse a statement date to YYYY-MM-DD. Day first, as Nigerian banks print it.
 * Accepts Excel serials, ISO, 05/01/2026, 05-01-26, 05-Jan-2026, 5 Jan 2026,
 * Jan 5, 2026, and any of those followed by a time.
 */
export function parseStatementDate(value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'number' && value > 20000 && value < 80000) {
        // Excel's day 1 is 1900-01-01, with its fictional 29 Feb 1900.
        const ms = Date.UTC(1899, 11, 30) + Math.floor(value) * 86400000;
        const d = new Date(ms);
        return validDay(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    }
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
        return validDay(value.getFullYear(), value.getMonth() + 1, value.getDate());
    }
    const s = String(value).trim().replace(/\s+/g, ' ');
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (m) return validDay(+m[1], +m[2], +m[3]);
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
    if (m) {
        const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
        return validDay(y, +m[2], +m[1]);
    }
    const monthOf = (word) => MONTHS[word.toLowerCase().slice(0, 4)] ?? MONTHS[word.toLowerCase().slice(0, 3)];
    m = s.match(/^(\d{1,2})[-/ .]([A-Za-z]{3,9})[-/ .,]+(\d{2,4})/);
    if (m && monthOf(m[2])) {
        const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
        return validDay(y, monthOf(m[2]), +m[1]);
    }
    m = s.match(/^([A-Za-z]{3,9})[ .-](\d{1,2}),? (\d{4})/);
    if (m && monthOf(m[1])) return validDay(+m[3], monthOf(m[1]), +m[2]);
    return null;
}

/**
 * Parse a money cell to kobo. Handles ₦, NGN, commas, spaces, (brackets) for
 * negatives, a leading minus, and a trailing DR or CR. Returns
 * { minor, marker } where marker is 'dr', 'cr' or null; null when blank.
 */
export function parseMoney(value) {
    if (value === null || value === undefined) return null;
    if (typeof value === 'number') return Number.isFinite(value) ? { minor: Math.round(value * 100), marker: null } : null;
    let s = String(value).trim();
    if (!s || s === '-' || s === '--') return null;
    let marker = null;
    const tail = s.match(/\s*(dr|cr)\.?$/i);
    if (tail) { marker = tail[1].toLowerCase(); s = s.slice(0, tail.index); }
    let negative = false;
    if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
    s = s.replace(/₦|ngn|naira|\s|,/gi, '');
    if (s.startsWith('-')) { negative = !negative; s = s.slice(1); }
    if (s.startsWith('+')) s = s.slice(1);
    if (!/^\d*\.?\d+$/.test(s)) return null;
    const minor = Math.round(Number(s) * 100);
    return { minor: negative ? -minor : minor, marker };
}

function directionWord(value) {
    const s = norm(value);
    if (['dr', 'debit', 'd', 'withdrawal', 'out', 'outflow', 'transferout'].includes(s)) return -1;
    if (['cr', 'credit', 'c', 'deposit', 'in', 'inflow', 'transferin', 'lodgement'].includes(s)) return 1;
    return 0;
}

/**
 * Turn data rows into statement lines using a column map.
 * Each line: { line, date, description, reference, amountMinor (signed),
 * balanceMinor, errors[] }. Rows with no money and no date (totals, blank
 * separators) are dropped.
 */
export function readStatement(rows, headerIndex, map) {
    const out = [];
    const cell = (r, f) => (map[f] === undefined || map[f] === null || map[f] === '' ? undefined : r[Number(map[f])]);
    for (let i = headerIndex + 1; i < rows.length; i++) {
        const r = rows[i] ?? [];
        if (!r.some((c) => String(c ?? '').trim() !== '')) continue;
        const errors = [];
        const date = parseStatementDate(cell(r, 'date'));
        let amountMinor = null;

        const debit = parseMoney(cell(r, 'debit'));
        const credit = parseMoney(cell(r, 'credit'));
        if ((debit && debit.minor) || (credit && credit.minor)) {
            amountMinor = (credit?.minor ? Math.abs(credit.minor) : 0) - (debit?.minor ? Math.abs(debit.minor) : 0);
        } else {
            const amount = parseMoney(cell(r, 'amount'));
            if (amount && amount.minor) {
                const word = directionWord(cell(r, 'direction'));
                if (amount.marker) amountMinor = (amount.marker === 'dr' ? -1 : 1) * Math.abs(amount.minor);
                else if (word) amountMinor = word * Math.abs(amount.minor);
                else amountMinor = amount.minor;
            }
        }
        const balance = parseMoney(cell(r, 'balance'));
        const description = String(cell(r, 'description') ?? '').trim().slice(0, 400);

        // Footer rows: "Total", "Closing balance" with no date.
        if (!date && (amountMinor === null || /total|closing|opening|balance b\/f|brought forward/i.test(description || String(r.join(' '))))) continue;
        if (!date) errors.push('no date this file can read');
        if (amountMinor === null || amountMinor === 0) errors.push('no amount');

        out.push({
            line: i + 1,
            date,
            description,
            reference: String(cell(r, 'reference') ?? '').trim().slice(0, 120),
            amountMinor: amountMinor ?? 0,
            balanceMinor: balance ? (balance.marker === 'dr' ? -Math.abs(balance.minor) : balance.minor) : null,
            errors
        });
    }
    return out;
}

/**
 * Check the running balance: each row's balance should equal the previous
 * one plus its amount. Works whichever way the statement is sorted. Returns
 * the line numbers that break the chain.
 */
export function balanceBreaks(lines) {
    const withBal = lines.filter((l) => l.balanceMinor !== null && !l.errors.length);
    if (withBal.length < 2) return [];
    const forward = (a, b) => a.balanceMinor + b.amountMinor === b.balanceMinor;
    const backward = (a, b) => b.balanceMinor + a.amountMinor === a.balanceMinor;
    let fwd = 0, bwd = 0;
    for (let i = 1; i < withBal.length; i++) {
        if (forward(withBal[i - 1], withBal[i])) fwd++;
        if (backward(withBal[i - 1], withBal[i])) bwd++;
    }
    const test = fwd >= bwd ? forward : backward;
    const breaks = [];
    for (let i = 1; i < withBal.length; i++) if (!test(withBal[i - 1], withBal[i])) breaks.push(withBal[i].line);
    return breaks;
}

/** The closing balance the statement shows: the row with the latest date. */
export function statementClosing(lines) {
    const dated = lines.filter((l) => l.balanceMinor !== null && l.date);
    if (!dated.length) return null;
    const latest = dated.reduce((a, b) => (b.date >= a.date ? b : a));
    return { date: latest.date, balanceMinor: latest.balanceMinor };
}

const dayMs = (d) => Date.parse(d + 'T12:00:00Z');

/**
 * Match statement lines to ledger entries: same signed amount, dated within
 * `windowDays`. Each entry matches at most one line. A shared reference wins
 * over a closer date. Returns lines with `match` (entry id) or null and
 * `candidates` (other possible ids).
 */
export function matchLines(lines, entries, { windowDays = 3 } = {}) {
    const taken = new Set();
    const pool = entries
        .filter((e) => e.status !== 'void' && Number.isFinite(Number(e.amountMinor)))
        .map((e) => ({ id: e.id, amountMinor: Number(e.amountMinor), date: e.effectiveDate, reference: String(e.reference ?? '').toLowerCase() }));

    // Lines with a reference go first so a sure match is not stolen by a near one.
    const order = lines.map((l, i) => i).sort((a, b) => Number(Boolean(lines[b].reference)) - Number(Boolean(lines[a].reference)));
    const result = lines.map((l) => ({ ...l, match: null, candidates: [] }));

    for (const i of order) {
        const l = result[i];
        if (l.errors.length) continue;
        const options = pool
            .filter((e) => !taken.has(e.id) && e.amountMinor === l.amountMinor && e.date
                && Math.abs(dayMs(e.date) - dayMs(l.date)) <= windowDays * 86400000)
            .map((e) => ({
                ...e,
                score: (l.reference && e.reference && (e.reference.includes(l.reference.toLowerCase()) || l.reference.toLowerCase().includes(e.reference)) ? 0 : 10)
                    + Math.abs(dayMs(e.date) - dayMs(l.date)) / 86400000
            }))
            .sort((a, b) => a.score - b.score);
        if (options.length) {
            l.match = options[0].id;
            l.candidates = options.slice(1).map((o) => o.id);
            taken.add(options[0].id);
        }
    }
    return result;
}
