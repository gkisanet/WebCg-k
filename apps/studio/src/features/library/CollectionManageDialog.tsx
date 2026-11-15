import { useRef, useState } from "react";
import { canEditBasicInfo } from "../../components/basic-info";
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
import { broadcastOutlets, type Item } from "../../model";
import { useMock } from "../../state";
import { themeLabel, usePrograms } from "../program/program-data";
import {
  archiveIssue,
  type CopyInfo,
  copyIssue,
  duplicateItem,
  type ManagedCollection,
  type ManagementAction,
  managedItem,
  setItemArchived,
} from "./collection-management";

const drafts = new Map<string, CopyInfo>();
export function CollectionManageDialog({
  page,
  id,
  action,
  onClose,
  onRestoreFocus,
  onComplete,
}: {
  page: ManagedCollection;
  id: string;
  action: ManagementAction;
  onClose: () => void;
  onRestoreFocus: () => void;
  onComplete: (item: Item, action: ManagementAction) => void;
}) {
  useLocale();
  const { data, update } = usePrograms();
  const { person, workspace } = useMock();
  const source = managedItem(data, page, id);
  const key = `${workspace.id}:${person.id}:${page}:${id}`;
  const [draft, setDraft] = useState<CopyInfo>(
    () =>
      drafts.get(key) ?? {
        title: `${source?.title ?? ""} · 복사본`.slice(0, 160),
        broadcastDate: "",
        cueTime: "",
        outlet:
          data.projects.find((project) => project.id === id)?.outlet ?? "1TV",
      },
  );
  const submitted = useRef(false);
  if (!source || !canEditBasicInfo(page, person)) return null;
  const copying = action === "duplicate";
  const label = page === "cuesheets" ? "큐시트" : "송출 프로젝트";
  const title = copying
    ? `${label} 복제`
    : action === "archive"
      ? `${label} 보관`
      : `${label} 복원`;
  const issue = copying
    ? copyIssue(page, draft)
    : action === "archive"
      ? archiveIssue(data, page, id)
      : null;
  const cue = data.cues.find((cue) => cue.id === id);
  const project = data.projects.find((project) => project.id === id);
  const change = (patch: Partial<CopyInfo>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    drafts.set(key, next);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="resource-create-dialog collection-manage-dialog"
        onEscapeKeyDown={(event) => event.stopPropagation()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!submitted.current || !copying) onRestoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{source.title}</DialogDescription>
        </DialogHeader>
        <form
          className="resource-create-form management-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (issue || submitted.current) return;
            // Validate against the current workspace before scheduling the same change in the store.
            const preview = structuredClone(data);
            const result = copying
              ? duplicateItem(preview, page, id, draft, person)
              : setItemArchived(preview, page, id, action === "archive", person)
                ? managedItem(preview, page, id)
                : null;
            if (!result) return;
            submitted.current = true;
            update((state) => {
              if (copying) {
                if (page === "cuesheets") {
                  const copy = preview.cues.find((cue) => cue.id === result.id);
                  if (copy) state.cues.unshift(copy);
                } else {
                  const copy = preview.projects.find(
                    (project) => project.id === result.id,
                  );
                  if (copy) state.projects.unshift(copy);
                }
              } else
                setItemArchived(state, page, id, action === "archive", person);
            });
            if (copying) drafts.delete(key);
            onComplete(result, action);
            onClose();
          }}
        >
          <div className="resource-create-form management-fields">
            {copying ? (
              <>
                <label htmlFor="copy-title">
                  {page === "cuesheets" ? tr("회차명") : tr("프로젝트명")}
                </label>
                <Input
                  id="copy-title"
                  value={draft.title}
                  required
                  maxLength={160}
                  onChange={(event) => change({ title: event.target.value })}
                />
                <label htmlFor="copy-date">{tr("방송 일자")}</label>
                <Input
                  id="copy-date"
                  type="date"
                  min="0001-01-01"
                  max="9999-12-31"
                  value={draft.broadcastDate}
                  onChange={(event) =>
                    change({
                      broadcastDate: event.target.value,
                      ...(!event.target.value ? { cueTime: "" } : {}),
                    })
                  }
                />
                {page === "cuesheets" ? (
                  <>
                    <label htmlFor="copy-time">{tr("방송 시간")}</label>
                    <Input
                      id="copy-time"
                      type="time"
                      value={draft.cueTime}
                      disabled={!draft.broadcastDate}
                      onChange={(event) =>
                        change({ cueTime: event.target.value })
                      }
                    />
                  </>
                ) : (
                  <>
                    <label htmlFor="copy-outlet">{tr("송출매체")}</label>
                    <select
                      id="copy-outlet"
                      value={draft.outlet}
                      onChange={(event) =>
                        change({ outlet: event.target.value })
                      }
                    >
                      {broadcastOutlets.map((outlet) => (
                        <option key={outlet}>{outlet}</option>
                      ))}
                    </select>
                  </>
                )}
                <div className="copy-summary">
                  <strong>
                    {source.program} ·{" "}
                    {themeLabel(
                      data,
                      cue?.theme ?? project?.source?.theme ?? null,
                    )}
                  </strong>
                  <p>
                    {cue
                      ? tr(
                          "문구·이미지·순서와 적용된 디자인을 가져옵니다. 작업 상태와 디자인 요청은 새로 시작합니다.",
                        )
                      : tr(
                          "연결된 큐시트와 적용된 내용을 그대로 가져오며, 준비 중 상태로 시작합니다.",
                        )}
                  </p>
                  {project && (
                    <p>
                      {tr("연결 큐시트: {{value0}} · 송출 시간: {{value1}}", {
                        value0: project.source?.cueTitle ?? tr("없음"),
                        value1: project.time,
                      })}
                    </p>
                  )}
                  <p>
                    {tr(
                      "담당자: {{value0}} · 방송 일자를 비워 두면 미정으로 만듭니다.",
                      { value0: person.name },
                    )}
                  </p>
                </div>
              </>
            ) : (
              <p className="management-explanation">
                {action === "archive"
                  ? tr(
                      "기본 목록과 내 작업에서 제외하고 보관함으로 옮깁니다. 내용과 연결된 송출 프로젝트는 유지되며 언제든 복원할 수 있습니다.",
                    )
                  : tr(
                      "보관함에서 사용 중 목록으로 되돌립니다. 기존 내용·방송 일자·작업 상태를 유지합니다.",
                    )}
              </p>
            )}
            {issue && (
              <p role="alert" className="management-error">
                {tr(issue)}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {tr("취소")}
            </Button>
            <Button type="submit" disabled={!!issue}>
              {copying
                ? tr("복제 만들기")
                : action === "archive"
                  ? tr("보관하기")
                  : tr("복원하기")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
