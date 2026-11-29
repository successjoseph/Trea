/** Read-only API, key in a header, no cookies: any origin may call it. */
export const CORS = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type, x-api-key, mcp-protocol-version, mcp-session-id',
    'access-control-max-age': '86400'
};

export const preflight = () => new Response(null, { status: 204, headers: CORS });

export const reply = (status, body, headers = {}) => new Response(body === null ? null : JSON.stringify(body, null, 2), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS, ...headers }
});
