import { useEffect, useState } from "react";
import {
  type GraphicDocument,
  type GraphicElement,
  patchElements,
} from "./graphic-document";
import {
  defaultShadow,
  defaultStroke,
  type GraphicEffectKey,
  validEffect,
} from "./graphic-effects";

export function useGraphicEffects(
  doc: GraphicDocument | undefined,
  ids: string[],
  scope: string,
  enabled: boolean,
  allowed: (key: GraphicEffectKey) => boolean = () => true,
) {
  const nodes = doc?.elements.filter((node) => ids.includes(node.id)) ?? [];
  const eligible = enabled && nodes.length > 0 && nodes.every((n) => !n.locked);
  const strokeAllowed =
    eligible && nodes.every((n) => n.type !== "image") && allowed("stroke");
  const shadowAllowed = eligible && allowed("shadow");
  const key = JSON.stringify([
    scope,
    ids,
    strokeAllowed,
    shadowAllowed,
    nodes.map((n) => [
      n.id,
      n.type,
      n.stroke,
      n.shadow,
      n.x,
      n.y,
      n.width,
      n.height,
      n.rotation,
    ]),
  ]);
  const [pending, setPending] = useState<{
    key: string;
    kind: GraphicEffectKey;
    patch: Partial<GraphicElement>;
  } | null>(null);
  const draft = pending?.key === key ? pending : null;
  useEffect(() => {
    if (pending && pending.key !== key) setPending(null);
  }, [pending, key]);
  const cancel = () => setPending(null);
  return {
    draft,
    document: doc && draft ? patchElements(doc, ids, draft.patch) : doc,
    open: (kind: GraphicEffectKey) => {
      if (!(kind === "stroke" ? strokeAllowed : shadowAllowed) || !nodes[0])
        return;
      const effect =
        nodes[0][kind] ??
        (kind === "stroke" ? defaultStroke() : defaultShadow());
      setPending({ key, kind, patch: { [kind]: structuredClone(effect) } });
    },
    update: (patch: Partial<GraphicElement>) => {
      if (!draft || !validEffect(draft.kind, patch[draft.kind])) return;
      setPending({ ...draft, patch: { [draft.kind]: patch[draft.kind] } });
    },
    cancel,
    apply: (onPatch: (patch: Partial<GraphicElement>) => void) => {
      if (
        draft &&
        nodes.some(
          (n) =>
            JSON.stringify(n[draft.kind] ?? null) !==
            JSON.stringify(draft.patch[draft.kind] ?? null),
        )
      )
        onPatch(draft.patch);
      cancel();
    },
  };
}
export type GraphicEffectsController = ReturnType<typeof useGraphicEffects>;
