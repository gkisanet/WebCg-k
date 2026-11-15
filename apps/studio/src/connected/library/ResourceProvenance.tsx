import {
  type ResourceProvenance as Provenance,
  resourceProvenanceSchema,
} from "@webcg/contracts";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { formatLocale, tr, useLocale } from "../../i18n";
import { messageFor } from "../../services/api";
import { useWorkspaceApi } from "../context";
import "./provenance.css";

/** Attribution is fetched only for the selected detail, independently of editable descriptions. */
export function ResourceProvenance({
  kind,
  id,
  revision,
}: {
  kind: Provenance["kind"];
  id: string;
  revision?: number;
}) {
  useLocale();
  const api = useWorkspaceApi();
  const [loaded, setLoaded] = useState<{
    api: typeof api;
    id: string;
    kind: string;
    value: Provenance;
  } | null>(null);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setError("");
    void api
      .request(
        `/resource-provenance/${kind}/${encodeURIComponent(id)}${revision ? `?publicationRevision=${revision}` : ""}`,
        { signal: abort.signal },
      )
      .then((value) => {
        const parsed = resourceProvenanceSchema.parse(value);
        if (parsed.kind !== kind || parsed.id !== id)
          throw new Error("invalid_response");
        if (!abort.signal.aborted) setLoaded({ api, id, kind, value: parsed });
      })
      .catch((reason) => {
        if (!abort.signal.aborted) setError(messageFor(reason));
      });
    return () => abort.abort();
  }, [api, kind, id, revision, attempt]);
  const value =
    loaded?.api === api && loaded.id === id && loaded.kind === kind
      ? loaded.value
      : null;
  const info = value?.source ?? value;
  return (
    <section
      className="resource-detail-section resource-provenance"
      aria-label={tr("제작 및 원본 출처")}
    >
      <h3>{value?.source ? tr("원본 출처") : tr("제작 정보")}</h3>
      {error ? (
        <>
          <p role="alert">{tr(error)}</p>
          <Button variant="ghost" size="sm" onClick={() => retry((n) => n + 1)}>
            {tr("출처 다시 확인")}
          </Button>
        </>
      ) : info ? (
        <>
          {value?.source && (
            <p className="resource-provenance-title">
              {value.source.title} · r{value.source.revision}
            </p>
          )}
          <p>
            {info.creator ? info.creator.label : tr("제작자 기록 없음")} ·{" "}
            {info.createdAt ? (
              <time dateTime={info.createdAt}>
                {new Date(info.createdAt).toLocaleDateString(formatLocale())}
              </time>
            ) : (
              tr("제작일 기록 없음")
            )}
          </p>
          {value?.source?.description && (
            <p className="resource-provenance-description">
              {value.source.description}
            </p>
          )}
          {value?.source && value.createdAt && (
            <p>
              {tr("가져온 날짜")}{" "}
              <time dateTime={value.createdAt}>
                {new Date(value.createdAt).toLocaleDateString(formatLocale())}
              </time>
            </p>
          )}
        </>
      ) : (
        <p role="status">{tr("제작 정보를 확인하고 있습니다.")}</p>
      )}
    </section>
  );
}
