/**
 * What an approved app, or a read-and-change app key, can change in Trea.
 *
 * Two kinds of tool:
 *   - everyday tools (record, update, draft, issue, import...) run straight away;
 *   - sensitive tools (void, approve, finish payroll, reopen or close a month,
 *     change settings or the tax profile, remove a member, export everything)
 *     run only inside the 5 minutes after the owner last confirmed with a
 *     passkey. Outside that window the call becomes a request the owner
 *     confirms or refuses in Trea.
 *
 * Never possible through an app, so not here at all: roles and the owner,
 * API keys and connections, approving apps, locking a filed month, sign-in
 * details and passkeys, the audit log, deleting the organisation.
 *
 * Every write is stamped with the app's name and lands in the audit log.
 * Entries go through the same correction window as a person's: the app can
 * change its own entry inside the window; after it, it posts a correcting
 * entry instead.
 *
 * Document shapes match the app's own writes (src/data/transactions.js,
 * src/features/*.js). Calculations come from the same src/calc modules.
 */
process.env.TZ = 'Africa/Lagos';

import { db } from './admin.js';
import { appendAudit, naira } from './audit.js';
import { ToolError, loadOrg, forgetOrg, toolByName, runTool } from './tools.js';
import { requestsOf, holderRef, pauseApp, countActivity, usualCeilingMinor, SENSITIVE_MS, REQUEST_MS } from './apps.js';
import { toMinor } from '../../src/core/money.js';
import { dayKey, monthKey, monthLabel, monthEndMs } from '../../src/core/time.js';
import { periodIndex, periodState, postingMonth } from '../../src/calc/periods.js';
import { groupByMonth, balanceAsOf, effectiveStatus, computeTotals } from '../../src/data/ledger.js';
import { chartOf, validateManualJournal, ACCOUNT_TYPES } from '../../src/calc/accounts.js';
import { payslip, runTotals } from '../../src/calc/payroll.js';
import { loanSchedule } from '../../src/calc/loans.js';
import { invoiceTotals, nextInvoiceNumber } from '../../src/calc/invoices.js';
import { matchLines } from '../../src/calc/bankStatement.js';

/* ------------------------------------------------------------- Helpers */

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const bad = (message) => new ToolError(400, message);
const text = (v, max) => String(v ?? '').trim().slice(0, max);
const orText = (v, max) => text(v, max) || null;

function amountArg(v, name = 'amount') {
    const m = toMinor(v);
    if (!Number.isFinite(m) || m === 0) throw bad(`Give ${name} in naira, above zero.`);
    if (Math.abs(m) > 1e13) throw bad(`${name} is implausibly large. Check for a stray digit.`);
    return Math.abs(m);
}

const optionalMinor = (v) => {
    const m = toMinor(v);
    return Number.isFinite(m) ? Math.abs(m) : 0;
};

function dayArg(v, name, fallback = null) {
    if (v === undefined || v === null || v === '') return fallback;
    if (!DAY.test(String(v))) throw bad(`${name} must look like 2026-11-29.`);
    return String(v);
}

function monthArg(v, name = 'month') {
    if (!MONTH.test(String(v ?? ''))) throw bad(`${name} must look like 2026-11.`);
    return String(v);
}

function emailArg(v, name = 'email') {
    const e = String(v ?? '').trim().toLowerCase();
    if (!EMAIL.test(e) || e.length > 254) throw bad(`${name} must be an email address.`);
    return e;
}

function idArg(v, name = 'id') {
    const id = String(v ?? '');
    if (!/^[A-Za-z0-9_@.+-]{1,254}$/.test(id)) throw bad(`Give the ${name}.`);
    return id;
}

/** Everything one call needs: references, the period rule, stamps and the audit line. */
function helpers(ctx) {
    const org = db().collection('orgs').doc(ctx.orgId);
    const nowMs = Date.now();
    let periods = null;
    let settings = null;

    const h = {
        org, nowMs,
        col: (name) => org.collection(name),
        async get(name, id) {
            const snap = await org.collection(name).doc(id).get();
            return snap.exists ? { id: snap.id, ...snap.data() } : null;
        },
        async all(name) {
            const snap = await org.collection(name).get();
            return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        },
        async settings() {
            if (!settings) settings = (await org.collection('meta').doc('settings').get()).data() ?? {};
            return settings;
        },
        async index() {
            if (!periods) {
                const [snaps, rows] = await Promise.all([h.all('snapshots'), h.all('periods')]);
                periods = periodIndex({ snapshots: snaps, periods: rows });
            }
            return periods;
        },
        async postingFor(dateKey) {
            return postingMonth(dateKey, await h.index(), monthKey(nowMs));
        },
        async stateOf(mk) {
            return periodState(mk, await h.index());
        },
        async windowMs() {
            const configured = Number((await h.settings()).correctionWindowMs);
            return Number.isFinite(configured) ? Math.min(Math.max(configured, 60000), 300000) : 60000;
        },
        stamp: () => ({ updatedAtMs: nowMs, updatedBy: ctx.actor }),
        created: () => ({ createdAtMs: nowMs, createdBy: ctx.actor, appGrantId: ctx.grantId }),
        async audit(action, { category = 'money', targetId = null, detail = '' } = {}) {
            await appendAudit(ctx.orgId, {
                action: `${ctx.appName}: ${action}`,
                category, actorEmail: ctx.actor, actorRole: ctx.kind === 'key' ? 'key' : 'app', targetId,
                detail: [detail, ctx.kind === 'key'
                    ? `Through the app key "${ctx.appName}", made by ${ctx.ownerEmail ?? 'the owner'}.`
                    : `Through ${ctx.appName}, approved by ${ctx.ownerEmail ?? 'the owner'}.`].filter(Boolean).join(' ')
            });
        }
    };
    return h;
}

/* ---------------------------------------------------------- Entries */

function normaliseTax(tax, type) {
    if (!tax || typeof tax !== 'object') return null;
    const vatMinor = optionalMinor(tax.vat);
    const whtMinor = optionalMinor(tax.wht);
    const treatment = ['standard', 'zero', 'exempt', 'none'].includes(tax.vatTreatment) ? tax.vatTreatment : (vatMinor ? 'standard' : 'none');
    if (!vatMinor && !whtMinor && treatment === 'none') return null;
    if (treatment !== 'standard' && vatMinor) throw bad('VAT only applies to a standard-rated item.');
    return {
        vatTreatment: treatment, vatMinor, whtMinor,
        whtType: orText(tax.whtType, 40),
        counterparty: orText(tax.counterparty, 120),
        counterpartyTin: orText(tax.counterpartyTin, 20),
        counterpartyKind: ['company', 'individual'].includes(tax.counterpartyKind) ? tax.counterpartyKind : null,
        direction: type === 'debit' ? 'out' : 'in'
    };
}

function normaliseFx(args, effectiveDate) {
    const currency = String(args.currency ?? 'NGN').toUpperCase().slice(0, 3);
    if (!currency || currency === 'NGN') return {};
    if (!/^[A-Z]{3}$/.test(currency)) throw bad('currency must be a three-letter code, for example USD.');
    const rate = Number(args.fxRate);
    const foreign = Number(args.foreignAmount);
    if (!Number.isFinite(rate) || rate <= 0) throw bad(`Give fxRate, the naira per ${currency} used.`);
    if (!Number.isFinite(foreign) || foreign <= 0) throw bad(`Give foreignAmount, the amount in ${currency}.`);
    return {
        currency, foreignAmountMinor: Math.round(foreign * 100), fxRate: rate,
        fxRateDate: dayArg(args.fxRateDate, 'fxRateDate', effectiveDate), fxRateSource: orText(args.fxRateSource, 80)
    };
}

const defaultCategory = (type) => (type === 'credit' ? 'Dues' : type === 'income' ? 'Donation' : 'Other');

/**
 * Write one entry the way the app does: pending for the correction window,
 * held afterwards if it is spending at or over the approval limit.
 * Stops and pauses the app if the amount is far above anything recent.
 */
