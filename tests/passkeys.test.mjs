import { test } from 'node:test';
import assert from 'node:assert/strict';

import { relyingParty } from '../api/_lib/passkeys.js';

const req = (origin, url) => ({ url, headers: { get: (h) => (h === 'origin' ? origin : null) } });

test('every Trea address uses the live passkey address', () => {
    delete process.env.TREA_RP_ID;
    process.env.TREA_APP_ORIGINS = 'https://books.example.ng';
    assert.equal(relyingParty(req('https://trea-ten.vercel.app', 'https://trea-ten.vercel.app/api/passkeys')).rpID, 'trea-ten.vercel.app');
    assert.equal(relyingParty(req('https://trea-git-x.vercel.app', 'https://trea-git-x.vercel.app/api/passkeys')).rpID, 'trea-ten.vercel.app');
    assert.equal(relyingParty(req('https://books.example.ng', 'https://trea-ten.vercel.app/api/passkeys')).rpID, 'trea-ten.vercel.app');
    process.env.TREA_RP_ID = 'example.ng';
    assert.equal(relyingParty(req('https://books.example.ng', 'https://trea-ten.vercel.app/api/passkeys')).rpID, 'example.ng');
    delete process.env.TREA_RP_ID;
    delete process.env.TREA_APP_ORIGINS;
});

test('local development keeps its own passkey address', () => {
    assert.equal(relyingParty(req('http://localhost:5173', 'http://localhost:5173/api/passkeys')).rpID, 'localhost');
    assert.throws(() => relyingParty(req('https://evil.example', 'https://trea-ten.vercel.app/api/passkeys')), /own address/);
});
