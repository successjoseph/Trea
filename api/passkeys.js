/**
 * Passkeys for the signed-in user. POST /api/passkeys { action, ... }
 *
 *   list                                  -> { passkeys: [...] }
 *   register-options                      -> WebAuthn creation options   (password entered in the last 5 minutes)
 *   register { response, name }           -> { id, name }
 *   auth-options { purpose }              -> WebAuthn request options
 *   rename { id, name }                   -> { ok }
 *   remove { id }                         -> { ok }                       (password entered in the last 5 minutes)
 *
 * Auth: Firebase ID token. Passkeys belong to the person, not to an org, so
 * they are not in any org's audit log; the sensitive steps that use them are.
 */
import { json, HttpError, caller, requireRecentSignIn } from './_lib/http.js';
import {
    listPasskeys, registrationOptions, finishRegistration, authenticationOptions, removePasskey, renamePasskey
} from './_lib/passkeys.js';

// What a passkey can be asked for. Each one names the thing it unlocks.
// "key:<orgId>:<keyId>" makes one read-and-change app key.
const PURPOSE = /^(approve|confirm|refuse|resume|unlock|key):[A-Za-z0-9_-]{1,64}(:[A-Za-z0-9_-]{1,128})?$/;

async function handle(request) {
    const user = await caller(request);
    let body;
    try { body = await request.json(); } catch { throw new HttpError(400, 'Bad request.'); }
    const action = String(body?.action ?? '');

    switch (action) {
        case 'list':
            return json(200, { passkeys: await listPasskeys(user.uid) });
        case 'register-options':
            requireRecentSignIn(user);
            return json(200, await registrationOptions(user.uid, user, request));
        case 'register':
            return json(201, await finishRegistration(user.uid, body.response, body.name, request));
        case 'auth-options': {
            const purpose = String(body.purpose ?? '');
            if (!PURPOSE.test(purpose)) throw new HttpError(400, 'Unknown passkey request.');
            return json(200, await authenticationOptions(user.uid, purpose, request));
        }
        case 'rename':
            await renamePasskey(user.uid, body.id, body.name);
            return json(200, { ok: true });
        case 'remove':
            requireRecentSignIn(user);
            await removePasskey(user.uid, body.id);
            return json(200, { ok: true });
        default:
            throw new HttpError(400, 'Unknown action.');
    }
}

export async function POST(request) {
    try {
        return await handle(request);
    } catch (error) {
        if (error instanceof HttpError) return json(error.status, { error: error.message });
        console.error('passkeys failed', error?.message);
        return json(500, { error: 'Something went wrong. Try again.' });
    }
}
