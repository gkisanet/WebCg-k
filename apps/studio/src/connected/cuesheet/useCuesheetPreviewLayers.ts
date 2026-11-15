import { canonicalJson, type HtmlGraphicPublication } from "@webcg/contracts";
import { useEffect, useMemo, useState } from "react";
import type { MixedPreviewLayer } from "../../components/MixedUsagePreview";
import type { GraphicApi } from "../../services/api";
import { cuePreviewScope } from "./cuesheet-preview";

/** Debounce the preview only; input, draft persistence and save remain immediate. */
export function useCuesheetPreviewLayers(
  api: GraphicApi,
  layers: MixedPreviewLayer[],
  context: string,
  htmlPublications?: Map<string, HtmlGraphicPublication>,
): MixedPreviewLayer[] {
  const key = canonicalJson(layers);
  const scope = canonicalJson([
    context,
    cuePreviewScope(layers, htmlPublications),
  ]);
  const pending = useMemo(
    () => ({ api, scope, layers: JSON.parse(key) as MixedPreviewLayer[] }),
    [api, scope, key],
  );
  const [settled, setSettled] = useState(pending);
  const immediate =
    pending.api !== settled.api || pending.scope !== settled.scope;
  useEffect(() => {
    if (pending === settled) return;
    if (immediate) {
      setSettled(pending);
      return;
    }
    const timer = setTimeout(() => setSettled(pending), 150);
    return () => clearTimeout(timer);
  }, [pending, settled, immediate]);
  return immediate ? pending.layers : settled.layers;
}
