import { Link } from "@tanstack/react-router";
import { ArrowUpRight, MessageSquare, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Status } from "../../components/ui";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { formatLocale, tr, useLocale } from "../../i18n";
import { people } from "../../model";
import { useMock } from "../../state";
import { CueEditing } from "../cuesheet/CueEditing";
import { CueItemEditor } from "../cuesheet/CueItemEditor";
import { canDesignUsage, canInputUsage } from "../graphic-editor/graphic-usage";
import { htmlEditorPath } from "../html-editor/html-graphic-document";
import { UsagePreview } from "../library/UsagePreview";
import { type Cue, cuePath, usePrograms } from "../program/program-data";
import { useCommunication } from "./communication";
import {
  contentChanged,
  type DesignTask,
  finished,
  personName,
  resultEntries,
  reviewStamp,
  taskNeedsReview,
  taskTarget,
} from "./communication-model";

const drafts = new Map<
  string,
  { body: string; assigneeId: string; due: string }
>();
const comments = new Map<string, string>();

export function RequestComposer({
  cue,
  selection,
  defaultBody = "",
  readBody,
}: {
  cue: Cue;
  selection: string;
  defaultBody?: string;
  readBody?: () => string;
}) {
  useLocale();
  const { person, workspace } = useMock();
  const { execute, error } = useCommunication();
  const key = `${workspace.id}:${person.id}:${cue.id}:${selection}`;
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(
    () => drafts.get(key) ?? { body: defaultBody, assigneeId: "", due: "" },
  );
  const [sent, setSent] = useState(false);
  const entry = cue.entries.find((e) => e.id === selection);
  const section = cue.sections?.find(
    (s) => s.id === (entry?.sectionId ?? selection),
  );
  const change = (patch: Partial<typeof form>) => {
    const next = { ...form, ...patch };
    setForm(next);
    drafts.set(key, next);
  };
  if (!canInputUsage(person) || cue.archivedAt) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (value && !drafts.has(key))
          setForm({
            body: readBody?.() ?? defaultBody,
            assigneeId: "",
            due: "",
          });
        setOpen(value);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <Plus size={14} />
          {tr("디자인 요청 보내기")}
        </Button>
      </DialogTrigger>
      {sent && (
        <span role="status" className="comm-hint">
          {tr("요청을 보냈습니다.")}
        </span>
      )}
      <DialogContent className="comm-compose">
        <DialogHeader>
          <DialogTitle>{tr("디자인 요청")}</DialogTitle>
          <DialogDescription>
            {cue.program} · {cue.title} · {section?.title}
            {entry ? ` · ${entry.headline || "그래픽"}` : ""}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (
              execute({
                type: "request",
                cueId: cue.id,
                sectionId: section?.id,
                entryId: entry?.id,
                ...form,
              })
            ) {
              drafts.delete(key);
              setOpen(false);
              setSent(true);
            }
          }}
        >
          <label htmlFor="request-body">{tr("요청 내용")}</label>
          <textarea
            id="request-body"
            required
            maxLength={2000}
            rows={5}
            value={form.body}
            onChange={(e) => change({ body: e.target.value })}
            placeholder={tr(
              "어떤 그래픽이 필요하거나, 무엇을 수정하면 될까요?",
            )}
          />
          <details>
            <summary>{tr("담당자·마감 지정")}</summary>
            <label htmlFor="request-assignee">{tr("담당자")}</label>
            <select
              id="request-assignee"
              value={form.assigneeId}
              onChange={(e) => change({ assigneeId: e.target.value })}
            >
              <option value="">{tr("디자인팀 대기")}</option>
              {people.filter(canDesignUsage).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <label htmlFor="request-due">{tr("작업 마감")}</label>
            <Input
              id="request-due"
              type="datetime-local"
              value={form.due}
              onChange={(e) => change({ due: e.target.value })}
            />
          </details>
          {error && <p role="alert">{tr(error)}</p>}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
            >
              {tr("취소")}
            </Button>
            <Button type="submit" disabled={!form.body.trim()}>
              {tr("요청 보내기")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CueRequests({
  cue,
  selection,
  readBody,
}: {
  cue: Cue;
  selection: string;
  readBody?: () => string;
}) {
  useLocale();
  const { tasks } = useCommunication();
  const [opened, setOpened] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const entry = cue.entries.find((e) => e.id === selection);
  const section = cue.sections?.find((s) => s.id === selection);
  const related = tasks.filter(
    (t) =>
      t.cueId === cue.id &&
      (t.entryId === selection ||
        t.sectionId === selection ||
        (entry && !t.entryId && t.sectionId === entry.sectionId)),
  );
  const active = related.find((t) => t.id === opened);
  return (
    <section className="cue-requests" aria-label={tr("관련 디자인 요청")}>
      <div className="comm-section-title">
        <h3>
          <MessageSquare size={15} />
          {tr("디자인 요청")}
        </h3>
        <RequestComposer
          key={selection}
          cue={cue}
          selection={selection}
          defaultBody={section?.task ?? ""}
          readBody={readBody}
        />
      </div>
      {related.map((task) => (
        <button
          type="button"
          key={task.id}
          className="comm-task-link"
          onClick={(event) => {
            opener.current = event.currentTarget;
            setOpened(task.id);
          }}
        >
          <span>{task.body}</span>
          <Status>
            {taskNeedsReview(cue, task) ? tr("재확인 필요") : task.status}
          </Status>
        </button>
      ))}
      <Dialog
        open={!!active}
        onOpenChange={(value) => {
          if (!value) setOpened(null);
        }}
      >
        <DialogContent
          className="comm-detail"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            opener.current?.focus({ preventScroll: true });
          }}
        >
          <DialogHeader>
            <DialogTitle>{tr("디자인 요청")}</DialogTitle>
            <DialogDescription>{cue.title}</DialogDescription>
          </DialogHeader>
          {active && <TaskDetail key={active.id} task={active} />}
        </DialogContent>
      </Dialog>
    </section>
  );
}

