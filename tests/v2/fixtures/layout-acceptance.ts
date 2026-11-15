import {
  type GraphicRenderRequest,
  parseRenderInput,
  type SceneElement,
  type SceneGroup,
} from "@webcg/contracts";
import { autoLayoutFixture, layoutAxis } from "./auto-layout";
import { mediaFixture } from "./media";
import { group } from "./nested";

/** Same source composition at HD/UHD; all assets are existing local fixtures. */
export function layoutAcceptanceFixture() {
  const { input, row, titleCard } = autoLayoutFixture();
  const media = mediaFixture();
  input.document.id = "layout-composite-acceptance";
  input.document.assets = media.input.document.assets;
  input.document.assetFamilies = media.input.document.assetFamilies;
  input.output.imageQuality = "strict";
  row.width = 1600;
  row.height = 160;
  row.opacity = 0.9;
  row.background = "#163040";
  row.effects = [
    {
      id: "row-shadow",
      type: "dropShadow",
      enabled: true,
      sigma: 1,
      offsetX: 3,
      offsetY: 3,
      color: "#ffffff80",
    },
  ];
  row.mask = { type: "rect", x: 0, y: 0, width: 1600, height: 160, feather: 2 };
  if (titleCard.layoutItem)
    titleCard.layoutItem.width = layoutAxis("fill", 360);
  const photo = {
    ...media.node,
    id: "photo",
    x: 0,
    y: 0,
    width: 600,
    height: 160,
    fit: "stretch" as const,
    layoutItem: { width: layoutAxis("fill", 360), height: layoutAxis("fill") },
  };
  row.children.push(photo);
  const fixed = group("fixed-decoration", [], {
    x: 100,
    y: 350,
    width: 120,
    height: 40,
    background: "#f4b462",
    effects: [{ id: "fixed-blur", type: "blur", enabled: true, sigma: 1 }],
  });
  input.document.elements.push(fixed);
  const request: GraphicRenderRequest = {
    definition: {
      schemaVersion: 1,
      id: "layout-acceptance",
      revision: 1,
      base: input.document,
      variants: [],
      exposedProperties: [],
    },
    instance: {
      id: "layout-a",
      revision: 1,
      definitionRef: { id: "layout-acceptance", revision: 1 },
      variantId: null,
      overrides: {},
    },
    data: input.data,
    output: input.output,
    runtimeVersion: input.runtimeVersion,
    timeMs: input.timeMs,
  };
  return { input, request };
}

/** Synthetic capacity fixture: not a broadcast template or a text-size recommendation.
 * The narrow columns intentionally fit 1000 nodes within the document budget.
 * Half the fill children hit max=1.25; the others share the remainder.
 */
export function layoutStressFixture(topology: "wide" | "deep") {
  const { input, name } = autoLayoutFixture();
  const groups = topology === "wide" ? 1 : 15;
  const leafCount = 1000 - groups;
  input.document.id = `layout-capacity-${topology}`;
  input.document.fields = [
    { id: "label", label: "합성 부하 문자열", type: "string", required: true },
  ];
  input.data.values = { label: "가" };
  const children: SceneElement[] = Array.from(
    { length: leafCount },
    (_, index) => ({
      ...name,
      id: `cell-${index}`,
      fieldId: "label",
      text: "",
      width: 1,
      height: 4,
      fontSize: 1,
      lineHeight: 2,
      verticalAlign: "middle",
      wrap: "none",
      layoutText: { overflow: "error", maxLines: 1 },
      layoutItem: {
        width: layoutAxis("fill", 1, index % 2 === 0 ? 1.25 : 4),
        height: layoutAxis("fill"),
      },
    }),
  );
  let root: SceneGroup = group(`capacity-${groups - 1}`, children, {
    width: 1800,
    height: 80,
    background: "#204080",
    layout: {
      direction: "row",
      gap: 0,
      padding: { top: 1, right: 1, bottom: 1, left: 1 },
      align: "start",
    },
  });
  for (let index = groups - 2; index >= 0; index--) {
    root.layoutItem = { width: layoutAxis("fill"), height: layoutAxis("fill") };
    root = group(`capacity-${index}`, [root], {
      width: 1800,
      height: 80,
      layout: {
        direction: "row",
        gap: 0,
        padding: { top: 1, right: 1, bottom: 1, left: 1 },
        align: "start",
      },
    });
  }
  root.x = root.y = 50;
  root.opacity = 0.9;
  input.document.elements = [root];
  return {
    input: parseRenderInput(input),
    leafCount,
    depth: groups + 1,
    innerWidth: 1800 - 2 * groups,
    innerHeight: 80 - 2 * groups,
  };
}
