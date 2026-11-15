import { once } from "node:events";
import { mkdtemp, open, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { LocalAssetFiles, sha256 } from "../../apps/api/src/asset-files";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture(size = 2 * 1024 * 1024) {
  const root = await mkdtemp(join(tmpdir(), "webcg-verified-stream-"));
  roots.push(root);
  const bytes = Buffer.alloc(size, 42),
    digest = sha256(bytes),
    path = join(root, digest);
  await writeFile(path, bytes);
  return { root, bytes, digest, path, files: new LocalAssetFiles(root) };
}
it("streams verified bytes in bounded chunks and closes when never consumed or cancelled", async () => {
  const f = await fixture();
  const stream = await f.files.stream(f.digest, f.bytes.length);
  expect(stream.readableHighWaterMark).toBe(64 * 1024);
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    expect(chunk.length).toBeLessThanOrEqual(128 * 1024);
    chunks.push(chunk);
  }
  expect(Buffer.concat(chunks).length).toBe(f.bytes.length);
  expect(sha256(Buffer.concat(chunks))).toBe(f.digest);
  expect(stream.closed).toBe(true);
  const unused = await f.files.stream(f.digest, f.bytes.length);
  const closed = once(unused, "close");
  unused.destroy();
  await closed;
  expect(unused.closed).toBe(true);
  const abort = new AbortController();
  const cancelled = await f.files.stream(
    f.digest,
    f.bytes.length,
    abort.signal,
  );
  const cancelledClose = once(cancelled, "close");
  abort.abort();
  await cancelledClose;
  expect(cancelled.closed).toBe(true);
});
it("rejects wrong size, wrong hash, symlinks and an already cancelled verification", async () => {
  const f = await fixture();
  await expect(f.files.stream(f.digest, 1)).rejects.toMatchObject({
    code: "asset_unavailable",
  });
  await writeFile(f.path, Buffer.alloc(f.bytes.length, 43));
  await expect(f.files.stream(f.digest, f.bytes.length)).rejects.toMatchObject({
    code: "asset_unavailable",
  });
  await rm(f.path);
  const target = join(f.root, "untrusted");
  await writeFile(target, f.bytes);
  await symlink(target, f.path);
  await expect(f.files.stream(f.digest, f.bytes.length)).rejects.toMatchObject({
    code: "asset_unavailable",
  });
  const abort = new AbortController();
  abort.abort();
  await expect(
    f.files.stream(f.digest, f.bytes.length, abort.signal),
  ).rejects.toThrow();
});
it("cancels the verification pass before opening a transmission stream", async () => {
  const f = await fixture(40 * 1024 * 1024);
  const abort = new AbortController();
  const pending = f.files.stream(f.digest, f.bytes.length, abort.signal);
  setImmediate(() => abort.abort());
  await expect(pending).rejects.toThrow();
});
it("never emits a changed chunk even if the file changes after complete verification", async () => {
  const f = await fixture();
  const stream = await f.files.stream(f.digest, f.bytes.length);
  const writer = await open(f.path, "r+");
  await writer.write(Buffer.alloc(64 * 1024, 7), 0, 64 * 1024, 0);
  await writer.close();
  const received: Buffer[] = [];
  await expect(
    (async () => {
      for await (const chunk of stream) received.push(chunk);
    })(),
  ).rejects.toMatchObject({ code: "asset_unavailable" });
  expect(received).toHaveLength(0);
  expect(stream.destroyed).toBe(true);
});
