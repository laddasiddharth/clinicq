'use client';

import type { OutboxAction } from './outbox';

/**
 * Where offline queue actions wait (D-50): IndexedDB, so they survive the tab being closed or
 * the page reloading once the network is back. Stored per staff account: another person logging
 * in on this device never sends someone else's taps. Without IndexedDB (some private modes) it
 * falls back to memory for this tab.
 */
export interface StoredAction extends OutboxAction {
  staffId: string;
}

const DB_NAME = 'clinicq';
const STORE = 'outbox';

let dbPromise: Promise<IDBDatabase | null> | null = null;
const memory = new Map<string, StoredAction>();

function openDb(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
  return dbPromise;
}

function run<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        if (!db) return resolve(undefined);
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(req ? req.result : undefined);
        tx.onerror = () => reject(tx.error);
      }),
  );
}

/** This account's queued actions, oldest first. */
export async function loadOutbox(staffId: string): Promise<StoredAction[]> {
  const db = await openDb();
  const all = db
    ? ((await run<StoredAction[]>('readonly', (s) => s.getAll())) ?? [])
    : [...memory.values()];
  return all.filter((a) => a.staffId === staffId).sort((a, b) => a.createdAt - b.createdAt);
}

export async function saveAction(action: StoredAction): Promise<void> {
  if (!(await openDb())) {
    memory.set(action.id, action);
    return;
  }
  await run('readwrite', (s) => {
    s.put(action);
  });
}

export async function removeActions(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  if (!(await openDb())) {
    for (const id of ids) memory.delete(id);
    return;
  }
  await run('readwrite', (s) => {
    for (const id of ids) s.delete(id);
  });
}
