import { findElement, parseRenderInput } from "@webcg/contracts";
import { mediaFixture } from "./media";
import { group } from "./nested";
import { fixture } from "./scene";

/** Synthetic local image/title controls; no remote photos or broadcast data. */
export function studioMediaFixture() {
  const { input, node } = mediaFixture();
  const base = fixture();
  const title = findElement(base.document.elements, "title");
  if (title?.type !== "text") throw new Error("title missing");
  input.document.id = "studio-media-fixture";
  input.document.background = "#172b32";
  input.document.fonts = base.document.fonts;
  input.document.assets.push({
    id: "alpha-mask",
    revision: 1,
    url: "/alpha-mask.png",
  });
  node.id = "photo";
  node.fieldId = "photo-field";
  node.x = 0;
  node.y = 0;
  title.x = 0;
  title.y = 600;
  title.width = 1600;
  title.fieldId = "title-field";
  title.text = "작성 원본 제목";
  input.document.fields = [
    {
      id: "title-field",
      label: "제목",
      type: "string",
      required: false,
      default: "이미지와 데이터를 함께 확인합니다",
    },
    {
      id: "photo-field",
      label: "사진",
      type: "image",
      required: false,
      default: structuredClone(node.source),
    },
  ];
  input.document.elements = [
    group("media-group", [node, title], {
      x: 160,
      y: 120,
      width: 1600,
      height: 840,
    }),
  ];
  return parseRenderInput(input);
}
