import { useEffect, useState } from "react";
import {
  type GraphicDocument,
  type GraphicElement,
  patchElements,
} from "./graphic-document";
import type { GraphicPaint } from "./graphic-paint";

/** Paint previews never enter draft history, publishing, or cue adjustments until Apply. */
export function useGraphicPaint(
  doc: GraphicDocument | undefined,
  ids: string[],
  scope: string,
  enabled: boolean,
) {
  const [pending, setPending] = useState<{
    key: string;
    paint: GraphicPaint;
  } | null>(null);
  const nodes = doc?.elements.filter((n) => ids.includes(n.id)) ?? [];
  const eligible =
    enabled &&
    nodes.length > 0 &&
    nodes.every((n) => !n.locked && n.type !== "image");
  // Only paint/geometry changes invalidate this transaction; avoid serializing image data on every drag.
  const key = JSON.stringify([
    scope,
    ids,
    eligible,
    nodes.map((n) => [
      n.id,
      n.type,
      n.locked,
      n.color,
      n.fill,
      n.x,
      n.y,
      n.width,
      n.height,
      n.rotation,
    ]),
  ]);
  const draft = eligible && pending?.key === key ? pending.paint : null;
  useEffect(() => {
    if (pending && pending.key !== key) setPending(null);
  }, [key, pending]);
  const cancel = () => setPending(null);
  return {
    draft,
    document: doc && draft ? patchElements(doc, ids, draft) : doc,
    open: () => {
      if (eligible && nodes[0])
        setPending({
          key,
          paint: {
            color: nodes[0].color,
            fill: structuredClone(nodes[0].fill ?? null),
          },
        });
    },
    update: (paint: GraphicPaint) =>
      setPending((current) => (current?.key === key ? { key, paint } : null)),
    cancel,
    apply: (onPatch: (patch: Partial<GraphicElement>) => void) => {
      if (!draft) return;
      const patch: Partial<GraphicElement> = {};
      if (nodes.some((n) => n.color !== draft.color)) patch.color = draft.color;
      if (
        nodes.some(
          (n) => JSON.stringify(n.fill ?? null) !== JSON.stringify(draft.fill),
        )
      )
        patch.fill = draft.fill;
      if (Object.keys(patch).length) onPatch(patch);
      cancel();
    },
  };
}
export type GraphicPaintController = ReturnType<typeof useGraphicPaint>;
