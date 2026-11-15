import { Link, useBlocker } from "@tanstack/react-router";
import { isCuesheetSection } from "@webcg/contracts";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import { type CuesheetRecord, cuesheetMessageFor } from "../../services/api";
import { CuesheetWrite } from "../../services/cuesheet-write";
import { useWorkspaceApi } from "../context";

/** Kept mounted across reauthentication; the owning shell resets it on actor change. */
export function CuesheetEpisodeCopy({
  sourceId,
  close,
  copied,
}: {
  sourceId: string;
  close: () => void;
  copied?: (record: CuesheetRecord) => void;
}) {
  useLocale();
  const api = useWorkspaceApi();
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const writer = useMemo(() => new CuesheetWrite(api), [api]);
  const write = useSyncExternalStore(writer.subscribe, writer.snapshot);
  const [source, setSource] = useState<CuesheetRecord | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [date, setDate] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<CuesheetRecord | null>(null);
  const allowed = api.allowed("cuesheet.edit");
  useEffect(() => {
    void attempt; // Explicit source refresh after a failed read or revision conflict.
    if (!allowed || writer.snapshot().pending) return;
    const abort = new AbortController();
    setLoading(true);
    setError("");
    void api
      .request<CuesheetRecord>(`/cuesheets/${sourceId}`, {
        signal: abort.signal,
      })
      .then((record) => {
        if (abort.signal.aborted) return;
        setSource(record);
        setTitle(
          (old) => old ?? `${record.cuesheet.title.slice(0, 153)} · 새 회차`,
        );
        writer.clearError();
      })
      .catch((reason) => {
        if (!abort.signal.aborted) setError(cuesheetMessageFor(reason));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [api, sourceId, attempt, allowed, writer]);
  useBlocker({
    shouldBlockFn: () =>
      !!write.pending &&
      !window.confirm(
        "회차 복제 결과를 아직 확인하지 못했습니다. 화면을 떠나시겠습니까?",
      ),
    enableBeforeUnload: !!write.pending,
  });
  const accept = (value: CuesheetRecord | null) => {
    // A completed response may arrive while the same owner is reauthenticating.
    // Retain its result behind the access gate; never turn it into a new copy.
    if (!value) return;
    setResult(value);
    copied?.(value);
  };
  const locked = !!write.pending || loading || !allowed;
  return (
    <Dialog
      open={allowed}
      onOpenChange={(open) => {
        if (!open && !write.pending) close();
      }}
    >
      <DialogContent
        className="connected-episode-copy"
        showCloseButton={!write.pending}
      >
        <DialogHeader>
          <DialogTitle>{tr("큐시트 회차 복제")}</DialogTitle>
          <DialogDescription>
            {tr(
              "저장한 문구·사진·보정·섹션과 하위 구조를 새 회차로 복사합니다. 작업 배정·검토 승인은 새로 진행합니다.",
            )}
          </DialogDescription>
        </DialogHeader>
        {result ? (
          <div className="cue-work-fields">
            <p role="status">
              {tr("새 회차 ‘{{value0}}’를 만들었습니다.", {
                value0: result.cuesheet.title,
              })}
            </p>
            <Button asChild>
              <Link
                to={`/cuesheets/${result.cuesheet.id}/`}
                search={{ workspace: api.workspace }}
              >
                {tr("복제한 큐시트 열기")}
              </Link>
            </Button>
            <Button variant="outline" onClick={close}>
              {tr("닫기")}
            </Button>
          </div>
        ) : (
          <>
            {loading && (
              <p role="status">{tr("복제할 저장본을 확인하는 중…")}</p>
            )}
            {source && (
              <section aria-label={tr("복제할 저장본")}>
                <strong>
                  {source.cuesheet.title} · r{source.cuesheet.revision}
                </strong>
                <p>
                  {tr(
                    "방송일 {{value0}} · 섹션{{value1}}{{value2}}개 · 그래픽{{value3}}{{value4}}개",
                    {
                      value0: source.cuesheet.airDate ?? tr("미정"),
                      value1: " ",
                      value2: source.items.filter(isCuesheetSection).length,
                      value3: " ",
                      value4: source.items.filter((i) => !isCuesheetSection(i))
                        .length,
                    },
                  )}
                </p>
                <details>
                  <summary>{tr("복제할 항목 확인")}</summary>
                  <ol>
                    {source.items.map((item) => (
                      <li key={item.id}>
                        {isCuesheetSection(item)
                          ? tr("섹션 · ")
                          : item.parentId
                            ? tr("하위 · ")
                            : tr("그래픽 · ")}
                        {item.title}
                      </li>
                    ))}
                  </ol>
                </details>
              </section>
            )}
            <form
              className="cue-work-fields"
              onSubmit={(event) => {
                event.preventDefault();
                if (
                  locked ||
                  !source ||
                  !title?.trim() ||
                  error ||
                  write.conflict
                )
                  return;
                void writer
                  .execute(
                    "/cuesheets/copies",
                    "POST",
                    {
                      id: crypto.randomUUID(),
                      sourceId,
                      sourceRevision: source.cuesheet.revision,
                      title: title.trim(),
                      airDate: date || null,
                    },
                    "cuesheet.duplicate",
                  )
                  .then(accept);
              }}
            >
              <label htmlFor="episode-copy-title">{tr("새 회차 이름")}</label>
              <Input
                id="episode-copy-title"
                required
                maxLength={160}
                value={title ?? ""}
                disabled={locked}
                onChange={(e) => setTitle(e.target.value)}
              />
              <label htmlFor="episode-copy-date">{tr("새 방송일")}</label>
              <Input
                id="episode-copy-date"
                type="date"
                value={date}
                disabled={locked}
                onChange={(e) => setDate(e.target.value)}
              />
              <p className="connected-cue-hint">
                {tr(
                  "방송일을 비우면 미정으로 저장합니다. 게시 그래픽의 버전은 유지되며 원본 큐시트와 송출 프로젝트는 바뀌지 않습니다.",
                )}
              </p>
              {(error || write.error) && (
                <p role="alert">
                  {write.conflict
                    ? tr(
                        "검토한 뒤 원본이 변경되었습니다. 최신 저장본을 확인하고 다시 복제하세요.",
                      )
                    : error || write.error}
                </p>
              )}
              {(error || write.conflict) && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={locked}
                  onClick={() => setAttempt((v) => v + 1)}
                >
                  {tr("복제할 최신본 다시 확인")}
                </Button>
              )}
              {write.pending ? (
                <div className="cue-work-form-actions">
                  <Button
                    type="button"
                    disabled={write.busy || !allowed}
                    onClick={() => void writer.recover().then(accept)}
                  >
                    {tr("복제 결과 확인")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={write.busy || !allowed}
                    onClick={() => void writer.retry().then(accept)}
                  >
                    {tr("같은 복제 요청 재시도")}
                  </Button>
                </div>
              ) : (
                <div className="cue-work-form-actions">
                  <Button type="button" variant="outline" onClick={close}>
                    {tr("취소")}
                  </Button>
                  <Button
                    type="submit"
                    disabled={
                      locked ||
                      !source ||
                      !title?.trim() ||
                      !!error ||
                      !!write.conflict
                    }
                  >
                    {tr("새 회차 만들기")}
                  </Button>
                </div>
              )}
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
