import { useBlocker, useNavigate } from "@tanstack/react-router";
import { type CatalogRecord, canonicalJson } from "@webcg/contracts";
import { useMemo, useSyncExternalStore } from "react";
import type { SaveAsRecovery } from "../../components/ResourceSaveAs";
import type { DraftRecord, GraphicApi } from "../../services/api";
import { graphicWriteFor } from "../../services/graphic-writes";
import { validateCatalogRecord } from "./catalog-write";

type Result = DraftRecord | CatalogRecord;

/** Save As has its own receipt so it cannot overwrite or recover a source save. */
export function useResourceSaveAs(
  api: GraphicApi,
  kind: "graphic" | "grid" | "html",
  sourceId: string,
) {
  const navigate = useNavigate();
  const writer = useMemo(
    () =>
      graphicWriteFor<Result>(
        api,
        `save-as:${kind}:${sourceId}`,
        (raw, command) => {
          const body = command.body as {
            draft?: DraftRecord["draft"];
            id?: string;
            value?: CatalogRecord["value"];
          };
          const result =
            kind === "graphic"
              ? api.record(raw as DraftRecord)
              : validateCatalogRecord(api, raw as CatalogRecord, kind, body.id);
          const id = "draft" in result ? result.draft.id : result.id;
          const content = "draft" in result ? result.draft : result.value;
          if (
            id === sourceId ||
            id !== (body.draft?.id ?? body.id) ||
            result.access.scope !== "private" ||
            result.access.ownerActorId !== api.owner ||
            ("draft" in result
              ? result.archived ||
                result.draft.revision !== 1 ||
                result.draft.basePublication !== null
              : result.revision !== 1 || !!result.sharedFrom) ||
            canonicalJson(content) !== canonicalJson(body.draft ?? body.value)
          )
            throw new Error("invalid_save_as_receipt");
          return result;
        },
      ),
    [api, kind, sourceId],
  );
  const state = useSyncExternalStore(
    writer.subscribe,
    writer.snapshot,
    writer.snapshot,
  );
  useBlocker({
    shouldBlockFn: () => !!writer.snapshot().pending,
    enableBeforeUnload: !!state.pending,
  });
  const pendingBody = state.pending?.body as
    | { draft?: DraftRecord["draft"]; value?: CatalogRecord["value"] }
    | undefined;
  const recovery: SaveAsRecovery | undefined = state.pending?.uncertain
    ? {
        title:
          pendingBody?.draft?.metadata.title ?? pendingBody?.value?.title ?? "",
        phase: state.recovery ?? "check",
        busy: state.busy,
        error: state.error,
      }
    : undefined;
  return {
    recovery,
    save: async (prepare: () => unknown | Promise<unknown>) => {
      const value = writer.snapshot().pending
        ? await (writer.snapshot().recovery === "retry"
            ? writer.retry()
            : writer.recover())
        : await writer.execute(
            kind === "graphic" ? "draft.create" : "catalog.create",
            kind === "graphic" ? "/drafts" : `/catalog/${kind}`,
            "POST",
            await prepare(),
          );
      if (!value)
        throw new Error(
          writer.snapshot().error || "새 원본 저장 결과를 확인해 주세요.",
        );
      const id = "draft" in value ? value.draft.id : value.id;
      await navigate({
        to: `/${kind === "graphic" ? "graphics" : kind === "grid" ? "grids" : "html-graphics"}/${encodeURIComponent(id)}/edit/`,
        search: { workspace: api.workspace },
        ignoreBlocker: true,
      });
    },
  };
}
