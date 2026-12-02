/**
 * REST.
 *   GET  /api/v1/{path}?arg=value   a read tool from api/_lib/tools.js. API keys and approved apps.
 *   POST /api/v1/{tool-name}        an app tool from api/_lib/appTools.js, JSON body = arguments.
 *                                   Only apps the owner approved with "read and change" access.
 * Replies are JSON. Errors are { "error": "..." }.
 */
import { AuthError } from '../_lib/apikeys.js';
import { toolByPath, ToolError } from '../_lib/tools.js';
import { callAnyTool, canWrite } from '../_lib/appTools.js';
import { authenticateAny, AppAuthError } from '../_lib/apps.js';
import { reply, preflight } from '../_lib/cors.js';

const lastPart = (request) => new URL(request.url).pathname.split('/').filter(Boolean).pop() ?? '';

function failed(error, path) {
    if (error instanceof AuthError || error instanceof AppAuthError) {
        return reply(error.status, { error: error.message }, error.status === 401 ? { 'www-authenticate': 'Bearer realm="trea"' } : {});
    }
    if (error instanceof ToolError) return reply(error.status, { error: error.message });
    console.error('api v1 failed', path, error?.message);
    return reply(500, { error: 'Something went wrong. Try again.' });
}

export async function GET(request) {
    const url = new URL(request.url);
    const path = lastPart(request);
    const tool = toolByPath(path);
    if (!tool) return reply(404, { error: 'Unknown endpoint. GET /api/v1 lists them.' });

    try {
        const ctx = await authenticateAny(request);
        const known = new Set(Object.keys(tool.inputSchema.properties ?? {}));
        const args = {};
        for (const [key, value] of url.searchParams) {
            // Vercel passes the [resource] path segment as ?resource=...; it is the route, not an argument.
            if (key === 'resource' && !known.has(key)) continue;
            if (!known.has(key)) return reply(400, { error: `Unknown query parameter "${key}". This endpoint takes: ${[...known].join(', ') || 'none'}.` });
            args[key] = value;
        }
        return reply(200, await callAnyTool(tool.name, args, ctx));
    } catch (error) {
        return failed(error, path);
    }
}

export async function POST(request) {
    const path = lastPart(request);
    const name = path.replace(/-/g, '_');
    try {
        const ctx = await authenticateAny(request);
        if (!canWrite(ctx)) return reply(403, { error: 'Changes need an app the owner approved with "read and change" access. API keys only read.' });
        let args;
        try { args = await request.json(); } catch { return reply(400, { error: 'Body must be JSON.' }); }
        const data = await callAnyTool(name, args, ctx);
        if (data === null) return reply(404, { error: `Unknown tool "${path}".` });
        return reply(data?.status === 'waiting_for_owner' ? 202 : 200, data);
    } catch (error) {
        return failed(error, path);
    }
}

export const OPTIONS = preflight;
