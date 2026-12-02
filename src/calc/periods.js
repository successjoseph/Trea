/**
 * Periods: which month an entry counts in.
 *
 * The rule, the same for every source (manual records, imports, connections):
 *   1. Every entry has two dates: the date it happened (`effectiveDate`, never
 *      changed) and the month it counts in (`monthKey`).
 *   2. A closed month takes nothing new. A late entry counts in the first open
 *      month from today and keeps its real date, marked with `lateFrom`.
 *      A month that was never sealed but comes before a sealed month counts as
 *      closed too: an entry there would change every later sealed balance.
 *   3. The owner or an accountant can reopen a closed month, with a reason.
 *      The reopening is logged with name and time.
 *   4. A locked month (taxes or reports filed) is final. It never reopens.
 *
 * A month is closed when it is sealed (an automatic month-end snapshot exists)
 * or locked, unless it has been reopened and not locked since.
 *
 * Pure: everything it needs is passed in, so the server and tests can use it.
 */

const MONTH = /^\d{4}-\d{2}$/;

function nextMonth(mk) {
    const [y, m] = mk.split('-').map(Number);
    return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

/** Index the two collections once, so repeated checks are cheap. */
export function periodIndex({ snapshots = [], periods = [] } = {}) {
    const sealed = new Set();
    for (const s of snapshots) {
        const mk = s.monthKey ?? s.id;
        if (s.auto !== false && MONTH.test(String(mk))) sealed.add(mk);
    }
    const byMonth = new Map();
    for (const p of periods) {
        const mk = p.monthKey ?? p.id;
        if (MONTH.test(String(mk))) byMonth.set(mk, p);
    }
    return { sealed, byMonth };
}

/**
 * 'open'     - takes new entries
 * 'closed'   - sealed at month end; takes nothing new
 * 'reopened' - sealed, then reopened with a reason; takes entries
 * 'locked'   - filed; final
 */
export function periodState(mk, index) {
    const p = index.byMonth.get(mk);
    if (p?.locked) return 'locked';
    if (index.sealed.has(mk)) return p?.reopened ? 'reopened' : 'closed';
    return 'open';
}

export function isClosed(mk, index) {
    const s = periodState(mk, index);
    return s === 'closed' || s === 'locked';
}

/**
 * True when `mk` was never sealed and a later month was. Reopening the later
 * month does not help: closing it again carries forward a change to its own
 * net, not to its opening balance.
 */
function closedAfter(mk, index) {
    if (periodState(mk, index) !== 'open') return false;
    for (const later of [...index.sealed, ...index.byMonth.keys()]) {
        if (later > mk && periodState(later, index) !== 'open') return true;
    }
    return false;
}

/**
 * Where an entry dated `dateKey` (YYYY-MM-DD) counts.
 * Returns { monthKey, lateFrom } - `lateFrom` is the real month when the entry
 * had to move, otherwise null.
 */
export function postingMonth(dateKey, index, currentMonth) {
    const real = String(dateKey).slice(0, 7);
    if (!isClosed(real, index) && !closedAfter(real, index)) return { monthKey: real, lateFrom: null };
    // First open month from today. The loop is bounded: only a run of locked
    // future months could keep it going, and two years is far past that.
    let mk = currentMonth > real ? currentMonth : nextMonth(real);
    for (let i = 0; i < 24 && isClosed(mk, index); i++) mk = nextMonth(mk);
    return { monthKey: mk, lateFrom: real };
}

/** Rows for the Periods list: every month with entries or a period record. */
export function periodRows(monthsWithEntries, index) {
    const all = new Set([...monthsWithEntries, ...index.sealed, ...index.byMonth.keys()]);
    return [...all].sort().reverse().map((mk) => {
        const p = index.byMonth.get(mk) ?? null;
        return { monthKey: mk, state: periodState(mk, index), record: p, history: p?.history ?? [] };
    });
}

/**
 * Sum of amendments carried forward. A reopened month that was closed again
 * stores its new net; every later sealed closing figure moves by the same
 * difference. Returns a function mk -> delta in minor units.
 */
export function amendmentDeltas(snapshots = [], periods = []) {
    const nets = new Map(snapshots.filter((s) => s.auto !== false).map((s) => [s.monthKey ?? s.id, s.netMinor]));
    const changes = periods
        .filter((p) => Number.isFinite(p.amendedNetMinor) && Number.isFinite(nets.get(p.monthKey ?? p.id)))
        .map((p) => ({ mk: p.monthKey ?? p.id, delta: p.amendedNetMinor - nets.get(p.monthKey ?? p.id) }))
        .sort((a, b) => a.mk.localeCompare(b.mk));
    return (mk) => changes.reduce((sum, c) => (c.mk <= mk ? sum + c.delta : sum), 0);
}
