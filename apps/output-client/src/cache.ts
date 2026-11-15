import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  rm,
  statfs,
} from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  canonicalJson,
  type OutputSyncManifest,
  type OutputSyncScope,
} from "@webcg/contracts";
import { type ClientConfig, readKey, SyncError } from "./config";
import { checkedManifest, scopeKey, uniqueAssets } from "./manifest";

type Asset = OutputSyncManifest["assets"][number];
export type LocalAssetReference = { asset: Asset; bundleId: string };
type Row = { id: string; manifest: string; complete: number; touched: number };
type FileRow = {
  sha: string;
  bytes: number;
  mime: string | null;
  available: number;
};
type Hooks = {
  freeBytes?: () => Promise<number>;
  afterInstall?: () => Promise<void>;
  now?: () => number;
};
const hashPattern = /^[a-f0-9]{64}$/;
const knownMime = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "font/woff2",
]);
function sniff(bytes: Buffer) {
  if (
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
    return "image/jpeg";
  if (
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  )
    return "image/webp";
  if (bytes.toString("ascii", 0, 4) === "wOF2") return "font/woff2";
  throw new SyncError("asset_type_invalid");
}
const fingerprint = (s: Awaited<ReturnType<typeof lstat>>) =>
  `${s.size}:${s.mtimeMs}:${s.ctimeMs}:${s.ino}`;

/** One owner per local directory; the OS releases the SQLite lock after a crash.
 * Metadata commits follow fsync + rename. No credential enters the database. */
export class LocalCache {
  private queue: Promise<void> = Promise.resolve();
  private verified = new Map<string, string>();
  private readers = new Map<string, number>();
  private closed = false;
  private now: () => number;
  private constructor(
    readonly config: ClientConfig,
    private readonly db: DatabaseSync,
    private readonly owner: DatabaseSync,
    private readonly hooks: Hooks,
  ) {
    this.now = hooks.now ?? Date.now;
  }
  static async open(config: ClientConfig, hooks: Hooks = {}) {
    for (const path of [
      config.dataDir,
      join(config.dataDir, "blobs"),
      join(config.dataDir, "tmp"),
    ]) {
      await mkdir(path, { recursive: true, mode: 0o700 });
      const info = await lstat(path);
      if (!info.isDirectory() || info.isSymbolicLink())
        throw new SyncError("invalid_cache_directory");
      if (process.platform !== "win32") await chmod(path, 0o700);
    }
    for (const file of ["owner.sqlite", "cache.sqlite"]) {
      const info = await lstat(join(config.dataDir, file)).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        },
      );
      if (info && (!info.isFile() || info.isSymbolicLink()))
        throw new SyncError("invalid_cache_directory");
    }
    const owner = new DatabaseSync(join(config.dataDir, "owner.sqlite"), {
      timeout: 0,
    });
    let db: DatabaseSync | undefined;
    try {
      try {
        owner.exec(
          "PRAGMA busy_timeout=0; PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE",
        );
      } catch {
        throw new SyncError("cache_in_use");
      }
      db = new DatabaseSync(join(config.dataDir, "cache.sqlite"));
      db.exec(
        "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL",
      );
      const version = Number(
        db.prepare("PRAGMA user_version").get()?.user_version,
      );
      if (version > 1) throw new SyncError("cache_version_unsupported");
      db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS local_commands(id TEXT PRIMARY KEY, state TEXT NOT NULL, document TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS bundles(id TEXT PRIMARY KEY, scope TEXT NOT NULL, manifest TEXT NOT NULL, complete INTEGER NOT NULL DEFAULT 0, touched INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS files(sha TEXT PRIMARY KEY, bytes INTEGER NOT NULL, mime TEXT, available INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS bundle_files(bundle TEXT NOT NULL REFERENCES bundles(id) ON DELETE CASCADE, sha TEXT NOT NULL REFERENCES files(sha), PRIMARY KEY(bundle,sha));
        CREATE INDEX IF NOT EXISTS file_refs ON bundle_files(sha);
        CREATE TABLE IF NOT EXISTS pins(bundle TEXT NOT NULL REFERENCES bundles(id) ON DELETE CASCADE, purpose TEXT NOT NULL, PRIMARY KEY(bundle,purpose));
        PRAGMA user_version=1; COMMIT;`);
      const cache = new LocalCache(config, db, owner, hooks);
      const source = cache.meta("source");
      if (source && source !== config.apiUrl)
        throw new SyncError("cache_source_mismatch");
      cache.setMeta("source", config.apiUrl);
      if (process.platform !== "win32")
        for (const file of ["owner.sqlite", "cache.sqlite"])
          await chmod(join(config.dataDir, file), 0o600);
      await cache.recover();
      return cache;
    } catch (error) {
      db?.close();
      owner.close();
      throw error;
    }
  }
  /** FULL-synchronous SQLite commit precedes local delivery. These records are
   * audit/reconciliation evidence, never a replay queue after process restart. */
  recordLocalCommand(
    id: string,
    state: "armed" | "triggered" | "applied" | "cancelled",
    document: unknown,
  ) {
    if (this.closed) throw new SyncError("cache_closed");
    this.db
      .prepare(
        "INSERT INTO local_commands VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,document=excluded.document",
      )
      .run(id, state, JSON.stringify(document));
  }
  localCommand(id: string) {
    const row = this.db
      .prepare("SELECT state,document FROM local_commands WHERE id=?")
      .get(id);
    return row
      ? {
          state: String(row.state),
          document: JSON.parse(String(row.document)) as unknown,
        }
      : null;
  }
  private meta(key: string) {
    return this.db.prepare("SELECT value FROM meta WHERE key=?").get(key)
      ?.value as string | undefined;
  }
  private setMeta(key: string, value: string) {
    this.db
      .prepare(
        "INSERT INTO meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(key, value);
  }
  private atomic<T>(work: () => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = work();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(() => {
      if (this.closed) throw new SyncError("cache_closed");
      return work();
    });
    this.queue = next.then(
      () => {},
      () => {},
    );
    return next;
  }
  private path(sha: string) {
    if (!hashPattern.test(sha)) throw new SyncError("invalid_asset");
    return join(this.config.dataDir, "blobs", sha);
  }
  bundle(id: string, complete = false) {
    const row = this.db.prepare("SELECT * FROM bundles WHERE id=?").get(id) as
      | Row
      | undefined;
    if (!row || (complete && !row.complete)) return null;
    const manifest = checkedManifest(JSON.parse(row.manifest));
    if (manifest.bundleId !== id) throw new SyncError("cache_integrity");
    return manifest;
  }
  latest() {
    const id = this.meta("latest");
    return id ? this.bundle(id) : null;
  }
  downloaded() {
    const id = this.meta("downloaded");
    return id ? this.bundle(id, true) : null;
  }
  isComplete(id: string) {
    return (
      this.db.prepare("SELECT complete FROM bundles WHERE id=?").get(id)
        ?.complete === 1
    );
  }
  stats() {
    return {
      bundles: Number(
        this.db
          .prepare("SELECT count(*) AS n FROM bundles WHERE complete=1")
          .get()?.n,
      ),
      verifiedBytes: Number(
        this.db
          .prepare(
            "SELECT coalesce(sum(bytes),0) AS n FROM files WHERE available=1",
          )
          .get()?.n,
      ),
    };
  }
  private remember(manifest: OutputSyncManifest) {
    const identity = JSON.stringify([
      manifest.scope.workspaceId,
      manifest.scope.clientId,
    ]);
    const previous = this.meta("identity");
    if (previous && previous !== identity)
      throw new SyncError("cache_source_mismatch");
    const serialized = JSON.stringify(manifest);
    const old = this.bundle(manifest.bundleId);
    if (old && JSON.stringify(old) !== serialized)
      throw new SyncError("cache_integrity");
    this.atomic(() => {
      this.setMeta("identity", identity);
      this.db
        .prepare(
          "INSERT INTO bundles(id,scope,manifest,touched) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING",
        )
        .run(
          manifest.bundleId,
          scopeKey(manifest.scope),
          serialized,
          this.now(),
        );
      for (const asset of uniqueAssets(manifest)) {
        const file = this.db
          .prepare("SELECT * FROM files WHERE sha=?")
          .get(asset.sha256) as FileRow | undefined;
        if (file && file.bytes !== asset.byteLength)
          throw new SyncError("cache_integrity");
        this.db
          .prepare(
            "INSERT INTO files(sha,bytes) VALUES(?,?) ON CONFLICT DO NOTHING",
          )
          .run(asset.sha256, asset.byteLength);
        this.db
          .prepare(
            "INSERT INTO bundle_files VALUES(?,?) ON CONFLICT DO NOTHING",
          )
          .run(manifest.bundleId, asset.sha256);
      }
      this.setMeta("latest", manifest.bundleId);
    });
  }
  private async freeBytes() {
    if (this.hooks.freeBytes) return this.hooks.freeBytes();
    const s = await statfs(this.config.dataDir);
    return s.bavail * s.bsize;
  }
  private async verify(file: Pick<FileRow, "sha" | "bytes">) {
    let regular = false;
    try {
      const info = await lstat(this.path(file.sha));
      if (!info.isFile() || info.isSymbolicLink())
        throw new SyncError("invalid_cache_directory");
      regular = true;
      if (info.size !== file.bytes) throw new SyncError("asset_integrity");
      if (this.verified.get(file.sha) === fingerprint(info)) return true;
      const hash = createHash("sha256");
      let prefix = Buffer.alloc(0);
      for await (const chunk of createReadStream(this.path(file.sha))) {
        hash.update(chunk);
        if (prefix.length < 12)
          prefix = Buffer.concat([prefix, chunk]).subarray(0, 12);
      }
      if (hash.digest("hex") !== file.sha)
        throw new SyncError("asset_integrity");
      const mime = sniff(prefix);
      this.db
        .prepare("UPDATE files SET available=1,mime=? WHERE sha=?")
        .run(mime, file.sha);
      this.verified.set(file.sha, fingerprint(info));
      return true;
    } catch (error) {
      if (
        !(
          (error instanceof SyncError &&
            ["asset_integrity", "asset_type_invalid"].includes(error.code)) ||
          (error as NodeJS.ErrnoException).code === "ENOENT"
        )
      )
        throw error;
      this.verified.delete(file.sha);
      this.db.prepare("UPDATE files SET available=0 WHERE sha=?").run(file.sha);
      this.db
        .prepare(
          "UPDATE bundles SET complete=0 WHERE id IN (SELECT bundle FROM bundle_files WHERE sha=?)",
        )
        .run(file.sha);
      if (regular && !this.readers.has(file.sha))
        await rm(this.path(file.sha), { force: true });
      return false;
    }
  }
  private async recover() {
    // Only our random staging names are disposable. Never remove unrelated files.
    for (const file of await readdir(join(this.config.dataDir, "tmp")))
      if (/^[a-f0-9-]{36}\.part$/.test(file))
        await rm(join(this.config.dataDir, "tmp", file), { force: true });
    for (const file of this.db
      .prepare("SELECT * FROM files")
      .all() as FileRow[])
      await this.verify(file);
    // Fully installed bytes from a crashed transfer may be reused, but incomplete
    // bundles stay incomplete until a new authenticated central reconciliation.
  }
  private async diskFiles() {
    const files: { sha: string; size: number }[] = [];
    for (const sha of await readdir(join(this.config.dataDir, "blobs"))) {
      if (!hashPattern.test(sha)) continue;
      const info = await lstat(this.path(sha));
      if (!info.isFile() || info.isSymbolicLink())
        throw new SyncError("invalid_cache_directory");
      files.push({ sha, size: info.size });
    }
    return files;
  }
  private async collectUnlocked(requiredBytes = 0) {
    const hard = new Set([
      this.meta("latest"),
      this.meta("downloaded"),
      ...this.db
        .prepare("SELECT bundle FROM pins")
        .all()
        .map((r) => String(r.bundle)),
    ]);
    const bundles = this.db
      .prepare("SELECT * FROM bundles ORDER BY touched DESC,id")
      .all() as Row[];
    const soft = new Set(
      bundles.slice(0, this.config.retainBundles).map((b) => b.id),
    );
    const sweep = async () => {
      for (const file of await this.diskFiles()) {
        if (
          this.readers.has(file.sha) ||
          this.db
            .prepare("SELECT 1 FROM bundle_files WHERE sha=? LIMIT 1")
            .get(file.sha)
        )
          continue;
        this.db.prepare("DELETE FROM files WHERE sha=?").run(file.sha);
        await rm(this.path(file.sha), { force: true });
        this.verified.delete(file.sha);
      }
      this.db
        .prepare(
          "DELETE FROM files WHERE available=0 AND NOT EXISTS(SELECT 1 FROM bundle_files WHERE sha=files.sha)",
        )
        .run();
    };
    for (const row of bundles)
      if (
        !hard.has(row.id) &&
        !soft.has(row.id) &&
        row.touched < this.now() - this.config.retentionMs
      )
        this.db.prepare("DELETE FROM bundles WHERE id=?").run(row.id);
    await sweep();
    const fits = async () =>
      (await this.diskFiles()).reduce((n, f) => n + f.size, 0) +
        requiredBytes <=
        this.config.maxCacheBytes &&
      (await this.freeBytes()) >= this.config.minFreeBytes + requiredBytes;
    for (const row of [...bundles].reverse()) {
      if (await fits()) return;
      if (!hard.has(row.id)) {
        this.db.prepare("DELETE FROM bundles WHERE id=?").run(row.id);
        await sweep();
      }
    }
    if (!(await fits())) throw new SyncError("cache_full");
  }
  collect() {
    return this.exclusive(() => this.collectUnlocked());
  }
  pin(id: string, purpose: string) {
    return this.exclusive(async () => {
      if (!this.bundle(id, true) || !/^[a-z][a-z0-9_-]{0,63}$/.test(purpose))
        throw new SyncError("bundle_unavailable");
      this.db
        .prepare("INSERT INTO pins VALUES(?,?) ON CONFLICT DO NOTHING")
        .run(id, purpose);
    });
  }
  unpin(id: string, purpose: string) {
    return this.exclusive(async () => {
      this.db
        .prepare("DELETE FROM pins WHERE bundle=? AND purpose=?")
        .run(id, purpose);
    });
  }
  /** Resolve logical descriptors without rewriting any signed snapshot URL.
   * A renderer generation replaces its entire set of pins atomically. */
  holdAssets(
    scope: OutputSyncScope,
    assets: Asset[],
    purpose: string,
    current: () => boolean = () => true,
  ) {
    return this.exclusive(async () => {
      if (!current()) throw new SyncError("stale_pin_request", 409);
      if (!/^[a-z][a-z0-9_-]{0,63}$/.test(purpose))
        throw new SyncError("invalid_pin");
      const manifests = assets.length
        ? (this.db
            .prepare(
              "SELECT * FROM bundles WHERE scope=? AND complete=1 ORDER BY touched DESC,id",
            )
            .all(scopeKey(scope)) as Row[])
        : [];
      const needed = new Map(
        assets.map((asset) => [canonicalJson(asset), asset]),
      );
      const references: LocalAssetReference[] = [];
      for (const row of manifests) {
        const bundle = this.bundle(row.id, true);
        if (!bundle) continue;
        for (const asset of bundle.assets) {
          const key = canonicalJson(asset);
          if (!needed.has(key)) continue;
          references.push({ asset, bundleId: row.id });
          needed.delete(key);
        }
        if (!needed.size) break;
      }
      if (needed.size) throw new SyncError("local_assets_not_ready", 503);
      this.atomic(() => {
        this.db.prepare("DELETE FROM pins WHERE purpose=?").run(purpose);
        for (const id of new Set(references.map((r) => r.bundleId)))
          this.db.prepare("INSERT INTO pins VALUES(?,?)").run(id, purpose);
      });
      return references;
    });
  }
  private async install(asset: Asset, response: Response, signal: AbortSignal) {
    const mime =
      response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
    const length = response.headers.get("content-length");
    if (
      response.status !== 200 ||
      !response.body ||
      !knownMime.has(mime) ||
      !mime.startsWith(`${asset.kind}/`) ||
      (length !== null && Number(length) !== asset.byteLength)
    ) {
      await response.body?.cancel();
      throw new SyncError("asset_type_invalid");
    }
    const temporary = join(this.config.dataDir, "tmp", `${randomUUID()}.part`);
    const reader = response.body.getReader();
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    const cancelled = () => {
      void reader.cancel(signal.reason).catch(() => {});
    };
    signal.addEventListener("abort", cancelled, { once: true });
    const hash = createHash("sha256");
    let count = 0,
      prefix = Buffer.alloc(0);
    try {
      handle = await open(temporary, "wx", 0o600);
      while (true) {
        signal.throwIfAborted();
        const next = await reader.read();
        if (next.done) break;
        const bytes = Buffer.from(next.value);
        count += bytes.length;
        if (count > asset.byteLength) throw new SyncError("asset_integrity");
        hash.update(bytes);
        if (prefix.length < 12)
          prefix = Buffer.concat([prefix, bytes]).subarray(0, 12);
        let offset = 0;
        while (offset < bytes.length) {
          const written = await handle.write(
            bytes,
            offset,
            bytes.length - offset,
          );
          if (!written.bytesWritten)
            throw new SyncError("storage_write_failed");
          offset += written.bytesWritten;
        }
      }
      if (
        count !== asset.byteLength ||
        hash.digest("hex") !== asset.sha256 ||
        sniff(prefix) !== mime
      )
        throw new SyncError("asset_integrity");
      await handle.sync();
      await handle.close();
      signal.throwIfAborted();
      await rename(temporary, this.path(asset.sha256));
      // Directory fsync is supported on POSIX; Windows file handles cannot fsync directories.
      if (process.platform !== "win32") {
        const directory = await open(join(this.config.dataDir, "blobs"), "r");
        try {
          await directory.sync();
        } finally {
          await directory.close();
        }
      }
      await this.hooks.afterInstall?.();
      this.db
        .prepare("UPDATE files SET available=1,mime=? WHERE sha=?")
        .run(mime, asset.sha256);
      this.verified.set(
        asset.sha256,
        fingerprint(await lstat(this.path(asset.sha256))),
      );
    } finally {
      signal.removeEventListener("abort", cancelled);
      await handle?.close().catch(() => {});
      await reader.cancel().catch(() => {});
      reader.releaseLock();
      await rm(temporary, { force: true });
    }
  }
  download(
    manifestValue: OutputSyncManifest,
    load: (asset: Asset, signal: AbortSignal) => Promise<Response>,
    confirm: () => Promise<OutputSyncManifest>,
    signal: AbortSignal,
  ) {
    return this.exclusive(async () => {
      const manifest = checkedManifest(manifestValue);
      signal.throwIfAborted();
      this.remember(manifest);
      const missing: Asset[] = [];
      for (const asset of uniqueAssets(manifest)) {
        signal.throwIfAborted();
        if (
          !(await this.verify({ sha: asset.sha256, bytes: asset.byteLength }))
        )
          missing.push(asset);
        else {
          const mime = String(
            this.db
              .prepare("SELECT mime FROM files WHERE sha=?")
              .get(asset.sha256)?.mime,
          );
          if (!mime.startsWith(`${asset.kind}/`))
            throw new SyncError("asset_type_invalid");
        }
      }
      await this.collectUnlocked(missing.reduce((n, a) => n + a.byteLength, 0));
      const controller = new AbortController();
      const active = AbortSignal.any([signal, controller.signal]);
      let index = 0;
      const workers = Array.from(
        { length: Math.min(this.config.concurrency, missing.length) },
        async () => {
          try {
            while (index < missing.length) {
              active.throwIfAborted();
              const asset = missing[index++];
              if (asset)
                await this.install(asset, await load(asset, active), active);
            }
          } catch (error) {
            controller.abort(error);
            throw error;
          }
        },
      );
      const results = await Promise.allSettled(workers);
      const failed = results.find((r) => r.status === "rejected");
      if (failed?.status === "rejected")
        throw controller.signal.reason ?? failed.reason;
      active.throwIfAborted();
      const latest = checkedManifest(await confirm(), manifest.scope);
      active.throwIfAborted();
      if (latest.project.revision < manifest.project.revision)
        throw new SyncError("stale_response");
      // Revocation/binding changes during I/O prevent promotion. Newer project
      // data may coexist with a complete older download, without claiming READY.
      this.remember(latest);
      this.atomic(() => {
        if (
          this.db
            .prepare(
              "SELECT 1 FROM bundle_files bf JOIN files f ON f.sha=bf.sha WHERE bf.bundle=? AND f.available=0 LIMIT 1",
            )
            .get(manifest.bundleId)
        )
          throw new SyncError("asset_integrity");
        this.db
          .prepare("UPDATE bundles SET complete=1,touched=? WHERE id=?")
          .run(this.now(), manifest.bundleId);
        this.setMeta("downloaded", manifest.bundleId);
      });
      return latest;
    });
  }
  async readAsset(id: string, sha: string, scope: OutputSyncScope) {
    const manifest = this.bundle(id, true);
    if (
      !manifest ||
      scopeKey(manifest.scope) !== scopeKey(scope) ||
      !manifest.assets.some((a) => a.sha256 === sha)
    )
      throw new SyncError("bundle_unavailable", 404);
    const file = this.db.prepare("SELECT * FROM files WHERE sha=?").get(sha) as
      | FileRow
      | undefined;
    if (!file) throw new SyncError("bundle_unavailable", 404);
    // Pin synchronously before the first await, so GC cannot race file opening.
    this.readers.set(sha, (this.readers.get(sha) ?? 0) + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const n = (this.readers.get(sha) ?? 1) - 1;
      if (n) this.readers.set(sha, n);
      else this.readers.delete(sha);
    };
    try {
      if (!(await this.verify(file)))
        throw new SyncError("asset_integrity", 503);
      const fresh = this.db
        .prepare("SELECT mime FROM files WHERE sha=?")
        .get(sha);
      const stream = createReadStream(this.path(sha));
      stream.once("close", release);
      stream.once("error", release);
      return {
        stream,
        byteLength: file.bytes,
        mimeType: String(fresh?.mime),
        release,
      };
    } catch (error) {
      release();
      throw error;
    }
  }
  async localKey() {
    const path = join(this.config.dataDir, "local.key");
    try {
      return await readKey(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const temporary = join(this.config.dataDir, "tmp", `${randomUUID()}.part`);
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(randomBytes(32).toString("base64url"));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
    return readKey(path);
  }
  async close() {
    await this.queue;
    if (this.closed) return;
    this.closed = true;
    this.db.close();
    this.owner.exec("ROLLBACK");
    this.owner.close();
  }
}
