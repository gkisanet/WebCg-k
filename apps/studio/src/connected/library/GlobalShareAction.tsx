import { useBlocker } from "@tanstack/react-router";
import {
  type GlobalResourceKind,
  globalShareReviewSchema,
  globalShareStateSchema,
} from "@webcg/contracts";
import { Users } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { DetailHint } from "../../components/DetailPanel";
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
import { graphicWriteFor } from "../../services/graphic-writes";
import { useWorkspaceApi } from "../context";
import { recordGlobalShareStatus } from "./global-share-status";

type State = ReturnType<typeof globalShareStateSchema.parse>;
type Review = ReturnType<typeof globalShareReviewSchema.parse>;
type LocalScope = "private" | "workspace";
type ScopeOptions = {
  localScope: LocalScope;
  privateLabel?: string;
  canSetPrivate?: boolean;
  onLocalChange?: (scope: LocalScope) => void;
  disabled?: boolean;
  id?: string;
  "data-slot"?: "input-group-control";
};

/** One scope selector; global retention and permissions remain server policy. */
export function GlobalShareControl({
  kind,
  id,
  revision,
  title,
  compact = false,
  changed,
  localScope = "workspace",
  privateLabel,
  onLocalChange,
  disabled = false,
  hint,
  children,
}: {
  kind: GlobalResourceKind;
  id: string;
  revision: number;
  title: string;
  compact?: boolean;
  changed?: () => void;
  localScope?: LocalScope;
  privateLabel?: string;
  onLocalChange?: (scope: LocalScope) => void;
  disabled?: boolean;
  hint?: ReactNode;
  children?: (control: {
    scope: LocalScope | "all";
    select: (options: ScopeOptions) => ReactNode;
  }) => ReactNode;
}) {
  useLocale();
  const api = useWorkspaceApi(),
    auth = useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const [open, setOpen] = useState(false),
    [sourceState, setState] = useState<{
      source: string;
      value: State;
    } | null>(null),
    [review, setReview] = useState<Review | null>(null),
    [error, setError] = useState(""),
    [basis, setBasis] = useState(""),
    [attempt, refresh] = useState(0),
    [loading, setLoading] = useState(api.allowed("graphic.share")),
    [saving, setSaving] = useState(false),
    [notice, setNotice] = useState(""),
    [target, setTarget] = useState<LocalScope | "all">("all");
  const selectId = useId();
  const afterWithdrawal = useRef<(() => void) | null>(null);
  const path = `/global-shares/manage/${kind}/${encodeURIComponent(id)}/revisions/${revision}`;
  const source = `${api.owner}:${api.workspace}:${path}`;
  const state = sourceState?.source === source ? sourceState.value : null;
  const writer = useMemo(
    () =>
      graphicWriteFor<State>(
        api,
        `global-share:${kind}:${id}:${revision}`,
        (value: unknown, command) => {
          const result = globalShareStateSchema.parse(value),
            body = command.body as { expectedShareRevision: number };
          if (result.revision !== body.expectedShareRevision + 1)
            throw Error("invalid_share_response");
          return result;
        },
      ),
    [api, kind, id, revision],
  );
  const approval = useMemo(
    () =>
      graphicWriteFor<{ approved: true }>(
        api,
        `global-approval:${kind}:${id}:${revision}`,
        (value: unknown) => {
          if (
            !value ||
            typeof value !== "object" ||
            !("approved" in value) ||
            value.approved !== true
          )
            throw Error("invalid_share_approval");
          return { approved: true };
        },
      ),
    [api, kind, id, revision],
  );
  const command = useSyncExternalStore(writer.subscribe, writer.snapshot),
    approvalCommand = useSyncExternalStore(
      approval.subscribe,
      approval.snapshot,
    );
  const pending = !!command.pending || !!approvalCommand.pending,
    busy = saving || command.busy || approvalCommand.busy;
  const canManage = api.allowed("graphic.share"),
    owner =
      auth.access?.workspaces.find((w) => w.id === api.workspace)?.canManage ===
      true;
  const pendingActive = command.pending
    ? (command.pending.body as { active: boolean }).active
    : approvalCommand.pending
      ? true
      : null;
  const sharing = pendingActive ?? target === "all";
  const blocked = !!review?.assets.some((a) => !a.allowed);
  useBlocker({
    shouldBlockFn: () => pending || saving,
    enableBeforeUnload: pending || saving,
  });
  useEffect(() => {
    if (pending) setOpen(true);
  }, [pending]);
  useEffect(() => {
    void attempt;
    const stop = new AbortController();
    if (!canManage || pending || saving) return;
    setLoading(true);
    setError("");
    setReview(null);
    void api
      .request(path, { signal: stop.signal })
      .then(async (raw) => {
        if (stop.signal.aborted || api.session.snapshot() !== auth) return;
        const value = globalShareStateSchema.parse(raw);
        setState({ source, value });
        recordGlobalShareStatus(api, kind, id, revision, value.active);
        if (open && sharing) {
          const rawReview = await api.request(`${path}/prepare`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              expectedShareRevision: value.revision,
              active: true,
            }),
            signal: stop.signal,
          });
          if (!stop.signal.aborted && api.session.snapshot() === auth)
            setReview(globalShareReviewSchema.parse(rawReview));
        }
      })
      .catch((e) => {
        if (!stop.signal.aborted) setError(messageFor(e));
      })
      .finally(() => {
        if (!stop.signal.aborted) setLoading(false);
      });
    return () => stop.abort();
  }, [
    api,
    auth,
    path,
    source,
    kind,
    id,
    revision,
    canManage,
    open,
    attempt,
    pending,
    saving,
    sharing,
  ]);
  const save = async () => {
    if (busy || (!state && !pending)) return;
    setSaving(true);
    setError("");
    try {
      let result: State | null = null;
      if (command.pending)
        result = await (command.recovery === "retry"
          ? writer.retry()
          : writer.recover());
      else {
        const original = approvalCommand.pending?.body as
          | { expectedShareRevision: number; active: true }
          | undefined;
        const settings = {
          expectedShareRevision:
            original?.expectedShareRevision ?? state?.revision ?? 0,
          active: sharing,
        };
        let checked = review;
        if (approvalCommand.pending || blocked) {
          const approved = approvalCommand.pending
            ? await (approvalCommand.recovery === "retry"
                ? approval.retry()
                : approval.recover())
            : review
              ? await approval.execute(
                  "global.share.approve",
                  `${path}/approve-assets`,
                  "POST",
                  {
                    ...settings,
                    candidateDigest: review.candidateDigest,
                    basis,
                  },
                )
              : null;
          if (!approved) return;
          checked = globalShareReviewSchema.parse(
            await api.request(`${path}/prepare`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(settings),
            }),
          );
          if (api.session.snapshot() !== auth) return;
          setReview(checked);
        }
        result = await writer.execute("global.share.update", path, "PUT", {
          ...settings,
          ...(settings.active && checked
            ? { candidateDigest: checked.candidateDigest }
            : {}),
        });
      }
      if (result && api.session.snapshot() === auth) {
        setState({ source, value: result });
        recordGlobalShareStatus(api, kind, id, revision, result.active);
        setNotice(
          result.active ? "전체 공유했습니다." : "전체 공유를 해제했습니다.",
        );
        setOpen(false);
        if (!result.active) afterWithdrawal.current?.();
        afterWithdrawal.current = null;
        changed?.();
      }
    } catch (e) {
      if (api.session.snapshot() === auth) setError(messageFor(e));
    } finally {
      setSaving(false);
    }
  };
  const select = (options: ScopeOptions) => (
    <select
      id={options.id ?? selectId}
      aria-label={tr("공유 범위")}
      title={tr("{{value0}} · 공유 범위", { value0: title })}
      data-slot={options["data-slot"]}
      className="global-share-scope"
      value={state?.active ? "all" : options.localScope}
      disabled={
        options.disabled ||
        busy ||
        pending ||
        loading ||
        (!canManage && !options.onLocalChange)
      }
      onChange={(event) => {
        const next = event.target.value as LocalScope | "all";
        setNotice("");
        if (next === "all" || state?.active) {
          afterWithdrawal.current =
            next !== "all" && options.onLocalChange
              ? () => options.onLocalChange?.(next)
              : null;
          setTarget(next);
          setOpen(true);
        } else options.onLocalChange?.(next);
      }}
    >
      {options.privateLabel && (
        <option
          value="private"
          disabled={options.localScope !== "private" && !options.canSetPrivate}
        >
          {options.privateLabel}
        </option>
      )}
      <option
        value="workspace"
        disabled={options.localScope !== "workspace" && !options.onLocalChange}
      >
        {tr("워크스페이스 공유")}
      </option>
      <option value="all" disabled={!canManage}>
        {tr("전체 공유")}
      </option>
    </select>
  );
  const selector = select({
    localScope,
    privateLabel,
    onLocalChange,
    disabled,
  });
  return (
    <>
      {children ? (
        children({ scope: state?.active ? "all" : localScope, select })
      ) : compact ? (
        selector
      ) : (
        <section className="resource-detail-section detail-setting-row">
          <label htmlFor={selectId}>
            <Users size={15} aria-hidden="true" />
            {tr("공유 범위")}
            {(hint || state?.active) && (
              <DetailHint label={tr("공유 범위 안내")}>
                {state?.active
                  ? tr(
                      "로그인한 모든 작업공간에서 이 저장본을 보고 독립 사본으로 가져갈 수 있습니다.",
                    )
                  : hint}
              </DetailHint>
            )}
          </label>
          {selector}
        </section>
      )}
      {notice && <p role="status">{tr(notice)}</p>}
      {!open && error && <p role="alert">{tr(error)}</p>}
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!pending && !busy) setOpen(value);
        }}
      >
        <DialogContent
          className="global-share-dialog"
          onEscapeKeyDown={(e) => {
            if (pending || busy) e.preventDefault();
          }}
          onInteractOutside={(e) => {
            if (pending || busy) e.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {sharing ? tr("전체 공유하기") : tr("전체 공유 해제")}
            </DialogTitle>
            <DialogDescription>
              {tr("{{value0}} · 저장본 r{{value1}}", {
                value0: title,
                value1: revision,
              })}
            </DialogDescription>
          </DialogHeader>
          <div className="global-share-body">
            <p>
              {sharing
                ? tr(
                    "로그인한 모든 작업공간에서 이 저장본을 보고 독립 사본으로 가져갈 수 있습니다.",
                  )
                : tr(
                    "새 조회와 가져오기를 중단합니다. 이미 가져간 사본과 기존 방송 저장본은 유지됩니다.",
                  )}
            </p>
            {loading && (
              <p role="status">{tr("공유할 저장본을 확인하고 있습니다…")}</p>
            )}
            {sharing && review && (
              <>
                {review.assets.length > 0 && (
                  <details>
                    <summary>
                      {tr("포함 파일 {{value0}}개", {
                        value0: review.assets.length,
                      })}
                    </summary>
                    <ul>
                      {review.assets.map((a) => (
                        <li key={a.id}>
                          {a.name}
                          {!a.allowed ? tr(" · 허가 확인 필요") : ""}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                <p>
                  {tr("공유본은 원본 수정이나 계정 정리 후에도 유지됩니다.")}
                </p>
                {blocked &&
                  (owner ? (
                    <div className="global-share-approval">
                      <label htmlFor={`rights-${kind}-${id}`}>
                        {tr("파일 이용 근거")}
                      </label>
                      <textarea
                        id={`rights-${kind}-${id}`}
                        value={basis}
                        maxLength={2000}
                        rows={2}
                        disabled={busy || pending}
                        onChange={(e) => setBasis(e.target.value)}
                        placeholder={tr("직접 제작, 구매 또는 이용 허가 등")}
                      />
                      <p>
                        {tr(
                          "포함 파일을 다른 작업공간에 제공할 수 있는지 확인해 주세요.",
                        )}
                      </p>
                    </div>
                  ) : (
                    <p role="alert">
                      {tr(
                        "포함 파일의 전체 제공 허가가 필요합니다. 공간 소유자에게 확인해 주세요.",
                      )}
                    </p>
                  ))}
              </>
            )}
            {(error || command.error || approvalCommand.error) && (
              <p role="alert">
                {error || command.error || approvalCommand.error}
              </p>
            )}
            {error && !pending && (
              <Button variant="outline" onClick={() => refresh((a) => a + 1)}>
                {tr("다시 확인")}
              </Button>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy || pending}
              onClick={() => setOpen(false)}
            >
              {tr("취소")}
            </Button>
            <Button
              disabled={
                busy ||
                (!pending &&
                  (!state ||
                    loading ||
                    (sharing &&
                      (!review || (blocked && (!owner || !basis.trim()))))))
              }
              onClick={() => void save()}
            >
              {busy
                ? tr("처리 중…")
                : pending
                  ? tr("처리 결과 확인")
                  : sharing
                    ? blocked
                      ? tr("허가 확인 후 공유")
                      : tr("공유하기")
                    : tr("공유 해제")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
