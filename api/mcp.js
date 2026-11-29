/**
 * Trea as an MCP server: POST /api/mcp
 *
 * Streamable HTTP, stateless: every POST carries one JSON-RPC message and gets
 * a JSON reply. There is no session and no server-to-client stream, so GET
 * answers 405 as the spec allows. The tools are the same list as the REST API
 * (api/_lib/tools.js) and are all read only.
 *
 * Auth: a Trea API key, "Authorization: Bearer trea_sk_...". The key decides
 * the org and which tools are listed.
 */
import { authenticate, AuthError } from './_lib/apikeys.js';
import { TOOLS, toolByName, runTool, ToolError } from './_lib/tools.js';
import { reply, preflight } from './_lib/cors.js';

const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'trea', title: 'Trea', version: '1.0.0' };
const INSTRUCTIONS = 'Trea is the treasury record for one Nigerian organisation. Every tool is read only: nothing here can record, change or move money. '
    + 'Amounts come as { minor (kobo), naira, text }. Months are YYYY-MM in Lagos time. Entries that are waiting or held for approval are not counted in the balance.';

const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

function toolListing(scopes) {
    return TOOLS.filter((t) => scopes.includes(t.scope)).map((t) => ({
        name: t.name,
        title: t.title,
        description: t.description,
        inputSchema: t.inputSchema,
        annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    }));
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
                instructions: INSTRUCTIONS
            });
        }
        case 'ping':
            return ok(id, {});
        case 'tools/list':
            return ok(id, { tools: toolListing(ctx.scopes) });
        case 'tools/call': {
            const tool = toolByName(params?.name);
            // A tool outside the key's permissions still answers, with the
            // permission it needs (runTool throws a 403 ToolError).
            if (!tool) {
                return fail(id, -32602, `Unknown tool "${params?.name}".`);
            }
            try {
                const data = await runTool(tool, params.arguments ?? {}, ctx);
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

export async function POST(request) {
    let ctx;
    try {
        ctx = await authenticate(request);
    } catch (error) {
        if (error instanceof AuthError) {
            return reply(error.status, fail(null, -32001, error.message), { 'www-authenticate': 'Bearer realm="trea"' });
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
            const out = (await Promise.all(body.map((m) => handle(m, ctx)))).filter((r) => r && r.id !== undefined);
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
