/**
 * Buttons for passkeys, connected apps and the approval screen an app sends
 * the owner to (?oauth=<request>).
 */
import { state } from '../core/state.js';
import { onAction } from '../core/dom.js';
import { on, EVENTS } from '../core/bus.js';
import { isOwner } from '../core/rbac.js';
import { ok, err, info, confirmDialog, formDialog } from './toast.js';
import { addPasskey, renamePasskey, removePasskey, refreshPasskeys } from '../features/passkeys.js';
import {
    describeOauth, approveOauth, denyOauth, disconnectApp, resumeApp, unlockApp, confirmRequest, refuseRequest, waitingRequests
} from '../features/apps.js';
import { renderAppDialog, renderConsent } from './views/apps.js';

const oauthFromUrl = () => new URLSearchParams(location.search).get('oauth');

function dropOauthFromUrl() {
    const params = new URLSearchParams(location.search);
    params.delete('oauth');
    const query = params.toString();
    history.replaceState(history.state, '', location.pathname + (query ? '?' + query : '') + location.hash);
}

async function askPasskeyName() {
    const v = await formDialog({
        title: 'Name this passkey',
        submitLabel: 'Continue',
        fields: [{ name: 'name', label: 'Name', required: true, value: 'Trea passkey', hint: 'So you can tell your passkeys apart, for example the password manager that keeps it.' }]
    });
    return v?.name ?? null;
}

export function registerAppsActions({ openPanel, closePanel, run }) {
    /* --- passkeys --- */
    const add = async () => {
        const name = await askPasskeyName();
        if (!name) return false;
        const saved = await addPasskey(name);
        if (!saved) return false;
        if (saved.alreadySaved) {
            ok('Your Trea passkey is already saved in your password manager. You can use it.');
            return true;
        }
        await refreshPasskeys();
        ok(`Passkey "${saved.name}" added.`);
        return true;
    };
    onAction('passkey:add', () => run(add));
    onAction('passkey:rename', ({ id, name }) => run(async () => {
        const v = await formDialog({ title: 'Rename passkey', submitLabel: 'Save', fields: [{ name: 'name', label: 'Name', required: true, value: name }] });
        if (!v) return;
        await renamePasskey(id, v.name);
        await refreshPasskeys();
        ok('Passkey renamed.');
    }));
    onAction('passkey:remove', ({ id }) => run(async () => {
        const left = (state.passkeys ?? []).length - 1;
        const yes = await confirmDialog({
            title: 'Remove this passkey?',
            tone: 'danger',
            body: left > 0
                ? 'This passkey can no longer confirm sensitive steps.'
                : 'It is your last passkey. You will not be able to approve apps or confirm sensitive steps until you add another.',
            confirmLabel: 'Remove'
        });
        if (!yes) return;
        if (!await removePasskey(id)) return;
        await refreshPasskeys();
        ok('Passkey removed.');
    }));

    /* --- connected apps --- */
    onAction('app:open', ({ id }, trigger) => openPanel(renderAppDialog(id), trigger));
    onAction('app:disconnect', ({ id }) => run(async () => {
        closePanel();
        const g = state.appGrants.find((x) => x.id === id);
        const yes = await confirmDialog({
            title: `Disconnect ${g?.appName ?? 'this app'}?`,
            tone: 'danger',
            body: 'It loses access straight away and anything it asked you to confirm is refused. What it already recorded stays. To use it again, approve it again.',
            confirmLabel: 'Disconnect'
        });
        if (!yes) return;
        await disconnectApp(id);
        ok('App disconnected.');
    }));
    onAction('app:resume', ({ id }) => run(async () => {
        if (await resumeApp(id) === false) return;
        closePanel();
        ok(String(id).startsWith('key:') ? 'Key resumed.' : 'App resumed.');
    }));
    onAction('app:unlock', ({ id }) => run(async () => {
        if (await unlockApp(id) === false) return;
        closePanel();
        ok('For the next 5 minutes this app can do sensitive steps.');
    }));
    onAction('appreq:confirm', ({ id }) => run(async () => {
        const r = await confirmRequest(id);
        if (r === false) return;
        if (r.status === 'done') ok('Done. For the next 5 minutes this app can do sensitive steps without asking.');
        else err(`It did not go through: ${r.error ?? 'unknown reason'}`);
    }));
    onAction('appreq:refuse', ({ id }) => run(async () => {
        await refuseRequest(id);
        ok('Refused. The app has been told.');
    }));

    // A toast when an app starts waiting on the owner.
    const seen = new Set();
    let first = true;
    on(EVENTS.APPS_CHANGED, () => {
        for (const r of waitingRequests()) {
            if (seen.has(r.id)) continue;
            seen.add(r.id);
            const where = String(r.grantId ?? '').startsWith('key:') ? 'App keys' : 'Connected apps';
            if (!first) info(`${r.appName} is waiting for you to confirm: ${r.summary}. Open Settings, ${where}.`);
        }
        first = false;
    });

    /* --- the approval screen --- */
    const showConsent = (requestId) => run(async () => {
        if (state.session?.demo) { dropOauthFromUrl(); return err('Apps cannot connect to the demo. Sign in to your organisation.'); }
        if (!isOwner()) { dropOauthFromUrl(); return err('Only the owner can connect apps to Trea.'); }
        let details;
        try {
            details = await describeOauth(requestId);
        } catch (error) {
            dropOauthFromUrl();
            throw error;
        }
        openPanel(renderConsent(requestId, details));
    });
    onAction('oauth:addpasskey', ({ id }) => run(async () => {
        closePanel();
        if (await add()) showConsent(id);
    }));
    onAction('oauth:approve', ({ id }) => run(async () => {
        const access = document.querySelector('input[name="oauth-access"]:checked')?.value === 'write' ? 'write' : 'read';
        const redirect = await approveOauth(id, access);
        if (!redirect) return;
        closePanel();
        dropOauthFromUrl();
        ok('Approved. Taking you back to the app…');
        location.assign(redirect);
    }));
    onAction('oauth:deny', ({ id }) => run(async () => {
        closePanel();
        dropOauthFromUrl();
        const redirect = await denyOauth(id).catch(() => null);
        if (redirect) location.assign(redirect);
    }));

    let shown = false;
    const maybeConsent = () => {
        const id = oauthFromUrl();
        if (!id || shown || !state.session) return;
        if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) { dropOauthFromUrl(); return; }
        shown = true;
        showConsent(id);
    };
    on(EVENTS.SESSION_READY, maybeConsent);
    // Roles arrive with the live data; wait for them if the session came first.
    on(EVENTS.ROLES_CHANGED, maybeConsent);
    maybeConsent();
}
