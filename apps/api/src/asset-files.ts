import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, mkdir, open, unlink } from "node:fs/promises";
import { isAbsolute, join, parse, resolve } from "node:path";
import { Readable } from "node:stream";
import { ApiError } from "./errors";

export const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
export interface AssetFiles {
  put(bytes: Buffer): Promise<string>;
  read(digest: string, byteLength: number): Promise<Buffer>;
  /** Verify the whole identity before returning; verify each emitted chunk and close on destroy/abort. */
  stream?(
    digest: string,
    byteLength: number,
    signal?: AbortSignal,
  ): Promise<Readable>;
  remove?(digest: string): Promise<void>;
}

/** Private, operator-configured root. Requests can never supply a filesystem path. */
export class LocalAssetFiles implements AssetFiles {
  private readonly root: string;
  constructor(root: string) {
    if (!isAbsolute(root) || resolve(root) === parse(root).root)
      throw new Error("An explicit private asset directory is required");
    this.root = resolve(root);
  }
  private path(digest: string) {
    if (!/^[0-9a-f]{64}$/.test(digest))
      throw new ApiError(400, "invalid_request");
    return join(this.root, digest);
  }
  /** Call only while holding the global content lock and after checking all DB references. */
  async remove(digest: string) {
    try {
      await unlink(this.path(digest));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  async put(bytes: Buffer) {
    const digest = sha256(bytes);
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const temporary = join(this.root, `.upload-${randomUUID()}`);
    const handle = await open(temporary, "wx", 0o600);
    try {
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        await link(temporary, this.path(digest));
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !("code" in error) ||
          error.code !== "EEXIST"
        )
          throw error;
      }
      // Existing content-addressed files are not trusted solely because a name matches.
      await this.read(digest, bytes.length);
      const directory = await open(this.root, "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
      return digest;
    } finally {
      await unlink(temporary); // Only this call's newly created temporary file; never catalog content.
    }
  }
  async stream(digest: string, byteLength: number, signal?: AbortSignal) {
    const path = this.path(digest);
    signal?.throwIfAborted();
    const handle = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    ).catch(() => {
      throw new ApiError(503, "asset_unavailable");
    });
    const chunkSize = 64 * 1024;
    try {
      const stat = await handle.stat();
      if (
        !stat.isFile() ||
        !Number.isSafeInteger(byteLength) ||
        byteLength < 0 ||
        stat.size !== byteLength ||
        stat.size > 68 * 1024 * 1024
      )
        throw Error("invalid file size");
      const readChunk = async (position: number) => {
        signal?.throwIfAborted();
        const bytes = Buffer.alloc(Math.min(chunkSize, byteLength - position));
        let offset = 0;
        while (offset < bytes.length) {
          signal?.throwIfAborted();
          const read = await handle.read(
            bytes,
            offset,
            bytes.length - offset,
            position + offset,
          );
          if (!read.bytesRead) throw Error("truncated asset");
          offset += read.bytesRead;
        }
        signal?.throwIfAborted();
        return bytes;
      };
      // First pass authenticates the complete file. Retain only small chunk hashes,
      // so in-place changes during the second pass cannot send unverified bytes.
      const hash = createHash("sha256");
      const chunks: string[] = [];
      for (let position = 0; position < byteLength; position += chunkSize) {
        const bytes = await readChunk(position);
        hash.update(bytes);
        chunks.push(sha256(bytes));
      }
      if (hash.digest("hex") !== digest) throw Error("integrity mismatch");
      signal?.throwIfAborted();
      let position = 0,
        reading = false;
      const stream = new Readable({
        highWaterMark: chunkSize,
        read() {
          if (reading || this.destroyed) return;
          if (position === byteLength) {
            this.push(null);
            return;
          }
          reading = true;
          void readChunk(position)
            .then((bytes) => {
              if (this.destroyed) return;
              if (sha256(bytes) !== chunks[position / chunkSize])
                throw Error("asset changed");
              position += bytes.length;
              reading = false;
              this.push(bytes);
            })
            .catch(() => {
              this.destroy(new ApiError(503, "asset_unavailable"));
            });
        },
        destroy(error, done) {
          signal?.removeEventListener("abort", abort);
          void handle.close().then(
            () => done(error),
            () => done(error ?? new ApiError(503, "asset_unavailable")),
          );
        },
      });
      const abort = () => stream.destroy();
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) stream.destroy();
      return stream;
    } catch {
      await handle.close();
      signal?.throwIfAborted();
      throw new ApiError(503, "asset_unavailable");
    }
  }
  async read(digest: string, byteLength: number) {
    const path = this.path(digest);
    try {
      const handle = await open(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      try {
        const stat = await handle.stat();
        if (
          !stat.isFile() ||
          stat.size !== byteLength ||
          stat.size > 68 * 1024 * 1024
        )
          throw new Error("invalid file size");
        const bytes = await handle.readFile();
        if (bytes.length !== byteLength || sha256(bytes) !== digest)
          throw new Error("integrity mismatch");
        return bytes;
      } finally {
        await handle.close();
      }
    } catch {
      throw new ApiError(503, "asset_unavailable");
    }
  }
}
