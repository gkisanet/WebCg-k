import { Worker } from "node:worker_threads";
import {
  assetFontInfoSchema,
  assetFontUploadQuerySchema,
} from "@webcg/contracts";
import type { z } from "zod";
import { ApiError } from "./errors";

export const MAX_FONT_UPLOAD_BYTES = 8 * 1024 * 1024;
const MAX_FONT_EXPANDED_BYTES = 32 * 1024 * 1024;
export const fontFileInfoSchema = assetFontInfoSchema;
export type FontFileInfo = z.infer<typeof fontFileInfoSchema>;
export type FontMime = "font/woff2" | "font/woff" | "font/ttf" | "font/otf";
export const fontUploadMetadataSchema = assetFontUploadQuerySchema;
let active = 0;
export async function inspectFont(
  bytes: Buffer,
): Promise<{ info: FontFileInfo; mimeType: FontMime }> {
  if (bytes.length < 12) throw new ApiError(422, "invalid_asset");
  if (bytes.length > MAX_FONT_UPLOAD_BYTES)
    throw new ApiError(413, "payload_too_large");
  const magic = bytes.toString("ascii", 0, 4);
  let mimeType: FontMime;
  if (magic === "wOF2" || magic === "wOFF") {
    const minimum = magic === "wOF2" ? 48 : 44;
    if (
      bytes.length < minimum ||
      bytes.readUInt32BE(8) !== bytes.length ||
      bytes.readUInt16BE(12) < 1 ||
      bytes.readUInt16BE(12) > 256 ||
      bytes.readUInt32BE(16) > MAX_FONT_EXPANDED_BYTES
    )
      throw new ApiError(422, "invalid_asset");
    mimeType = magic === "wOF2" ? "font/woff2" : "font/woff";
  } else if (
    magic === "OTTO" ||
    bytes.readUInt32BE(0) === 0x00010000 ||
    magic === "true"
  ) {
    const tables = bytes.readUInt16BE(4);
    if (tables < 1 || tables > 256 || 12 + tables * 16 > bytes.length)
      throw new ApiError(422, "invalid_asset");
    for (let i = 0; i < tables; i++) {
      const offset = 12 + i * 16;
      if (
        bytes.readUInt32BE(offset + 8) + bytes.readUInt32BE(offset + 12) >
        bytes.length
      )
        throw new ApiError(422, "invalid_asset");
    }
    mimeType = magic === "OTTO" ? "font/otf" : "font/ttf";
  } else throw new ApiError(415, "unsupported_asset");
  if (active >= 2) throw new ApiError(503, "asset_busy");
  active++;
  let worker: Worker | undefined;
  try {
    worker = new Worker(
      new URL("./font-inspection-worker.mjs", import.meta.url),
      {
        workerData: bytes,
        execArgv: [],
        resourceLimits: {
          maxOldGenerationSizeMb: 128,
          maxYoungGenerationSizeMb: 16,
        },
      },
    );
    const running = worker;
    const info = await new Promise<FontFileInfo>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new ApiError(422, "invalid_asset")),
        5000,
      );
      const fail = () => {
        clearTimeout(timer);
        reject(new ApiError(422, "invalid_asset"));
      };
      running.once("message", (value) => {
        clearTimeout(timer);
        const checked = fontFileInfoSchema.safeParse(value);
        if (checked.success) resolve(checked.data);
        else fail();
      });
      running.once("error", fail);
      running.once("exit", (code) => {
        if (code !== 0) fail();
      });
    });
    return { info, mimeType };
  } finally {
    await worker?.terminate();
    active--;
  }
}
