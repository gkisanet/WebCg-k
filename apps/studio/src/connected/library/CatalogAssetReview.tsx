import {
  type CatalogAssetReview,
  type CatalogRecord,
  catalogAssetReviewSchema,
  htmlRequiredImages,
} from "@webcg/contracts";
import { ImageIcon, RefreshCw, Type } from "lucide-react";
import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import { messageFor } from "../../services/api";
import { useWorkspaceApi } from "../context";

export function useCatalogAssetReview(
  record: CatalogRecord,
  purpose: CatalogAssetReview["purpose"],
  open: boolean,
) {
  const api = useWorkspaceApi();
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const key = JSON.stringify([
    api.owner,
    api.workspace,
    record.id,
    record.revision,
    purpose,
  ]);
  const [state, setState] = useState<{
    key: string;
    auth: typeof auth;
    review?: CatalogAssetReview;
    error?: string;
  }>();
  const [attempt, setAttempt] = useState(0);
  const [confirmation, setConfirmation] = useState("");
  useEffect(() => {
    void attempt;
    setConfirmation("");
    setState(undefined);
    if (!open) return;
    const stop = new AbortController();
    void api
      .request(
        `/catalog/${record.value.kind}/${encodeURIComponent(record.id)}/assets-review?expectedRevision=${record.revision}&purpose=${purpose}`,
        { signal: stop.signal },
      )
      .then(catalogAssetReviewSchema.parse)
      .then((review) => {
        const doc =
          record.value.kind === "html" ? record.value.document : undefined;
        const bindings = [
          ...(doc?.fonts ?? []).map((f) => ({
            id: f.font.id,
            revision: f.font.revision,
            sha256: f.sha256,
            byteLength: f.byteLength,
            kind: "font",
          })),
          ...htmlRequiredImages(doc ?? { values: {} }).map((i) => ({
            id: i.asset.id,
            revision: i.asset.revision,
            sha256: i.sha256,
            byteLength: i.byteLength,
            kind: "image",
          })),
        ];
        const expected = new Map(
          bindings.map((b) => [JSON.stringify([b.id, b.revision]), b]),
        );
        if (
          review.workspaceId !== api.workspace ||
          review.sourceId !== record.id ||
          review.sourceRevision !== record.revision ||
          review.title !== record.value.title ||
          review.purpose !== purpose ||
          review.assets.length !== expected.size ||
          review.assets.some((a) => {
            const b = expected.get(JSON.stringify([a.id, a.revision]));
            return (
              !b ||
              b.kind !== a.kind ||
              b.sha256 !== a.sha256 ||
              b.byteLength !== a.byteLength
            );
          })
        )
          throw new Error("확인한 저장본과 자산 목록이 다릅니다.");
        if (!stop.signal.aborted && api.session.snapshot() === auth)
          setState({ key, auth, review });
      })
      .catch((cause) => {
        if (!stop.signal.aborted)
          setState({ key, auth, error: messageFor(cause) });
      });
    return () => stop.abort();
  }, [api, auth, key, record, purpose, open, attempt]);
  const current = open && state?.key === key && state.auth === auth;
  const review = current ? state.review : undefined;
  const required = review?.assets.some((a) => !a.workspaceUsable) ?? false;
  return {
    review,
    privateSource: record.access.scope === "private",
    error: current ? state.error : undefined,
    ready: !!review && (!required || confirmation === review.candidateDigest),
    confirmed: !!review && confirmation === review.candidateDigest,
    confirm: (checked: boolean) =>
      setConfirmation(checked && review ? review.candidateDigest : ""),
    refresh: () => {
      setState(undefined);
      setConfirmation("");
      setAttempt((n) => n + 1);
    },
  };
}

export function CatalogAssetReviewFields({
  state,
  disabled,
}: {
  state: ReturnType<typeof useCatalogAssetReview>;
  disabled: boolean;
}) {
  useLocale();
  const review = state.review;
  const confirmId = useId();
  return (
    <div className="catalog-asset-review">
      {!review && !state.error && (
        <p role="status">{tr("제공할 자산을 확인하고 있습니다.")}</p>
      )}
      {state.error && <p role="alert">{state.error}</p>}
      {review && (
        <>
          <p>
            {tr(
              "이 고정본과 아래 출력용 자산은 워크스페이스에서 사용할 수 있습니다.{{value0}}{{value1}}",
              {
                value0: " ",
                value1: state.privateSource
                  ? tr("개인 제작 원본은 비공개로 유지됩니다.")
                  : tr("제작 원본의 공유 범위는 유지됩니다."),
              },
            )}
          </p>
          {review.assets.length === 0 ? (
            <p>{tr("별도로 제공할 등록 폰트·사진이 없습니다.")}</p>
          ) : (
            <ul aria-label={tr("팀에 제공할 자산")}>
              {review.assets.map((a) => (
                <li key={`${a.id}:${a.revision}`}>
                  {a.kind === "font" ? (
                    <Type size={14} aria-hidden="true" />
                  ) : (
                    <ImageIcon size={14} aria-hidden="true" />
                  )}
                  <div>
                    <strong>{a.name}</strong> · r{a.revision}
                    <small>
                      {a.workspaceUsable
                        ? tr("팀에서 이용 중")
                        : tr("이번 고정본과 함께 팀에 제공")}
                    </small>
                    {a.license && (
                      <small>
                        {tr("이용 조건 · {{value0}}", { value0: a.license })}
                      </small>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {review.assets.some((a) => !a.workspaceUsable) && (
            <label className="catalog-asset-confirm" htmlFor={confirmId}>
              <input
                type="checkbox"
                id={confirmId}
                checked={state.confirmed}
                disabled={disabled}
                onChange={(event) => state.confirm(event.target.checked)}
              />
              {tr(
                "목록의 개인 자산을 이 워크스페이스의 제작·출력에 제공할 권리를 확인했습니다.",
              )}
            </label>
          )}
        </>
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={disabled}
        onClick={state.refresh}
      >
        <RefreshCw size={14} />
        {tr("자산 목록 다시 확인")}
      </Button>
    </div>
  );
}
