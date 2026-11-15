import {
  type CuesheetItem,
  copyGraphicItems,
  graphicBundleItemsSchema,
  isCuesheetGraphic,
  isCuesheetSection,
} from "@webcg/contracts";
import {
  type MoveCommand,
  movedItems,
  validStructure,
} from "../cuesheet/cuesheet-structure";

export type BundleEditContent = {
  items: CuesheetItem[];
  slotKeys: Record<string, string>;
};

/** Whole contiguous branches use the same three-level structure as the cue UI. */
export function bundleBranch(items: CuesheetItem[], id: string) {
  const start = items.findIndex((item) => item.id === id);
  const root = items[start];
  if (!root || isCuesheetSection(root) || !validStructure(items)) return null;
  const ids = new Set([id]);
  let end = start + 1;
  while (end < items.length) {
    const child = items[end];
    if (!child?.parentId || !ids.has(child.parentId)) break;
    ids.add(child.id);
    end++;
  }
  return { start, end, ids, root };
}

export function moveBundleBranch(
  content: BundleEditContent,
  command: MoveCommand,
): BundleEditContent | null {
  const items = movedItems(content.items, command);
  if (!items || !graphicBundleItemsSchema.safeParse(items).success) return null;
  const ids = new Set(items.map((item) => item.id));
  return {
    items,
    slotKeys: Object.fromEntries(
      Object.entries(content.slotKeys).filter(([id]) => ids.has(id)),
    ),
  };
}

/** References/values stay pinned; usage identities and every internal parent are fresh. */
export function duplicateBundleBranch(
  content: BundleEditContent,
  id: string,
  nextId: () => string,
): BundleEditContent | null {
  const branch = bundleBranch(content.items, id);
  if (!branch || content.items.length + branch.ids.size > 100) return null;
  const originals = content.items.slice(branch.start, branch.end);
  const copies = copyGraphicItems(
    originals.map((item, index) =>
      index ? item : { ...item, parentId: null },
    ),
    nextId,
  ).map((item, index) => {
    const common = {
      ...item,
      revision: 1,
      parentId: index ? item.parentId : branch.root.parentId,
    };
    return isCuesheetGraphic(item)
      ? {
          ...common,
          instance: { ...item.instance, id: item.id, revision: 1 },
          data: { ...item.data, revision: 1 },
        }
      : common;
  });
  const existing = new Set(content.items.map((item) => item.id));
  if (copies.some((item) => existing.has(item.id)))
    throw new Error("복사한 그래픽 ID가 기존 항목과 겹칩니다.");
  const items = [
    ...content.items.slice(0, branch.end),
    ...copies,
    ...content.items.slice(branch.end),
  ];
  const slotKeys = { ...content.slotKeys };
  originals.forEach((item, index) => {
    const copy = copies[index];
    if (copy && Object.hasOwn(content.slotKeys, item.id))
      slotKeys[copy.id] = content.slotKeys[item.id] as string;
  });
  return { items: graphicBundleItemsSchema.parse(items), slotKeys };
}
