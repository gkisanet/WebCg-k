const database = "webcg-cuesheet-drafts-v1",
  table = "drafts";
const queues = new Map<string, Promise<unknown>>();
function queue(key: string, task: () => Promise<unknown>) {
  const pending = (queues.get(key) ?? Promise.resolve())
    .catch(() => undefined)
    .then(task);
  queues.set(key, pending);
  void pending
    .finally(() => {
      if (queues.get(key) === pending) queues.delete(key);
    })
    .catch(() => undefined);
  return pending;
}
export const cueDraftKey = (actor: string, workspace: string, cue: string) =>
  JSON.stringify([actor, workspace, cue]);
function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(table);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function transaction<T>(
  mode: IDBTransactionMode,
  act: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(table, mode),
        request = act(tx.objectStore(table));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () =>
        reject(tx.error ?? Error("초안 보관을 완료하지 못했습니다."));
    });
  } finally {
    db.close();
  }
}
export async function readCueDraft<T>(key: string): Promise<T | null> {
  const record = await transaction<
    { version: number; updated: number; value: T } | undefined
  >("readonly", (store) => store.get(key));
  if (record?.version !== 1 || Date.now() - record.updated > 30 * 86400000)
    return null;
  return record.value;
}
export async function writeCueDraft(key: string, value: unknown) {
  await queue(key, () =>
    transaction("readwrite", (store) =>
      store.put({ version: 1, updated: Date.now(), value }, key),
    ),
  );
}
export async function clearCueDraft(key: string) {
  await queue(key, () =>
    transaction("readwrite", (store) => store.delete(key)),
  );
}
