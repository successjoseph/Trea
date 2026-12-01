import { test } from 'node:test';
import assert from 'node:assert/strict';

import { GET } from '../api/oauth/[step].js';

test('discovery documents answer at their .well-known addresses after the rewrite', async () => {
    for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/api/mcp', '/api/oauth/resource-metadata']) {
        const res = await GET(new Request('https://trea.test' + path));
        assert.equal(res.status, 200, path);
        assert.ok((await res.json()).resource, path);
    }
    for (const path of ['/.well-known/oauth-authorization-server', '/api/oauth/server-metadata']) {
        const res = await GET(new Request('https://trea.test' + path));
        assert.equal(res.status, 200, path);
        assert.ok((await res.json()).authorization_endpoint, path);
    }
    assert.equal((await GET(new Request('https://trea.test/api/oauth/nothing'))).status, 404);
});
