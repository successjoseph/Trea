/**
 * REST: GET /api/v1/{path}?arg=value
 *
 * Each path is one tool from api/_lib/tools.js; query parameters are its
 * arguments. Replies are JSON. Errors are { "error": "..." }.
 */
import { authenticate, AuthError } from '../_lib/apikeys.js';
import { toolByPath, runTool, ToolError } from '../_lib/tools.js';
import { reply, preflight } from '../_lib/cors.js';

export async function GET(request) {
    const url = new URL(request.url);
    const path = url.pathname.split('/').filter(Boolean).pop();
    const tool = toolByPath(path);
    if (!tool) return reply(404, { error: 'Unknown endpoint. GET /api/v1 lists them.' });

    try {
        const ctx = await authenticate(request);
        const known = new Set(Object.keys(tool.inputSchema.properties ?? {}));
        const args = {};
        for (const [key, value] of url.searchParams) {
            if (!known.has(key)) return reply(400, { error: `Unknown query parameter "${key}". This endpoint takes: ${[...known].join(', ') || 'none'}.` });
            args[key] = value;
        }
        const data = await runTool(tool, args, ctx);
        return reply(200, data);
    } catch (error) {
        if (error instanceof AuthError) return reply(error.status, { error: error.message }, { 'www-authenticate': 'Bearer realm="trea"' });
        if (error instanceof ToolError) return reply(error.status, { error: error.message });
        console.error('api v1 failed', path, error?.message);
        return reply(500, { error: 'Something went wrong. Try again.' });
    }
}

export const OPTIONS = preflight;