async function newEntry(ctx, h, args, extra = {}) {
    const type = args.type;
    if (!['income', 'credit', 'debit'].includes(type)) throw bad('type must be income, credit (a member paying in) or debit (money out).');
    const magnitude = amountArg(args.amount);
    const amountMinor = type === 'debit' ? -magnitude : magnitude;
    const userId = type === 'credit' ? emailArg(args.member, 'member') : 'org';
    const reason = text(args.reason, 400);
    if (type === 'debit' && !reason) throw bad('A debit needs a reason.');
    const effectiveDate = dayArg(args.date, 'date', dayKey(h.nowMs));
    if (Date.parse(effectiveDate + 'T12:00:00') > h.nowMs + 86400000) throw bad('Entries cannot be dated in the future.');

    if (!extra.skipCeiling) {
        const d = await loadOrg(ctx.orgId);
        const ceiling = usualCeilingMinor(d.transactions, h.nowMs);
        if (magnitude > ceiling) {
            await pauseApp(ctx, `tried to record ${naira(magnitude)}, far above this organisation's usual amounts`);
            throw new ToolError(403, `Trea paused this app: ${naira(magnitude)} is far above this organisation's usual amounts. Nothing was recorded. The owner can record it in Trea and resume the app.`);
        }
    }

    const { monthKey: mk, lateFrom } = await h.postingFor(effectiveDate);
    const settings = await h.settings();
    const threshold = Number(settings.approvalThresholdMinor) > 0 ? Number(settings.approvalThresholdMinor) : 0;
    const tax = normaliseTax(args.tax, type);
    const payload = {
        type, userId, amountMinor, amount: amountMinor / 100,
        category: text(args.category, 60) || defaultCategory(type),
        tags: (Array.isArray(args.tags) ? args.tags : []).map((t) => String(t).trim().toLowerCase().slice(0, 24)).filter(Boolean).slice(0, 7).concat('app'),
        reason, source: extra.source ?? 'app', note: text(args.note, 1000), reference: text(args.reference, 300),
        effectiveDate, monthKey: mk, lateFrom, accountCode: orText(args.accountCode, 6),
        ...(tax ? { tax } : {}),
        ...normaliseFx(args, effectiveDate),
        status: 'pending',
        releaseAtMs: h.nowMs + await h.windowMs(),
        approvalRequired: threshold > 0 && magnitude >= threshold && amountMinor < 0,
        approvedBy: null, approvedAtMs: null,
        ...h.created(), adminEmail: ctx.actor, editCount: 0,
        ...extra.fields
    };
    const ref = await h.col('transactions').add({ ...payload, createdAt: new Date(h.nowMs), timestamp: new Date(h.nowMs) });
    await h.audit(`Recorded ${type} of ${naira(magnitude)}${userId !== 'org' ? ' for ' + userId : ''}`,
        { targetId: ref.id, detail: payload.reason || payload.category });
    return { id: ref.id, monthKey: mk, lateFrom, held: payload.approvalRequired, correctableUntil: new Date(payload.releaseAtMs).toISOString() };
}

const correctable = (tx, nowMs) => tx.status === 'pending' && Number(tx.releaseAtMs) > nowMs;

/* ------------------------------------------------------------ Schemas */

