/**
 * A small in-memory Firestore for tests: documents, collections, simple
 * where/orderBy/limit queries, counts, batches and transactions. Enough for
 * the app-key and app-tool code paths; not a full emulator.
 */
import crypto from 'node:crypto';

const clone = (v) => (v === undefined ? undefined : structuredClone(v));

export function fakeFirestore() {
    const docs = new Map();

    const parentOf = (path) => path.split('/').slice(0, -1).join('/');

    function snapOf(ref) {
        const data = docs.get(ref.path);
        return {
            id: ref.id, ref, exists: data !== undefined,
            data: () => clone(data),
            get: (field) => field.split('.').reduce((o, k) => (o == null ? undefined : o[k]), data)
        };
    }

    function docRef(path) {
        const id = path.split('/').pop();
        const ref = {
            id, path,
            get: async () => snapOf(ref),
            set: async (data, opts) => { docs.set(path, opts?.merge ? { ...(docs.get(path) ?? {}), ...clone(data) } : clone(data)); },
            create: async (data) => {
                if (docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 });
                docs.set(path, clone(data));
            },
            update: async (data) => {
                if (!docs.has(path)) throw Object.assign(new Error('NOT_FOUND'), { code: 5 });
                docs.set(path, { ...docs.get(path), ...clone(data) });
            },
            delete: async () => { docs.delete(path); },
            collection: (name) => collectionRef(path + '/' + name)
        };
        return ref;
    }

    function query(path, filters = [], order = null, max = Infinity) {
        const run = () => {
            let rows = [...docs.keys()].filter((p) => parentOf(p) === path).map((p) => snapOf(docRef(p)));
            for (const [field, op, value] of filters) {
                rows = rows.filter((s) => {
                    const v = s.get(field);
                    if (op === '==') return v === value;
                    if (op === 'in') return value.includes(v);
                    throw new Error('fake: unsupported op ' + op);
                });
            }
            if (order) {
                const [field, dir] = order;
                rows.sort((a, b) => (a.get(field) > b.get(field) ? 1 : -1) * (dir === 'desc' ? -1 : 1));
            }
            return rows.slice(0, max);
        };
        const q = {
            isQuery: true,
            where: (f, op, v) => query(path, [...filters, [f, op, v]], order, max),
            orderBy: (f, dir = 'asc') => query(path, filters, [f, dir], max),
            limit: (n) => query(path, filters, order, n),
            get: async () => { const d = run(); return { docs: d, size: d.length, empty: d.length === 0 }; },
            count: () => ({ get: async () => ({ data: () => ({ count: run().length }) }) }),
            run
        };
        return q;
    }

    function collectionRef(path) {
        return {
            ...query(path),
            path,
            doc: (id) => docRef(path + '/' + (id ?? crypto.randomBytes(10).toString('hex'))),
            add: async (data) => { const ref = docRef(path + '/' + crypto.randomBytes(10).toString('hex')); await ref.create(data); return ref; }
        };
    }

    const writer = () => ({
        create: (ref, data) => ref.create(data),
        set: (ref, data, opts) => ref.set(data, opts),
        update: (ref, data) => ref.update(data),
        delete: (ref) => ref.delete()
    });

    const db = {
        docs,
        collection: (name) => collectionRef(name),
        doc: (path) => docRef(path),
        batch() {
            const ops = [];
            const w = writer();
            return {
                create: (r, d) => ops.push(() => w.create(r, d)),
                set: (r, d, o) => ops.push(() => w.set(r, d, o)),
                update: (r, d) => ops.push(() => w.update(r, d)),
                delete: (r) => ops.push(() => w.delete(r)),
                commit: async () => { for (const op of ops) await op(); }
            };
        },
        async runTransaction(fn) {
            const pending = [];
            const w = writer();
            const t = {
                get: async (refOrQuery) => (refOrQuery.isQuery ? refOrQuery.get() : refOrQuery.get()),
                create: (r, d) => { pending.push(() => w.create(r, d)); return t; },
                set: (r, d, o) => { pending.push(() => w.set(r, d, o)); return t; },
                update: (r, d) => { pending.push(() => w.update(r, d)); return t; },
                delete: (r) => { pending.push(() => w.delete(r)); return t; }
            };
            const result = await fn(t);
            for (const op of pending) await op();
            return result;
        }
    };
    return db;
}
