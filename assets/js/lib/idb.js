// Minimal IndexedDB wrapper: one database, three object stores.
//   kv      — small device-local records (trusted-device key, etc.)
//   cache   — encrypted thumbnail packs, so galleries open instantly next time
//   objects — the "This device" test storage backend

const DB_NAME = 'nutcracker';
let dbPromise = null;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of ['kv', 'cache', 'objects']) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function tx(storeName, mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(storeName, mode);
    const s = t.objectStore(storeName);
    let result;
    const r = fn(s);
    if (r) r.onsuccess = () => { result = r.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

export const idbGet = (key, store = 'kv') => tx(store, 'readonly', (s) => s.get(key));
export const idbSet = (key, value, store = 'kv') => tx(store, 'readwrite', (s) => s.put(value, key));
export const idbDel = (key, store = 'kv') => tx(store, 'readwrite', (s) => s.delete(key));
export const idbKeys = (store = 'kv') => tx(store, 'readonly', (s) => s.getAllKeys());
export const idbClear = (store) => tx(store, 'readwrite', (s) => s.clear());
