import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS, toolByName, toolByPath, orgData, runOn, ToolError } from '../api/_lib/tools.js';
import { newApiKey, keyLookupId } from '../api/_lib/apikeys.js';
import { API_KEY_PATTERN, API_SCOPE_IDS } from '../shared/apiScopes.js';
import { monthKey } from '../src/core/time.js';

const ALL = { scopes: API_SCOPE_IDS };
const thisMonth = monthKey();
const day = thisMonth + '-05';

const tx = (id, type, amountMinor, extra = {}) => ({
    id, type, amountMinor, status: 'active', effectiveDate: day, monthKey: thisMonth, createdAtMs: Date.now(), category: 'General', ...extra
});

const data = () => orgData({
    settings: { orgName: 'Test Co', currencyCode: 'NGN' },
    transactions: [
        tx('a', 'income', 5_000_000),
        tx('b', 'debit', -1_200_000, { category: 'Rent' }),
        tx('c', 'debit', -300_000, { category: 'Fuel' }),
        tx('d', 'credit', 100_000, { userId: 'ada@example.com' }),
        tx('e', 'debit', -999_900, { status: 'void' }),
        tx('f', 'debit', -50_000, { status: 'pending', releaseAtMs: Date.now() + 60_000 })
    ],
    members: [{ id: 'ada@example.com', email: 'ada@example.com', name: 'Ada' }],
    budgets: [{ id: 'r', category: 'Rent', limitMinor: 1_000_000 }]
});

test('every tool has a unique name and path, a scope and an object schema', () => {
    assert.equal(new Set(TOOLS.map((t) => t.name)).size, TOOLS.length);
    assert.equal(new Set(TOOLS.map((t) => t.path)).size, TOOLS.length);
    for (const t of TOOLS) {
        assert.ok(API_SCOPE_IDS.includes(t.scope), t.name);
        assert.equal(t.inputSchema.type, 'object');
        assert.ok(toolByName(t.name) === t && toolByPath(t.path) === t);
    }
});

test('summary counts only active entries and matches the ledger engine', () => {
    const s = runOn(data(), toolByName('get_summary'), {}, ALL);
    assert.equal(s.balance.minor, 5_000_000 - 1_200_000 - 300_000 + 100_000);
    assert.equal(s.balance.naira, 36_000);
    assert.equal(s.debits.minor, 1_500_000);
    assert.equal(s.waiting.count, 1);
    assert.equal(s.waiting.amount.minor, -50_000);
    assert.equal(s.thisMonth.month, thisMonth);
    assert.equal(s.organisation, 'Test Co');
});

test('budgets and categories', () => {
    const b = runOn(data(), toolByName('get_budgets'), {}, ALL);
    assert.equal(b.budgets[0].category, 'Rent');
    assert.equal(b.budgets[0].over, true);
    assert.equal(b.budgets[0].percentUsed, 120);
    const c = runOn(data(), toolByName('get_spending_by_category'), { month: thisMonth }, ALL);
    assert.deepEqual(c.categories.map((x) => x.category), ['Rent', 'Fuel']);
    assert.equal(c.total.minor, 1_500_000);
});

test('transactions page, filter and hide members without members.read', () => {
    const t = toolByName('list_transactions');
    const page = runOn(data(), t, { limit: 2 }, ALL);
    assert.equal(page.total, 6);
    assert.equal(page.entries.length, 2);
    assert.equal(page.next, '2');
    const debits = runOn(data(), t, { type: 'debit', status: 'active' }, ALL);
    assert.equal(debits.total, 2);
    const credit = runOn(data(), t, { type: 'credit' }, { scopes: ['transactions.read'] });
    assert.equal(credit.entries[0].member, undefined);
    const credit2 = runOn(data(), t, { type: 'credit' }, ALL);
    assert.equal(credit2.entries[0].member, 'ada@example.com');
});

test('scopes and bad arguments are refused with clear errors', () => {
    assert.throws(() => runOn(data(), toolByName('get_dues_arrears'), {}, { scopes: ['reports.read'] }),
        (e) => e instanceof ToolError && e.status === 403);
    assert.throws(() => runOn(data(), toolByName('get_budgets'), { month: 'November' }, ALL),
        (e) => e instanceof ToolError && e.status === 400);
    assert.throws(() => runOn(data(), toolByName('list_transactions'), { limit: 1000 }, ALL),
        (e) => e instanceof ToolError && e.status === 400);
    assert.throws(() => runOn(data(), toolByName('list_transactions'), { type: 'refund' }, ALL),
        (e) => e instanceof ToolError && e.status === 400);
});

test('api keys have the expected shape and a stable fingerprint', () => {
    const key = newApiKey();
    assert.match(key, API_KEY_PATTERN);
    assert.notEqual(newApiKey(), key);
    assert.equal(keyLookupId(key), keyLookupId(key));
    assert.equal(keyLookupId(key).length, 64);
});
