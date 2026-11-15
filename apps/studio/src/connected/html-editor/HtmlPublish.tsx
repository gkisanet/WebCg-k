import { useBlocker } from "@tanstack/react-router";
import {
  type CatalogRecord,
  type HtmlGraphicPublication,
  htmlPluginSchema,
  htmlPublicationSchema,
  htmlValidationResultSchema,
} from "@webcg/contracts";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { HtmlPublishDialogSurface } from "../../features/html-editor/HtmlPublishDialogSurface";
import type {
  HtmlGraphic,
  HtmlPublication,
} from "../../features/html-editor/html-graphic-document";
import { tr, useLocale } from "../../i18n";
import { messageFor, type Program } from "../../services/api";
import { catalogPublications } from "../../services/catalog-history";
import { graphicWriteFor } from "../../services/graphic-writes";
import { useWorkspaceApi } from "../context";
import {
  CatalogAssetReviewFields,
  useCatalogAssetReview,
} from "../library/CatalogAssetReview";
export function ConnectedHtmlPublish({
  record,
  programs,
  blocked,
  onLock,
}: {
  record: CatalogRecord;
  programs: Program[];
  blocked: boolean;
  onLock?: (locked: boolean) => void;
}) {
  useLocale();
  const api = useWorkspaceApi();
  const validation = useRef<{
    id: string;
    revision: number;
    programId: string | null;
  } | null>(null);
  const value = htmlPluginSchema.parse(record.value);
  const [publications, setPublications] = useState<HtmlPublication[]>([]),
    [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const review = useCatalogAssetReview(record, "publication", open);
  const writer = useMemo(
    () =>
      graphicWriteFor<HtmlGraphicPublication>(
        api,
        `html-publish:${record.id}`,
        (result, command) => {
          const publication = htmlPublicationSchema.parse(result);
          const body = command.body as {
            expectedRevision: number;
            programId: string | null;
          };
          if (
            publication.workspaceId !== api.workspace ||
            publication.id !== record.id ||
            publication.sourceVersion !== body.expectedRevision ||
            publication.programId !== body.programId
          )
            throw new Error("invalid_response");
          return publication;
        },
      ),
    [api, record.id],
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
  useEffect(() => {
    onLock?.(!!state.pending);
    return () => onLock?.(false);
  }, [onLock, state.pending]);
  const accept = (pub: HtmlGraphicPublication) =>
    setPublications((old) =>
      [...old.filter((p) => p.revision !== pub.revision), pub].sort(
        (a, b) => a.revision - b.revision,
      ),
    );
  useEffect(() => {
    const abort = new AbortController();
    setError("");
    void catalogPublications(api, record.id, abort.signal)
      .then((items) => {
        if (!abort.signal.aborted)
          setPublications((old) =>
            [
              ...new Map(
                [...items, ...old].map((p) => [p.revision, p]),
              ).values(),
            ].sort((a, b) => a.revision - b.revision),
          );
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(messageFor(e));
      });
    return () => abort.abort();
  }, [api, record.id]);
  if (!value.document) return null;
  const graphic: HtmlGraphic = {
    id: record.id,
    title: value.title,
    program: programs.find((p) => p.id === value.programId)?.title ?? "공용",
    programId: value.programId ?? undefined,
    owner: "",
    status: "",
    date: record.updatedAt,
    detail: "",
    variant: 0,
    version: record.revision,
    document: value.document,
    publications,
  };
  return (
    <>
      <HtmlPublishDialogSurface
        graphic={graphic}
        blocked={blocked || !!error}
        workspaceId={api.workspace}
        canPublish={api.allowed("graphic.publish")}
        programs={programs}
        onOpenChange={setOpen}
        validate={async (program, signal) => {
          validation.current = null;
          const requestId = crypto.randomUUID();
          let result = htmlValidationResultSchema.parse(
            await api.request(
              `/catalog/html/${encodeURIComponent(record.id)}/validations`,
              {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  requestId,
                  expectedRevision: record.revision,
                  programId: program || null,
                }),
                signal,
              },
            ),
          );
          const until = Date.now() + 60000;
          while (result.status === "pending" && Date.now() < until) {
            await new Promise<void>((resolve, reject) => {
              const abort = () => {
                clearTimeout(timer);
                reject(new Error("검사를 취소했습니다."));
              };
              const timer = setTimeout(() => {
                signal.removeEventListener("abort", abort);
                resolve();
              }, 500);
              signal.addEventListener("abort", abort, { once: true });
              if (signal.aborted) abort();
            });
            result = htmlValidationResultSchema.parse(
              await api.request(`/html-validations/${requestId}`, { signal }),
            );
          }
          signal.throwIfAborted();
          if (result.status !== "passed")
            throw new Error(
              result.status === "stale"
                ? "검사 중 저장본이 바뀌었습니다. 다시 확인하세요."
                : `실행 검사를 통과하지 못했습니다: ${result.diagnostics.map((d) => d.phase).join(", ") || "검사 결과 대기"}`,
            );
          validation.current = {
            id: result.id,
            revision: record.revision,
            programId: program || null,
          };
        }}
        review={
          <CatalogAssetReviewFields
            state={review}
            disabled={state.busy || !!state.pending}
          />
        }
        submitBlocked={!review.ready}
        isPending={() => !!writer.snapshot().pending}
        recovery={
          state.pending
            ? {
                busy: state.busy,
                error: state.error,
                label:
                  state.recovery === "retry" ? "같은 요청 재시도" : "결과 확인",
                run: async () => {
                  const result = await (state.recovery === "retry"
                    ? writer.retry()
                    : writer.recover());
                  if (result) accept(result);
                  return !!result;
                },
              }
            : undefined
        }
        onPublish={async (program) => {
          if (!review.ready || !review.review)
            throw new Error("제공할 자산 목록을 다시 확인하세요.");
          if (
            !validation.current ||
            validation.current.revision !== record.revision ||
            validation.current.programId !== (program || null)
          )
            throw new Error("현재 저장본을 다시 검사하세요.");
          const result = await writer.execute(
            "catalog.html.publish",
            `/catalog/html/${encodeURIComponent(record.id)}/publications`,
            "POST",
            {
              expectedRevision: record.revision,
              validationId: validation.current.id,
              programId: program || null,
              ...(review.review.assets.length
                ? {
                    disclosure: {
                      candidateDigest: review.review.candidateDigest,
                      confirmed: true,
                    },
                  }
                : {}),
            },
          );
          if (!result)
            throw new Error(
              writer.snapshot().error || "게시 결과를 확인하세요.",
            );
          accept(result);
        }}
      />
      {publications.length > 0 && (
        <span className="hg-save-state">
          {tr("게시 r{{value0}}", { value0: publications.at(-1)?.revision })}
        </span>
      )}
      {error && <span role="alert">{tr(error)}</span>}
    </>
  );
}
