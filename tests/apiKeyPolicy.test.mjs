import { test } from 'node:test';
import assert from 'node:assert/strict';

import { MAX_ACTIVE_KEYS, canHoldKeys, keyHolderProblem, canRevokeKey } from '../shared/apiKeyPolicy.js';

const owner = { role: 'owner', status: 'active' };
const adminWithSettings = { role: 'admin', status: 'active', grants: ['settings.manage'] };
const admin = { role: 'admin', status: 'active' };

test('an organisation holds at most 10 active keys', () => {
    assert.equal(MAX_ACTIVE_KEYS, 10);
});

test('a key stops when its maker has left the organisation', () => {
    assert.match(keyHolderProblem(null), /no longer in the organisation/);
});

test('a key stops when its maker is suspended', () => {
    assert.match(keyHolderProblem({ ...owner, status: 'suspended' }), /suspended/);
    assert.equal(canHoldKeys({ ...adminWithSettings, status: 'suspended' }), false);
});

test('a key stops when its maker loses the right to manage settings', () => {
    assert.equal(keyHolderProblem(owner), null);
    assert.equal(keyHolderProblem(adminWithSettings), null);
    assert.match(keyHolderProblem(admin), /can no longer manage settings/);
    assert.match(keyHolderProblem({ ...adminWithSettings, denies: ['settings.manage'] }), /can no longer manage settings/);
    assert.match(keyHolderProblem({ ...owner, denies: ['settings.manage'] }), /can no longer manage settings/);
});

test('the owner revokes any key; anyone else only their own', () => {
    const ownersKey = { createdByUid: 'u-owner', createdBy: 'owner@example.com' };
    const adminsKey = { createdByUid: 'u-admin', createdBy: 'admin@example.com' };
    assert.equal(canRevokeKey({ uid: 'u-owner', role: owner }, adminsKey), true);
    assert.equal(canRevokeKey({ uid: 'u-admin', role: adminWithSettings }, adminsKey), true);
    assert.equal(canRevokeKey({ uid: 'u-admin', role: adminWithSettings }, ownersKey), false);
    // Without settings access, not even their own.
    assert.equal(canRevokeKey({ uid: 'u-admin', role: admin }, adminsKey), false);
});

test('a key made before keys were tied to people belongs to the email that made it', () => {
    const oldKey = { createdBy: 'Admin@Example.com' };
    assert.equal(canRevokeKey({ uid: 'u-admin', email: 'admin@example.com', role: adminWithSettings }, oldKey), true);
    assert.equal(canRevokeKey({ uid: 'u-other', email: 'other@example.com', role: adminWithSettings }, oldKey), false);
});
