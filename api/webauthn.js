/**
 * GET /.well-known/webauthn: the other addresses allowed to use Trea's
 * passkeys (WebAuthn related origins), so previews and extra domains can use
 * passkeys saved for the live address.
 */
import { LIVE_RP_ID, relatedOrigins } from './_lib/passkeys.js';

export function GET() {
    const origins = [...new Set(['https://' + LIVE_RP_ID(), ...relatedOrigins()])];
    return new Response(JSON.stringify({ origins }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=300' }
    });
}
