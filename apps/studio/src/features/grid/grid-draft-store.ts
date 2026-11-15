import { gridDocumentSchema } from "@webcg/contracts";
import { type GridDocument, gridLayout } from "./grid-model";

export type GridDraft = { title: string; grid: GridDocument };
export type StoredGridDraft = {
  version: 1;
  token: string;
  identity: string;
  updated: number;
  baseRevision: number | null;
  base: GridDraft;
  present: GridDraft;
};
export type GridDraftLease = { token: string | null };

const database = "webcg-grid-drafts-v1";
const table = "drafts";
const lifetime = 30 * 86400000;
const queues = new Map<string, Promise<unknown>>();

export const gridDraftIdentity = (key: string, connected: boolean) =>
  JSON.stringify([connected ? "product" : "reference", key]);

/** Older reference documents can still contain split trees. Only persist the
 * canonical, bounded layout accepted by the product's saved-document schema. */
export function canonicalGridDraft(draft: GridDraft): GridDraft {
  return {
    title: draft.title,
    grid: {
      ...draft.grid,
      root: {
        kind: "layout",
        cells: gridLayout(draft.grid.root).areas.map((area) => ({
          id: area.node.id,
          name: area.node.name,
          kind: "area",
          x: area.x,
          y: area.y,
          width: area.width,
          height: area.height,
        })),
      },
    },
  };
}

export const gridDraftSignature = (draft: GridDraft) =>
  JSON.stringify(canonicalGridDraft(draft));

function readDraft(value: unknown): GridDraft | null {
  if (!value || typeof value !== "object") return null;
  const draft = value as Partial<GridDraft>;
  if (typeof draft.title !== "string" || draft.title.length > 160) return null;
  const grid = gridDocumentSchema.safeParse(draft.grid);
  return grid.success ? { title: draft.title, grid: grid.data } : null;
}

/** Browser storage is untrusted. Never restore another identity, an obsolete
 * envelope, an expired draft, or a document outside the server's grid limits. */
export function parseStoredGridDraft(
  value: unknown,
  identity: string,
  now = Date.now(),
): StoredGridDraft | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Partial<StoredGridDraft>;
  if (
    record.version !== 1 ||
    typeof record.token !== "string" ||
    !/^[a-zA-Z0-9_-]{1,80}$/.test(record.token) ||
    record.identity !== identity ||
    typeof record.updated !== "number" ||
    !Number.isSafeInteger(record.updated) ||
    record.updated > now + 60000 ||
    now - record.updated > lifetime ||
    !(
      record.baseRevision === null ||
      (typeof record.baseRevision === "number" &&
        Number.isSafeInteger(record.baseRevision) &&
        record.baseRevision > 0)
    )
  )
    return null;
  const base = readDraft(record.base);
  const present = readDraft(record.present);
  if (!base || !present) return null;
  return { ...record, base, present } as StoredGridDraft;
}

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
      const tx = db.transaction(table, mode);
      const request = act(tx.objectStore(table));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () =>
        reject(tx.error ?? Error("초안을 보관하지 못했습니다."));
    });
  } finally {
    db.close();
  }
}

function queue<T>(identity: string, task: () => Promise<T>): Promise<T> {
  const pending = (queues.get(identity) ?? Promise.resolve())
    .catch(() => undefined)
    .then(task);
  queues.set(identity, pending);
  void pending
    .finally(() => {
      if (queues.get(identity) === pending) queues.delete(identity);
    })
    .catch(() => undefined);
  return pending;
}

export async function readGridDraft(identity: string) {
  // A quick SPA return must observe the preceding screen's final write.
  await queues.get(identity)?.catch(() => undefined);
  const record = await transaction<unknown>("readonly", (store) =>
    store.get(identity),
  );
  return parseStoredGridDraft(record, identity);
}

export function writeGridDraft(
  identity: string,
  base: GridDraft,
  present: GridDraft,
  baseRevision: number | null,
  lease: GridDraftLease,
) {
  const record = parseStoredGridDraft(
    {
      version: 1,
      token: crypto.randomUUID(),
      identity,
      updated: Date.now(),
      baseRevision,
      base: canonicalGridDraft(base),
      present: canonicalGridDraft(present),
    },
    identity,
  );
  if (!record) return Promise.reject(Error("초안 형식을 확인하세요."));
  return queue(identity, async () => {
    await replaceOwnedDraft(identity, lease.token, record);
    lease.token = record.token;
  });
}

export function clearGridDraft(identity: string, lease: GridDraftLease) {
  return queue(identity, async () => {
    // A clean tab has no right to remove a draft created by another tab.
    if (lease.token === null) return;
    await replaceOwnedDraft(identity, lease.token, null);
    lease.token = null;
  });
}

/** The comparison and mutation share one IDB transaction, including across
 * tabs. Reading a recovery candidate alone never grants a write lease. */
async function replaceOwnedDraft(
  identity: string,
  expected: string | null,
  next: StoredGridDraft | null,
) {
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(table, "readwrite");
      const store = tx.objectStore(table);
      const request = store.get(identity);
      let conflict = false;
      request.onsuccess = () => {
        const current = parseStoredGridDraft(request.result, identity);
        if (current && current.token !== expected) {
          conflict = true;
          tx.abort();
          return;
        }
        if (next) store.put(next, identity);
        else store.delete(identity);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () =>
        reject(
          conflict
            ? Error(
                "다른 탭에 보관된 초안이 있어 이 편집을 보관하지 못했습니다. 이 탭을 닫기 전에 서버에 저장하거나 다른 탭의 초안을 먼저 확인하세요.",
              )
            : (tx.error ?? Error("초안을 보관하지 못했습니다.")),
        );
    });
  } finally {
    db.close();
  }
}
