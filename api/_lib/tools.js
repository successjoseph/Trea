/**
 * The read-only questions other apps can ask Trea. One list serves both the
 * REST API (/api/v1/{path}) and the MCP server (/api/mcp), so the two can
 * never disagree.
 *
 * The figures come from the same functions the app uses on screen
 * (src/data/ledger.js, src/features/analytics.js), so an app reading the API
 * sees exactly what the owner sees.
 */
// Month keys and "this month" are Lagos time, as in the app.
process.env.TZ = 'Africa/Lagos';

import { db } from './admin.js';
import { computeTotals, groupByMonth, groupByCategory, effectiveStatus, effectiveMs, effectiveMonthKey, sortByTime } from '../../src/data/ledger.js';
import { readAmountMinor, fmt } from '../../src/core/money.js';
import { monthKey } from '../../src/core/time.js';
import {
    burnRateMinor, averageIncomeMinor, runwayMonths, netFlowThisMonth, monthOverMonth,
    budgetUtilisation, goalProgress, arrearsReport, memberSummaries, computeAlerts, integrityReport
} from '../../src/features/analytics.js';

export class ToolError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

/* ---------------------------------------------------------------- data */

const CACHE_MS = 30 * 1000;
export const MAX_TRANSACTIONS = 50000;
const cache = new Map();

const rows = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

/** Build the figures' input from plain arrays. Also used by the tests. */
export function orgData({ orgId = null, settings = {}, transactions = [], members = [], budgets = [], goals = [], snapshots = [] }) {
    return {
        orgId, settings, transactions, members, budgets, goals, snapshots,
        truncated: transactions.length >= MAX_TRANSACTIONS,
        totals: computeTotals(transactions)
    };
}

/** Drop the cached figures for one org, after a write. */
export function forgetOrg(orgId) {
    cache.delete(orgId);
}

/** Everything the figures need for one org. Cached briefly per warm instance. */
export async function loadOrg(orgId, nowMs = Date.now()) {
    const hit = cache.get(orgId);
    if (hit && nowMs - hit.at < CACHE_MS) return hit.data;

    const org = db().collection('orgs').doc(orgId);
    const [tx, members, budgets, goals, snapshots, settings] = await Promise.all([
        // No orderBy: it would silently drop older documents missing the field.
        org.collection('transactions').limit(MAX_TRANSACTIONS).get(),
        org.collection('members').get(),
        org.collection('budgets').get(),
        org.collection('goals').get(),
        org.collection('snapshots').get(),
        org.collection('meta').doc('settings').get()
    ]);
    const data = orgData({
        orgId,
        settings: settings.data() ?? {},
        transactions: rows(tx),
        members: rows(members),
        budgets: rows(budgets),
        goals: rows(goals),
        snapshots: rows(snapshots)
    });
    cache.set(orgId, { at: nowMs, data });
    return data;
}

/* ------------------------------------------------------------- helpers */

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

const money = (minor) => ({ minor: Math.round(minor), naira: Math.round(minor) / 100, text: fmt(minor) });
const round1 = (n) => Math.round(n * 10) / 10;

function monthArg(value, name) {
    if (value === undefined || value === null || value === '') return null;
    if (!MONTH.test(String(value))) throw new ToolError(400, `${name} must look like 2026-11.`);
    return String(value);
}

function dayArg(value, name) {
    if (value === undefined || value === null || value === '') return null;
    if (!DAY.test(String(value))) throw new ToolError(400, `${name} must look like 2026-11-29.`);
    return String(value);
}

function intArg(value, name, { min, max, fallback }) {
    if (value === undefined || value === null || value === '') return fallback;
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) throw new ToolError(400, `${name} must be a whole number from ${min} to ${max}.`);
    return n;
}

function oneOf(value, name, allowed) {
    if (value === undefined || value === null || value === '') return null;
    if (!allowed.includes(value)) throw new ToolError(400, `${name} must be one of: ${allowed.join(', ')}.`);
    return value;
}

const dayOf = (tx) => tx.effectiveDate || new Date(effectiveMs(tx)).toISOString().slice(0, 10);

/* --------------------------------------------------------------- tools */

