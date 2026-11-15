import type {
  ImageDerivativeRequest,
  ImageSourceRegion,
  SvgSource,
} from "@webcg/contracts";
import { importSvg, SVG_LIMITS } from "@webcg/contracts";
import sharp from "sharp";
import { ApiError } from "./errors";

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const MAX_STORED_IMAGE_BYTES = 68 * 1024 * 1024;
export const MAX_IMAGE_PIXELS = 16_777_216; // Same per-image bound as Scene Runtime.
export const MAX_ORIGINAL_IMAGE_PIXELS = 40_000_000;
let active = 0;

function detectedType(bytes: Buffer): string | null {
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
  return null;
}

/** Preserve the caller's bytes separately; only output files are oriented/sRGB/stripped.
 * Region coordinates refer to the oriented original, before any downsampling.
 */
export async function normalizeImage(
  bytes: Buffer,
  mimeType: string,
  preparation?: ImageDerivativeRequest,
) {
  if (bytes.length < 1 || bytes.length > MAX_UPLOAD_BYTES)
    throw new ApiError(413, "payload_too_large");
  const vector = mimeType === "image/svg+xml";
  if (vector && bytes.length > SVG_LIMITS.bytes)
    throw new ApiError(413, "payload_too_large");
  if (!vector && (!detectedType(bytes) || detectedType(bytes) !== mimeType))
    throw new ApiError(415, "unsupported_asset");
  let svgSource: SvgSource | undefined;
  if (vector) {
    try {
      svgSource = {
        kind: "svg",
        version: 1,
        ...importSvg(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      };
    } catch {
      throw new ApiError(422, "invalid_asset");
    }
  }
  if (active >= 2) throw new ApiError(503, "asset_busy");
  active++;
  try {
    if (svgSource) return await normalizeVectorImage(svgSource, preparation);
    if (mimeType === "image/png") {
      for (let offset = 8; offset + 12 <= bytes.length; ) {
        const size = bytes.readUInt32BE(offset);
        if (offset + 12 + size > bytes.length)
          throw new ApiError(422, "invalid_asset");
        if (bytes.toString("ascii", offset + 4, offset + 8) === "acTL")
          throw new ApiError(415, "unsupported_asset");
        offset += size + 12;
      }
    }
    const image = sharp(bytes, {
      failOn: "warning",
      limitInputPixels: MAX_ORIGINAL_IMAGE_PIXELS,
    });
    const metadata = await image.metadata();
    if ((metadata.pages ?? 1) !== 1 || (metadata.delay?.length ?? 0) > 1)
      throw new ApiError(415, "unsupported_asset");
    const swap = [5, 6, 7, 8].includes(metadata.orientation ?? 1);
    const originalWidth = swap ? metadata.height : metadata.width;
    const originalHeight = swap ? metadata.width : metadata.height;
    if (
      !originalWidth ||
      !originalHeight ||
      originalWidth * originalHeight > MAX_ORIGINAL_IMAGE_PIXELS
    )
      throw new ApiError(413, "payload_too_large");
    const region = preparation?.sourceRegion ?? {
      x: 0,
      y: 0,
      width: 1,
      height: 1,
    };
    const left = Math.max(0, Math.floor(region.x * originalWidth));
    const top = Math.max(0, Math.floor(region.y * originalHeight));
    const right = Math.min(
      originalWidth,
      Math.ceil((region.x + region.width) * originalWidth),
    );
    const bottom = Math.min(
      originalHeight,
      Math.ceil((region.y + region.height) * originalHeight),
    );
    const cropWidth = right - left,
      cropHeight = bottom - top;
    if (cropWidth < 1 || cropHeight < 1)
      throw new ApiError(400, "invalid_request");
    const scale = Math.min(
      vector ? 4 : 1,
      (preparation?.pixels.width ?? 16_384) / cropWidth,
      (preparation?.pixels.height ?? 16_384) / cropHeight,
      16_384 / Math.max(cropWidth, cropHeight),
      Math.sqrt(MAX_IMAGE_PIXELS / (cropWidth * cropHeight)),
    );
    const width = Math.max(1, Math.floor(cropWidth * scale));
    const height = Math.max(1, Math.floor(cropHeight * scale));
    const sourceRegion: ImageSourceRegion = {
      x: left / originalWidth,
      y: top / originalHeight,
      width: cropWidth / originalWidth,
      height: cropHeight / originalHeight,
    };
    const { data, info } = await image
      .autoOrient()
      .extract({ left, top, width: cropWidth, height: cropHeight })
      .resize({ width, height, fit: "fill", withoutEnlargement: !vector })
      .toColourspace("srgb")
      .png()
      .timeout({ seconds: 10 })
      .toBuffer({ resolveWithObject: true });
    if (
      info.width > 16384 ||
      info.height > 16384 ||
      info.width * info.height > MAX_IMAGE_PIXELS ||
      data.length > MAX_STORED_IMAGE_BYTES
    )
      throw new ApiError(413, "payload_too_large");
    return {
      bytes: data,
      width: info.width,
      height: info.height,
      mimeType: "image/png" as const,
      originalWidth,
      originalHeight,
      sourceRegion,
      vector: undefined,
    };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(422, "invalid_asset");
  } finally {
    active--;
  }
}

/** Rasterize the checked vector at the requested output size, rather than
 * resizing a previously rasterized low resolution bitmap. The nested viewport
 * preserves percentage geometry when a caller prepares a cropped derivative. */
async function normalizeVectorImage(
  source: SvgSource,
  preparation?: ImageDerivativeRequest,
) {
  const originalWidth = source.width,
    originalHeight = source.height;
  const region = preparation?.sourceRegion ?? {
    x: 0,
    y: 0,
    width: 1,
    height: 1,
  };
  const left = Math.floor(region.x * originalWidth),
    top = Math.floor(region.y * originalHeight);
  const right = Math.min(
      originalWidth,
      Math.ceil((region.x + region.width) * originalWidth),
    ),
    bottom = Math.min(
      originalHeight,
      Math.ceil((region.y + region.height) * originalHeight),
    );
  const cropWidth = right - left,
    cropHeight = bottom - top;
  if (cropWidth < 1 || cropHeight < 1)
    throw new ApiError(400, "invalid_request");
  const scale = Math.min(
    preparation ? Number.POSITIVE_INFINITY : 2,
    (preparation?.pixels.width ?? 16384) / cropWidth,
    (preparation?.pixels.height ?? 16384) / cropHeight,
    16384 / Math.max(cropWidth, cropHeight),
    Math.sqrt(MAX_IMAGE_PIXELS / (cropWidth * cropHeight)),
  );
  const width = Math.max(1, Math.floor(cropWidth * scale)),
    height = Math.max(1, Math.floor(cropHeight * scale));
  const raster = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${left} ${top} ${cropWidth} ${cropHeight}" preserveAspectRatio="none" overflow="hidden">${source.svg}</svg>`;
  const { data, info } = await sharp(Buffer.from(raster), {
    limitInputPixels: MAX_IMAGE_PIXELS,
    failOn: "warning",
  })
    .toColourspace("srgb")
    .png()
    .timeout({ seconds: 10 })
    .toBuffer({ resolveWithObject: true });
  if (data.length > MAX_STORED_IMAGE_BYTES)
    throw new ApiError(413, "payload_too_large");
  return {
    bytes: data,
    width: info.width,
    height: info.height,
    mimeType: "image/png" as const,
    originalWidth,
    originalHeight,
    vector: source,
    sourceRegion: {
      x: left / originalWidth,
      y: top / originalHeight,
      width: cropWidth / originalWidth,
      height: cropHeight / originalHeight,
    },
  };
}
