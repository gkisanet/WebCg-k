import { useBlocker } from "@tanstack/react-router";
import {
  jobRoleLabels,
  type WorkspaceMember,
  type WorkspaceMemberDirectory,
} from "@webcg/contracts";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import { type CuesheetRecord, cuesheetMessageFor } from "../../services/api";
import { CuesheetWrite } from "../../services/cuesheet-write";
import { useWorkspaceApi } from "../context";
import {
  type BasicInfoPatch,
  basicInfoSave,
  basicInfoValues,
} from "./cuesheet-basic-info";

export function CuesheetBasicInfo({
  id,
  initialPatch,
  retain,
  close,
  saved,
  restoreFocus,
}: {
  id: string;
  initialPatch: BasicInfoPatch;
  retain: (patch: BasicInfoPatch) => void;
  close: () => void;
  saved: (record: CuesheetRecord) => void;
  restoreFocus: () => void;
}) {
  useLocale();
  const api = useWorkspaceApi();
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const writer = useMemo(() => new CuesheetWrite(api), [api]);
  const write = useSyncExternalStore(writer.subscribe, writer.snapshot);
  const allowed = api.allowed("cuesheet.edit");
  const [current, setCurrent] = useState<CuesheetRecord | null>(null);
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [patch, setPatch] = useState(initialPatch);
  const [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [attempt, setAttempt] = useState(0);
  useEffect(() => {
    void attempt;
    if (!allowed || writer.snapshot().pending) return;
    const abort = new AbortController();
    setLoading(true);
    setError("");
    const directory = async () => {
      const items: WorkspaceMember[] = [];
      let after: string | null = null;
      do {
        const result: WorkspaceMemberDirectory = await api.request(
          `/members?limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}`,
          { signal: abort.signal },
        );
        items.push(...result.items);
        after = result.nextCursor;
      } while (after);
      return items;
    };
    void Promise.all([
      api.request<CuesheetRecord>(`/cuesheets/${id}`, { signal: abort.signal }),
      directory(),
    ])
      .then(([record, people]) => {
        if (!abort.signal.aborted) {
          setCurrent(record);
          setMembers(people);
          writer.clearError();
        }
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(cuesheetMessageFor(e));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [api, id, allowed, attempt, writer]);
  const draft = current
    ? { ...basicInfoValues(current.cuesheet), ...patch }
    : null;
  const body = current ? basicInfoSave(current.cuesheet, patch) : null;
  const changed =
    current &&
    Object.entries(patch).some(
      ([key, value]) =>
        value !==
        basicInfoValues(current.cuesheet)[key as keyof BasicInfoPatch],
    );
  useBlocker({
    shouldBlockFn: () =>
      (!!write.pending || !!changed) &&
      !window.confirm(
        write.pending
          ? "기본 정보 저장 결과를 아직 확인하지 못했습니다. 화면을 떠나시겠습니까?"
          : "저장하지 않은 기본 정보가 있습니다. 화면을 떠나시겠습니까?",
      ),
    enableBeforeUnload: !!write.pending || !!changed,
  });
  const change = (value: BasicInfoPatch) => {
    const next = { ...patch, ...value };
    setPatch(next);
    retain(next);
  };
  const accept = (record: CuesheetRecord | null) => {
    if (record) {
      retain({});
      saved(record);
      close();
    }
  };
  const locked = loading || !!write.pending || !allowed;
  return (
    <Dialog
      open={allowed}
      onOpenChange={(open) => {
        if (!open && !write.pending) close();
      }}
    >
      <DialogContent
        className="resource-create-dialog basic-info-dialog"
        showCloseButton={!write.pending}
        onEscapeKeyDown={(event) => {
          event.stopPropagation();
          if (write.pending) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{tr("큐시트 기본 정보 수정")}</DialogTitle>
          <DialogDescription>
            {current?.cuesheet.title ?? tr("저장한 기본 정보를 확인합니다.")}
          </DialogDescription>
        </DialogHeader>
        {loading && (
          <p role="status">{tr("기본 정보와 구성원을 불러오는 중…")}</p>
        )}
        <form
          className="resource-create-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (locked || !body || error || write.conflict) return;
            void writer
              .execute(
                `/cuesheets/${id}/basic-info`,
                "PATCH",
                body,
                "cuesheet.basic-info",
              )
              .then(accept);
          }}
        >
          {draft && (
            <>
              <label htmlFor="edit-basic-title">{tr("회차명")}</label>
              <Input
                id="edit-basic-title"
                value={draft.title}
                required
                maxLength={160}
                disabled={locked}
                onChange={(e) => change({ title: e.target.value })}
              />
              <label htmlFor="edit-basic-owner">{tr("담당자")}</label>
              <select
                id="edit-basic-owner"
                value={draft.assigneeActorId ?? ""}
                disabled={locked}
                onChange={(e) =>
                  change({ assigneeActorId: e.target.value || null })
                }
              >
                <option value="">{tr("미배정")}</option>
                {draft.assigneeActorId &&
                  !members.some((m) => m.actorId === draft.assigneeActorId) && (
                    <option value={draft.assigneeActorId}>
                      {tr("현재 담당자 · 구성원 확인 필요")}
                    </option>
                  )}
                {members.map((person) => (
                  <option key={person.actorId} value={person.actorId}>
                    {person.label} · {tr(jobRoleLabels[person.jobRole])}
                  </option>
                ))}
              </select>
              <label htmlFor="edit-basic-air-date">{tr("방송 일자")}</label>
              <Input
                id="edit-basic-air-date"
                type="date"
                value={draft.airDate ?? ""}
                min="0001-01-01"
                max="9999-12-31"
                disabled={locked}
                aria-describedby="edit-schedule-note"
                onChange={(e) =>
                  change({
                    airDate: e.target.value || null,
                    ...(!e.target.value ? { airTime: null } : {}),
                  })
                }
              />
              <p id="edit-schedule-note" className="basic-info-note">
                {tr("비워 두면 일자 미정으로 표시합니다.")}
              </p>
              <label htmlFor="edit-basic-cue-time">{tr("방송 시간")}</label>
              <Input
                id="edit-basic-cue-time"
                type="time"
                value={draft.airTime ?? ""}
                disabled={locked || !draft.airDate}
                onChange={(e) => change({ airTime: e.target.value || null })}
              />
            </>
          )}
          {changed && !body && (
            <p role="alert" className="basic-info-error">
              {tr("회차명과 방송 일자·시간을 확인하세요.")}
            </p>
          )}
          {(error || write.error) && (
            <p role="alert" className="basic-info-error">
              {write.conflict
                ? tr(
                    "다른 사용자가 수정했습니다. 최신 정보를 확인한 뒤 변경 내용을 다시 검토하세요.",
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
              {tr("최신 기본 정보 다시 확인")}
            </Button>
          )}
          <DialogFooter>
            {write.pending ? (
              <>
                <Button
                  type="button"
                  disabled={write.busy || !allowed}
                  onClick={() => void writer.recover().then(accept)}
                >
                  {tr("저장 결과 확인")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={write.busy || !allowed}
                  onClick={() => void writer.retry().then(accept)}
                >
                  {tr("같은 저장 요청 재시도")}
                </Button>
              </>
            ) : (
              <>
                <Button type="button" variant="outline" onClick={close}>
                  {tr("취소")}
                </Button>
                <Button
                  type="submit"
                  disabled={locked || !body || !!error || !!write.conflict}
                >
                  {tr("저장")}
                </Button>
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
