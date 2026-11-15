import { readWorkspaceLayout } from "../layout";
import {
  migrateWorkspaceLayout,
  type PanelLayout,
  parsePanelLayout,
  workspacePreset,
} from "./workspace-layout";

export const productViews = [
  "송출",
  "HTML 제어",
  "판서",
  "작업 수정",
  "변경 검토",
] as const;
export type ProductView = (typeof productViews)[number];
export type ProductLayout = PanelLayout & { pvw: boolean; pgm: boolean };
export type ProductPreferences = {
  current: ProductLayout;
  saved: { name: string; layout: ProductLayout }[];
};
export const productPanels = [
  "timeline",
  "html",
  "whiteboard",
  "outline",
  "inspector",
  "changes",
  "history",
  "markers",
] as const;
export function productPreset(name: ProductView = "송출"): ProductLayout {
  return {
    ...workspacePreset(name),
    autoOutline: name === "송출",
    pvw: true,
    pgm: true,
  };
}
export function isReservedProductLayoutName(name: string) {
  return name === "사용자 지정" || productViews.some((view) => view === name);
}

/** Focus, active tabs and remembered hidden positions are interaction state,
 * not a new arrangement. Compare only the configuration the operator can see. */
export function productLayoutMatches(a: ProductLayout, b: ProductLayout) {
  const key = (layout: ProductLayout) => {
    const occupied = new Set(Object.values(layout.panels));
    const bottom = occupied.has("main") || occupied.has("secondary");
    const left = occupied.has("left") || occupied.has("leftLower");
    const right =
      occupied.has("right") || occupied.has("rightLower") || layout.autoOutline;
    return JSON.stringify({
      panels: productPanels.map((id) => layout.panels[id]),
      order: layout.order.filter((id) => layout.panels[id] !== "hidden"),
      autoOutline: !!layout.autoOutline,
      pvw: layout.pvw,
      pgm: layout.pgm,
      left: left ? layout.left : null,
      right: right ? layout.right : null,
      bottom: bottom ? layout.bottom : null,
      split:
        occupied.has("main") && occupied.has("secondary") ? layout.split : null,
      leftSplit:
        occupied.has("left") && occupied.has("leftLower")
          ? layout.leftSplit
          : null,
      rightSplit:
        occupied.has("right") && occupied.has("rightLower")
          ? layout.rightSplit
          : null,
    });
  };
  return key(a) === key(b);
}

export function productLayoutIsModified(
  value: ProductLayout,
  saved: ProductPreferences["saved"],
) {
  const preset = productViews.find((name) => name === value.preset);
  const base = preset
    ? productPreset(preset)
    : saved.find((item) => item.name === value.preset)?.layout;
  return !base || !productLayoutMatches(value, base);
}
export function parseProductLayout(value: unknown): ProductLayout {
  const next = parsePanelLayout(value);
  const flags =
    value && typeof value === "object" ? (value as Partial<ProductLayout>) : {};
  return {
    ...next,
    pvw: typeof flags.pvw === "boolean" ? flags.pvw : true,
    pgm: typeof flags.pgm === "boolean" ? flags.pgm : true,
  };
}
/** New key preserves the original device preference as a migration fallback. */
export function readProductPreferences(legacyKey: string): ProductPreferences {
  try {
    const value = JSON.parse(
      localStorage.getItem(`${legacyKey}:panels:v2`) ?? "null",
    );
    if (value && typeof value === "object") {
      const saved = new Map<string, ProductLayout>();
      if (Array.isArray(value.saved))
        for (const item of value.saved) {
          if (typeof item?.name !== "string" || !item.name.trim()) continue;
          saved.set(
            item.name.trim().slice(0, 40),
            parseProductLayout(item.layout),
          );
        }
      return {
        current: parseProductLayout(value.current),
        saved: [...saved]
          .slice(-12)
          .map(([name, layout]) => ({ name, layout })),
      };
    }
  } catch {
    /* Recover from the preserved previous preference. */
  }
  const old = readWorkspaceLayout(legacyKey);
  const convert = (layout: typeof old.current): ProductLayout => ({
    ...migrateWorkspaceLayout(layout),
    autoOutline: !!layout.autoOutline,
    ...(layout.autoTimeline ? { bottom: 0.53 } : {}),
    pvw: layout.pvw,
    pgm: layout.pgm,
  });
  return {
    current: convert(old.current),
    saved: old.saved.map((item) => ({
      name: item.name,
      layout: { ...convert(item.layout), preset: item.name },
    })),
  };
}
