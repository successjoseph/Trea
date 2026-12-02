import { test } from 'node:test';
import assert from 'node:assert/strict';

import { APP_TOOLS, runAppTool, canWrite, REQUEST_TOOL } from '../api/_lib/appTools.js';
import { usualCeilingMinor, scopesFor, tokenId, ACCESS_TOKEN, SENSITIVE_MS } from '../api/_lib/apps.js';
import { TOOLS, ToolError } from '../api/_lib/tools.js';

const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);

test('sensitive tools are exactly the agreed list', () => {
    const sensitive = APP_TOOLS.filter((t) => t.sensitive).map((t) => t.name).sort();
    assert.deepEqual(sensitive, [
        'approve_entry', 'change_settings', 'change_tax_profile', 'close_month', 'export_all_data',
        'finish_payroll_run', 'remove_member', 'reopen_month', 'reverse_entry', 'void_invoice'
    ]);
});

test('nothing on the never-list is a tool', () => {
    const names = [...APP_TOOLS, ...TOOLS].map((t) => t.name).join(' ');
    for (const word of ['role', 'owner', 'api_key', 'connection', 'approve_app', 'lock_month', 'passkey', 'password', 'audit', 'delete_org']) {
        assert.ok(!names.includes(word), `${word} must not be reachable by an app`);
    }
});

test('every app tool has a valid schema and unique name', () => {
    const seen = new Set(TOOLS.map((t) => t.name));
    for (const t of [...APP_TOOLS, REQUEST_TOOL]) {
        assert.ok(!seen.has(t.name), `duplicate ${t.name}`);
        seen.add(t.name);
        assert.equal(t.inputSchema.type, 'object');
        for (const r of t.inputSchema.required ?? []) assert.ok(r in t.inputSchema.properties, `${t.name}: ${r} not in properties`);
        assert.ok(t.description.length > 20);
    }
});

test('a read-only approval cannot run app tools', async () => {
    const ctx = { kind: 'app', access: 'read', orgId: 'x', grantId: 'g' };
    assert.equal(canWrite(ctx), false);
    await assert.rejects(runAppTool(APP_TOOLS[0], {}, ctx), (e) => e instanceof ToolError && e.status === 403);
    assert.equal(canWrite({ kind: 'key', access: 'read' }), false);
    assert.equal(canWrite({ kind: 'key', access: 'write' }), true);
    assert.equal(canWrite({ kind: 'app', access: 'write' }), true);
});

test('scopes: write adds app.write only', () => {
    assert.ok(!scopesFor('read').includes('app.write'));
    assert.ok(scopesFor('write').includes('app.write'));
});

test('usual ceiling: five times the largest recent entry, never below ₦1,000,000', () => {
    const day = 86400000;
    assert.equal(usualCeilingMinor([], NOW), 100000000);
    const txs = [
        { amountMinor: -50000000, createdAtMs: NOW - 10 * day },
        { amountMinor: 900000000, createdAtMs: NOW - 400 * day }, // too old
        { amountMinor: 80000000, createdAtMs: NOW - 5 * day, status: 'void' }
    ];
    assert.equal(usualCeilingMinor(txs, NOW), 250000000);
});

test('tokens: shape and hashed id', () => {
    assert.ok(ACCESS_TOKEN.test('trea_at_' + 'a'.repeat(43)));
    assert.ok(!ACCESS_TOKEN.test('trea_sk_' + 'a'.repeat(43)));
    assert.notEqual(tokenId('trea_at_x'), 'trea_at_x');
    assert.equal(tokenId('a'), tokenId('a'));
    assert.equal(SENSITIVE_MS, 5 * 60 * 1000);
});
