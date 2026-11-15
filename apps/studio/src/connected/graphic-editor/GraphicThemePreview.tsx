import {
  type GraphicPublication,
  type ProgramDesignMapping,
  parseGraphicPublication,
} from "@webcg/contracts";
import {
  type ReactNode,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { UsagePreview } from "../../components/UsagePreview";
import { Button } from "../../components/ui/button";
import { GraphicThemePreviewSurface } from "../../features/graphic-editor/GraphicThemePreviewSurface";
import { tr, useLocale } from "../../i18n";
import {
  type DraftRecord,
  type GraphicApi,
  messageFor,
} from "../../services/api";
import { newUsage } from "../../services/usage";

import {
  defaultGraphicTheme,
  type GraphicThemeCatalog,
  graphicThemeChoices,
} from "./graphic-theme-catalog";

/** Only published, fixed mappings are used. Program/theme writes live elsewhere. */
export function GraphicThemePreview({
  api,
  record,
  original,
  catalogs,
}: {
  api: GraphicApi;
  record: DraftRecord;
  original: ReactNode;
  catalogs: readonly GraphicThemeCatalog[];
}) {
  useLocale();
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const readable = api.allowed("draft.read");
  const choices = useMemo(
    () => (readable ? graphicThemeChoices(record.draft, catalogs) : []),
    [readable, record.draft, catalogs],
  );
  const defaultId = defaultGraphicTheme(choices)?.id ?? "";
  const [selection, select] = useState<{
    defaultId: string;
    value: string;
  } | null>(null);
  const selected =
    selection?.defaultId === defaultId ? selection.value : defaultId;
  const choice = choices.find((value) => value.id === selected);
  return (
    <GraphicThemePreviewSurface
      title={record.draft.metadata.title}
      choices={choices}
      selected={choice?.id ?? ""}
      onSelect={(value) => select({ defaultId, value })}
      error={!readable ? "디자인 테마를 조회할 권한이 없습니다." : ""}
    >
      {choice ? (
        <ThemePublicationPreview
          key={choice.id}
          api={api}
          mapping={choice.mapping}
        />
      ) : readable ? (
        original
      ) : null}
    </GraphicThemePreviewSurface>
  );
}

export function ThemePublicationPreview({
  api,
  mapping,
  interactive = true,
}: {
  api: GraphicApi;
  mapping: ProgramDesignMapping;
  interactive?: boolean;
}) {
  useLocale();
  const [publication, setPublication] = useState<GraphicPublication | null>(
    null,
  );
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setPublication(null);
    setError("");
    void api
      .request(
        `/publications/${encodeURIComponent(mapping.graphicId)}/revisions/${mapping.revision}`,
        { signal: abort.signal },
      )
      .then((raw) => {
        const value = parseGraphicPublication(raw);
        if (
          value.workspaceId !== api.workspace ||
          value.definition.id !== mapping.graphicId ||
          value.definition.revision !== mapping.revision
        )
          throw Error("invalid_response");
        if (!abort.signal.aborted && api.allowed("draft.read"))
          setPublication(value);
      })
      .catch((reason) => {
        if (!abort.signal.aborted) setError(messageFor(reason));
      });
    return () => abort.abort();
  }, [api, mapping.graphicId, mapping.revision, attempt]);
  const publications = useMemo(
    () =>
      new Map(
        publication
          ? [[`${mapping.graphicId}@${mapping.revision}`, publication]]
          : [],
      ),
    [publication, mapping.graphicId, mapping.revision],
  );
  const blocks = useMemo(() => {
    if (!publication) return [];
    const usage = newUsage(
      "theme-preview",
      api.workspace,
      publication,
      "theme-preview",
      publication.metadata.title,
    );
    usage.instance.variantId = mapping.variantId ?? null;
    return [{ id: usage.id, usage }];
  }, [api.workspace, publication, mapping.variantId]);
  if (!publication)
    return (
      <div className="graphic-document-preview">
        <p role={error ? "alert" : "status"}>
          {error || tr("테마 썸네일을 준비하고 있습니다.")}
        </p>
        {error && interactive && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => retry((value) => value + 1)}
          >
            {tr("썸네일 다시 확인")}
          </Button>
        )}
      </div>
    );
  return (
    <UsagePreview
      api={api}
      blocks={blocks}
      publications={publications}
      label={tr("선택한 디자인 테마 썸네일")}
      playing={false}
      allowRetry={interactive}
    />
  );
}
