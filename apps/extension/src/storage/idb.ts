import type { PendingBatchRecord, SyncHistoryItem } from '../core/types.ts';

const DB_NAME = 'kancolle-notify-ext';
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('pending_batches')) {
        db.createObjectStore('pending_batches', { keyPath: 'sequence' });
      }
      if (!db.objectStoreNames.contains('sync_history')) {
        db.createObjectStore('sync_history', { keyPath: 'sequence' });
      }
      if (!db.objectStoreNames.contains('kv')) {
        db.createObjectStore('kv', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore<T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const req = fn(store);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
    tx.onerror = () => db.close();
  });
}

export async function getKv<T>(key: string): Promise<T | null> {
  const row = await withStore<{ key: string; value: T } | undefined>('kv', 'readonly', (s) =>
    s.get(key),
  );
  return row ? row.value : null;
}

export async function setKv<T>(key: string, value: T): Promise<void> {
  await withStore('kv', 'readwrite', (s) => s.put({ key, value }));
}

export async function allocateNextSequence(): Promise<number> {
  const current = (await getKv<number>('nextSequence')) ?? 1;
  await setKv('nextSequence', current + 1);
  return current;
}

export async function putPendingBatch(record: PendingBatchRecord): Promise<void> {
  await withStore('pending_batches', 'readwrite', (s) => s.put(record));
}

export async function listPendingBatches(): Promise<PendingBatchRecord[]> {
  const rows = await withStore<PendingBatchRecord[]>('pending_batches', 'readonly', (s) =>
    s.getAll(),
  );
  return rows.sort((a, b) => a.sequence - b.sequence);
}

export async function deletePendingBatch(sequence: number): Promise<void> {
  await withStore('pending_batches', 'readwrite', (s) => s.delete(sequence));
}

export async function appendSyncHistory(item: SyncHistoryItem): Promise<void> {
  await withStore('sync_history', 'readwrite', (s) => s.put(item));
  const all = await listSyncHistory();
  if (all.length > 30) {
    const toDelete = all.slice(30);
    for (const old of toDelete) {
      await withStore('sync_history', 'readwrite', (s) => s.delete(old.sequence));
    }
  }
}

export async function listSyncHistory(): Promise<SyncHistoryItem[]> {
  const rows = await withStore<SyncHistoryItem[]>('sync_history', 'readonly', (s) => s.getAll());
  return rows.sort((a, b) => b.sequence - a.sequence);
}
