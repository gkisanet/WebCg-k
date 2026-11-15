import { createHash, randomUUID } from "node:crypto";
import { link, open, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { McpFailure } from "./errors";

type Manifest = { sha256: string; byteLength: number; chunkBytes: number };
type Chunk = {
  sha256: string;
  byteLength: number;
  offset: number;
  nextOffset: number | null;
  data: string;
};
/** Caller validates the typed identity for every manifest/chunk. Never follows server-provided URLs. */
export async function writeVerifiedChunks(
  output: string,
  manifest: Manifest,
  fetchChunk: (offset: number) => Promise<Chunk>,
  signal?: AbortSignal,
) {
  const temporary = join(
    dirname(output),
    `.${basename(output)}.${randomUUID()}.part`,
  );
  const file = await open(temporary, "wx", 0o600);
  try {
    const hash = createHash("sha256");
    let offset = 0;
    for (;;) {
      signal?.throwIfAborted();
      const chunk = await fetchChunk(offset);
      const bytes = Buffer.from(chunk.data, "base64");
      const end = Math.min(offset + manifest.chunkBytes, manifest.byteLength);
      if (
        chunk.sha256 !== manifest.sha256 ||
        chunk.byteLength !== manifest.byteLength ||
        chunk.offset !== offset ||
        bytes.toString("base64") !== chunk.data ||
        bytes.length !== end - offset ||
        chunk.nextOffset !== (end === manifest.byteLength ? null : end)
      )
        throw new McpFailure("invalid_response");
      signal?.throwIfAborted();
      await file.writeFile(bytes);
      hash.update(bytes);
      offset = end;
      if (chunk.nextOffset === null) break;
    }
    if (hash.digest("hex") !== manifest.sha256)
      throw new McpFailure("invalid_response");
    await file.sync();
    await file.close();
    signal?.throwIfAborted();
    // Exclusive publication; an existing file/symlink is never replaced.
    await link(temporary, output).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") throw new McpFailure("output_exists");
      throw error;
    });
    return {
      output: output,
      byteLength: manifest.byteLength,
      sha256: manifest.sha256,
    };
  } finally {
    await file.close();
    await unlink(temporary);
  }
}
