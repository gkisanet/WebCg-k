import type { SceneDocument, TextElement, TextStyle } from "@webcg/contracts";
import { assetKey } from "./assets";

/** The measurement and paint contexts must use exactly the same text state. */
export function configureTextContext(
  context: CanvasRenderingContext2D,
  scene: SceneDocument,
  fonts: ReadonlyMap<string, string>,
  node: TextElement,
  style: TextStyle = {},
) {
  const reference = style.font ?? node.font;
  const family = fonts.get(assetKey(reference));
  const font = scene.fonts.find(
    (font) => assetKey(font) === assetKey(reference),
  );
  if (!family || !font)
    throw new Error(`폰트 ${reference.id} 준비 결과가 없습니다.`);
  context.font = `${font.style} ${font.weight} ${node.fontSize}px "${family}"`;
  context.fontKerning = "normal";
  context.letterSpacing = `${node.letterSpacing}px`;
  context.textAlign = node.align;
  context.textBaseline = "middle";
}