const monthRangeSchema = {
    type: 'object',
    properties: {
        from: { type: 'string', description: 'First month, YYYY-MM. Optional.' },
        to: { type: 'string', description: 'Last month, YYYY-MM. Optional.' }
    },
    additionalProperties: false
};

const monthSchema = {
    type: 'object',
    properties: { month: { type: 'string', description: 'Month, YYYY-MM. Defaults to this month (Lagos time).' } },
    additionalProperties: false
};

const noArgs = { type: 'object', properties: {}, additionalProperties: false };

export const TOOLS = [
    {
        name: 'get_summary',
        path: 'summary',
        scope: 'reports.read',
        title: 'Treasury summary',
        description: 'Current balance, money in and out, entries waiting or held for approval, this month\'s net flow, burn rate, average income, runway and change against last month. Each amount has "minor" (kobo), "naira" and "text".',
        inputSchema: noArgs,
        run(d) {
            const t = d.totals;
            const flow = netFlowThisMonth(d);
            const runway = runwayMonths(d);
            const mom = monthOverMonth(d);
            const change = (x) => ({ change: money(x.absolute), percent: round1(x.percent) });
            return {
                organisation: d.settings.orgName ?? null,
                currency: d.settings.currencyCode ?? 'NGN',
                balance: money(t.balanceMinor),
                income: money(t.incomeMinor),
                credits: money(t.creditsMinor),
                debits: money(t.debitsMinor),
                countedEntries: t.activeCount,
                waiting: { count: t.pendingCount, amount: money(t.pendingMinor), note: 'Inside the correction window. Not counted yet.' },
                heldForApproval: { count: t.heldCount, amount: money(t.heldMinor), note: 'Over the approval limit. Not counted until approved.' },
                thisMonth: { month: monthKey(), net: money(flow.net), in: money(flow.inflow), out: money(flow.outflow) },
                burnRatePerMonth: money(burnRateMinor(6, d)),
                averageIncomePerMonth: money(averageIncomeMinor(6, d)),
                runwayMonths: Number.isFinite(runway) ? round1(runway) : null,
                runwayNote: Number.isFinite(runway) ? 'Months the balance lasts at the current net burn.' : 'Not burning down: income covers spending.',
                changeFromLastMonth: {
                    month: mom.currentKey, comparedWith: mom.previousKey,
                    income: change(mom.income), spend: change(mom.spend), net: change(mom.net)
                },
                partialData: d.truncated || undefined
            };
        }
    },
    {
        name: 'get_monthly_totals',
        path: 'months',
        scope: 'reports.read',
        title: 'Monthly totals',
        description: 'Money in, money out and net for each month (counted entries only), and the closing balance for months already sealed.',
        inputSchema: monthRangeSchema,
        run(d, args) {
            const from = monthArg(args.from, 'from');
            const to = monthArg(args.to, 'to');
            const sealed = new Map(d.snapshots.map((s) => [s.monthKey ?? s.id, s]));
            const months = groupByMonth(d.transactions)
                .filter((m) => (!from || m.monthKey >= from) && (!to || m.monthKey <= to))
                .map((m) => {
                    const snap = sealed.get(m.monthKey);
                    return {
                        month: m.monthKey, in: money(m.inMinor), out: money(m.outMinor), net: money(m.netMinor), entries: m.count,
                        sealed: Boolean(snap),
                        closingBalance: Number.isFinite(snap?.closingBalanceMinor) ? money(snap.closingBalanceMinor) : null
                    };
                });
            return { months };
        }
    },
    {
        name: 'get_spending_by_category',
        path: 'categories',
        scope: 'reports.read',
        title: 'Spending by category',
        description: 'Money out per category for one month, largest first, with each category\'s share in percent.',
        inputSchema: monthSchema,
        run(d, args) {
            const month = monthArg(args.month, 'month') ?? monthKey();
            const list = groupByCategory(d.transactions, { monthKey: month });
            const total = list.reduce((s, r) => s + r.totalMinor, 0);
            return {
                month, total: money(total),
                categories: list.map((r) => ({ category: r.category, spent: money(r.totalMinor), share: total ? round1((r.totalMinor / total) * 100) : 0 }))
            };
        }
    },
    {
        name: 'get_budgets',
        path: 'budgets',
        scope: 'reports.read',
        title: 'Budgets',
        description: 'Each active budget for a month: limit, spent, left, percent used and whether it is over.',
        inputSchema: monthSchema,
        run(d, args) {
            const month = monthArg(args.month, 'month') ?? monthKey();
            return {
                month,
                budgets: budgetUtilisation(month, d).map((b) => ({
                    category: b.category, limit: money(b.limitMinor), spent: money(b.spentMinor), left: money(b.remainingMinor),
                    percentUsed: round1(b.ratio * 100), over: b.breached
                }))
            };
        }
    },
    {
        name: 'get_goals',
        path: 'goals',
        scope: 'reports.read',
        title: 'Savings goals',
        description: 'Each savings goal: target, percent funded against the current balance, shortfall, days left and how much is needed each month.',
        inputSchema: noArgs,
        run(d) {
            return {
                goals: goalProgress(d).map((g) => ({
                    name: g.name ?? null, target: money(g.targetMinor), percentFunded: round1(g.ratio * 100),
                    shortfall: money(g.shortfall), deadline: g.deadline ?? null, daysLeft: g.daysLeft, neededPerMonth: money(g.monthlyNeededMinor)
                }))
            };
        }
    },
    {
        name: 'get_alerts',
        path: 'alerts',
        scope: 'reports.read',
        title: 'Alerts',
        description: 'What needs attention now: negative balance, budgets over or near the limit, entries waiting for approval, dues owed, unsealed months, short runway and missed goal deadlines.',
        inputSchema: noArgs,
        run(d) {
            return { alerts: computeAlerts(d).map(({ level, title, body }) => ({ level, title, detail: body })) };
        }
    },
    {
        name: 'get_sealed_months',
        path: 'sealed-months',
        scope: 'reports.read',
        title: 'Sealed months',
        description: 'Months whose totals are sealed and cannot change: opening balance, closing balance and net.',
        inputSchema: monthRangeSchema,
        run(d, args) {
            const from = monthArg(args.from, 'from');
            const to = monthArg(args.to, 'to');
            const months = d.snapshots
                .map((s) => ({ s, mk: s.monthKey ?? s.id }))
                .filter(({ mk }) => MONTH.test(mk) && (!from || mk >= from) && (!to || mk <= to))
                .sort((a, b) => a.mk.localeCompare(b.mk))
                .map(({ s, mk }) => ({
                    month: mk,
                    opening: Number.isFinite(s.openingBalanceMinor) ? money(s.openingBalanceMinor) : null,
                    closing: Number.isFinite(s.closingBalanceMinor) ? money(s.closingBalanceMinor) : null,
                    net: Number.isFinite(s.netMinor) ? money(s.netMinor) : null,
                    automatic: s.auto !== false
                }));
            return { months };
        }
    },
    {
        name: 'list_transactions',
        path: 'transactions',
        scope: 'transactions.read',
        title: 'Ledger entries',
        description: 'Ledger entries, newest first. Filter by day, type, category or status. Pass "next" from the reply as "cursor" for the next page. Member emails are included only if the key can read members.',
        inputSchema: {
            type: 'object',
            properties: {
                from: { type: 'string', description: 'First day, YYYY-MM-DD.' },
                to: { type: 'string', description: 'Last day, YYYY-MM-DD.' },
                type: { type: 'string', enum: ['income', 'credit', 'debit'] },
                category: { type: 'string' },
                status: { type: 'string', enum: ['active', 'pending', 'held', 'void'], description: '"active" entries are the ones counted in the balance.' },
                limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Default 50.' },
                cursor: { type: 'string' }
            },
            additionalProperties: false
        },
        run(d, args, ctx) {
            const from = dayArg(args.from, 'from');
            const to = dayArg(args.to, 'to');
            const type = oneOf(args.type, 'type', ['income', 'credit', 'debit']);
            const status = oneOf(args.status, 'status', ['active', 'pending', 'held', 'void']);
            const category = args.category ? String(args.category) : null;
            const limit = intArg(args.limit, 'limit', { min: 1, max: 200, fallback: 50 });
            const offset = intArg(args.cursor, 'cursor', { min: 0, max: MAX_TRANSACTIONS, fallback: 0 });
            const withMember = ctx.scopes.includes('members.read');
            const matching = sortByTime(d.transactions, 'desc').filter((tx) => {
                const day = dayOf(tx);
                if (from && day < from) return false;
                if (to && day > to) return false;
                if (type && tx.type !== type) return false;
                if (category && (tx.category || 'Uncategorised') !== category) return false;
                if (status && effectiveStatus(tx) !== status) return false;
                return true;
            });
            const entries = matching.slice(offset, offset + limit).map((tx) => ({
                id: tx.id,
                date: dayOf(tx),
                month: effectiveMonthKey(tx),
                type: tx.type ?? null,
                amount: money(readAmountMinor(tx)),
                currency: tx.currency ?? d.settings.currencyCode ?? 'NGN',
                category: tx.category || 'Uncategorised',
                reason: tx.reason ?? '',
                reference: tx.reference || undefined,
                source: tx.source ?? 'manual',
                status: effectiveStatus(tx),
                member: withMember && tx.userId && tx.userId !== 'org' ? tx.userId : undefined
            }));
            const nextOffset = offset + entries.length;
            return { total: matching.length, entries, next: nextOffset < matching.length ? String(nextOffset) : null };
        }
    },
    {
        name: 'check_integrity',
        path: 'integrity',
        scope: 'transactions.read',
        title: 'Integrity check',
        description: 'Data checks over every entry: bad amounts, debits stored as positive, likely duplicates, entries with no date, and sealed months whose entries no longer add up.',
        inputSchema: noArgs,
        run(d) {
            const r = integrityReport(d);
            return { clean: r.clean, checked: r.checked, findings: r.findings.map(({ level, id, message }) => ({ level, entry: id, message })) };
        }
    },
    {
        name: 'get_member_balances',
        path: 'members',
        scope: 'members.read',
        title: 'Member balances',
        description: 'Each member: total paid in, number of entries and the date of the last one.',
        inputSchema: noArgs,
        run(d) {
            return {
                members: memberSummaries(d)
                    .filter((m) => m.status !== 'archived')
                    .map((m) => ({
                        name: m.name ?? null, email: m.email, total: money(m.totalMinor), entries: m.count,
                        lastEntry: m.lastMs ? new Date(m.lastMs).toISOString().slice(0, 10) : null
                    }))
            };
        }
    },
    {
        name: 'get_dues_arrears',
        path: 'arrears',
        scope: 'members.read',
        title: 'Dues owed',
        description: 'Members behind on monthly dues: the months missed and the amount owed. The current month is not counted as late.',
        inputSchema: noArgs,
        run(d) {
            const list = arrearsReport(d);
            return {
                totalOwed: money(list.reduce((s, a) => s + a.owedMinor, 0)),
                members: list.map((a) => ({ name: a.name, email: a.email, monthsMissed: a.missedMonths, owed: money(a.owedMinor) }))
            };
        }
    }
];

export const toolByName = (name) => TOOLS.find((t) => t.name === name);
export const toolByPath = (path) => TOOLS.find((t) => t.path === path);

/** Check the key may run this tool, then run it on the given data. */
export function runOn(d, tool, args, ctx) {
    if (!ctx.scopes.includes(tool.scope)) {
        throw new ToolError(403, `This key cannot read ${tool.title.toLowerCase()}. Give it the "${tool.scope}" permission in Trea.`);
    }
    if (args !== undefined && (args === null || typeof args !== 'object' || Array.isArray(args))) {
        throw new ToolError(400, 'Arguments must be an object.');
    }
    return tool.run(d, args ?? {}, ctx);
}

/** Run one tool for an authenticated key, loading that key's org. */
export async function runTool(tool, args, ctx) {
    if (!ctx.scopes.includes(tool.scope)) return runOn(null, tool, args, ctx);
    return runOn(await loadOrg(ctx.orgId), tool, args, ctx);
}
