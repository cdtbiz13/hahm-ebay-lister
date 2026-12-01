// Device storage for intake draft photos that are too big for localStorage
// (tag + extra). IndexedDB, one record per draft key: { tag?, extra? }.
// Everything is best-effort: if storage is blocked, photos just won't survive
// a reload.

const DB_NAME = "intake-photos";
const STORE = "drafts";

export interface DraftPhotos {
  tag?: string;
  extra?: string;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("No IndexedDB"));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export async function loadDraftPhotos(keys: string[]): Promise<Record<string, DraftPhotos>> {
  const out: Record<string, DraftPhotos> = {};
  try {
    for (const k of keys) {
      const v = await withStore<DraftPhotos | undefined>("readonly", (s) => s.get(k));
      if (v && (v.tag || v.extra)) out[k] = v;
    }
  } catch {
    /* storage blocked */
  }
  return out;
}

export async function saveDraftPhotos(key: string, photos: DraftPhotos): Promise<void> {
  try {
    if (!photos.tag && !photos.extra) await withStore("readwrite", (s) => s.delete(key));
    else await withStore("readwrite", (s) => s.put({ tag: photos.tag, extra: photos.extra }, key));
  } catch {
    /* storage blocked */
  }
}

/** Drop records for drafts that no longer exist (after a save or delete). */
export async function pruneDraftPhotos(keep: string[]): Promise<void> {
  try {
    const all = await withStore<IDBValidKey[]>("readonly", (s) => s.getAllKeys());
    const keepSet = new Set(keep);
    for (const k of all) if (!keepSet.has(String(k))) await withStore("readwrite", (s) => s.delete(k));
  } catch {
    /* storage blocked */
  }
}
