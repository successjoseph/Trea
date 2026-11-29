/**
 * GET /api/v1 lists what the API can answer. No key needed to read the list.
 */
import { TOOLS } from '../_lib/tools.js';
import { API_SCOPES } from '../../shared/apiScopes.js';
import { reply, preflight } from '../_lib/cors.js';

export function GET(request) {
    const base = new URL(request.url).origin + '/api/v1/';
    return reply(200, {
        name: 'Trea API',
        readOnly: true,
        auth: 'Authorization: Bearer trea_sk_... (create a key in Trea, Connections, Apps that read Trea)',
        mcp: new URL(request.url).origin + '/api/mcp',
        permissions: API_SCOPES.map(({ id, hint }) => ({ id, covers: hint })),
        endpoints: TOOLS.map((t) => ({
            url: base + t.path,
            method: 'GET',
            permission: t.scope,
            description: t.description,
            query: Object.keys(t.inputSchema.properties ?? {})
        }))
    });
}

export const OPTIONS = preflight;
