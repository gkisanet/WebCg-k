import { Plus } from "lucide-react";
import { useRef, useState } from "react";
import { validBroadcastDate } from "../components/broadcast-date";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import {
  makeProject,
  newId,
  type Project,
  projectLinkIssues,
  themeLabel,
  usePrograms,
} from "../features/program/program-data";
import { tr, useLocale } from "../i18n";
import { type BroadcastOutlet, broadcastOutlets } from "../model";
import { useMock } from "../state";

type Draft = {
  name: string;
  programId: string;
  outlet: BroadcastOutlet;
  cueId: string;
  broadcastDate: string;
};
const drafts = new Map<string, Draft>();

export function ProjectCreationDialog({
  initialProgramId = "",
  initialCueId = "",
  onCreated,
}: {
  initialProgramId?: string;
  initialCueId?: string;
  onCreated: (project: Project) => void;
}) {
  useLocale();
  const { data, update, canLinkPlayout } = usePrograms();
  const { person, workspace } = useMock();
  const key = `${workspace.id}:${person.id}:${initialProgramId}:${initialCueId}`;
  const initialCue = data.cues.find(
    (cue) =>
      !cue.archivedAt &&
      cue.id === initialCueId &&
      (!initialProgramId || cue.programId === initialProgramId),
  );
  const initial: Draft = {
    name: "",
    programId: initialProgramId || initialCue?.programId || "",
    outlet: "1TV",
    cueId: initialCue?.id ?? "",
    broadcastDate: "",
  };
  const [draft, setDraft] = useState(() => drafts.get(key) ?? initial);
  const [open, setOpen] = useState(false);
  const submitted = useRef(false);
  const change = (patch: Partial<Draft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    drafts.set(key, next);
  };
  const program = data.programs.find((p) => p.id === draft.programId);
  const cues = data.cues.filter(
    (cue) => !cue.archivedAt && cue.programId === program?.id,
  );
  const cue = cues.find((c) => c.id === draft.cueId);
  const issues = cue
    ? projectLinkIssues(
        data,
        { status: "준비 중", programId: draft.programId },
        cue,
      )
    : [];
  const invalid =
    !draft.name.trim() ||
    !program ||
    (!!draft.cueId && !cue) ||
    !!issues.length ||
    (!!draft.broadcastDate && !validBroadcastDate(draft.broadcastDate));
  if (!canLinkPlayout) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (value) submitted.current = false;
        setOpen(value);
      }}
    >
      <DialogTrigger asChild>
        <Button>
          <Plus size={16} />
          {tr("새 송출 프로젝트")}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="resource-create-dialog"
        onCloseAutoFocus={(event) => {
          // A successful creation transfers focus to the newly opened detail panel.
          if (submitted.current) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{tr("새 송출 프로젝트")}</DialogTitle>
          <DialogDescription>
            {tr("프로그램과 송출매체를 선택해 방송을 준비합니다.")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="resource-create-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (invalid || !canLinkPlayout || submitted.current) return;
            const project = makeProject(data, {
              id: newId(),
              title: draft.name,
              programId: draft.programId,
              outlet: draft.outlet,
              cueId: draft.cueId,
              owner: person.name,
              broadcastDate: draft.broadcastDate,
            });
            if (!project) return;
            submitted.current = true;
            update((state) => {
              state.projects.unshift(project);
            });
            drafts.delete(key);
            setDraft(initial);
            setOpen(false);
            onCreated(project);
          }}
        >
          <label htmlFor="create-project-name">{tr("프로젝트명")}</label>
          <Input
            id="create-project-name"
            value={draft.name}
            required
            maxLength={160}
            placeholder={tr("예: 뉴스투데이 · 본방송")}
            onChange={(event) => change({ name: event.target.value })}
          />
          <label htmlFor="create-project-program">{tr("프로그램")}</label>
          <select
            id="create-project-program"
            value={program?.id ?? ""}
            required
            disabled={!data.programs.length}
            onChange={(event) =>
              change({ programId: event.target.value, cueId: "" })
            }
          >
            <option value="">
              {data.programs.length
                ? tr("프로그램 선택")
                : tr("등록된 프로그램이 없습니다")}
            </option>
            {data.programs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
          {!data.programs.length && (
            <p className="project-link-note">
              {tr(
                "프로그램을 먼저 만든 뒤 송출 프로젝트를 추가할 수 있습니다.",
              )}
            </p>
          )}
          <label htmlFor="create-project-outlet">{tr("송출매체")}</label>
          <select
            id="create-project-outlet"
            value={draft.outlet}
            onChange={(event) => {
              const outlet = broadcastOutlets.find(
                (value) => value === event.target.value,
              );
              if (outlet) change({ outlet });
            }}
          >
            {broadcastOutlets.map((outlet) => (
              <option key={outlet}>{outlet}</option>
            ))}
          </select>
          <label htmlFor="create-project-date">{tr("방송 일자")}</label>
          <Input
            id="create-project-date"
            type="date"
            min="0001-01-01"
            max="9999-12-31"
            value={draft.broadcastDate}
            onChange={(event) => change({ broadcastDate: event.target.value })}
          />
          <label htmlFor="create-project-cue">
            {tr("연결할 큐시트 (선택)")}
          </label>
          <select
            id="create-project-cue"
            value={cue?.id ?? ""}
            disabled={!program || !cues.length}
            onChange={(event) => change({ cueId: event.target.value })}
          >
            <option value="">{tr("나중에 연결")}</option>
            {cues.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
          {program && !cues.length && (
            <p className="project-link-note">
              {tr(
                "이 프로그램에 큐시트가 없습니다. 프로젝트를 먼저 만들 수 있습니다.",
              )}
            </p>
          )}
          {cue && (
            <div className="project-link-target">
              <span>{tr("적용할 디자인 테마")}</span>
              <strong data-testid="creation-project-theme">
                {themeLabel(data, cue.theme)}
              </strong>
              <p>
                {tr(
                  "그래픽 {{value0}}개 · 현재 문구와 디자인으로 연결합니다.",
                  { value0: cue.entries.length },
                )}
              </p>
            </div>
          )}
          {!!issues.length && (
            <div role="alert" className="theme-warning">
              {issues.map((issue) => (
                <p key={issue}>{tr(issue)}</p>
              ))}
            </div>
          )}
          <p className="project-link-note">
            {tr("프로젝트는 준비 중 상태로 추가됩니다.")}
          </p>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
            >
              {tr("취소")}
            </Button>
            <Button type="submit" disabled={invalid}>
              {tr("프로젝트 만들기")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