export function TaskDetail({ task }: { task: DesignTask }) {
  useLocale();
  const { data } = usePrograms();
  const { person, workspace } = useMock();
  const { execute, error, events, read } = useCommunication();
  const cue = data.cues.find((c) => c.id === task.cueId);
  const key = `${workspace.id}:${person.id}:${task.id}`;
  const [comment, setComment] = useState(() => comments.get(key) ?? "");
  const [checked, setChecked] = useState("");
  const [target, setTarget] = useState(task.entryId ?? "");
  const unread = events
    .filter((e) => e.targetId === task.id && !read.includes(e.id))
    .map((e) => e.id)
    .join(",");
  useEffect(() => {
    if (unread) execute({ type: "read", eventIds: unread.split(",") });
  }, [unread, execute]);
  if (!cue) return <p role="alert">{tr("큐시트를 찾을 수 없습니다.")}</p>;
  const reviewer =
    canInputUsage(person) &&
    (task.authorId === person.id ||
      cue.owner === person.name ||
      person.roles.includes("admin"));
  const designer = canDesignUsage(person) && task.assigneeId === person.id;
  const candidates = cue.entries.filter(
    (e) =>
      e.ref.kind !== "html" &&
      (task.entryId ? e.id === task.entryId : e.sectionId === task.sectionId),
  );
  const entry = candidates.find((e) => e.id === target) ?? candidates[0];
  const htmlTarget = cue.entries.find(
    (e) =>
      e.ref.kind === "html" &&
      (task.entryId ? e.id === task.entryId : e.sectionId === task.sectionId),
  );
  const writable = !cue.archivedAt;
  const missing = !taskTarget(cue, task);
  let results: Cue["entries"] = [],
    resultError = "";
  if (task.result && task.status === "확인 요청") {
    try {
      results = resultEntries(data, cue, task.result);
    } catch (cause) {
      resultError =
        cause instanceof Error ? cause.message : "결과를 확인할 수 없습니다.";
    }
  }
  const stale = taskNeedsReview(cue, task);
  const stamp = reviewStamp(cue, task);
  const action = (type: "start" | "cancel" | "recheck") =>
    execute({ type, targetId: task.id, revision: task.revision });
  const changeComment = (value: string) => {
    setComment(value);
    comments.set(key, value);
  };
  return (
    <div className="comm-task-detail">
      <div className="comm-context">
        <Status>{stale ? tr("재확인 필요") : task.status}</Status>
        <span>
          {cue.program} ·{" "}
          {cue.sections?.find((s) => s.id === task.sectionId)?.title ??
            tr("삭제된 섹션")}
        </span>
        <Link
          to={cuePath(cue.id)}
          search={{
            selection: task.entryId ?? task.sectionId,
            request: task.id,
          }}
          className="quiet-link"
        >
          {tr("큐시트에서 보기 ")}
          <ArrowUpRight size={14} />
        </Link>
      </div>
      <h3>{task.title}</h3>
      <p className="comm-body">{task.body}</p>
      <div className="comm-meta">
        <span>
          {tr("요청 {{value0}}", { value0: personName(task.authorId) })}
        </span>
        <span>
          {tr("담당 {{value0}}", { value0: personName(task.assigneeId) })}
        </span>
        <span>
          {task.due
            ? tr("마감 {{value0}}", { value0: task.due.replace("T", " ") })
            : tr("마감 미지정")}
        </span>
      </div>
      {missing && (
        <p role="alert">
          {tr("요청 대상이 삭제되었습니다. 요청 기록은 유지됩니다.")}
        </p>
      )}
      {writable &&
        task.status === "요청됨" &&
        !missing &&
        canDesignUsage(person) &&
        (!task.assigneeId || designer) && (
          <Button onClick={() => action("start")}>{tr("맡아서 시작")}</Button>
        )}
      {writable && task.status === "작업 중" && designer && !missing && (
        <div className="comm-result">
          <h4>{tr("제출할 그래픽")}</h4>
          {candidates.length ? (
            <>
              <label htmlFor="delivery-entry">{tr("대상 그래픽")}</label>
              <select
                id="delivery-entry"
                value={entry?.id ?? ""}
                onChange={(e) => setTarget(e.target.value)}
              >
                {candidates.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.headline || tr("문구 미입력")}
                  </option>
                ))}
              </select>
              {entry && (
                <CueEditing key={`${task.id}:${entry.id}`} cue={cue}>
                  <CueItemEditor
                    cue={cue}
                    entry={entry}
                    draftEntry={entry}
                    onApplied={() => undefined}
                    delivery={{
                      id: `${task.id}:${task.resultId ?? "initial"}`,
                      section: !task.entryId,
                      source: task.result,
                      validate: (session) => {
                        resultEntries(data, cue, session);
                      },
                      onSubmit: (result) =>
                        !!execute({
                          type: "submit",
                          targetId: task.id,
                          revision: task.revision,
                          result,
                        }),
                    }}
                  />
                </CueEditing>
              )}
            </>
          ) : htmlTarget ? (
            <p>
              {tr("HTML 그래픽 디자인은 원본 에디터에서 수정하세요.")}{" "}
              <Link
                className="quiet-link"
                to={htmlEditorPath(htmlTarget.ref.graphicId)}
                search={{ cue: cue.id, fromCueWork: htmlTarget.id }}
              >
                {tr("HTML 원본 열기")}
              </Link>
            </p>
          ) : (
            <p>
              {tr(
                "큐시트의 요청 섹션에 그래픽을 담은 뒤 결과를 제출해 주세요.",
              )}
            </p>
          )}
        </div>
      )}
      {task.status === "확인 요청" && (
        <div className="comm-result">
          <h4>{tr("현재 방송 내용으로 결과 확인")}</h4>
          {results.map((e) => (
            <UsagePreview key={e.id} entry={e} title={cue.program} />
          ))}
          {resultError && <p role="alert">{resultError}</p>}
          {contentChanged(cue, task) && (
            <label className="comm-check">
              <input
                type="checkbox"
                checked={checked === stamp}
                onChange={(e) => setChecked(e.target.checked ? stamp : "")}
              />
              {tr("요청 이후 바뀐 문구·사진으로 결과를 확인했습니다.")}
            </label>
          )}
          {writable && reviewer && (
            <Button
              disabled={
                !!resultError ||
                (contentChanged(cue, task) && checked !== stamp)
              }
              onClick={() =>
                execute({
                  type: "apply",
                  targetId: task.id,
                  revision: task.revision,
                  stamp,
                })
              }
            >
              {tr("큐시트에 적용")}
            </Button>
          )}
        </div>
      )}
      {task.status === "반영 완료" && (
        <div className="comm-result">
          <h4>
            {stale
              ? tr("내용 변경 후 재확인 필요")
              : tr("큐시트에 반영되었습니다")}
          </h4>
          {task.applied?.map((previous) => {
            const now = cue.entries.find((e) => e.id === previous.id);
            return now ? (
              <UsagePreview key={now.id} entry={now} title={cue.program} />
            ) : (
              <p key={previous.id}>{tr("적용했던 항목이 삭제되었습니다.")}</p>
            );
          })}
          {stale && reviewer && writable && (
            <Button onClick={() => action("recheck")}>
              {tr("변경된 항목 확인 완료")}
            </Button>
          )}
        </div>
      )}
      <ol className="comm-messages" aria-label={tr("요청 대화")}>
        {task.messages.map((m) => (
          <li key={m.id} className={m.system ? "system" : ""}>
            <small>
              {personName(m.authorId)} ·{" "}
              {new Date(m.at).toLocaleString(formatLocale())}
            </small>
            <p className="comm-body">{m.body}</p>
          </li>
        ))}
      </ol>
      {writable && (reviewer || designer || task.authorId === person.id) && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (
              execute({
                type: "comment",
                targetId: task.id,
                revision: task.revision,
                body: comment,
              })
            )
              changeComment("");
          }}
        >
          <label htmlFor="task-comment">{tr("댓글")}</label>
          <textarea
            id="task-comment"
            rows={3}
            maxLength={4000}
            value={comment}
            onChange={(e) => changeComment(e.target.value)}
            placeholder={
              task.status === "확인 요청" && reviewer
                ? tr("수정할 내용이나 의견을 적어 주세요.")
                : tr("의견을 남겨 주세요.")
            }
          />
          <div className="comm-actions">
            {reviewer && task.status === "확인 요청" && (
              <Button
                type="button"
                variant="outline"
                disabled={!comment.trim()}
                onClick={() => {
                  if (
                    execute({
                      type: "revise",
                      targetId: task.id,
                      revision: task.revision,
                      body: comment,
                    })
                  )
                    changeComment("");
                }}
              >
                {tr("수정 요청")}
              </Button>
            )}
            <Button type="submit" variant="outline" disabled={!comment.trim()}>
              {tr("댓글 보내기")}
            </Button>
          </div>
        </form>
      )}
      {error && <p role="alert">{tr(error)}</p>}
      {writable && reviewer && !finished(task) && (
        <details className="comm-cancel">
          <summary>{tr("요청 관리")}</summary>
          <Button variant="outline" onClick={() => action("cancel")}>
            {tr("요청 취소")}
          </Button>
        </details>
      )}
    </div>
  );
}
