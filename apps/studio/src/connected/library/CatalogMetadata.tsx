import { useBlocker } from "@tanstack/react-router";
import { type CatalogRecord, catalogResourceSchema } from "@webcg/contracts";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { DetailDescription } from "../../components/DetailPanel";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { tr, useLocale } from "../../i18n";
import { messageFor } from "../../services/api";
import { catalogShares } from "../../services/catalog-history";
import { graphicWriteFor } from "../../services/graphic-writes";
import { useWorkspaceApi } from "../context";
import {
  CatalogAssetReviewFields,
  useCatalogAssetReview,
} from "./CatalogAssetReview";
import { GlobalShareControl } from "./GlobalSharing";

const descriptions = new Map<string, string>();
/** Shared compact scope selector and buffered description editor. */
export function CatalogMetadata({
  record,
  updated,
}: {
  record: CatalogRecord;
  updated: (record: CatalogRecord) => void;
}) {
  useLocale();
  const api = useWorkspaceApi();
  const draftKey = `${api.owner}:${api.workspace}:${record.id}`;
  const [description, setDescription] = useState(
    () => descriptions.get(draftKey) ?? record.value.description,
  );
  const [shares, setShares] = useState<CatalogRecord[]>([]);
  const [loading, setLoading] = useState(!record.sharedFrom);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const writing = useRef(false);
  const saveCommand = useRef<{ signature: string; key: string } | null>(null);
  const shareWriter = useMemo(
    () =>
      graphicWriteFor<CatalogRecord>(
        api,
        `catalog-share:${record.id}`,
        (result, command) => {
          catalogResourceSchema.parse(result.value);
          const body = command.body as { expectedRevision: number };
          if (
            result.workspaceId !== api.workspace ||
            result.sharedFrom?.id !== record.id ||
            result.sharedFrom.revision !== body.expectedRevision ||
            result.access.scope !== "workspace" ||
            result.revision !== 1 ||
            result.value.kind !== record.value.kind
          )
            throw new Error("invalid_response");
          return result;
        },
      ),
    [api, record.id, record.value.kind],
  );
  const shareState = useSyncExternalStore(
    shareWriter.subscribe,
    shareWriter.snapshot,
    shareWriter.snapshot,
  );
  const assetReview = useCatalogAssetReview(record, "share", confirm);
  useBlocker({
    shouldBlockFn: () => !!shareWriter.snapshot().pending,
    enableBeforeUnload: !!shareState.pending,
  });
  useEffect(() => {
    if (shareState.pending) setConfirm(true);
  }, [shareState.pending]);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    const abort = new AbortController();
    if (!record.sharedFrom)
      void catalogShares(api, record.value.kind, record.id, abort.signal)
        .then((items) => {
          if (!abort.signal.aborted) setShares(items);
        })
        .catch((e) => {
          if (!abort.signal.aborted) setError(messageFor(e));
        })
        .finally(() => {
          if (!abort.signal.aborted) setLoading(false);
        });
    return () => {
      active.current = false;
      abort.abort();
    };
  }, [api, record.id, record.value.kind, record.sharedFrom]);
  const canManage =
    api.allowed("draft.edit") && !record.sharedFrom && !shareState.pending;
  const dirty = description !== record.value.description;
  const shared =
    !!record.sharedFrom ||
    record.access.scope === "workspace" ||
    shares.some((s) => s.sharedFrom?.revision === record.revision);
  const save = async () => {
    if (!canManage || !dirty || writing.current) return;
    const body = {
      expectedRevision: record.revision,
      value: { ...record.value, description },
    };
    const signature = JSON.stringify(body);
    if (saveCommand.current?.signature !== signature)
      saveCommand.current = { signature, key: crypto.randomUUID() };
    writing.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await api.json<CatalogRecord>(
        `/catalog/${record.value.kind}/${encodeURIComponent(record.id)}`,
        "PUT",
        body,
        saveCommand.current.key,
      );
      if (
        result.id !== record.id ||
        result.workspaceId !== api.workspace ||
        result.revision !== record.revision + 1
      )
        throw new Error("invalid_response");
      descriptions.delete(draftKey);
      updated(result);
    } catch (e) {
      if (active.current) setError(messageFor(e));
    } finally {
      writing.current = false;
      if (active.current) setBusy(false);
    }
  };
  const share = async () => {
    if (writing.current || shareState.busy) return;
    if (
      !shareState.pending &&
      (!canManage || dirty || !assetReview.ready || !assetReview.review)
    )
      return;
    writing.current = true;
    setBusy(true);
    setError("");
    try {
      const result = shareState.pending
        ? await (shareState.recovery === "retry"
            ? shareWriter.retry()
            : shareWriter.recover())
        : await shareWriter.execute(
            "catalog.share",
            `/catalog/${record.value.kind}/${encodeURIComponent(record.id)}/shares`,
            "POST",
            {
              id: crypto.randomUUID(),
              expectedRevision: record.revision,
              ...(assetReview.review?.assets.length
                ? {
                    disclosure: {
                      candidateDigest: assetReview.review.candidateDigest,
                      confirmed: true,
                    },
                  }
                : {}),
            },
          );
      if (!result) {
        if (active.current) setError(shareWriter.snapshot().error);
        return;
      }
      if (active.current) {
        setShares((old) => [...old.filter((r) => r.id !== result.id), result]);
        setConfirm(false);
        updated(result);
      }
    } finally {
      writing.current = false;
      if (active.current) setBusy(false);
    }
  };
  return (
    <>
      <GlobalShareControl
        kind={record.value.kind}
        id={record.id}
        revision={record.revision}
        title={record.value.title}
        localScope={shared ? "workspace" : "private"}
        privateLabel={tr("공유 안 함")}
        disabled={busy || loading || dirty || !!shareState.pending}
        onLocalChange={
          canManage && !shared
            ? (scope) => {
                if (scope === "workspace") setConfirm(true);
              }
            : undefined
        }
        hint={
          record.sharedFrom
            ? tr("원본 r{{value0}}에서 만든 팀용 고정본입니다.", {
                value0: record.sharedFrom.revision,
              })
            : record.access.scope === "workspace"
              ? tr("작업공간에서 함께 사용하는 원본입니다.")
              : shared
                ? tr(
                    "현재 저장본 r{{value0}}을 공유했습니다. 개인 원본의 이후 수정은 고정본을 바꾸지 않습니다.",
                    { value0: record.revision },
                  )
                : shares.length
                  ? tr(
                      "이전 팀용 고정본은 유지됩니다. 현재 원본 r{{value0}}은 아직 공유하지 않았습니다.",
                      { value0: record.revision },
                    )
                  : tr(
                      "현재 저장본을 팀용 고정본으로 공유합니다. 개인 원본은 비공개로 유지됩니다.",
                    )
        }
      />
      <DetailDescription value={description} editable={canManage} error={error}>
        <textarea
          id="resource-description"
          aria-label={tr("설명")}
          value={description}
          readOnly={!canManage || busy}
          maxLength={1200}
          rows={4}
          placeholder={tr("사용 목적이나 작업 시 참고할 내용을 적어 주세요.")}
          onChange={(e) => {
            setDescription(e.target.value);
            descriptions.set(draftKey, e.target.value);
          }}
          onBlur={() => {
            void save();
          }}
        />
        <div className="resource-field-footer">
          <span role={error ? "alert" : "status"}>
            {error ||
              (busy
                ? tr("서버에 반영 중…")
                : dirty
                  ? tr("입력 중 · 초안 유지")
                  : canManage
                    ? tr("서버에 저장됨")
                    : tr("설명과 공유 범위 열람"))}
          </span>
          <span>{description.length} / 1,200</span>
        </div>
        {error && dirty && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              void save();
            }}
          >
            {tr("같은 요청 재시도")}
          </Button>
        )}
      </DetailDescription>
      <Dialog
        open={confirm}
        onOpenChange={(open) => {
          if (!busy && !shareState.pending) setConfirm(open);
        }}
      >
        <DialogContent className="catalog-share-dialog">
          <DialogHeader>
            <DialogTitle>{tr("워크스페이스에 공유")}</DialogTitle>
            <DialogDescription>
              {tr(
                "{{value0}} · 원본 r{{value1}}의 그리드·코드·입력값·사진을 포함한 현재 저장본을 팀에 제공합니다. 개인 원본은 비공개로 유지되며 이후 수정은 자동 반영되지 않습니다. 원본 이름과 제작자·제작일도 함께 표시됩니다.",
                { value0: record.value.title, value1: record.revision },
              )}
            </DialogDescription>
          </DialogHeader>
          <CatalogAssetReviewFields
            state={assetReview}
            disabled={busy || !!shareState.pending}
          />
          {(error || shareState.error) && (
            <p role="alert">{error || shareState.error}</p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy || !!shareState.pending}
              onClick={() => setConfirm(false)}
            >
              {tr("취소")}
            </Button>
            <Button
              disabled={busy || (!shareState.pending && !assetReview.ready)}
              onClick={() => {
                void share();
              }}
            >
              {busy
                ? tr("공유 확인 중…")
                : shareState.pending
                  ? shareState.recovery === "retry"
                    ? tr("같은 요청 재시도")
                    : tr("결과 확인")
                  : tr("고정본 공유")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
