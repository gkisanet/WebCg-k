import type { Readable } from "node:stream";
import type { FastifyReply } from "fastify";

type Download = {
  stream: Readable;
  byteLength: number;
  mimeType: string;
  fileName?: string;
};

/** Abort verification and close the file even when the client leaves before headers. */
export async function sendAssetDownload(
  reply: FastifyReply,
  load: (signal: AbortSignal) => Promise<Download>,
) {
  const controller = new AbortController();
  let stream: Readable | undefined;
  const cleanup = () => {
    reply.raw.removeListener("close", abort);
    reply.raw.removeListener("finish", finish);
  };
  const finish = () => {
    stream?.destroy();
    cleanup();
  };
  const abort = () => {
    controller.abort();
    stream?.destroy();
    cleanup();
  };
  reply.raw.once("close", abort);
  reply.raw.once("finish", finish);
  try {
    const download = await load(controller.signal);
    stream = download.stream;
    if (controller.signal.aborted || reply.raw.destroyed) {
      stream.destroy();
      controller.signal.throwIfAborted();
      throw Error("download_closed");
    }
    reply
      .type(download.mimeType)
      .header("Content-Length", download.byteLength)
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Security-Policy", "default-src 'none'; sandbox")
      .header("Cross-Origin-Resource-Policy", "same-origin");
    if (download.fileName)
      reply.header(
        "Content-Disposition",
        `attachment; filename*=UTF-8''${encodeURIComponent(download.fileName).replace(/['()*]/g, (letter) => `%${letter.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      );
    return reply.send(stream);
  } catch (error) {
    stream?.destroy();
    cleanup();
    throw error;
  }
}
