import {
  findElement,
  type SceneElement,
  type SceneGroup,
} from "@webcg/contracts";
import { fixture } from "./scene";

export function group(
  id: string,
  children: SceneElement[],
  options: Partial<Omit<SceneGroup, "type" | "children" | "id">> = {},
): SceneGroup {
  return {
    type: "group",
    layout: null,
    layoutItem: null,
    background: null,
    id,
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
    rotationDeg: 0,
    origin: { x: 0, y: 0 },
    clip: null,
    opacity: 1,
    blendMode: "normal",
    mask: null,
    effects: [],
    ...options,
    children,
  };
}
export function nestedFixture() {
  const input = fixture();
  input.document.id = "nested-scene-fixture";
  const title = findElement(input.document.elements, "title");
  const subtitle = findElement(input.document.elements, "subtitle");
  const image = findElement(input.document.elements, "pattern");
  if (
    title?.type !== "text" ||
    subtitle?.type !== "text" ||
    image?.type !== "image"
  )
    throw new Error("중첩 fixture 요소가 없습니다.");
  input.document.elements = input.document.elements.map((node) => {
    if (node === title) {
      return group(
        "title-group",
        [
          group("title-container", [{ ...title, x: 0, y: 0 }], {
            width: title.width,
            height: title.height,
            rotationDeg: 4,
            origin: { x: 0.5, y: 0.5 },
          }),
        ],
        {
          x: title.x,
          y: title.y,
          width: title.width,
          height: title.height,
          rotationDeg: -8,
          origin: { x: 0.5, y: 0.5 },
        },
      );
    }
    if (node === subtitle)
      return group("body-group", [{ ...subtitle, x: 0, y: 0 }], {
        x: subtitle.x,
        y: subtitle.y,
        width: subtitle.width,
        height: subtitle.height,
        clip: { type: "rect", x: 0, y: 0, width: 820, height: 280 },
      });
    if (node === image)
      return group("image-group", [{ ...image, x: 0, y: 0, fit: "cover" }], {
        x: image.x,
        y: image.y,
        width: image.width,
        height: image.height,
        rotationDeg: 12,
        origin: { x: 0.5, y: 0.5 },
        clip: { type: "rect", x: 20, y: 20, width: 470, height: 290 },
      });
    return node;
  });
  return input;
}
