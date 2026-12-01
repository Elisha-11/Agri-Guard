/**
 * The offline write queue (docs/offline-sync.md, "Queue (PWA, IndexedDB store
 * `sync_queue`)").
 *
 * Anything the farmer does that must reach the server is written here first,
 * then sent when there is signal. Items go out oldest first (within a kind when
 * `order` is given). Each item carries
 * the `client_id` it was created with, so a resend after a dropped connection
 * can never create a duplicate on the server (every endpoint that takes queued
 * items is idempotent on `client_id`).
 *
 * src/agrovet-requests.js and src/sync.js each own an outbox on this one
 * store, for different kinds; an outbox leaves kinds it has no handler for.
 *
 * Items are tagged with the phone number signed in when they were queued and
 * are only sent while that farmer is signed in: on a shared phone, one
 * farmer's checks must not land in another's account.
 *
 * What a handler returns decides what happens to its item:
 *   "done"   sent (or the server already had it): remove it
 *   "drop"   the server refused it for good (e.g. a suspended agrovet): remove it
 *   "failed" refused for good, but keep it to look at: moved to the kind
 *            `<kind>_failed`, which nothing sends
 *   "skip"   not now (e.g. a photo on mobile data): keep it, carry on
 *   "retry"  no signal, a 5xx or a rate limit: keep it and stop for now
 *   "auth"   401: keep it and every item after it, stop, and ask to sign in again
 *
 * A kind in `batches` is sent several items at a time: its handler gets the
 * list and returns one outcome for all, or a list with one per item.
 *
 * Storage is swappable so the tests run without a browser: `memoryStorage()`
 * here, IndexedDB in the app.
 */

const DB_NAME = "agriguard";
const STORE = "sync_queue";

/** IndexedDB storage for the queue. Falls back to memory where IndexedDB is missing. */
export function idbStorage() {
  if (typeof indexedDB === "undefined") return memoryStorage();

  let opening = null;
  const open = () =>
    (opening ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }));

  const run = async (mode, action) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = action(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request?.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  };

  return {
    add: (item) => run("readwrite", (store) => store.add(item)),
    all: () => run("readonly", (store) => store.getAll()),
    remove: (id) => run("readwrite", (store) => store.delete(id)),
  };
}

/** In-memory storage with the same shape as `idbStorage()`. */
export function memoryStorage() {
  let items = [];
  let nextId = 1;
  return {
    add: async (item) => {
      const id = nextId++;
      items.push({ ...item, id });
      return id;
    },
    all: async () => items.map((item) => ({ ...item })),
    remove: async (id) => {
      items = items.filter((item) => item.id !== id);
    },
  };
}

/**
 * @param {{
 *   storage?: ReturnType<typeof memoryStorage>,
 *   handlers?: Record<string, (item: object) => Promise<string>>,
 *   batches?: Record<string, {max: number, send: (items: object[]) => Promise<string|string[]>}>,
 *   order?: string[],
 *   owner?: () => string,
 * }} [options]
 */
export function createOutbox({
  storage = idbStorage(),
  handlers = {},
  batches = {},
  order = [],
  owner = () => "",
} = {}) {
  let flushing = null;
  let authNeeded = false;

  const rank = (item) => order.indexOf(item.kind);
  const mine = (item) => !item.owner || item.owner === owner();
  const sendable = (item) => mine(item) && Boolean(handlers[item.kind] || batches[item.kind]);

  async function sorted() {
    return (await storage.all()).sort((a, b) => rank(a) - rank(b) || a.id - b.id);
  }

  async function settle(item, outcome) {
    if (outcome === "done" || outcome === "drop") {
      await storage.remove(item.id);
    } else if (outcome === "failed") {
      const { id, ...kept } = item;
      await storage.add({ ...kept, kind: `${item.kind}_failed` });
      await storage.remove(id);
    }
  }

  async function flushOnce() {
    const queue = (await sorted()).filter(sendable);

    while (queue.length) {
      const batch = batches[queue[0].kind];
      const group = [queue.shift()];
      while (batch && group.length < batch.max && queue[0]?.kind === group[0].kind) {
        group.push(queue.shift());
      }
      // Signed out, or in as someone else, since the queue was read.
      if (!group.every(mine)) return "retry";

      let outcome;
      try {
        outcome = await (batch ? batch.send(group) : handlers[group[0].kind](group[0]));
      } catch {
        outcome = "retry"; // fetch throws when there is no connection at all
      }

      const outcomes = Array.isArray(outcome) ? outcome : group.map(() => outcome);
      for (const [index, item] of group.entries()) await settle(item, outcomes[index]);

      const stop = outcomes.find((value) => value === "retry" || value === "auth");
      if (stop) {
        if (stop === "auth") authNeeded = true;
        return stop; // keep this item and everything after it
      }
    }
    authNeeded = false;
    return "empty";
  }

  return {
    /** Queue an item. Resolves once it is stored, before any sending. */
    async add(kind, data) {
      return storage.add({ kind, ...data, owner: owner(), queued_at: Date.now() });
    },

    /** The signed-in farmer's items, in the order they will be sent. */
    async items() {
      return (await sorted()).filter(mine);
    },

    async remove(id) {
      return storage.remove(id);
    },

    /**
     * Send what is queued. Resolves to "empty" (all sent), "retry" or "auth".
     * Calls made while a flush is running share it rather than double-sending.
     */
    flush() {
      flushing ??= flushOnce().finally(() => {
        flushing = null;
      });
      return flushing;
    },

    /** True after a 401, until a later flush gets everything through. */
    get authNeeded() {
      return authNeeded;
    },
  };
}
