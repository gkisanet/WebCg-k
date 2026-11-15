import { findElement, parseRenderInput } from "@webcg/contracts";
import { rect } from "./compositing";
import { effectsFixture } from "./effects";
import { group } from "./nested";
import { studioMediaFixture } from "./studio-media";

/** Joint V2-03 acceptance: bound media, crop, isolation, masks and ordered effects. */
export function acceptanceFixture() {
  const input = studioMediaFixture();
  input.document.id = "v2-03-acceptance";
  input.document.background = "#00000000";
  const photo = findElement(input.document.elements, "photo");
  const title = findElement(input.document.elements, "title");
  const container = findElement(input.document.elements, "media-group");
  if (photo?.type !== "image" || title?.type !== "text" || !container)
    throw new Error("acceptance media fixture missing");
  container.opacity = 0.8;
  photo.mask = {
    type: "rect",
    x: 0,
    y: 0,
    width: 960,
    height: 540,
    feather: 24,
  };
  photo.effects = [
    { id: "soften", type: "blur", enabled: true, sigma: 4 },
    {
      id: "shadow",
      type: "dropShadow",
      enabled: true,
      sigma: 2,
      offsetX: 16,
      offsetY: 12,
      color: "#00000080",
    },
  ];
  title.width = 900;
  title.fontSize = 48;
  title.lineHeight = 60;
  input.data.values["title-field"] =
    "방송 그래픽 · HD / UHD\n같은 문서, 독립된 데이터";
  const effects = effectsFixture();
  input.document.assets.push(...effects.document.assets);
  input.document.elements.push(
    group("effect-probes", effects.document.elements, {
      x: 1120,
      y: 120,
      width: 640,
      height: 360,
    }),
    group(
      "blend-probes",
      [
        rect("backdrop", 0, 0, 240, 100, "#cc6633"),
        rect("multiply", 10, 10, 80, 80, "#8040ff", { blendMode: "multiply" }),
        rect("screen", 130, 10, 80, 80, "#8040ff", { blendMode: "screen" }),
      ],
      { x: 1200, y: 600, width: 240, height: 100 },
    ),
    group("rotated-clip", [rect("rotated-red", 0, 0, 120, 80, "#ff0000")], {
      x: 1700,
      y: 800,
      width: 120,
      height: 80,
      rotationDeg: 90,
      clip: { type: "rect", x: 0, y: 0, width: 60, height: 80 },
      opacity: 0.5,
    }),
  );
  return parseRenderInput(input);
}
