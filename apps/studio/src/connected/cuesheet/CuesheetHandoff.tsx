import { useBlocker, useLocation } from "@tanstack/react-router";
import {
  canonicalJson,
  type HandoffAttachment,
  handoffStatus,
  isCuesheetSection,
  type SectionWorkflow,
  type WorkflowCatalog,
  type WorkflowStage,
  workflowLabels,
} from "@webcg/contracts";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { tr, useLocale } from "../../i18n";
import { type CuesheetRecord, RequestError } from "../../services/api";
import { CuesheetWrite } from "../../services/cuesheet-write";
import { HandoffSubmission } from "../communication/HandoffSubmission";
import { useWorkspaceApi } from "../context";
import { CuePhoto, PhotoPicker } from "./CuesheetImageField";
import {
  canReviewSubmission,
  handoffMessage,
  preparationStages,
  readyForSubmission,
  stepStatus,
} from "./cuesheet-handoff";
import { containingSection } from "./cuesheet-library";
import "../communication/handoff.css";

export function CuesheetHandoff({
  record,
  selected,
  dirty,
}: {
  record: CuesheetRecord;
  selected: string;
  dirty: boolean;
}) {
  useLocale();
  const api = useWorkspaceApi();
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const allowed = api.allowed();
  const [catalog, setCatalog] = useState<WorkflowCatalog | null>(null);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [edit, setEdit] = useState<{
    section: SectionWorkflow;
    revision: number;
  } | null>(null);
  const path = `/cuesheets/${record.cuesheet.id}/workflow`;
  const search = useLocation({ select: (l) => l.searchStr });
  const deepLink = new URLSearchParams(search).get("section");
  const openedLink = useRef<string | null>(null);
  const sectionId = containingSection(record, selected);
  useEffect(() => {
    void attempt;
    void record.cuesheet.revision;
    if (!allowed) return;
    const abort = new AbortController();
    let running = false;
    const read = async () => {
      if (running) return;
      running = true;
      try {
        const value = await api.request<WorkflowCatalog>(path, {
          signal: abort.signal,
        });
        if (!abort.signal.aborted) {
          setCatalog(value);
          setError("");
        }
      } catch (e) {
        if (!abort.signal.aborted) {
          setError(handoffMessage(e));
          if (e instanceof RequestError && e.status === 403) {
            setCatalog(null);
            setEdit(null);
            void api.session.refreshAccess().catch(() => {});
          }
        }
      } finally {
        running = false;
      }
    };
    void read();
    const timer = setInterval(() => void read(), 15000);
    return () => {
      abort.abort();
      clearInterval(timer);
    };
  }, [api, allowed, path, record.cuesheet.revision, attempt]);
  useEffect(() => {
    if (!deepLink || !catalog || openedLink.current === deepLink) return;
    const found = catalog.sections.find((s) => s.sectionId === deepLink);
    openedLink.current = deepLink;
    if (found) setEdit({ section: found, revision: catalog.cuesheetRevision });
    else
      setError(
        "알림의 섹션이 삭제되었거나 이동했습니다. 큐시트 최신본을 확인하세요.",
      );
  }, [catalog, deepLink]);
  const current = catalog?.sections.find((s) => s.sectionId === sectionId);
  const title = (id: string) =>
    record.items.find((i) => i.id === id && isCuesheetSection(i))?.title ??
    "섹션";
  return (
    <>
      <section className="handoff-strip" aria-label={tr("섹션 업무 인계")}>
        <span>
          {current
            ? `${title(current.sectionId)} · ${handoffStatus(current.handoff)}`
            : tr("섹션을 선택해 의뢰·검토 상태를 확인하세요.")}
        </span>
        {current && (
          <Button
            size="sm"
            variant="outline"
            disabled={!allowed || !!error}
            onClick={() =>
              setEdit({
                section: current,
                revision: catalog?.cuesheetRevision ?? record.cuesheet.revision,
              })
            }
          >
            {tr("의뢰·검토")}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={!allowed}
          onClick={() => retry((n) => n + 1)}
        >
          {tr("현황 새로고침")}
        </Button>
        {error && <p role="alert">{tr(error)}</p>}
      </section>
      {edit && (
        <HandoffDialog
          key={edit.section.sectionId}
          initial={edit}
          record={record}
          dirty={dirty}
          title={title(edit.section.sectionId)}
          close={() => setEdit(null)}
          saved={setCatalog}
        />
      )}
    </>
  );
}

function HandoffDialog({
  initial,
  record,
  dirty: sourceDirty,
  title,
  close,
  saved,
}: {
  initial: { section: SectionWorkflow; revision: number };
  record: CuesheetRecord;
  dirty: boolean;
  title: string;
  close: () => void;
  saved: (value: WorkflowCatalog) => void;
}) {
  useLocale();
  const api = useWorkspaceApi();
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const writer = useMemo(
    () => new CuesheetWrite<WorkflowCatalog>(api, handoffMessage),
    [api],
  );
  const write = useSyncExternalStore(writer.subscribe, writer.snapshot);
  const submittedAction = useRef<string | null>(null);
  const [base, setBase] = useState(initial);
  const [body, setBody] = useState(initial.section.handoff?.body ?? "");
  const [attachments, setAttachments] = useState<HandoffAttachment[]>(
    initial.section.handoff?.attachments ?? [],
  );
  const [comment, setComment] = useState("");
  const [remote, setRemote] = useState<typeof initial | null>(null);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState("");
  const [deleted, setDeleted] = useState(false);
  const [picker, setPicker] = useState(false);
  const [notice, setNotice] = useState("");
  const section = base.section,
    work = section.handoff;
  const edited =
    body !== (work?.body ?? "") ||
    canonicalJson(attachments) !== canonicalJson(work?.attachments ?? []);
  const pending = !!write.pending;
  const canEdit = api.allowed("cuesheet.edit");
  const mismatched = base.revision !== record.cuesheet.revision;
  const disabled =
    !canEdit ||
    pending ||
    reading ||
    sourceDirty ||
    mismatched ||
    deleted ||
    picker ||
    !!remote ||
    !!write.conflict;
  const designer =
    api.session
      .snapshot()
      .access?.workspaces.find((w) => w.id === api.workspace)?.jobRole ===
    "designer";
  const workflowPath = `/cuesheets/${record.cuesheet.id}/workflow`;
  const leave = () => {
    if (pending || reading || picker) return;
    if (
      (edited || comment.trim()) &&
      !window.confirm(
        "저장하지 않은 의뢰 내용이나 검토 의견을 버리고 닫으시겠습니까?",
      )
    )
      return;
    close();
  };
  useBlocker({
    shouldBlockFn: () =>
      (edited || pending || !!comment.trim()) &&
      !window.confirm(
        "저장하지 않은 의뢰 또는 확인 중인 요청이 있습니다. 화면을 떠나시겠습니까?",
      ),
    enableBeforeUnload: edited || pending || !!comment.trim(),
  });
  const adopt = (value: typeof initial, keep: boolean) => {
    setBase(value);
    setRemote(null);
    writer.clearError();
    setReadError("");
    if (!keep) {
      setBody(value.section.handoff?.body ?? "");
      setAttachments(value.section.handoff?.attachments ?? []);
    }
    setNotice("최신 현황을 확인했습니다. 필요한 조작을 다시 선택하세요.");
  };
  const refresh = async () => {
    if (reading || pending || !api.allowed()) return;
    setReading(true);
    setReadError("");
    try {
      const value = await api.request<WorkflowCatalog>(workflowPath);
      saved(value);
      const next = value.sections.find(
        (s) => s.sectionId === section.sectionId,
      );
      if (!next) {
        setDeleted(true);
        setReadError(
          "섹션이 삭제되었습니다. 입력을 보관한 뒤 창을 닫아 주세요.",
        );
        return;
      }
      setRemote({ section: next, revision: value.cuesheetRevision });
    } catch (e) {
      setReadError(handoffMessage(e));
      if (e instanceof RequestError && e.status === 403)
        void api.session.refreshAccess().catch(() => {});
    } finally {
      setReading(false);
    }
  };
  const accept = (value: WorkflowCatalog | null) => {
    if (!value) return;
    const next = value.sections.find((s) => s.sectionId === section.sectionId);
    if (!next) return;
    setBase({ section: next, revision: value.cuesheetRevision });
    setBody(next.handoff?.body ?? "");
    setAttachments(next.handoff?.attachments ?? []);
    if (submittedAction.current === "review") setComment("");
    submittedAction.current = null;
    setRemote(null);
    saved(value);
    setNotice("업무 인계 상태를 저장했습니다.");
  };
  const handoff = (command: Record<string, unknown>) => {
    if (disabled || (command.action !== "request" && edited)) return;
    setNotice("");
    submittedAction.current = String(command.action);
    void writer
      .execute(
        `${workflowPath}/${section.sectionId}/handoff`,
        "PUT",
        {
          expectedRevision: work?.revision ?? 0,
          fingerprint: section.fingerprint,
          ...command,
        },
        "cuesheet.handoff",
      )
      .then(accept);
  };
  const stage = (name: WorkflowStage, state: "working" | "done") => {
    if (disabled || edited) return;
    setNotice("");
    submittedAction.current = "stage";
    void writer
      .execute(
        `${workflowPath}/${section.sectionId}/${name}`,
        "PUT",
        {
          expectedRevision: section.steps[name]?.revision ?? 0,
          fingerprint: section.fingerprint,
          state,
        },
        "cuesheet.workflow",
      )
      .then(accept);
  };
  return (
    <Dialog
      open={api.allowed()}
      onOpenChange={(open) => {
        if (!open) leave();
      }}
    >
      <DialogContent
        className="handoff-dialog"
        showCloseButton={!pending && !reading && !picker}
        onEscapeKeyDown={(e) => {
          if (pending || reading || picker) e.preventDefault();
        }}
        onPointerDownOutside={(e) => {
          if (pending || reading || picker) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {tr("{{value0}} · 의뢰·검토", { value0: title })}
          </DialogTitle>
          <DialogDescription>
            {tr(
              "같은 워크스페이스의 디자이너 전체에게 의뢰를 전달합니다. 제작 확인과 실제 송출 준비는 별도로 확인합니다.",
            )}
          </DialogDescription>
        </DialogHeader>
        {(sourceDirty || mismatched) && (
          <p role="alert">
            {sourceDirty
              ? tr("큐시트의 미저장 입력을 먼저 저장해 주세요.")
              : tr(
                  "열어 둔 큐시트와 저장된 자료의 버전이 다릅니다. 창을 닫고 큐시트 최신본을 확인하세요.",
                )}
          </p>
        )}
        {notice && <p role="status">{tr(notice)}</p>}
        {(write.error || readError) && (
          <p role="alert">{readError || write.error}</p>
        )}
        {pending && (
          <Button
            disabled={write.busy || !canEdit}
            onClick={() => void writer.retry().then(accept)}
          >
            {tr("동일 요청 재시도")}
          </Button>
        )}
        <div className="handoff-toolbar">
          <strong>{handoffStatus(work)}</strong>
          <Button
            variant="outline"
            size="sm"
            disabled={pending || reading}
            onClick={() => void refresh()}
          >
            {tr("최신 현황 비교")}
          </Button>
        </div>
        {remote && (
          <section
            className="handoff-conflict"
            aria-label={tr("의뢰 변경 비교")}
          >
            <h3>{tr("최신 의뢰와 비교")}</h3>
            <p>
              {tr("최신 상태: {{value0}} · 담당{{value1}}{{value2}}", {
                value0: handoffStatus(remote.section.handoff),
                value1: " ",
                value2: remote.section.handoff?.assignee?.label ?? tr("미정"),
              })}
            </p>
            <p className="handoff-body">
              {remote.section.handoff?.body || tr("등록된 의뢰 없음")}
            </p>
            <p>
              {tr("최신 첨부:{{value0}}{{value1}}", {
                value0: " ",
                value1:
                  remote.section.handoff?.attachments
                    .map((a) => a.name)
                    .join(", ") || tr("없음"),
              })}
            </p>
            <Button variant="outline" onClick={() => adopt(remote, false)}>
              {tr("최신 의뢰 사용")}
            </Button>
            {edited && (
              <Button onClick={() => adopt(remote, true)}>
                {tr("내 의뢰 유지하고 최신 기준 사용")}
              </Button>
            )}
          </section>
        )}
        <section className="handoff-request" aria-label={tr("의뢰 작성")}>
          <label htmlFor="handoff-body">{tr("필요한 작업·전달사항")}</label>
          <textarea
            id="handoff-body"
            rows={5}
            maxLength={10000}
            value={body}
            disabled={!canEdit || pending || reading || picker}
            onChange={(e) => setBody(e.target.value)}
            placeholder={tr(
              "필요한 방송 그래픽, 사용할 문구와 제작 시 유의할 내용을 적어 주세요.",
            )}
          />
          <div className="handoff-attachments">
            {attachments.map((a) => (
              <div key={a.id}>
                <details>
                  <summary>{a.name}</summary>
                  <CuePhoto
                    api={api}
                    source={{ type: "asset", asset: a }}
                    label={a.name}
                  />
                </details>
                {canEdit && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending || reading || picker}
                    onClick={() =>
                      setAttachments((old) => old.filter((v) => v.id !== a.id))
                    }
                  >
                    {tr("{{value0}} 첨부 제거", { value0: a.name })}
                  </Button>
                )}
              </div>
            ))}
          </div>
          {picker ? (
            <section aria-label={tr("의뢰 참고 이미지 선택")}>
              <PhotoPicker
                api={api}
                disabled={!canEdit || pending}
                apply={(asset) => {
                  setAttachments((old) =>
                    old.some((v) => v.id === asset.id)
                      ? old
                      : [
                          ...old,
                          {
                            id: asset.id,
                            revision: asset.revision,
                            name: asset.name,
                          },
                        ],
                  );
                  setPicker(false);
                }}
                cancel={() => setPicker(false)}
              />
            </section>
          ) : (
            <div className="handoff-toolbar">
              <Button
                variant="outline"
                disabled={
                  disabled ||
                  !api.allowed("asset.use") ||
                  attachments.length >= 12
                }
                onClick={() => setPicker(true)}
              >
                {tr("참고 이미지 첨부")}
              </Button>
              <Button
                disabled={disabled || !edited || !body.trim()}
                onClick={() =>
                  handoff({
                    action: "request",
                    body,
                    attachments: attachments.map(({ id, revision }) => ({
                      id,
                      revision,
                    })),
                  })
                }
              >
                {tr("의뢰 저장")}
              </Button>
            </div>
          )}
          {work?.delivery && (
            <p>
              {tr("디자이너 {{value0}}명에게 전달됨{{value1}}", {
                value0: work.delivery.recipientCount,
                value1:
                  work.delivery.recipientCount === 0
                    ? tr(" · 구성원의 직종 설정을 확인해 주세요.")
                    : "",
              })}
            </p>
          )}
        </section>
        <section aria-label={tr("작업 담당")}>
          <h3>{tr("작업 담당")}</h3>
          <p>{work?.assignee?.label ?? tr("아직 맡은 디자이너가 없습니다.")}</p>
          {designer && (
            <Button
              variant="outline"
              disabled={
                disabled ||
                edited ||
                !work?.body ||
                work.assignee?.id === api.owner
              }
              onClick={() => {
                if (
                  !work?.assignee ||
                  window.confirm(
                    `${work.assignee.label}님이 맡은 작업을 인계받으시겠습니까?`,
                  )
                )
                  handoff({ action: "claim" });
              }}
            >
              {work?.assignee && work.assignee.id !== api.owner
                ? tr("작업 인계받기")
                : tr("작업 맡기")}
            </Button>
          )}
        </section>
        <section aria-label={tr("제작 단계 확인")}>
          <h3>{tr("제작 단계 확인")}</h3>
          <p>{tr("저장한 자료를 확인한 뒤 완료로 표시하세요.")}</p>
          <div className="handoff-stages">
            {preparationStages.map((name) => (
              <div key={name}>
                <strong>
                  {tr(workflowLabels[name])} · {stepStatus(section, name)}
                </strong>
                <small>{section.steps[name]?.actor.label}</small>
                <div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={disabled || edited || !work?.body}
                    onClick={() => stage(name, "working")}
                  >
                    {tr("{{value0}} 진행 중", { value0: workflowLabels[name] })}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={
                      disabled ||
                      edited ||
                      !work?.body ||
                      stepStatus(section, name) === "완료" ||
                      (name === "finish" &&
                        ["graphics", "data"].some(
                          (s) =>
                            stepStatus(section, s as WorkflowStage) !== "완료",
                        ))
                    }
                    onClick={() => stage(name, "done")}
                  >
                    {tr("{{value0}} 완료", { value0: workflowLabels[name] })}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </section>
        <section aria-label={tr("제출과 검토")}>
          <h3>{tr("제출과 검토")}</h3>
          <Button
            disabled={disabled || edited || !readyForSubmission(section)}
            onClick={() => {
              if (
                window.confirm(
                  "현재 저장된 의뢰·그래픽·입력·보정을 검토용 제출본으로 고정하시겠습니까?",
                )
              )
                handoff({ action: "submit" });
            }}
          >
            {tr("검토 요청")}
          </Button>
          {work?.submission && (
            <HandoffSubmission
              key={work.submission.revision}
              api={api}
              submission={work.submission}
            />
          )}
          {work?.review && (
            <p>
              {tr("검토 의견 · {{value0}}:{{value1}}{{value2}} ({{value3}})", {
                value0: work.review.actor.label,
                value1: " ",
                value2: work.review.comment || tr("의견 없음"),
                value3:
                  work.review.decision === "approved"
                    ? tr("승인")
                    : tr("수정 요청"),
              })}
            </p>
          )}
          <label htmlFor="handoff-comment">{tr("검토 의견")}</label>
          <textarea
            id="handoff-comment"
            rows={3}
            value={comment}
            maxLength={2000}
            disabled={!canEdit || pending}
            onChange={(e) => setComment(e.target.value)}
          />
          <div className="handoff-toolbar">
            <Button
              disabled={disabled || edited || !canReviewSubmission(section)}
              onClick={() =>
                handoff({
                  action: "review",
                  submissionRevision: work?.submission?.revision,
                  decision: "approved",
                  comment,
                })
              }
            >
              {tr("제출본 승인")}
            </Button>
            <Button
              variant="outline"
              disabled={
                disabled ||
                edited ||
                !comment.trim() ||
                !canReviewSubmission(section)
              }
              onClick={() =>
                handoff({
                  action: "review",
                  submissionRevision: work?.submission?.revision,
                  decision: "changes",
                  comment,
                })
              }
            >
              {tr("수정 요청")}
            </Button>
          </div>
        </section>
        <Button
          variant="outline"
          disabled={pending || reading || picker}
          onClick={leave}
        >
          {tr("의뢰 창 닫기")}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