const S = {
    str: (description) => ({ type: 'string', description }),
    num: (description) => ({ type: 'number', description }),
    int: (description) => ({ type: 'integer', description }),
    bool: (description) => ({ type: 'boolean', description }),
    obj: (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
};
const naira$ = (what) => S.num(`${what}, in naira (for example 25000.50).`);
const date$ = (what) => S.str(`${what}, YYYY-MM-DD.`);

const taxSchema = S.obj({
    vatTreatment: { type: 'string', enum: ['standard', 'zero', 'exempt', 'none'] },
    vat: naira$('VAT included in the amount'),
    wht: naira$('Withholding tax: withheld by us on money out, or by the payer on money in'),
    whtType: S.str('What the withholding was for, for example "services".'),
    counterparty: S.str('Who was paid or who paid.'),
    counterpartyTin: S.str('Their TIN.'),
    counterpartyKind: { type: 'string', enum: ['company', 'individual'] }
});

const entrySchema = S.obj({
    type: { type: 'string', enum: ['income', 'credit', 'debit'], description: 'income: money in to the organisation. credit: a member paying in (give member). debit: money out (give reason).' },
    amount: naira$('The amount'),
    category: S.str('Category, for example "Rent" or "Dues".'),
    reason: S.str('What it was for. Required for a debit.'),
    date: date$('The day it happened. Defaults to today (Lagos)'),
    member: S.str('For a credit: the member\'s email.'),
    note: S.str('Optional note.'),
    reference: S.str('Bank or receipt reference.'),
    tags: { type: 'array', items: { type: 'string' } },
    accountCode: S.str('Optional account code from the chart of accounts.'),
    tax: taxSchema,
    currency: S.str('If paid in another currency: its code, for example USD. Then give foreignAmount and fxRate.'),
    foreignAmount: S.num('The amount in that currency.'),
    fxRate: S.num('Naira per one unit of that currency.'),
    fxRateDate: date$('Date of the rate'),
    fxRateSource: S.str('Where the rate came from.')
}, ['type', 'amount']);

const invoiceLine = S.obj({
    description: S.str('What was sold.'),
    qty: S.num('Quantity.'),
    unitPrice: naira$('Price for one, before VAT'),
    discountPct: S.num('Discount on this line, percent.'),
    vatTreatment: { type: 'string', enum: ['standard', 'zero', 'exempt'] }
}, ['description', 'qty', 'unitPrice']);

/* -------------------------------------------------------------- Tools */

const tool = (def) => ({ sensitive: false, ...def });

export const APP_TOOLS = [
    /* ---------------- Entries */
    tool({
        name: 'record_entry',
        title: 'Record an entry',
        description: 'Record money in or out. It waits in the correction window (1 to 5 minutes, set by the owner) before it counts; spending at or over the approval limit then waits for a trustee. Amounts in naira.',
        inputSchema: entrySchema,
        run: (ctx, args, h) => newEntry(ctx, h, args)
    }),
    tool({
        name: 'correct_entry',
        title: 'Correct an entry',
        description: 'Fix an entry. Inside its correction window, an entry this app recorded is changed in place. After the window, only the amount can be corrected, by posting a correcting entry for the difference.',
        inputSchema: S.obj({
            id: S.str('The entry id.'),
            amount: naira$('The right amount'),
            reason: S.str('New reason.'), category: S.str('New category.'), note: S.str('New note.'), reference: S.str('New reference.'),
            why: S.str('Why it is being corrected. Shown on a correcting entry.')
        }, ['id']),
        async run(ctx, args, h) {
            const id = idArg(args.id);
            const tx = await h.get('transactions', id);
            if (!tx) throw bad('That entry does not exist.');
            if (tx.status === 'void' || tx.reversedById) throw bad('That entry was reversed. Record a new one instead.');
            if (correctable(tx, h.nowMs)) {
                if (tx.appGrantId !== ctx.grantId) {
                    throw bad(`That entry is in its correction window and was not recorded by this app. Try again after ${new Date(tx.releaseAtMs).toISOString()}.`);
                }
                const update = {};
                if (args.amount !== undefined) {
                    const m = amountArg(args.amount);
                    update.amountMinor = tx.type === 'debit' ? -m : m;
                    update.amount = update.amountMinor / 100;
                }
                if (args.reason !== undefined) update.reason = text(args.reason, 400);
                if (args.category !== undefined) update.category = text(args.category, 60) || tx.category;
                if (args.note !== undefined) update.note = text(args.note, 1000);
                if (args.reference !== undefined) update.reference = text(args.reference, 300);
                if (tx.type === 'debit' && update.reason === '') throw bad('A debit needs a reason.');
                if (!Object.keys(update).length) return { id, changed: false };
                Object.assign(update, { editCount: (tx.editCount ?? 0) + 1, editedBy: ctx.actor, editedAtMs: h.nowMs });
                await h.col('transactions').doc(id).update(update);
                await h.audit(`Corrected pending ${tx.type} before release`, { targetId: id, detail: Object.keys(update).filter((k) => !k.startsWith('edit')).join(', ') });
                return { id, changed: true, inPlace: true };
            }
            if (args.amount === undefined) {
                throw bad('The correction window has closed. Only the amount can be corrected now, with a correcting entry.');
            }
            const right = tx.type === 'debit' ? -amountArg(args.amount) : amountArg(args.amount);
            const diff = right - Number(tx.amountMinor ?? 0);
            if (!diff) return { id, changed: false, note: 'The amount is already right.' };
            const why = text(args.why, 300) || 'Amount corrected';
            const result = await newEntry(ctx, h, {
                type: diff < 0 ? 'debit' : (tx.type === 'credit' ? 'credit' : 'income'),
                amount: Math.abs(diff) / 100, category: tx.category, member: tx.type === 'credit' ? tx.userId : undefined,
                reason: `Correction to ${id}: ${why}`, reference: tx.reference, date: dayKey(h.nowMs), tags: ['correction']
            }, { skipCeiling: true, fields: { correctionOfId: id } });
            return { id, changed: true, inPlace: false, correctingEntry: result };
        }
    }),
    tool({
        name: 'import_statement',
        title: 'Import bank statement lines',
        description: 'Record bank statement lines. Lines that match an existing entry (same amount, within 3 days, reference if given) are skipped. Positive amounts are money in, negative are money out. Up to 500 lines.',
        inputSchema: S.obj({
            lines: {
                type: 'array', maxItems: 500,
                items: S.obj({ date: date$('Day'), amount: S.num('Naira; negative for money out.'), description: S.str('Statement text.'), reference: S.str('Reference.'), category: S.str('Category.') }, ['date', 'amount'])
            }
        }, ['lines']),
        async run(ctx, args, h) {
            const raw = Array.isArray(args.lines) ? args.lines.slice(0, 500) : [];
            if (!raw.length) throw bad('Give at least one line.');
            const lines = raw.map((l, i) => {
                const m = toMinor(l.amount);
                const errors = [];
                if (!DAY.test(String(l.date ?? ''))) errors.push('date');
                if (!Number.isFinite(m) || !m) errors.push('amount');
                return { line: i + 1, date: String(l.date ?? ''), amountMinor: m, description: text(l.description, 400), reference: text(l.reference, 300), category: text(l.category, 60), errors };
            });
            const d = await loadOrg(ctx.orgId);
            const matched = matchLines(lines, d.transactions);
            let recorded = 0;
            const failed = [];
            for (const l of matched) {
                if (l.errors.length) { failed.push({ line: l.line, message: 'Bad ' + l.errors.join(' and ') }); continue; }
                if (l.match) continue;
                try {
                    await newEntry(ctx, h, {
                        type: l.amountMinor > 0 ? 'income' : 'debit', amount: Math.abs(l.amountMinor) / 100,
                        category: l.category || 'Other', date: l.date, reason: l.description || 'Bank statement line',
                        reference: l.reference, tags: ['statement']
                    }, { source: 'statement' });
                    recorded += 1;
                } catch (error) {
                    if (error instanceof ToolError && error.status === 403) throw error;
                    failed.push({ line: l.line, message: error.message });
                }
            }
            const skipped = matched.filter((l) => l.match).length;
            await h.audit(`Imported ${recorded} statement lines`, { category: 'data', detail: `${skipped} already recorded, ${failed.length} failed.` });
            return { recorded, alreadyRecorded: skipped, failed };
        }
    }),
    tool({
        name: 'record_reconciliation',
        title: 'Reconcile with the bank',
        description: 'Record the bank\'s balance on a day, so Trea shows any difference from its own balance.',
        inputSchema: S.obj({ statementBalance: naira$('The balance on the statement'), asOf: date$('Statement date'), note: S.str('Note.') }, ['statementBalance']),
        async run(ctx, args, h) {
            const statementBalanceMinor = toMinor(args.statementBalance);
            if (!Number.isFinite(statementBalanceMinor)) throw bad('Give statementBalance in naira.');
            const d = (forgetOrg(ctx.orgId), await loadOrg(ctx.orgId));
            const computedBalanceMinor = computeTotals(d.transactions).balanceMinor;
            const payload = {
                statementBalanceMinor, computedBalanceMinor, diffMinor: statementBalanceMinor - computedBalanceMinor,
                asOf: dayArg(args.asOf, 'asOf', dayKey(h.nowMs)), note: text(args.note, 400), by: ctx.actor, ...h.created()
            };
            const ref = await h.col('reconciliations').add(payload);
            await h.audit(payload.diffMinor === 0 ? `Reconciled: balances agree at ${naira(computedBalanceMinor)}` : `Reconciled: ${naira(Math.abs(payload.diffMinor))} difference`, { targetId: ref.id, detail: payload.note });
            return { id: ref.id, statementBalance: statementBalanceMinor / 100, treaBalance: computedBalanceMinor / 100, difference: payload.diffMinor / 100 };
        }
    }),

    /* ---------------- Members */
    tool({
        name: 'add_member',
        title: 'Add a member',
        description: 'Add someone whose money flows through the treasury, such as a dues-paying member. This does not let them sign in.',
        inputSchema: S.obj({ email: S.str('Their email.'), name: S.str('Their name.'), duesMonthly: naira$('Monthly dues') }, ['email', 'name']),
        async run(ctx, args, h) {
            const id = emailArg(args.email);
            const name = text(args.name, 80);
            if (!name) throw bad('A member needs a name.');
            const ref = h.col('members').doc(id);
            try {
                await ref.create({ email: id, name, role: 'member', status: 'active', duesMonthlyMinor: optionalMinor(args.duesMonthly), joinDateMs: h.nowMs, joinDate: new Date(h.nowMs), tags: [], ...h.created() });
            } catch (error) {
                if (error?.code === 6) throw bad('That member is already on the list.');
                throw error;
            }
            await h.audit(`Added member ${name} (${id})`, { category: 'people', targetId: id });
            return { id };
        }
    }),
    tool({
        name: 'update_member',
        title: 'Update a member',
        description: 'Change a member\'s name or monthly dues.',
        inputSchema: S.obj({ email: S.str('Their email.'), name: S.str('New name.'), duesMonthly: naira$('New monthly dues') }, ['email']),
        async run(ctx, args, h) {
            const id = emailArg(args.email);
            if (!await h.get('members', id)) throw bad('That member does not exist.');
            const update = {};
            if (args.name !== undefined) { update.name = text(args.name, 80); if (!update.name) throw bad('A member needs a name.'); }
            if (args.duesMonthly !== undefined) update.duesMonthlyMinor = optionalMinor(args.duesMonthly);
            if (!Object.keys(update).length) return { id, changed: false };
            await h.col('members').doc(id).update({ ...update, ...h.stamp() });
            await h.audit(`Updated member ${id}`, { category: 'people', targetId: id, detail: Object.keys(update).join(', ') });
            return { id, changed: true };
        }
    }),

    /* ---------------- Planning */
    tool({
        name: 'save_budget',
        title: 'Set a budget',
        description: 'Set or change a monthly budget for a category. It is for reports only and never blocks anything. Give id to change an existing budget.',
        inputSchema: S.obj({ id: S.str('Budget id, to change one.'), category: S.str('Category.'), limit: naira$('Monthly limit') }, ['category', 'limit']),
        async run(ctx, args, h) {
            const category = text(args.category, 60);
            if (!category) throw bad('Give the category.');
            const limitMinor = amountArg(args.limit, 'limit');
            const all = await h.all('budgets');
            if (all.some((b) => b.category === category && b.id !== args.id)) throw bad(`There is already a budget for ${category}.`);
            const payload = { category, limitMinor, active: true, ...h.stamp() };
            if (args.id) {
                if (!all.some((b) => b.id === args.id)) throw bad('That budget does not exist.');
                await h.col('budgets').doc(String(args.id)).update(payload);
                await h.audit(`Changed the ${category} budget to ${naira(limitMinor)}/month`, { category: 'governance', targetId: args.id });
                return { id: args.id };
            }
            const ref = await h.col('budgets').add({ ...payload, ...h.created() });
            await h.audit(`Set a ${naira(limitMinor)}/month budget for ${category}`, { category: 'governance', targetId: ref.id });
            return { id: ref.id };
        }
    }),
    tool({
        name: 'save_goal',
        title: 'Set a savings goal',
        description: 'Create or change a savings goal. Give id to change one.',
        inputSchema: S.obj({ id: S.str('Goal id.'), name: S.str('Name.'), target: naira$('Target'), deadline: date$('Deadline'), note: S.str('Note.') }, ['name', 'target']),
        async run(ctx, args, h) {
            const name = text(args.name, 80);
            if (!name) throw bad('Give the goal a name.');
            const payload = { name, targetMinor: amountArg(args.target, 'target'), deadline: dayArg(args.deadline, 'deadline'), note: text(args.note, 300), status: 'active', ...h.stamp() };
            if (args.id) {
                if (!await h.get('goals', idArg(args.id))) throw bad('That goal does not exist.');
                await h.col('goals').doc(args.id).update(payload);
                await h.audit(`Updated goal "${name}"`, { category: 'governance', targetId: args.id });
                return { id: args.id };
            }
            const ref = await h.col('goals').add({ ...payload, ...h.created() });
            await h.audit(`Created goal "${name}" targeting ${naira(payload.targetMinor)}`, { category: 'governance', targetId: ref.id });
            return { id: ref.id };
        }
    }),
    tool({
        name: 'save_recurring',
        title: 'Set a recurring entry',
        description: 'Create or change an entry Trea records every month on a set day. Give id to change one.',
        inputSchema: S.obj({
            id: S.str('Recurring entry id.'), label: S.str('Name, used as the reason.'),
            type: { type: 'string', enum: ['income', 'credit', 'debit'] }, amount: naira$('Amount'),
            category: S.str('Category.'), dayOfMonth: S.int('Day of the month, 1 to 28.'), member: S.str('For a credit: the member\'s email.'),
            active: S.bool('false pauses it.')
        }, ['label', 'type', 'amount', 'dayOfMonth']),
        async run(ctx, args, h) {
            const label = text(args.label, 80);
            if (!label) throw bad('Give it a name.');
            if (!['income', 'credit', 'debit'].includes(args.type)) throw bad('type must be income, credit or debit.');
            const day = Number(args.dayOfMonth);
            if (!Number.isInteger(day) || day < 1 || day > 28) throw bad('dayOfMonth must be 1 to 28.');
            const m = amountArg(args.amount);
            const payload = {
                label, type: args.type, amountMinor: args.type === 'debit' ? -m : m, category: text(args.category, 60) || 'Other',
                userId: args.type === 'credit' ? emailArg(args.member, 'member') : 'org', dayOfMonth: day,
                active: args.active !== false, ...h.stamp()
            };
            if (args.id) {
                if (!await h.get('recurring', idArg(args.id))) throw bad('That recurring entry does not exist.');
                await h.col('recurring').doc(args.id).update(payload);
                await h.audit(`Updated recurring entry "${label}"`, { category: 'governance', targetId: args.id });
                return { id: args.id };
            }
            const ref = await h.col('recurring').add({ ...payload, lastRunMonthKey: null, ...h.created() });
            await h.audit(`Created recurring ${args.type} "${label}" for ${naira(m)} on day ${day}`, { category: 'governance', targetId: ref.id });
            return { id: ref.id };
        }
    }),

    /* ---------------- Invoices */
    tool({
        name: 'save_invoice',
        title: 'Draft an invoice',
        description: 'Draft a sales invoice, or change a draft (give id). VAT is worked out from the lines and the tax profile. Issue it with issue_invoice.',
        inputSchema: S.obj({
            id: S.str('Draft invoice id, to change one.'), number: S.str('Invoice number. Defaults to the next one.'),
            customer: S.str('Who it is for.'), customerEmail: S.str('Their email.'), customerTin: S.str('Their TIN.'), customerAddress: S.str('Their address.'),
            issueDate: date$('Issue date. Defaults to today'), dueDate: date$('Due date'),
            lines: { type: 'array', items: invoiceLine, minItems: 1, maxItems: 100 },
            discount: naira$('Discount on the whole invoice'), whtRatePct: S.num('Withholding the customer will deduct, percent.'), notes: S.str('Notes.')
        }, ['customer', 'lines']),
        async run(ctx, args, h) {
            const taxProfile = (await h.org.collection('meta').doc('tax').get()).data() ?? {};
            const lines = (Array.isArray(args.lines) ? args.lines : []).slice(0, 100).map((l) => ({
                description: text(l.description, 200), qty: Number(l.qty) || 0, unitPriceMinor: optionalMinor(l.unitPrice),
                discountPct: Math.max(0, Math.min(100, Number(l.discountPct) || 0)),
                vatTreatment: ['standard', 'zero', 'exempt'].includes(l.vatTreatment) ? l.vatTreatment : 'standard'
            })).filter((l) => l.description && l.qty);
            const inv = {
                customer: text(args.customer, 120), customerEmail: orText(args.customerEmail, 120), customerTin: orText(args.customerTin, 20),
                customerAddress: orText(args.customerAddress, 300), issueDate: dayArg(args.issueDate, 'issueDate', dayKey(h.nowMs)),
                dueDate: dayArg(args.dueDate, 'dueDate'), lines, discountMinor: optionalMinor(args.discount),
                whtRatePct: Math.max(0, Math.min(20, Number(args.whtRatePct) || 0)), vatRegistered: taxProfile.vatRegistered !== false,
                notes: text(args.notes, 600)
            };
            if (!inv.customer) throw bad('Give the customer.');
            if (!lines.length) throw bad('Add at least one line with a description and quantity.');
            const { lines: _working, ...totals } = invoiceTotals(inv);
            inv.totals = totals;
            if (args.id) {
                const old = await h.get('invoices', idArg(args.id));
                if (!old) throw bad('That invoice does not exist.');
                if (old.status !== 'draft') throw bad('Only a draft can be changed. Void it and draft a new one.');
                await h.col('invoices').doc(args.id).update({ ...inv, ...h.stamp() });
                await h.audit(`Updated draft invoice ${old.number}`, { targetId: args.id });
                return { id: args.id, number: old.number, total: totals.totalMinor / 100 };
            }
            const all = await h.all('invoices');
            const number = text(args.number, 40) || nextInvoiceNumber(all, taxProfile.invoicePrefix || 'INV-');
            if (all.some((i) => i.number === number)) throw bad(`Invoice ${number} already exists.`);
            const ref = await h.col('invoices').add({ ...inv, number, status: 'draft', ...h.stamp(), ...h.created() });
            await h.audit(`Drafted invoice ${number} to ${inv.customer} for ${naira(totals.totalMinor)}`, { targetId: ref.id });
            return { id: ref.id, number, total: totals.totalMinor / 100 };
        }
    }),
    tool({
        name: 'issue_invoice',
        title: 'Issue an invoice',
        description: 'Issue a draft invoice. The sale and its VAT then count in the books.',
        inputSchema: S.obj({ id: S.str('Invoice id.') }, ['id']),
        async run(ctx, args, h) {
            const inv = await h.get('invoices', idArg(args.id));
            if (!inv) throw bad('That invoice does not exist.');
            if (inv.status !== 'draft') throw bad('That invoice is already issued.');
            const { monthKey: mk, lateFrom } = await h.postingFor(inv.issueDate);
            await h.col('invoices').doc(inv.id).update({ status: 'issued', monthKey: mk, lateFrom, issuedAtMs: h.nowMs, ...h.stamp() });
            await h.audit(`Issued invoice ${inv.number} to ${inv.customer} for ${naira(inv.totals.totalMinor)}`, { targetId: inv.id });
            return { id: inv.id, number: inv.number, monthKey: mk };
        }
    }),
    tool({
        name: 'mark_invoice_paid',
        title: 'Record an invoice payment',
        description: 'Record money received for an issued invoice. Defaults to the full amount less any withholding.',
        inputSchema: S.obj({ id: S.str('Invoice id.'), receivedOn: date$('Day received'), received: naira$('Amount received'), whtWithheld: naira$('Tax the customer withheld') }, ['id']),
        async run(ctx, args, h) {
            const inv = await h.get('invoices', idArg(args.id));
            if (!inv) throw bad('That invoice does not exist.');
            if (inv.status !== 'issued') throw bad('Only an issued invoice can be marked paid.');
            const wht = args.whtWithheld === undefined ? inv.totals.whtMinor : optionalMinor(args.whtWithheld);
            const got = args.received === undefined ? inv.totals.totalMinor - wht : optionalMinor(args.received);
            if (!got) throw bad('Give the amount received.');
            if (got + wht > inv.totals.totalMinor) throw bad('That is more than the invoice total.');
            const receivedOn = dayArg(args.receivedOn, 'receivedOn', dayKey(h.nowMs));
            const tx = await newEntry(ctx, h, {
                type: 'income', amount: got / 100, category: 'Customer payment', date: receivedOn,
                reason: `Payment for invoice ${inv.number} from ${inv.customer}`, reference: inv.number, tags: ['invoice'],
                tax: wht ? { vatTreatment: 'none', wht: wht / 100, counterparty: inv.customer, counterpartyTin: inv.customerTin, counterpartyKind: 'company' } : null
            }, { skipCeiling: true });
            const fully = got + wht === inv.totals.totalMinor;
            await h.col('invoices').doc(inv.id).update({
                status: fully ? 'paid' : 'issued',
                payments: [...(inv.payments ?? []), { txId: tx.id, receivedOn, receivedMinor: got, whtMinor: wht }],
                paidAtMs: fully ? h.nowMs : null, ...h.stamp()
            });
            await h.audit(`${fully ? 'Settled' : 'Part payment on'} invoice ${inv.number}: ${naira(got)} received`, { targetId: inv.id });
            return { id: inv.id, entry: tx.id, settled: fully };
        }
    }),

    /* ---------------- Payroll */
    tool({
        name: 'save_employee',
        title: 'Add or update a person on payroll',
        description: 'Add someone to payroll, or change their pay (give id). Monthly amounts in naira.',
        inputSchema: S.obj({
            id: S.str('Employee id, to change one.'), name: S.str('Name.'), email: S.str('Email.'), role: S.str('Job title.'),
            tin: S.str('TIN.'), pensionPin: S.str('Pension PIN.'), basic: naira$('Monthly basic pay'), housing: naira$('Monthly housing'),
            transport: naira$('Monthly transport'), other: naira$('Other monthly allowances'), nhis: naira$('Monthly NHIS'),
            rentAnnual: naira$('Rent paid a year, for rent relief'), pensionRate: S.num('Employee pension percent. Default 8.'),
            nhf: S.bool('Pays NHF.'), startDate: date$('Start date'), status: { type: 'string', enum: ['active', 'left'] }
        }, ['name', 'basic']),
        async run(ctx, args, h) {
            const name = text(args.name, 80);
            if (!name) throw bad('Give the person\'s name.');
            const payload = {
                name, email: text(args.email, 120).toLowerCase() || null, role: orText(args.role, 80), tin: orText(args.tin, 20),
                pensionPin: orText(args.pensionPin, 30), basicMinor: optionalMinor(args.basic), housingMinor: optionalMinor(args.housing),
                transportMinor: optionalMinor(args.transport), otherMinor: optionalMinor(args.other), nhisMinor: optionalMinor(args.nhis),
                rentAnnualMinor: optionalMinor(args.rentAnnual), nhf: Boolean(args.nhf), startDate: dayArg(args.startDate, 'startDate'),
                status: args.status === 'left' ? 'left' : 'active', ...h.stamp()
            };
            if (args.pensionRate !== undefined && args.pensionRate !== null) payload.pensionRate = Math.min(0.5, Math.max(0, Number(args.pensionRate) / 100));
            if (!payload.basicMinor) throw bad('Give the monthly basic pay.');
            if (args.id) {
                if (!await h.get('employees', idArg(args.id))) throw bad('That person is not on payroll.');
                await h.col('employees').doc(args.id).update(payload);
                await h.audit(`Updated ${name} on payroll`, { targetId: args.id });
                return { id: args.id };
            }
            const ref = await h.col('employees').add({ ...payload, ...h.created() });
            await h.audit(`Added ${name} to payroll`, { targetId: ref.id });
            return { id: ref.id };
        }
    }),
    tool({
        name: 'draft_payroll_run',
        title: 'Draft a payroll run',
        description: 'Work out a month\'s payslips (PAYE, pension, NHF, NHIS, net pay) for everyone active, as a draft. Finishing it is a separate, sensitive step.',
        inputSchema: S.obj({ month: S.str('Month to pay, YYYY-MM.') }, ['month']),
        async run(ctx, args, h) {
            const mk = monthArg(args.month);
            const [runs, people] = await Promise.all([h.all('payroll_runs'), h.all('employees')]);
            const existing = runs.find((r) => r.monthKey === mk && r.status !== 'void');
            if (existing?.status === 'final') throw bad(`${monthLabel(mk)} payroll is already finished.`);
            const active = people.filter((e) => e.status !== 'left' && (!e.startDate || e.startDate.slice(0, 7) <= mk));
            if (!active.length) throw bad('Add people to payroll first.');
            const slips = active.map((e) => {
                const s = payslip(e, mk);
                return {
                    employeeId: e.id, name: e.name, tin: e.tin ?? null, earnings: s.earnings, deductions: s.deductions,
                    grossMinor: s.grossMinor, payeMinor: s.payeMinor, pensionMinor: s.pensionMinor, nhfMinor: s.nhfMinor,
                    nhisMinor: s.nhisMinor, netMinor: s.netMinor, employerPensionMinor: s.employerPensionMinor, ruleId: s.rule?.id ?? null
                };
            });
            const payload = { monthKey: mk, status: 'draft', slips, totals: runTotals(slips), ...h.stamp() };
            let id = existing?.id;
            if (id) await h.col('payroll_runs').doc(id).update(payload);
            else id = (await h.col('payroll_runs').add({ ...payload, ...h.created() })).id;
            await h.audit(`${existing ? 'Recalculated' : 'Drafted'} ${monthLabel(mk)} payroll for ${slips.length} people`, { targetId: id });
            return { id, people: slips.length, net: payload.totals.netMinor / 100, paye: payload.totals.payeMinor / 100 };
        }
    }),

    /* ---------------- Assets and loans */
    tool({
        name: 'save_asset',
        title: 'Add or update an asset',
        description: 'Record equipment, vehicles or property, with how it wears out. Give id to change one.',
        inputSchema: S.obj({
            id: S.str('Asset id.'), name: S.str('Name.'), cost: naira$('What it cost'), residual: naira$('Worth at the end'),
            acquiredOn: date$('Day bought'), usefulLifeYears: S.num('Years of use. Default 5.'),
            method: { type: 'string', enum: ['straight', 'reducing'] }, ratePct: S.num('For reducing balance: percent a year.'),
            disposedOn: date$('Day sold or scrapped'), location: S.str('Where it is.')
        }, ['name', 'cost', 'acquiredOn']),
        async run(ctx, args, h) {
            const name = text(args.name, 80);
            if (!name) throw bad('Name the asset.');
            const cost = amountArg(args.cost, 'cost');
            const acquiredOn = dayArg(args.acquiredOn, 'acquiredOn');
            if (!acquiredOn) throw bad('Give acquiredOn.');
            const payload = {
                name, costMinor: cost, residualMinor: Math.min(cost, optionalMinor(args.residual)), acquiredOn,
                usefulLifeMonths: Math.max(1, Math.round(Number(args.usefulLifeYears || 5) * 12)),
                method: args.method === 'reducing' ? 'reducing' : 'straight', ratePct: Math.max(0, Math.min(100, Number(args.ratePct) || 25)),
                disposedOn: dayArg(args.disposedOn, 'disposedOn'), location: orText(args.location, 80), archived: false, ...h.stamp()
            };
            if (args.id) {
                if (!await h.get('assets', idArg(args.id))) throw bad('That asset does not exist.');
                await h.col('assets').doc(args.id).update(payload);
                await h.audit(`Updated asset ${name}`, { targetId: args.id });
                return { id: args.id };
            }
            payload.postingFrom = (await h.postingFor(acquiredOn)).monthKey;
            const ref = await h.col('assets').add({ ...payload, ...h.created() });
            await h.audit(`Added asset ${name} at ${naira(cost)}`, { targetId: ref.id });
            return { id: ref.id };
        }
    }),
    tool({
        name: 'save_loan',
        title: 'Add or update a loan',
        description: 'Record money borrowed (received) or lent (given), with its terms. Give id to change one.',
        inputSchema: S.obj({
            id: S.str('Loan id.'), name: S.str('Name, for example "Bank of Industry loan".'), counterparty: S.str('Lender or borrower.'),
            direction: { type: 'string', enum: ['received', 'given'] }, principal: naira$('Amount borrowed or lent'),
            annualRatePct: S.num('Interest a year, percent.'), startDate: date$('Start date'), termMonths: S.int('Months.'),
            method: { type: 'string', enum: ['amortising', 'interest-only', 'flat'] }, status: { type: 'string', enum: ['open', 'closed'] }
        }, ['name', 'principal', 'startDate']),
        async run(ctx, args, h) {
            const name = text(args.name, 80);
            if (!name) throw bad('Name the loan.');
            const startDate = dayArg(args.startDate, 'startDate');
            if (!startDate) throw bad('Give startDate.');
            const payload = {
                name, counterparty: orText(args.counterparty, 80), direction: args.direction === 'given' ? 'given' : 'received',
                principalMinor: amountArg(args.principal, 'principal'), annualRatePct: Math.max(0, Number(args.annualRatePct) || 0), startDate,
                termMonths: Math.max(1, Math.round(Number(args.termMonths) || 12)),
                method: ['amortising', 'interest-only', 'flat'].includes(args.method) ? args.method : 'amortising',
                status: args.status === 'closed' ? 'closed' : 'open', ...h.stamp()
            };
            if (args.id) {
                if (!await h.get('loans', idArg(args.id))) throw bad('That loan does not exist.');
                await h.col('loans').doc(args.id).update(payload);
                await h.audit(`Updated loan ${name}`, { targetId: args.id });
                return { id: args.id };
            }
            const ref = await h.col('loans').add({ ...payload, paidRows: [], ...h.created() });
            await h.audit(`Added loan ${name} of ${naira(payload.principalMinor)}`, { targetId: ref.id });
            return { id: ref.id };
        }
    }),
    tool({
        name: 'record_loan_payment',
        title: 'Record a loan payment',
        description: 'Record one scheduled loan payment as two entries, principal and interest.',
        inputSchema: S.obj({ loanId: S.str('Loan id.'), n: S.int('Payment number on the schedule.'), date: date$('Day paid') }, ['loanId', 'n']),
        async run(ctx, args, h) {
            const loan = await h.get('loans', idArg(args.loanId, 'loanId'));
            if (!loan) throw bad('That loan does not exist.');
            const row = loanSchedule(loan).find((r) => r.n === Number(args.n));
            if (!row) throw bad('That payment is not on the schedule.');
            if ((loan.paidRows ?? []).includes(row.n)) throw bad('That payment is already recorded.');
            const given = loan.direction === 'given';
            const base = { type: given ? 'income' : 'debit', date: dayArg(args.date, 'date', dayKey(h.nowMs)), reference: `loan:${loan.id}:${row.n}`, tags: ['loan'] };
            const out = [];
            if (row.principalMinor) out.push((await newEntry(ctx, h, { ...base, amount: row.principalMinor / 100, category: given ? 'Loan repaid to us' : 'Loan repayment', reason: `${loan.name}: payment ${row.n} principal` }, { skipCeiling: true })).id);
            if (row.interestMinor) out.push((await newEntry(ctx, h, { ...base, amount: row.interestMinor / 100, category: given ? 'Interest' : 'Loan interest', reason: `${loan.name}: payment ${row.n} interest` }, { skipCeiling: true })).id);
            await h.col('loans').doc(loan.id).update({ paidRows: [...(loan.paidRows ?? []), row.n], ...h.stamp() });
            return { entries: out };
        }
    }),

    /* ---------------- The books */
    tool({
        name: 'post_journal',
        title: 'Post a journal',
        description: 'Post a balanced double-entry journal. Each line has an account code and a debit or a credit in naira; debits must equal credits.',
        inputSchema: S.obj({
            date: date$('Journal date'), memo: S.str('What it is for.'),
            lines: { type: 'array', minItems: 2, maxItems: 50, items: S.obj({ account: S.str('Account code.'), debit: S.num('Debit, naira.'), credit: S.num('Credit, naira.'), memo: S.str('Line note.') }, ['account']) }
        }, ['date', 'lines']),
        async run(ctx, args, h) {
            const date = dayArg(args.date, 'date');
            if (!date) throw bad('Give the date.');
            const signed = (Array.isArray(args.lines) ? args.lines.slice(0, 50) : []).map((l) => ({
                account: text(l.account, 6), amountMinor: (optionalMinor(l.debit)) - (optionalMinor(l.credit)), memo: text(l.memo, 120)
            }));
            const check = validateManualJournal({ date, lines: signed, kind: 'manual' }, chartOf(await h.all('accounts')));
            if (!check.ok) throw bad(check.errors[0]);
            const { monthKey: mk, lateFrom } = await h.postingFor(date);
            const total = check.lines.filter((l) => l.amountMinor > 0).reduce((s, l) => s + l.amountMinor, 0);
            const memo = text(args.memo, 300);
            const ref = await h.col('journals').add({
                date, monthKey: mk, lateFrom, kind: 'manual', memo,
                lines: check.lines.map((l) => ({ account: l.account, amountMinor: Math.round(l.amountMinor), memo: l.memo ?? '' })),
                voidedAtMs: null, voidedBy: null, voidReason: null, ...h.stamp(), ...h.created()
            });
            await h.audit(`Posted a journal of ${naira(total)}${memo ? ': ' + memo.slice(0, 80) : ''}`, { targetId: ref.id });
            return { id: ref.id, monthKey: mk };
        }
    }),
    tool({
        name: 'save_account',
        title: 'Add or change an account',
        description: 'Add an account to the chart of accounts, or rename one.',
        inputSchema: S.obj({
            code: S.str('3 to 6 digits, for example 5150.'), name: S.str('Name.'), type: { type: 'string', enum: ACCOUNT_TYPES },
            categories: { type: 'array', items: { type: 'string' }, description: 'Entry categories that post to this account.' }, archived: S.bool('Hide it.')
        }, ['code', 'name', 'type']),
        async run(ctx, args, h) {
            const code = text(args.code, 6);
            if (!/^\d{3,6}$/.test(code)) throw bad('An account code is 3 to 6 digits.');
            const name = text(args.name, 80);
            if (!name) throw bad('Give the account a name.');
            if (!ACCOUNT_TYPES.includes(args.type)) throw bad(`type must be one of: ${ACCOUNT_TYPES.join(', ')}.`);
            await h.col('accounts').doc(code).set({
                code, name, type: args.type,
                categories: (Array.isArray(args.categories) ? args.categories : []).map((c) => text(c, 60)).filter(Boolean).slice(0, 20),
                archived: Boolean(args.archived), ...h.stamp()
            }, { merge: true });
            await h.audit(`Saved account ${code} ${name}`, { targetId: code });
            return { code };
        }
    }),
    tool({
        name: 'add_fx_rate',
        title: 'Add an exchange rate',
        description: 'Record a dated exchange rate, in naira per one unit.',
        inputSchema: S.obj({ currency: S.str('Three letters, for example USD.'), date: date$('Date'), rate: S.num('Naira per one unit.'), source: S.str('Where it came from.') }, ['currency', 'date', 'rate']),
        async run(ctx, args, h) {
            const currency = text(args.currency, 3).toUpperCase();
            if (!/^[A-Z]{3}$/.test(currency) || currency === 'NGN') throw bad('Give a three-letter currency code other than NGN.');
            const rate = Number(args.rate);
            if (!Number.isFinite(rate) || rate <= 0) throw bad('Give the rate in naira per one unit.');
            const date = dayArg(args.date, 'date');
            if (!date) throw bad('Give the date.');
            const ref = await h.col('fx_rates').add({ currency, date, rate, source: orText(args.source, 80), voidedAtMs: null, ...h.stamp(), ...h.created() });
            await h.audit(`Added ${currency} rate ${rate} for ${date}`, { targetId: ref.id });
            return { id: ref.id };
        }
    }),

    /* ================================================ Sensitive (owner's passkey) */
    tool({
        name: 'reverse_entry',
        sensitive: true,
        title: 'Reverse an entry',
        description: 'Cancel a counted entry by posting an equal and opposite one. Sensitive: needs the owner\'s passkey.',
        inputSchema: S.obj({ id: S.str('Entry id.'), reason: S.str('Why.') }, ['id', 'reason']),
        summary: (a) => `Reverse entry ${a.id}: ${text(a.reason, 120)}`,
        async run(ctx, args, h) {
            const id = idArg(args.id);
            const reason = text(args.reason, 300);
            if (!reason) throw bad('Give a reason.');
            const tx = await h.get('transactions', id);
            if (!tx) throw bad('That entry does not exist.');
            if (tx.reversedById) throw bad('That entry is already reversed.');
            if (tx.reversalOfId) throw bad('A reversal cannot be reversed.');
            if (correctable(tx, h.nowMs)) throw bad('That entry is still in its correction window. Correct it instead.');
            const original = Number(tx.amountMinor ?? Math.round((tx.amount ?? 0) * 100));
            const today = dayKey(h.nowMs);
            const { monthKey: mk } = await h.postingFor(today);
            const ref = await h.col('transactions').add({
                type: 'adjustment', userId: tx.userId, amountMinor: -original, amount: -original / 100, category: tx.category || 'Other',
                tags: ['reversal', 'app'], reason: `Reversal: ${reason}`, reversalOfId: id, effectiveDate: today, monthKey: mk,
                status: 'pending', releaseAtMs: h.nowMs + await h.windowMs(), approvalRequired: false,
                ...h.created(), createdAt: new Date(h.nowMs), timestamp: new Date(h.nowMs), adminEmail: ctx.actor, editCount: 0
            });
            await h.col('transactions').doc(id).update({ reversedById: ref.id, reversedAtMs: h.nowMs, reversedBy: ctx.actor });
            await h.audit(`Reversed ${naira(Math.abs(original))}: ${reason}`, { targetId: id, detail: 'Reversal entry ' + ref.id });
            return { reversal: ref.id };
        }
    }),
    tool({
        name: 'void_invoice',
        sensitive: true,
        title: 'Void an invoice',
        description: 'Void a draft or issued invoice. Sensitive: needs the owner\'s passkey.',
        inputSchema: S.obj({ id: S.str('Invoice id.'), reason: S.str('Why.') }, ['id', 'reason']),
        summary: (a) => `Void invoice ${a.id}: ${text(a.reason, 120)}`,
        async run(ctx, args, h) {
            const inv = await h.get('invoices', idArg(args.id));
            if (!inv) throw bad('That invoice does not exist.');
            if (inv.status === 'void') throw bad('That invoice is already void.');
            if (inv.status === 'paid') throw bad('A paid invoice cannot be voided. Post a credit note journal instead.');
            if (inv.status === 'issued') {
                const s = await h.stateOf(inv.monthKey);
                if (s === 'closed' || s === 'locked') throw bad(`${monthLabel(inv.monthKey)} is ${s}. Reopen it, or post a credit note journal.`);
            }
            const reason = text(args.reason, 300);
            if (!reason) throw bad('Give a reason.');
            await h.col('invoices').doc(inv.id).update({ status: 'void', voidReason: reason, voidedAtMs: h.nowMs, ...h.stamp() });
            await h.audit(`Voided invoice ${inv.number}: ${reason}`, { targetId: inv.id });
            return { id: inv.id };
        }
    }),
    tool({
        name: 'approve_entry',
        sensitive: true,
        title: 'Approve a held entry',
        description: 'Approve a record held at or over the approval limit. Never an entry this app recorded. Sensitive: needs the owner\'s passkey.',
        inputSchema: S.obj({ id: S.str('Entry id.') }, ['id']),
        summary: (a) => `Approve held entry ${a.id}`,
        async run(ctx, args, h) {
            const tx = await h.get('transactions', idArg(args.id));
            if (!tx) throw bad('That entry does not exist.');
            if (!tx.approvalRequired) throw bad('That entry does not need approval.');
            if (tx.approvedAtMs) throw bad('Already approved.');
            if (tx.appGrantId === ctx.grantId || tx.createdBy === ctx.actor) throw new ToolError(403, 'An app cannot approve an entry it recorded. A trustee or the owner approves it in Trea.');
            if (ctx.ownerEmail && tx.createdBy === ctx.ownerEmail) throw new ToolError(403, 'The owner recorded this entry, so the owner cannot approve it. A trustee approves it in Trea.');
            await h.col('transactions').doc(tx.id).update({
                approvedBy: ctx.ownerEmail ?? ctx.actor, approvedVia: ctx.actor, approvedAtMs: h.nowMs,
                status: correctable(tx, h.nowMs) ? 'pending' : 'active'
            });
            await h.audit(`Approved ${naira(Math.abs(tx.amountMinor ?? 0))} spend`, { category: 'governance', targetId: tx.id, detail: tx.reason });
            return { id: tx.id, status: effectiveStatus({ ...tx, approvedAtMs: h.nowMs }, h.nowMs) };
        }
    }),
    tool({
        name: 'finish_payroll_run',
        sensitive: true,
        title: 'Finish a payroll run',
        description: 'Finish a draft payroll run so it counts in the books. Sensitive: needs the owner\'s passkey.',
        inputSchema: S.obj({ id: S.str('Payroll run id.') }, ['id']),
        summary: (a) => `Finish payroll run ${a.id}`,
        async run(ctx, args, h) {
            const run = await h.get('payroll_runs', idArg(args.id));
            if (!run) throw bad('That payroll run does not exist.');
            if (run.status !== 'draft') throw bad('Only a draft can be finished.');
            const { monthKey: posted, lateFrom } = await h.postingFor(`${run.monthKey}-28`);
            await h.col('payroll_runs').doc(run.id).update({ status: 'final', postedMonthKey: posted, lateFrom, finalisedAtMs: h.nowMs, finalisedBy: ctx.actor, ...h.stamp() });
            await h.audit(`Finished ${monthLabel(run.monthKey)} payroll: net pay ${naira(run.totals.netMinor)}, PAYE ${naira(run.totals.payeMinor)}`, { targetId: run.id });
            return { id: run.id, postedIn: posted };
        }
    }),
    tool({
        name: 'reopen_month',
        sensitive: true,
        title: 'Reopen a closed month',
        description: 'Reopen a closed month so late fixes can go in it. A locked (filed) month cannot be reopened. Sensitive: needs the owner\'s passkey.',
        inputSchema: S.obj({ month: S.str('YYYY-MM.'), reason: S.str('Why.') }, ['month', 'reason']),
        summary: (a) => `Reopen ${a.month}: ${text(a.reason, 120)}`,
        async run(ctx, args, h) {
            const mk = monthArg(args.month);
            const s = await h.stateOf(mk);
            if (s === 'locked') throw bad(`${monthLabel(mk)} is locked because it was filed.`);
            if (s !== 'closed') throw bad(`${monthLabel(mk)} is not closed.`);
            const reason = text(args.reason, 300);
            if (!reason) throw bad('Give a reason.');
            const old = await h.get('periods', mk);
            await h.col('periods').doc(mk).set({
                monthKey: mk, reopened: true, locked: false,
                history: [...(old?.history ?? []), { action: 'reopened', by: ctx.actor, atMs: h.nowMs, reason }], ...h.stamp()
            }, { merge: true });
            await h.audit(`Reopened ${monthLabel(mk)}: ${reason}`, { category: 'governance', targetId: mk });
            return { month: mk, state: 'reopened' };
        }
    }),
    tool({
        name: 'close_month',
        sensitive: true,
        title: 'Close a reopened month',
        description: 'Close a reopened month again at its new figures. Sensitive: needs the owner\'s passkey.',
        inputSchema: S.obj({ month: S.str('YYYY-MM.') }, ['month']),
        summary: (a) => `Close ${a.month} again`,
        async run(ctx, args, h) {
            const mk = monthArg(args.month);
            if (await h.stateOf(mk) !== 'reopened') throw bad(`${monthLabel(mk)} is not reopened.`);
            const d = (forgetOrg(ctx.orgId), await loadOrg(ctx.orgId));
            const month = groupByMonth(d.transactions).find((m) => m.monthKey === mk);
            const figures = { amendedNetMinor: month?.netMinor ?? 0, amendedClosingMinor: balanceAsOf(d.transactions, monthEndMs(mk)) };
            const old = await h.get('periods', mk);
            await h.col('periods').doc(mk).set({
                monthKey: mk, reopened: false, ...figures,
                history: [...(old?.history ?? []), { action: 'closed again', by: ctx.actor, atMs: h.nowMs, reason: `Net now ${naira(figures.amendedNetMinor)}` }], ...h.stamp()
            }, { merge: true });
            await h.audit(`Closed ${monthLabel(mk)} again at ${naira(figures.amendedClosingMinor)}`, { category: 'governance', targetId: mk });
            return { month: mk, state: 'closed', closing: figures.amendedClosingMinor / 100 };
        }
    }),
    tool({
        name: 'change_settings',
        sensitive: true,
        title: 'Change organisation settings',
        description: 'Change the name, correction window, approval limit, idle sign-out or month sealing. Sensitive: needs the owner\'s passkey.',
        inputSchema: S.obj({
            orgName: S.str('Name.'), correctionWindowSeconds: S.int('60 to 300.'), approvalThreshold: naira$('Spending at or over this waits for a trustee; 0 turns it off'),
            idleTimeoutMinutes: S.int('1 to 240.'), autoSnapshotOnOpen: S.bool('Seal missed months when Trea opens.')
        }),
        summary: (a) => `Change settings: ${Object.keys(a).join(', ')}`,
        async run(ctx, args, h) {
            const update = {};
            if (args.orgName !== undefined) { update.orgName = text(args.orgName, 80); if (!update.orgName) throw bad('Give a name.'); }
            if (args.correctionWindowSeconds !== undefined) {
                const s = Number(args.correctionWindowSeconds);
                if (!Number.isFinite(s) || s < 60 || s > 300) throw bad('The correction window must be 60 to 300 seconds.');
                update.correctionWindowMs = Math.round(s * 1000);
            }
            if (args.approvalThreshold !== undefined) update.approvalThresholdMinor = optionalMinor(args.approvalThreshold);
            if (args.idleTimeoutMinutes !== undefined) {
                const m = Number(args.idleTimeoutMinutes);
                if (!Number.isFinite(m) || m < 1 || m > 240) throw bad('Idle sign-out must be 1 to 240 minutes.');
                update.idleTimeoutMs = Math.round(m * 60000);
            }
            if (args.autoSnapshotOnOpen !== undefined) update.autoSnapshotOnOpen = Boolean(args.autoSnapshotOnOpen);
            if (!Object.keys(update).length) throw bad('Nothing to change.');
            await h.org.collection('meta').doc('settings').set({ ...update, ...h.stamp() }, { merge: true });
            await h.audit('Changed organisation settings', { category: 'governance', detail: Object.keys(update).join(', ') });
            return { changed: Object.keys(update) };
        }
    }),
    tool({
        name: 'change_tax_profile',
        sensitive: true,
        title: 'Change the tax profile',
        description: 'Change the TIN, VAT registration, entity type, year end, invoice details. Sensitive: needs the owner\'s passkey.',
        inputSchema: S.obj({
            entityType: { type: 'string', enum: ['company', 'enterprise', 'association', 'ngo'] }, tin: S.str('TIN.'), vatNumber: S.str('VAT number.'),
            vatRegistered: S.bool('Registered for VAT.'), professionalServices: S.bool('Provides professional services.'),
            yearEndMonth: S.str('01 to 12.'), address: S.str('Address on invoices.'), bankDetails: S.str('Payment details on invoices.'), invoicePrefix: S.str('Invoice number prefix.')
        }),
        summary: (a) => `Change tax profile: ${Object.keys(a).join(', ')}`,
        async run(ctx, args, h) {
            const update = {};
            if (args.entityType !== undefined) {
                if (!['company', 'enterprise', 'association', 'ngo'].includes(args.entityType)) throw bad('Unknown entityType.');
                update.entityType = args.entityType;
            }
            for (const [k, max] of [['tin', 20], ['vatNumber', 30], ['address', 300], ['bankDetails', 600], ['invoicePrefix', 12]]) {
                if (args[k] !== undefined) update[k] = text(args[k], max);
            }
            if (args.vatRegistered !== undefined) update.vatRegistered = Boolean(args.vatRegistered);
            if (args.professionalServices !== undefined) update.professionalServices = Boolean(args.professionalServices);
            if (args.yearEndMonth !== undefined) {
                if (!/^(0[1-9]|1[0-2])$/.test(String(args.yearEndMonth))) throw bad('yearEndMonth must be 01 to 12.');
                update.yearEndMonth = String(args.yearEndMonth);
            }
            if (!Object.keys(update).length) throw bad('Nothing to change.');
            await h.org.collection('meta').doc('tax').set({ ...update, ...h.stamp() }, { merge: true });
            await h.audit('Changed the tax profile', { category: 'governance', detail: Object.keys(update).join(', ') });
            return { changed: Object.keys(update) };
        }
    }),
    tool({
        name: 'remove_member',
        sensitive: true,
        title: 'Remove a member',
        description: 'Remove a member. One with entries is archived so the history stays. Sensitive: needs the owner\'s passkey.',
        inputSchema: S.obj({ email: S.str('Their email.') }, ['email']),
        summary: (a) => `Remove member ${a.email}`,
        async run(ctx, args, h) {
            const id = emailArg(args.email);
            if (!await h.get('members', id)) throw bad('That member does not exist.');
            const history = await h.col('transactions').where('userId', '==', id).limit(1).get();
            if (history.empty) {
                await h.col('members').doc(id).delete();
                await h.audit(`Removed member ${id} (no entries)`, { category: 'people', targetId: id });
                return { email: id, result: 'deleted' };
            }
            await h.col('members').doc(id).update({ status: 'archived', archivedAtMs: h.nowMs, ...h.stamp() });
            await h.audit(`Archived member ${id}`, { category: 'people', targetId: id, detail: 'Entries kept.' });
            return { email: id, result: 'archived' };
        }
    }),
    tool({
        name: 'export_all_data',
        sensitive: true,
        title: 'Export all data',
        description: 'Everything Trea holds for this organisation, as JSON. Up to 5,000 records per kind. Sensitive: needs the owner\'s passkey.',
        inputSchema: S.obj({}),
        summary: () => 'Export all data',
        async run(ctx, args, h) {
            const kinds = ['transactions', 'members', 'budgets', 'goals', 'recurring', 'reconciliations', 'snapshots', 'periods', 'journals',
                'accounts', 'fx_rates', 'employees', 'payroll_runs', 'assets', 'loans', 'invoices'];
            const out = { organisation: ctx.orgId, exportedAt: new Date(h.nowMs).toISOString(), truncated: [] };
            await Promise.all(kinds.map(async (k) => {
                const snap = await h.col(k).limit(5001).get();
                if (snap.size > 5000) out.truncated.push(k);
                out[k] = snap.docs.slice(0, 5000).map((d) => ({ id: d.id, ...d.data() }));
            }));
            out.settings = (await h.org.collection('meta').doc('settings').get()).data() ?? {};
            out.taxProfile = (await h.org.collection('meta').doc('tax').get()).data() ?? {};
            await h.audit('Exported all data', { category: 'data', detail: kinds.map((k) => `${out[k].length} ${k}`).join(', ') });
            return JSON.parse(JSON.stringify(out, (key, value) => (value && typeof value === 'object' && typeof value.toDate === 'function' ? value.toDate().toISOString() : value)));
        }
    })
];

export const appToolByName = (name) => APP_TOOLS.find((t) => t.name === name);

/* ------------------------------------------------------------- Running */

/** Check the arguments are a plain object. */
function argsOf(args) {
    if (args !== undefined && (args === null || typeof args !== 'object' || Array.isArray(args))) throw bad('Arguments must be an object.');
    return args ?? {};
}

/**
 * Run an app tool for an approved app. A sensitive tool outside the 5-minute
 * window is turned into a request for the owner, and the reply says so.
 */
export async function runAppTool(tool, rawArgs, ctx) {
    if (!canWrite(ctx)) {
        throw new ToolError(403, ctx.kind === 'key'
            ? 'This key can only read. The owner can make a key with "Read and change" access.'
            : 'This connection can only read. The owner can approve the app again with "read and change" access.');
    }
    const args = argsOf(rawArgs);
    const h = helpers(ctx);
    if (tool.sensitive && !(ctx.sensitiveUntilMs > h.nowMs)) {
        return askOwner(ctx, tool, args, h);
    }
    try {
        return await tool.run(ctx, args, h);
    } finally {
        forgetOrg(ctx.orgId);
    }
}

async function askOwner(ctx, tool, args, h) {
    const open = await requestsOf(ctx.orgId).where('grantId', '==', ctx.grantId).where('status', '==', 'waiting').get();
    if (open.size >= 20) throw new ToolError(429, 'Twenty requests are already waiting for the owner. Wait until they answer.');
    const summary = (tool.summary?.(args) ?? tool.title).slice(0, 300);
    const ref = await requestsOf(ctx.orgId).add({
        grantId: ctx.grantId, appName: ctx.appName, tool: tool.name, title: tool.title, summary,
        args: JSON.parse(JSON.stringify(args)), status: 'waiting', createdAtMs: h.nowMs, expiresAtMs: h.nowMs + REQUEST_MS
    });
    await h.audit(`Asked the owner to confirm: ${summary}`, { category: 'security', targetId: ref.id });
    return {
        status: 'waiting_for_owner',
        requestId: ref.id,
        message: `This is a sensitive step. The owner must confirm it with their passkey in Trea (Settings, ${ctx.kind === 'key' ? 'App keys' : 'Connected apps'}) within 24 hours. After they confirm, Trea does it, and for the next 5 minutes this ${ctx.kind === 'key' ? 'key' : 'app'} can do sensitive steps without asking. Check the result with get_app_request.`
    };
}

/**
 * The owner confirmed a waiting request with their passkey: run it, and open
 * the 5-minute window for this app.
 */
export async function runConfirmedRequest(orgId, requestId, owner) {
    const ref = requestsOf(orgId).doc(requestId);
    const firestore = db();
    const req = await firestore.runTransaction(async (t) => {
        const snap = await t.get(ref);
        if (!snap.exists) throw new ToolError(404, 'That request no longer exists.');
        const r = snap.data();
        if (r.status !== 'waiting') throw new ToolError(409, 'That request was already answered.');
        if (Date.now() > r.expiresAtMs) { t.update(ref, { status: 'expired' }); throw new ToolError(410, 'That request expired.'); }
        t.update(ref, { status: 'running', answeredAtMs: Date.now(), answeredBy: owner.email });
        return r;
    });
    const isKey = String(req.grantId).startsWith('key:');
    const gRef = holderRef(orgId, req.grantId);
    const grant = (await gRef.get()).data();
    if (!grant || grant.status !== 'active' || (!isKey && Date.now() > grant.expiresAtMs)) {
        const why = isKey ? 'The key was revoked or is paused.' : 'The app is no longer connected or is paused.';
        await ref.update({ status: 'refused', error: why });
        throw new ToolError(409, why);
    }
    const sensitiveUntilMs = Date.now() + SENSITIVE_MS;
    await gRef.update({ sensitiveUntilMs });
    const ctx = isKey ? {
        kind: 'key', orgId, keyId: req.grantId.slice(4), grantId: req.grantId, appName: grant.name,
        actor: 'key:' + String(grant.name ?? 'Key').slice(0, 60), access: grant.access, sensitiveUntilMs, ownerEmail: owner.email
    } : {
        kind: 'app', orgId, grantId: req.grantId, clientId: grant.clientId, appName: grant.appName,
        actor: 'app:' + grant.appName, access: grant.access, sensitiveUntilMs, ownerEmail: owner.email
    };
    const tool = appToolByName(req.tool);
    try {
        if (!tool) throw bad('Trea no longer has that tool.');
        const result = await tool.run(ctx, req.args ?? {}, helpers(ctx));
        forgetOrg(orgId);
        // Exports can be large: keep only a note on the request.
        const stored = req.tool === 'export_all_data' ? { note: 'Export ready. The app can fetch it again within 5 minutes.' } : result;
        await ref.update({ status: 'done', result: JSON.parse(JSON.stringify(stored ?? null)), doneAtMs: Date.now() });
        return { status: 'done', result: stored, sensitiveUntilMs };
    } catch (error) {
        const message = error instanceof ToolError ? error.message : 'Something went wrong.';
        if (!(error instanceof ToolError)) console.error('confirmed request failed', req.tool, error?.message);
        await ref.update({ status: 'failed', error: message, doneAtMs: Date.now() });
        return { status: 'failed', error: message, sensitiveUntilMs };
    }
}

/** For the app: what happened to a request it made. */
export async function readRequest(ctx, requestId) {
    const snap = await requestsOf(ctx.orgId).doc(idArg(requestId, 'requestId')).get();
    const r = snap.data();
    if (!r || r.grantId !== ctx.grantId) throw new ToolError(404, 'No such request from this app.');
    const status = r.status === 'waiting' && Date.now() > r.expiresAtMs ? 'expired' : r.status;
    return { requestId: snap.id, tool: r.tool, summary: r.summary, status, result: r.result ?? null, error: r.error ?? null };
}

/** The tool an app uses to check a request. Read only; listed only for write access. */
export const REQUEST_TOOL = {
    name: 'get_app_request',
    title: 'Check a request',
    description: 'What happened to a sensitive step this app asked the owner to confirm: waiting, done (with the result), refused, failed or expired.',
    inputSchema: S.obj({ requestId: S.str('From the earlier reply.') }, ['requestId'])
};

/* ------------------------------------------------- One entry point */

export const canWrite = (ctx) => (ctx.kind === 'app' || ctx.kind === 'key') && ctx.access === 'write';

/** Apps and read-and-change keys are counted and paused on unusual activity. */
const watched = (ctx) => ctx.kind === 'app' || canWrite(ctx);

/** Run one tool call; for apps and read-and-change keys, count it and pause on unusual activity. */
export async function callAnyTool(name, args, ctx) {
    const readTool = toolByName(name);
    const appTool = canWrite(ctx) ? appToolByName(name) : null;
    const isCheck = canWrite(ctx) && name === REQUEST_TOOL.name;
    if (!readTool && !appTool && !isCheck) return null;

    const who = ctx.kind === 'key' ? 'key' : 'app';
    if (watched(ctx)) {
        const paused = await countActivity(ctx, appTool ? 'write' : 'read');
        if (paused) throw new ToolError(403, `Trea paused this ${who}: ${paused}. The owner can resume it in Trea.`);
    }
    try {
        if (appTool) return await runAppTool(appTool, args, ctx);
        if (isCheck) return await readRequest(ctx, args?.requestId);
        return await runTool(readTool, args, ctx);
    } catch (error) {
        if (watched(ctx) && error instanceof ToolError && error.status !== 403) {
            const paused = await countActivity(ctx, 'error');
            if (paused) throw new ToolError(error.status, `${error.message} Trea has now paused this ${who}: ${paused}.`);
        }
        throw error;
    }
}
