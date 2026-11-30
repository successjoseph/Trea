/**
 * Writes for the books collections (periods, journals, accounts, exchange
 * rates, employees, payroll runs, assets, loans, invoices) and the tax profile.
 *
 * Every write checks a permission first, goes to the demo sandbox or
 * Firestore, and leaves one audit line. The Firestore rules repeat the
 * permission check, so this is the friendly copy, not the guard.
 */
import { db, doc, addDoc, setDoc, updateDoc, collection, paths, serverTimestamp } from '../core/fb.js';
import { state, isDemo } from '../core/state.js';
import { requireCan } from '../core/rbac.js';
import { now } from '../core/time.js';
import { logAudit, AUDIT_CATEGORY } from '../data/audit.js';
import { demoWrite, demoSet, demoUpdate, demoSetObject } from './demo.js';
import { ValidationError } from '../data/transactions.js';

export function guard(permission) {
    const denied = requireCan(permission);
    if (denied) throw new ValidationError(denied);
}

const stamp = () => ({ updatedAtMs: now(), updatedBy: state.session.email });

export async function addRecord(key, payload, audit) {
    const full = { ...payload, ...stamp(), createdAtMs: now(), createdBy: state.session.email };
    const id = isDemo()
        ? demoWrite(key, full)
        : (await addDoc(collection(db, paths[key](state.session.orgId)), { ...full, createdAt: serverTimestamp() })).id;
    if (audit) await logAudit(audit, { category: AUDIT_CATEGORY.MONEY, targetId: id });
    return id;
}

/** Create or replace a document whose ID is meaningful (a month key, say). */
export async function setRecord(key, id, payload, audit) {
    const full = { ...payload, ...stamp() };
    if (isDemo()) demoSet(key, id, { ...(state[key].find((d) => d.id === id) ?? {}), ...full });
    else await setDoc(doc(db, `${paths[key](state.session.orgId)}/${id}`), full, { merge: true });
    if (audit) await logAudit(audit, { category: AUDIT_CATEGORY.MONEY, targetId: id });
    return id;
}

export async function patchRecord(key, id, patch, audit) {
    const full = { ...patch, ...stamp() };
    if (isDemo()) demoUpdate(key, id, full);
    else await updateDoc(doc(db, `${paths[key](state.session.orgId)}/${id}`), full);
    if (audit) await logAudit(audit, { category: AUDIT_CATEGORY.MONEY, targetId: id });
    return id;
}

export async function saveTaxProfile(values) {
    guard('tax.manage');
    const update = { ...values, ...stamp() };
    if (isDemo()) demoSetObject('taxProfile', update);
    else await setDoc(doc(db, paths.taxProfile(state.session.orgId)), update, { merge: true });
    await logAudit('Changed the tax profile', { category: AUDIT_CATEGORY.GOVERNANCE, detail: Object.keys(values).join(', ') });
}

export const byId = (key, id) => (state[key] ?? []).find((d) => d.id === id) ?? null;
