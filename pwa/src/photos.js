/**
 * The photo of each saved check, on this phone only, so that a request made
 * later from "My checks" can show an agrovet more than the 112 px thumbnail.
 *
 * Kept in IndexedDB under the check's `client_id`, already resized and without
 * camera metadata (makeUploadPhoto). Removed when its check leaves the history.
 * Nothing here is uploaded unless the farmer shares it.
 */

const DB_NAME = "agriguard-photos";
const STORE = "photos";

/** IndexedDB storage. Falls back to memory where IndexedDB is missing. */
function idbPhotos() {
  if (typeof indexedDB === "undefined") {
    const map = new Map();
    return {
      put: async (key, blob) => void map.set(key, blob),
      get: async (key) => map.get(key),
      keys: async () => [...map.keys()],
      remove: async (key) => void map.delete(key),
    };
  }

  let opening = null;
  const open = () =>
    (opening ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        opening = null;
        reject(request.error);
      };
    }));
  const run = async (mode, action) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = action(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  };
  return {
    put: (key, blob) => run("readwrite", (store) => store.put(blob, key)),
    get: (key) => run("readonly", (store) => store.get(key)),
    keys: () => run("readonly", (store) => store.getAllKeys()),
    remove: (key) => run("readwrite", (store) => store.delete(key)),
  };
}

const storage = idbPhotos();

/**
 * Keep a check's photo and drop those of checks no longer in the history.
 * Never rejects: a full phone only means the agrovet gets the thumbnail.
 *
 * @param {Set<string>} inHistory client_ids of every check on this phone, any farmer's
 */
export async function keepPhoto(clientId, blob, inHistory) {
  try {
    for (const key of await storage.keys()) {
      if (!inHistory.has(key)) await storage.remove(key);
    }
    if (inHistory.has(clientId)) await storage.put(clientId, blob);
  } catch (error) {
    console.warn("Could not keep the photo:", error);
  }
}

/** The check's photo, or null. Never rejects. */
export async function loadPhoto(clientId) {
  if (!clientId) return null;
  try {
    return (await storage.get(clientId)) ?? null;
  } catch {
    return null;
  }
}
