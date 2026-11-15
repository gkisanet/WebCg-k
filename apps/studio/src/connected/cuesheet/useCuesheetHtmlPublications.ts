import {
  type HtmlGraphicPublication,
  htmlPublicationSchema,
  isCuesheetHtml,
} from "@webcg/contracts";
import { useEffect, useMemo, useState } from "react";
import type { MixedPreviewLayer } from "../../components/MixedUsagePreview";
import { cuesheetMessageFor, type GraphicApi } from "../../services/api";

/** Load only this selection's pinned ancestors. Old selections never populate
 * the current map, and a failed revision cannot fall back to a newer publication. */
export function useCuesheetHtmlPublications(
  api: GraphicApi,
  layers: MixedPreviewLayer[],
) {
  const refs = [
    ...new Map(
      layers
        .filter((layer) => isCuesheetHtml(layer.usage))
        .map((layer) => {
          if (!isCuesheetHtml(layer.usage))
            throw Error("HTML reference required");
          return [
            `${layer.usage.ref.id}@${layer.usage.ref.revision}`,
            layer.usage.ref,
          ] as const;
        }),
    ).values(),
  ];
  const key = JSON.stringify(refs);
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{
    api: GraphicApi;
    key: string;
    publications: Map<string, HtmlGraphicPublication>;
    error: string;
  } | null>(null);
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setResult(null);
    const refs = JSON.parse(key) as Array<{ id: string; revision: number }>;
    void Promise.all(
      refs.map(async (ref) => {
        const pub = htmlPublicationSchema.parse(
          await api.request(
            `/html-publications/${encodeURIComponent(ref.id)}/revisions/${ref.revision}`,
            { signal: abort.signal },
          ),
        );
        if (
          pub.workspaceId !== api.workspace ||
          pub.id !== ref.id ||
          pub.revision !== ref.revision
        )
          throw Error("invalid_publication_response");
        return [`${ref.id}@${ref.revision}`, pub] as const;
      }),
    )
      .then((publications) => {
        if (!abort.signal.aborted)
          setResult({
            api,
            key,
            publications: new Map(publications),
            error: "",
          });
      })
      .catch((error) => {
        if (!abort.signal.aborted)
          setResult({
            api,
            key,
            publications: new Map(),
            error: cuesheetMessageFor(error),
          });
      });
    return () => abort.abort();
  }, [api, key, attempt]);
  const empty = useMemo(() => new Map<string, HtmlGraphicPublication>(), []);
  const current = result?.api === api && result.key === key ? result : null;
  return {
    publications: current?.publications ?? empty,
    error: current?.error ?? "",
    retry: () => retry((n) => n + 1),
  };
}
