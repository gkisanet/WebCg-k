import { useRef, useState } from "react";
import { ProgramInfoFields } from "../features/program/ProgramInfoFields";
import { usePrograms } from "../features/program/program-data";
import { tr, useLocale } from "../i18n";
import { broadcastOutlets, people, roleNames } from "../model";
import { useMock } from "../state";
import {
  type BasicInfo,
  basicInfo,
  basicInfoIssue,
  canEditBasicInfo,
  type EditableCollection,
  updateBasicInfo,
} from "./basic-info";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";

// Store only edited fields so another user's later changes to untouched fields survive.
const drafts = new Map<string, Partial<BasicInfo>>();

export function BasicInfoDialog({
  page,
  id,
  onClose,
  onRestoreFocus,
  onSaved,
}: {
  page: EditableCollection;
  id: string;
  onClose: () => void;
  onRestoreFocus: () => void;
  onSaved: (before: BasicInfo, after: BasicInfo) => void;
}) {
  useLocale();
  const { data, update } = usePrograms();
  const { person, workspace } = useMock();
  const key = `${workspace.id}:${person.id}:${page}:${id}`;
  const [patch, setPatch] = useState(() => drafts.get(key) ?? {});
  const submitted = useRef(false);
  const current = basicInfo(data, page, id);
  if (!current || !canEditBasicInfo(page, person)) return null;
  const live =
    page === "playout" &&
    data.projects.find((project) => project.id === id)?.status === "송출 중";
  const draft = {
    ...current,
    ...patch,
    ...(live ? { outlet: current.outlet } : {}),
  };
  const issue = basicInfoIssue(data, page, id, draft);
  const changed = Object.keys(draft).some(
    (key) => draft[key as keyof BasicInfo] !== current[key as keyof BasicInfo],
  );
  const change = (value: Partial<BasicInfo>) => {
    const next = { ...patch, ...value };
    setPatch(next);
    drafts.set(key, next);
  };
  const label =
    page === "programs"
      ? "프로그램"
      : page === "cuesheets"
        ? "큐시트"
        : "송출 프로젝트";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className={`resource-create-dialog basic-info-dialog${page === "programs" ? " program-form-dialog program-edit-dialog" : ""}`}
        onEscapeKeyDown={(event) => event.stopPropagation()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onRestoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {tr("{{value0}} 기본 정보 수정", { value0: label })}
          </DialogTitle>
          <DialogDescription>{current.title}</DialogDescription>
        </DialogHeader>
        <form
          className={`resource-create-form${page === "programs" ? " creative-form program-info-form" : ""}`}
          onSubmit={(event) => {
            event.preventDefault();
            if (issue || !changed || submitted.current) return;
            const appliedPatch = live
              ? { ...patch, outlet: current.outlet }
              : patch;
            submitted.current = true;
            update((state) => {
              updateBasicInfo(state, page, id, appliedPatch, person);
            });
            drafts.delete(key);
            onSaved(current, { ...draft, title: draft.title.trim() });
            onClose();
          }}
        >
          {page === "programs" ? (
            <ProgramInfoFields
              titleId="edit-basic-title"
              titleLabel={tr("프로그램명")}
              title={draft.title}
              onTitleChange={(title) => change({ title })}
              invalid={!!issue}
              describedBy={issue ? "program-basic-error" : undefined}
              assignee={{
                id: "edit-basic-owner",
                value: draft.owner,
                onChange: (owner) => change({ owner }),
                options: people.map((person) => ({
                  value: person.name,
                  label: `${person.name} · ${person.roles.map((role) => roleNames[role]).join(" / ")}`,
                })),
              }}
            />
          ) : (
            <>
              <label htmlFor="edit-basic-title">
                {page === "cuesheets" ? tr("회차명") : tr("프로젝트명")}
              </label>
              <Input
                id="edit-basic-title"
                value={draft.title}
                required
                maxLength={160}
                onChange={(event) => change({ title: event.target.value })}
              />
            </>
          )}
          {page === "cuesheets" && (
            <>
              <label htmlFor="edit-basic-owner">{tr("담당자")}</label>
              <select
                id="edit-basic-owner"
                value={draft.owner}
                onChange={(event) => change({ owner: event.target.value })}
              >
                {people.map((person) => (
                  <option key={person.id} value={person.name}>
                    {person.name} ·{" "}
                    {person.roles
                      .map((role) => tr(roleNames[role]))
                      .join(" / ")}
                  </option>
                ))}
              </select>
            </>
          )}
          {page !== "programs" && (
            <>
              <label htmlFor="edit-basic-air-date">{tr("방송 일자")}</label>
              <Input
                id="edit-basic-air-date"
                type="date"
                value={draft.airDate}
                min="0001-01-01"
                max="9999-12-31"
                aria-describedby="edit-schedule-note"
                onChange={(event) =>
                  change({
                    airDate: event.target.value,
                    ...(page === "cuesheets" && !event.target.value
                      ? { cueTime: "" }
                      : {}),
                  })
                }
              />
              <p id="edit-schedule-note" className="basic-info-note">
                {tr("비워 두면 일자 미정으로 표시합니다.")}
              </p>
            </>
          )}
          {page === "cuesheets" && (
            <>
              <label htmlFor="edit-basic-cue-time">{tr("방송 시간")}</label>
              <Input
                id="edit-basic-cue-time"
                type="time"
                value={draft.cueTime}
                disabled={!draft.airDate}
                onChange={(event) => change({ cueTime: event.target.value })}
              />
            </>
          )}
          {page === "playout" && (
            <>
              <label htmlFor="edit-basic-outlet">{tr("송출매체")}</label>
              <select
                id="edit-basic-outlet"
                value={draft.outlet}
                disabled={live}
                aria-describedby={live ? "edit-outlet-note" : undefined}
                onChange={(event) => change({ outlet: event.target.value })}
              >
                {broadcastOutlets.map((outlet) => (
                  <option key={outlet}>{outlet}</option>
                ))}
              </select>
              {live && (
                <p id="edit-outlet-note" className="basic-info-note">
                  {tr("송출 중에는 송출매체를 변경할 수 없습니다.")}
                </p>
              )}
              <fieldset className="basic-info-time">
                <legend>{tr("방송 예정 시간")}</legend>
                <div>
                  <label htmlFor="edit-basic-start">{tr("시작 시간")}</label>
                  <Input
                    id="edit-basic-start"
                    type="time"
                    value={draft.start}
                    onChange={(event) => change({ start: event.target.value })}
                  />
                </div>
                <div>
                  <label htmlFor="edit-basic-end">{tr("종료 시간")}</label>
                  <Input
                    id="edit-basic-end"
                    type="time"
                    value={draft.end}
                    onChange={(event) => change({ end: event.target.value })}
                  />
                </div>
              </fieldset>
              <p className="basic-info-note">
                {draft.start && draft.end && draft.end < draft.start
                  ? tr("종료 시간은 다음 날입니다.")
                  : tr("두 시간을 모두 비우면 미정으로 표시합니다.")}
              </p>
            </>
          )}
          {issue && (
            <p
              id="program-basic-error"
              role="alert"
              className="basic-info-error"
            >
              {tr(issue)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {tr("취소")}
            </Button>
            <Button type="submit" disabled={!!issue || !changed}>
              {tr("저장")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
