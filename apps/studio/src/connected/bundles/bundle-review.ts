import {
  type CuesheetItem,
  canonicalJson,
  type GraphicBundle,
  type GraphicBundleDraft,
  isCuesheetSection,
  parseGraphicBundle,
  parseGraphicBundleDraft,
} from "@webcg/contracts";
import { tr } from "../../i18n";
import { type GraphicApi, RequestError } from "../../services/api";

export type BundleContent = Pick<GraphicBundle, "title" | "items" | "slotKeys">;
export type BundleReviewItem = { item: CuesheetItem; slotKey: string | null };
export type BundleReviewRow = {
  key: string;
  label: string;
  kind: "title" | "order" | "item";
  base: string | string[] | BundleReviewItem | null;
  mine: string | string[] | BundleReviewItem | null;
  latest: string | string[] | BundleReviewItem | null;
  choice: "mine" | "latest" | null;
  required: boolean;
};
export type BundleReview = {
  base: BundleContent;
  mine: BundleContent;
  source: GraphicBundle;
  draft: GraphicBundleDraft | null;
  latest: BundleContent;
  rows: BundleReviewRow[];
};
const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
function entry(content: BundleContent, id: string): BundleReviewItem | null {
  const item = content.items.find((item) => item.id === id);
  return item ? { item, slotKey: content.slotKeys[id] ?? null } : null;
}

/** Compare semantic units; each item's graphic, typed values, parent and role are
 * kept together. An image descriptor/ref is never merged property by property. */
export function makeBundleReview(
  base: BundleContent,
  mine: BundleContent,
  source: GraphicBundle,
  draft: GraphicBundleDraft | null,
): BundleReview {
  const content = (value: BundleContent): BundleContent => ({
    title: value.title,
    items: value.items,
    slotKeys: value.slotKeys,
  });
  base = content(base);
  mine = content(mine);
  const latest = content(draft ?? source);
  // Reject duplicate IDs/foreign items before maps or ordering can hide them.
  for (const content of [base, mine, latest])
    parseGraphicBundle({ ...source, ...content });
  const rows: BundleReviewRow[] = [];
  const add = (row: Omit<BundleReviewRow, "choice" | "required">) => {
    if (same(row.mine, row.latest)) return;
    const required = !same(row.base, row.mine) && !same(row.base, row.latest);
    rows.push({
      ...row,
      required,
      choice: required ? null : same(row.base, row.mine) ? "latest" : "mine",
    });
  };
  add({
    key: "title",
    get label() {
      return tr("묶음 이름");
    },
    kind: "title",
    base: base.title,
    mine: mine.title,
    latest: latest.title,
  });
  add({
    key: "order",
    get label() {
      return tr("그래픽 순서");
    },
    kind: "order",
    base: base.items.map((i) => i.id),
    mine: mine.items.map((i) => i.id),
    latest: latest.items.map((i) => i.id),
  });
  const ids = new Set(
    [...base.items, ...mine.items, ...latest.items].map((i) => i.id),
  );
  for (const id of ids) {
    const a = entry(base, id),
      b = entry(mine, id),
      c = entry(latest, id);
    add({
      key: `item:${id}`,
      kind: "item",
      label: b?.item.title ?? c?.item.title ?? a?.item.title ?? id,
      base: a,
      mine: b,
      latest: c,
    });
  }
  return structuredClone({ base, mine, source, draft, latest, rows });
}

/** Keep additions from both sides near their surviving neighbours. Selecting an
 * order does not silently delete items contributed by the other editor. */
function mergedOrder(
  primary: string[],
  others: string[][],
  active: Set<string>,
) {
  const result = primary.filter((id) => active.has(id));
  for (const sequence of others) {
    for (let n = 0; n < sequence.length; n++) {
      const id = sequence[n];
      if (!id || !active.has(id) || result.includes(id)) continue;
      const before = sequence
        .slice(0, n)
        .reverse()
        .find((id) => result.includes(id));
      const after = sequence.slice(n + 1).find((id) => result.includes(id));
      const index = before
        ? result.indexOf(before) + 1
        : after
          ? result.indexOf(after)
          : result.length;
      result.splice(index, 0, id);
    }
  }
  return result;
}

export function resolveBundleReview(review: BundleReview): BundleContent {
  if (review.rows.some((r) => !r.choice))
    throw Error("양쪽에서 바뀐 내용을 선택하세요.");
  const choose = (key: string) =>
    review.rows.find((r) => r.key === key)?.choice ?? "mine";
  const content = (key: string) =>
    choose(key) === "mine" ? review.mine : review.latest;
  const ids = new Set(
    [...review.base.items, ...review.mine.items, ...review.latest.items].map(
      (i) => i.id,
    ),
  );
  const selected = new Map<string, BundleReviewItem>();
  for (const id of ids) {
    const value = entry(content(`item:${id}`), id);
    if (value) selected.set(id, value);
  }
  const primary = content("order").items.map((i) => i.id);
  const order = mergedOrder(
    primary,
    [
      review.mine.items.map((i) => i.id),
      review.latest.items.map((i) => i.id),
      review.base.items.map((i) => i.id),
    ],
    new Set(selected.keys()),
  );
  const items = order.map((id) => {
    const value = selected.get(id);
    if (!value) throw Error("비교 항목이 누락되었습니다.");
    return value.item;
  });
  const slotKeys = Object.fromEntries(
    [...selected]
      .filter(([, v]) => !isCuesheetSection(v.item) && v.slotKey !== null)
      .map(([id, v]) => [id, v.slotKey]),
  );
  const checked = parseGraphicBundle({
    ...review.source,
    title: content("title").title,
    items,
    slotKeys,
  });
  return {
    title: checked.title,
    items: checked.items,
    slotKeys: checked.slotKeys,
  };
}

export async function readBundleReviewHead(
  api: GraphicApi,
  source: GraphicBundle,
  signal: AbortSignal,
) {
  const path = `/bundles/${encodeURIComponent(source.id)}`;
  const [raw, draftResult] = await Promise.all([
    api.request<{ bundle: unknown }>(path, { signal }),
    api
      .request<{ draft: unknown }>(`${path}/draft`, { signal })
      .then((value) => ({ value }))
      .catch((cause) => {
        if (cause instanceof RequestError && cause.status === 404) return null;
        throw cause;
      }),
  ]);
  signal.throwIfAborted();
  let latest: GraphicBundle;
  let draft: GraphicBundleDraft | null;
  try {
    latest = parseGraphicBundle(raw?.bundle);
    draft = draftResult
      ? parseGraphicBundleDraft(draftResult.value?.draft)
      : null;
  } catch {
    throw Error(
      "묶음의 저장 결과를 확인하지 못했습니다. 최신본을 다시 확인하세요.",
    );
  }
  if (
    latest.workspaceId !== api.workspace ||
    latest.id !== source.id ||
    latest.revision < source.revision ||
    latest.programId !== source.programId ||
    !same(latest.designRef, source.designRef) ||
    (draft &&
      (draft.workspaceId !== latest.workspaceId ||
        draft.id !== latest.id ||
        draft.sourceRevision !== latest.revision ||
        draft.programId !== latest.programId ||
        !same(draft.designRef, latest.designRef)))
  )
    throw Error(
      "조회 중 묶음이 변경되었거나 출처가 달라졌습니다. 최신본을 다시 확인하세요.",
    );
  return { source: latest, draft };
}
