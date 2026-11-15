import { importSvg, SVG_LIMITS, svgDataUrl } from "@webcg/contracts";
import type { ImageAssetData } from "./image-quality";

export const IMAGE_ACCEPT =
  "image/png,image/jpeg,image/webp,image/svg+xml,.svg";
export async function readImageFile(
  file: File,
  options: { dataUrl?: boolean } = {},
): Promise<Omit<ImageAssetData, "ownerId" | "scope" | "description">> {
  if (file.size > 20 * 1024 * 1024)
    throw new Error("20MB 이하의 이미지를 선택하세요.");
  if (
    file.type === "image/svg+xml" ||
    (!file.type && /\.svg$/i.test(file.name))
  ) {
    if (file.size > SVG_LIMITS.bytes)
      throw new Error("SVG는 256KiB 이하로 준비하세요.");
    let normalized: ReturnType<typeof importSvg>;
    try {
      normalized = importSvg(
        new TextDecoder("utf-8", { fatal: true }).decode(
          await file.arrayBuffer(),
        ),
      );
    } catch (error) {
      throw new Error(
        error instanceof Error ? error.message : "SVG 파일을 확인하세요.",
      );
    }
    return {
      source: svgDataUrl(normalized.svg),
      originalSource: options.dataUrl ? undefined : URL.createObjectURL(file),
      vector: { kind: "svg", version: 1, ...normalized },
      width: normalized.width,
      height: normalized.height,
      bytes: file.size,
      mime: "image/svg+xml",
      fileName: file.name,
    };
  }
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every(
    (value, i) => bytes[i] === value,
  );
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  const webp =
    String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
  const mime = png
    ? "image/png"
    : jpeg
      ? "image/jpeg"
      : webp
        ? "image/webp"
        : "";
  if (!mime || (file.type && file.type !== mime))
    throw new Error("PNG·JPEG·WebP·SVG 형식의 이미지 파일을 선택하세요.");
  const source = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = source;
    await image.decode();
    const width = image.naturalWidth,
      height = image.naturalHeight;
    if (!width || !height || width * height > 40_000_000)
      throw new Error("이미지는 4,000만 픽셀 이하로 준비하세요.");
    let previewSource = source;
    if (options.dataUrl) {
      previewSource = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () =>
          reject(new Error("이미지 파일을 읽을 수 없습니다."));
        reader.readAsDataURL(file);
      });
      URL.revokeObjectURL(source);
    }
    return {
      source: previewSource,
      width,
      height,
      bytes: file.size,
      mime,
      fileName: file.name,
    };
  } catch (error) {
    URL.revokeObjectURL(source);
    if (error instanceof Error && error.message.includes("4,000만"))
      throw error;
    throw new Error(
      "이미지를 열 수 없습니다. 손상되지 않은 파일을 선택하세요.",
    );
  }
}

export function releaseImageFile(
  image: Pick<ImageAssetData, "source" | "originalSource">,
) {
  URL.revokeObjectURL(image.source);
  if (image.originalSource) URL.revokeObjectURL(image.originalSource);
}
