/**
 * Who an app key belongs to, and when it stops working.
 *
 * A key belongs to the person who made it, inside one organisation. It works
 * only while that person could still make it: an active member whose role can
 * change org settings. Remove them, suspend them or take that right away, and
 * every key they made stops on the next request.
 *
 * Pure, so the server, the browser and the tests share one rule.
 */

/** Active keys one organisation can hold. */
export const MAX_ACTIVE_KEYS = 10;

const PERM = 'settings.manage';

/** True when this role document may make and hold app keys. */
export function canHoldKeys(role) {
    if (!role || role.status === 'suspended') return false;
    if ((role.denies ?? []).includes(PERM)) return false;
    return role.role === 'owner' || (role.grants ?? []).includes(PERM);
}

/** Why a key made by the person with this role document no longer works, or null if it does. */
export function keyHolderProblem(role) {
    if (!role) return 'The person who made this key is no longer in the organisation.';
    if (role.status === 'suspended') return 'The access of the person who made this key is suspended.';
    if (!canHoldKeys(role)) return 'The person who made this key can no longer manage settings.';
    return null;
}

/**
 * Why a read-and-change key no longer works, or null if it does. Only the
 * owner makes these, so they stop if the maker is no longer the owner.
 */
export function writeKeyProblem(role) {
    const problem = keyHolderProblem(role);
    if (problem) return problem;
    return role.role === 'owner' ? null : 'The person who made this key is no longer the owner.';
}

/**
 * Who may revoke a key: the owner revokes any key; anyone else only their own.
 * `key` is the key's details ({ createdByUid, createdBy }).
 */
export function canRevokeKey({ uid, email, role }, key) {
    if (!canHoldKeys(role)) return false;
    if (role.role === 'owner') return true;
    if (key?.createdByUid) return key.createdByUid === uid;
    // A key made before keys were tied to people: match by the maker's email.
    return !!email && String(key?.createdBy ?? '').toLowerCase() === String(email).toLowerCase();
}
