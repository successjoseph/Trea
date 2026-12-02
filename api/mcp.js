/**
 * Trea as an MCP server: POST /api/mcp
 *
 * Streamable HTTP, stateless: every POST carries one JSON-RPC message and gets
 * a JSON reply. There is no session and no server-to-client stream, so GET
 * answers 405 as the spec allows.
 *
 * Two ways in:
 *   - an API key, "Authorization: Bearer trea_sk_...": read tools, as the key's
 *     permissions allow; a read-and-change key also gets the app tools, with
 *     the same owner requests and automatic pause as an app;
 *   - an app the owner approved through Trea's sign-in (OAuth), "Bearer trea_at_...":
 *     read tools, and with "read and change" access the app tools too
 *     (api/_lib/appTools.js). Sensitive ones need the owner's passkey.
 *
 * Every app call is counted; unusual activity pauses the app.
 */
import { AuthError } from './_lib/apikeys.js';
import { TOOLS, ToolError } from './_lib/tools.js';
import { APP_TOOLS, REQUEST_TOOL, callAnyTool, canWrite } from './_lib/appTools.js';
import { authenticateAny, AppAuthError } from './_lib/apps.js';
import { reply, preflight } from './_lib/cors.js';

const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'trea', title: 'Trea', version: '1.1.0' };
const COMMON = 'Trea is the treasury record for one Nigerian organisation. It records and calculates; it never holds or moves money. '
    + 'Read results give amounts as { minor (kobo), naira, text }. Months are YYYY-MM in Lagos time. Entries that are waiting or held for approval are not counted in the balance.';
const READ_ONLY = COMMON + ' This connection can only read.';
const WRITE = COMMON + ' You can also record and update for the owner. Give amounts in naira. '
    + 'A new entry waits in a short correction window before it counts; inside it you can change your own entry with correct_entry, after it you post a correcting entry. '
    + 'Tools marked sensitive need the owner to confirm with their passkey: the reply says "waiting_for_owner" with a requestId; check it later with get_app_request. Do not retry a sensitive step while one is waiting. '
    + 'Very large amounts, bursts of calls or many failed calls pause this connection until the owner resumes it.';

const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

function toolListing(ctx) {
    const reads = TOOLS.filter((t) => ctx.scopes.includes(t.scope)).map((t) => ({
        name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema,
        annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    }));
    if (!canWrite(ctx)) return reads;
    const writes = APP_TOOLS.map((t) => ({
        name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema,
        annotations: { title: t.title, readOnlyHint: false, destructiveHint: t.sensitive, idempotentHint: false, openWorldHint: false }
    }));
    const check = {
        ...REQUEST_TOOL,
        annotations: { title: REQUEST_TOOL.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    };
    return [...reads, ...writes, check];
}

async function handle(message, ctx) {
    if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
        return fail(message?.id, -32600, 'Invalid request.');
    }
    const { id, method, params = {} } = message;
    const isNotification = id === undefined;

    switch (method) {
        case 'initialize': {
            const asked = params?.protocolVersion;
            return ok(id, {
                protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
                capabilities: { tools: { listChanged: false } },
                serverInfo: SERVER_INFO,
                instructions: canWrite(ctx) ? WRITE : READ_ONLY
            });
        }
        case 'ping':
            return ok(id, {});
        case 'tools/list':
            return ok(id, { tools: toolListing(ctx) });
        case 'tools/call': {
            try {
                // A read tool outside the key's permissions still answers, with
                // the permission it needs (runTool throws a 403 ToolError).
                const data = await callAnyTool(params?.name, params?.arguments ?? {}, ctx);
                if (data === null) return fail(id, -32602, `Unknown tool "${params?.name}".`);
                return ok(id, { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data, isError: false });
            } catch (error) {
                if (error instanceof ToolError) {
                    return ok(id, { content: [{ type: 'text', text: error.message }], isError: true });
                }
                throw error;
            }
        }
        default:
            if (isNotification) return null;
            return fail(id, -32601, `Method "${method}" is not supported.`);
    }
}

const origin = (request) => process.env.TREA_PUBLIC_ORIGIN || new URL(request.url).origin;

export async function POST(request) {
    let ctx;
    try {
        ctx = await authenticateAny(request);
    } catch (error) {
        if (error instanceof AuthError || error instanceof AppAuthError) {
            const challenge = `Bearer realm="trea", resource_metadata="${origin(request)}/.well-known/oauth-protected-resource"`;
            return reply(error.status, fail(null, -32001, error.message), error.status === 401 ? { 'www-authenticate': challenge } : {});
        }
        console.error('mcp auth failed', error?.message);
        return reply(500, fail(null, -32603, 'Something went wrong. Try again.'));
    }

    let body;
    try {
        body = await request.json();
    } catch {
        return reply(400, fail(null, -32700, 'Body must be JSON.'));
    }

    try {
        if (Array.isArray(body)) {
            if (!body.length) return reply(400, fail(null, -32600, 'Empty batch.'));
            if (body.length > 20) return reply(400, fail(null, -32600, 'At most 20 messages in one batch.'));
            // One at a time, so activity counting and writes stay in order.
            const out = [];
            for (const m of body) {
                const r = await handle(m, ctx);
                if (r && r.id !== undefined) out.push(r);
            }
            return out.length ? reply(200, out) : reply(202, null);
        }
        if (body?.id === undefined && typeof body?.method === 'string') {
            // Notifications and responses get no body.
            return reply(202, null);
        }
        if (body?.id === undefined && (body?.result !== undefined || body?.error !== undefined)) return reply(202, null);
        return reply(200, await handle(body, ctx));
    } catch (error) {
        console.error('mcp failed', error?.message);
        return reply(500, fail(body?.id, -32603, 'Something went wrong. Try again.'));
    }
}

/** No server-to-client stream: everything is request and reply. */
export function GET() {
    return reply(405, fail(null, -32000, 'Use POST. This server does not open a stream.'), { allow: 'POST, OPTIONS' });
}

export const DELETE = GET;
export const OPTIONS = preflight;
