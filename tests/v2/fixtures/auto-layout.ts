import {
  type AxisSize,
  findElement,
  type GraphicRenderRequest,
  type TextElement,
} from "@webcg/contracts";
import { mediaFixture } from "./media";
import { group } from "./nested";
import { fixture } from "./scene";

export const layoutAxis = (
  mode: AxisSize["mode"],
  min = 1,
  max = 1_000_000,
): AxisSize => ({ mode, min, max });
export function autoLayoutFixture() {
  const input = fixture();
  input.document.id = "automatic-name-title";
  input.document.background = "#000000";
  input.document.assets = [];
  input.document.fields = [
    { id: "name", label: "이름", type: "string", required: true },
    { id: "title", label: "직책", type: "string", required: true },
  ];
  input.data.values = { name: "홍길동", title: "방송 그래픽 개발 담당" };
  const base = findElement(input.document.elements, "title") as TextElement;
  const name: TextElement = {
    ...base,
    id: "name-text",
    fieldId: "name",
    text: "원본 이름",
    x: 0,
    y: 0,
    width: 200,
    height: 64,
    fontSize: 40,
    lineHeight: 48,
    letterSpacing: 0,
    align: "left",
    verticalAlign: "middle",
    wrap: "none",
    layoutText: { overflow: "error", maxLines: 1 },
    layoutItem: {
      width: layoutAxis("hug", 1, 336),
      height: layoutAxis("fill"),
    },
  };
  const title: TextElement = {
    ...name,
    id: "title-text",
    fieldId: "title",
    text: "원본 직책",
    fontSize: 32,
    lineHeight: 32,
    wrap: "grapheme",
    layoutText: { overflow: "error", maxLines: 2 },
    layoutItem: { width: layoutAxis("fill"), height: layoutAxis("fill") },
  };
  const cardLayout = {
    direction: "row" as const,
    gap: 0,
    padding: { left: 12, right: 12, top: 8, bottom: 8 },
    align: "start" as const,
  };
  const nameCard = group("name-card", [name], {
    width: 200,
    height: 80,
    layout: cardLayout,
    background: "#204080",
    layoutItem: {
      width: layoutAxis("hug", 24, 360),
      height: layoutAxis("fill"),
    },
  });
  const titleCard = group("title-card", [title], {
    width: 684,
    height: 80,
    layout: { ...cardLayout },
    background: "#406020",
    layoutItem: { width: layoutAxis("fill", 360), height: layoutAxis("fill") },
  });
  const row = group("row", [nameCard, titleCard], {
    x: 100,
    y: 100,
    width: 900,
    height: 80,
    layout: {
      direction: "row",
      gap: 16,
      padding: { left: 0, right: 0, top: 0, bottom: 0 },
      align: "start",
    },
  });
  input.document.elements = [row];
  return { input, row, name, title, nameCard, titleCard };
}

export function layoutImageFixture() {
  const { input, row, name, nameCard } = autoLayoutFixture();
  const media = mediaFixture();
  input.document.assets = media.input.document.assets;
  input.document.assetFamilies = media.input.document.assetFamilies;
  input.output.imageQuality = "strict";
  row.width = 1100;
  row.height = 200;
  const photo = {
    ...media.node,
    id: "photo",
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    fit: "stretch" as const,
    layoutItem: { width: layoutAxis("fill", 100), height: layoutAxis("fill") },
  };
  row.children = [nameCard, photo];
  input.data.values.name = "가";
  return { input, row, name, photo };
}

export function autoLayoutPair(): [GraphicRenderRequest, GraphicRenderRequest] {
  const { input } = autoLayoutFixture();
  const first: GraphicRenderRequest = {
    definition: {
      schemaVersion: 1,
      id: "automatic-lower-third",
      revision: 1,
      base: input.document,
      variants: [],
      exposedProperties: [],
    },
    instance: {
      id: "instance-a",
      revision: 1,
      definitionRef: { id: "automatic-lower-third", revision: 1 },
      variantId: null,
      overrides: {},
    },
    data: input.data,
    output: input.output,
    runtimeVersion: input.runtimeVersion,
    timeMs: input.timeMs,
  };
  const second = structuredClone(first);
  second.instance.id = "instance-b";
  second.data.values = { name: "김방송그래픽", title: "기술 기획 담당" };
  return [first, second];
}
