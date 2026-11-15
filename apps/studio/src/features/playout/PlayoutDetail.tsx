import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Maximize2, Monitor, PanelRight, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DetailHint } from "../../components/DetailPanel";
import { GraphicPreview } from "../../components/ui";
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
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../../components/ui/sheet";
import { tr, useLocale } from "../../i18n";
import { allowed, pageById } from "../../model";
import { useMock } from "../../state";
import { htmlPublication } from "../html-editor/html-publication";
import { UsagePreview } from "../library/UsagePreview";
import {
  linkProjectCue,
  type Project,
  programPath,
  projectLinkIssues,
  projectSourceChanged,
  refLabel,
  themeLabel,
  usePrograms,
} from "../program/program-data";

const linkDrafts = new Map<string, string>();

export function PlayoutDetail({
  project,
  onClose,
  onRestoreFocus,
}: {
  project: Project | undefined;
  onClose: () => void;
  onRestoreFocus: () => void;
}) {
  useLocale();
  const [wide, setWide] = useState(
    () => matchMedia("(min-width: 1200px)").matches,
  );
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const media = matchMedia("(min-width: 1200px)");
    const change = () => setWide(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  const id = project?.id;
  useEffect(() => {
    if (id && wide) heading.current?.focus({ preventScroll: true });
  }, [id, wide]);
  if (!project)
    return (
      <aside
        className="panel resource-detail-placeholder"
        aria-label={tr("송출 프로젝트 상세 패널")}
      >
        <PanelRight size={28} strokeWidth={1.3} />
        <h2>{tr("프로젝트를 선택하세요")}</h2>
        <p>{tr("미리보기와 연결된 큐시트·디자인 테마를 확인합니다.")}</p>
      </aside>
    );
  const body = (
    <>
      <div className="resource-detail-heading">
        <div>
          <span>{tr("송출 프로젝트")}</span>
          <h2 ref={heading} tabIndex={-1}>
            {project.title}
          </h2>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={tr("송출 프로젝트 상세 닫기")}
          onClick={() => {
            onClose();
            if (wide) onRestoreFocus();
          }}
        >
          <X size={16} />
        </Button>
      </div>
      <ProjectBody key={project.id} project={project} />
    </>
  );
  return wide ? (
    <aside
      id="playout-detail"
      className="panel resource-detail-panel"
      aria-label={tr("송출 프로젝트 상세 패널")}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          event.currentTarget.contains(event.target as Node)
        ) {
          event.stopPropagation();
          onClose();
          onRestoreFocus();
        }
      }}
    >
      {body}
    </aside>
  ) : (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        id="playout-detail"
        side="right"
        showCloseButton={false}
        className="resource-detail-sheet"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!matchMedia("(min-width: 1200px)").matches) onRestoreFocus();
        }}
      >
        <SheetHeader className="sr-only">
          <SheetTitle>{project.title}</SheetTitle>
          <SheetDescription>
            {tr("미리보기와 큐시트·디자인 테마 연결")}
          </SheetDescription>
        </SheetHeader>
        {body}
      </SheetContent>
    </Sheet>
  );
}

function ProjectBody({ project }: { project: Project }) {
  useLocale();
  const { data, canLinkPlayout } = usePrograms();
  const { person } = useMock();
  const [previewId, setPreviewId] = useState(project.previewEntryId ?? "");
  const source = project.source;
  const currentCue = data.cues.find((cue) => cue.id === source?.cueId);
  const entry =
    source?.entries.find((e) => e.id === previewId) ?? source?.entries[0];
  const graphic = data.graphics.find((g) => g.id === entry?.ref.graphicId);
  const publication = graphic?.publications.find(
    (p) => p.revision === entry?.ref.revision,
  );
  const missingGraphic =
    !!source && !publication && !(entry && htmlPublication(data, entry.ref));
  const preview = missingGraphic ? (
    <div className="project-preview-empty">
      <Monitor size={28} />
      <p>{tr("그래픽 게시본을 찾을 수 없습니다.")}</p>
    </div>
  ) : entry ? (
    <UsagePreview entry={entry} title={project.program} />
  ) : (
    <GraphicPreview
      title={project.program}
      variant={publication?.variant ?? project.variant}
    />
  );
  const editable =
    !project.archivedAt && ["준비 중", "리허설"].includes(project.status);
  return (
    <div className="resource-detail-body">
      <section
        className="resource-detail-section"
        aria-label={tr("프로젝트 미리보기")}
      >
        <h3>{tr("화면 미리보기")}</h3>
        {source && source.entries.length > 1 && (
          <select
            aria-label={tr("미리볼 그래픽")}
            value={entry?.id ?? ""}
            onChange={(event) => setPreviewId(event.target.value)}
          >
            {source.entries.map((item) => (
              <option key={item.id} value={item.id}>
                {refLabel(data, item.ref)}
              </option>
            ))}
          </select>
        )}
        <div className="resource-preview-section">
          {preview}
          <div className="resource-preview-caption">
            <span>
              {source ? tr("연결 시점의 예시 화면") : tr("연결 전 예시 화면")}
            </span>
            <Dialog>
              <DialogTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={missingGraphic}
                  aria-label={tr("크게 보기")}
                  title={tr("크게 보기")}
                >
                  <Maximize2 size={13} />
                </Button>
              </DialogTrigger>
              <DialogContent
                className="resource-preview-dialog"
                onEscapeKeyDown={(event) => event.stopPropagation()}
              >
                <DialogHeader>
                  <DialogTitle>
                    {tr("{{value0}} 미리보기", { value0: project.title })}
                  </DialogTitle>
                  <DialogDescription>
                    {tr("{{value0}} · 예시 미리보기", {
                      value0: project.resolution,
                    })}
                  </DialogDescription>
                </DialogHeader>
                {preview}
              </DialogContent>
            </Dialog>
          </div>
        </div>
        <p>
          {entry ? `${refLabel(data, entry.ref)} · ` : ""}
          {project.resolution}
        </p>
        {entry && (
          <p className="project-preview-copy">
            <span>{tr("적용 문구")}</span>
            {entry.headline}
          </p>
        )}
      </section>
      <section
        className="resource-detail-section"
        aria-label={tr("프로젝트 연결")}
      >
        <h3>
          {tr("연결된 큐시트")}{" "}
          <DetailHint label={tr("큐시트 연결 안내")}>
            {tr("연결 후 수정된 큐시트 내용은 자동으로 반영되지 않습니다.")}
          </DetailHint>
        </h3>
        <div className="project-source-line">
          <strong data-testid="project-cue">
            {source?.cueTitle ?? tr("연결된 큐시트가 없습니다")}
          </strong>
          {currentCue && allowed(pageById("cuesheets"), person) && (
            <Button asChild variant="ghost" size="icon-sm">
              <Link
                to="/cuesheets/"
                search={{ item: currentCue.id, fromProject: project.id }}
                aria-label={tr("연결된 큐시트 열기")}
                title={tr("연결된 큐시트 열기")}
              >
                <ArrowUpRight size={16} />
              </Link>
            </Button>
          )}
        </div>
        <h3>{tr("프로젝트 적용 테마")}</h3>
        <div className="project-source-line">
          <span data-testid="project-theme">
            {source
              ? themeLabel(data, source.theme)
              : tr("큐시트를 연결하면 표시됩니다")}
          </span>
          {source?.theme && allowed(pageById("programs"), person) && (
            <Button asChild variant="ghost" size="icon-sm">
              <Link
                to={programPath(project.programId)}
                search={{
                  tab: "design",
                  theme: source.theme.themeId,
                  fromProject: project.id,
                }}
                aria-label={tr("프로그램 테마 열기")}
                title={tr("프로그램 테마 열기")}
              >
                <ArrowUpRight size={16} />
              </Link>
            </Button>
          )}
        </div>

        {currentCue && projectSourceChanged(project, currentCue) && (
          <p className="project-source-update" role="status">
            {tr(
              "큐시트에 변경 사항이 있습니다. 프로젝트는 기존 연결 내용을 유지합니다.",
            )}
          </p>
        )}
        {source && !currentCue && (
          <p role="status">
            {tr(
              "원본 큐시트를 찾을 수 없습니다. 연결 시점의 내용을 표시합니다.",
            )}
          </p>
        )}
        {canLinkPlayout && (
          <ProjectLinkDialog project={project} editable={editable} />
        )}
        {!editable && (
          <p>
            {project.archivedAt
              ? tr(
                  "보관된 프로젝트입니다. 연결을 변경하려면 목록에서 복원해 주세요.",
                )
              : tr("송출 중에는 큐시트 연결을 변경할 수 없습니다.")}
          </p>
        )}
        {!canLinkPlayout && editable && (
          <p>{tr("큐시트 연결은 제작·송출 담당자가 변경할 수 있습니다.")}</p>
        )}
      </section>
    </div>
  );
}

function ProjectLinkDialog({
  project,
  editable,
}: {
  project: Project;
  editable: boolean;
}) {
  useLocale();
  const { data, update, canLinkPlayout } = usePrograms();
  const { person, workspace } = useMock();
  const key = `${workspace.id}:${person.id}:${project.id}`;
  const [open, setOpen] = useState(false);
  const [cueId, setCueId] = useState(
    () => linkDrafts.get(key) ?? project.source?.cueId ?? "",
  );
  const [notice, setNotice] = useState("");
  const options = data.cues.filter(
    (cue) => !cue.archivedAt && cue.programId === project.programId,
  );
  const cue = options.find((c) => c.id === cueId);
  const issues = cue ? projectLinkIssues(data, project, cue) : [];
  const same = cue && !projectSourceChanged(project, cue);
  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button disabled={!editable}>
            {project.source ? tr("큐시트 연결 변경") : tr("큐시트 연결")}
          </Button>
        </DialogTrigger>
        <DialogContent
          className="cue-action-dialog"
          onEscapeKeyDown={(event) => event.stopPropagation()}
        >
          <DialogHeader>
            <DialogTitle>{tr("큐시트 연결 설정")}</DialogTitle>
            <DialogDescription>
              {tr("{{value0}} · 같은 프로그램의 큐시트를 선택합니다.", {
                value0: project.title,
              })}
            </DialogDescription>
          </DialogHeader>
          <form
            className="project-link-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (!cue || !editable || !canLinkPlayout || issues.length || same)
                return;
              update((draft) => {
                linkProjectCue(draft, project.id, cue.id);
              });
              linkDrafts.delete(key);
              setOpen(false);
              setNotice("큐시트 연결을 목업에 반영했습니다.");
            }}
          >
            <label htmlFor="project-cue-choice">{tr("연결할 큐시트")}</label>
            <select
              id="project-cue-choice"
              value={cue?.id ?? ""}
              onChange={(event) => {
                setCueId(event.target.value);
                linkDrafts.set(key, event.target.value);
              }}
            >
              <option value="">
                {options.length
                  ? tr("큐시트 선택")
                  : tr("이 프로그램에 큐시트가 없습니다")}
              </option>
              {options.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title} · {item.status}
                </option>
              ))}
            </select>
            <div className="project-link-comparison">
              <span>{tr("현재 연결")}</span>
              <strong>{project.source?.cueTitle ?? tr("없음")}</strong>
              <span>{tr("연결할 큐시트")}</span>
              <strong>{cue?.title ?? tr("선택해 주세요")}</strong>
            </div>
            {cue && (
              <div className="project-link-target">
                <strong>{themeLabel(data, cue.theme)}</strong>
                <p>
                  {tr(
                    "그래픽 {{value0}}개 · 연결 시점의 문구와 디자인을 적용합니다.",
                    { value0: cue.entries.length },
                  )}
                </p>
              </div>
            )}
            {!!issues.length && (
              <div role="alert" className="theme-issues">
                {issues.map((issue) => (
                  <p key={issue}>{tr(issue)}</p>
                ))}
              </div>
            )}
            <p className="project-link-note">
              {tr(
                "적용 전에는 기존 연결을 유지합니다. 같은 큐시트를 다시 적용하면 최신 내용을 가져옵니다.",
              )}
            </p>
            {same && <p>{tr("현재 연결과 같은 내용입니다.")}</p>}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setOpen(false)}
              >
                {tr("취소")}
              </Button>
              <Button
                type="submit"
                disabled={
                  !cue ||
                  !editable ||
                  !canLinkPlayout ||
                  !!issues.length ||
                  !!same
                }
              >
                {tr("연결 적용")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {notice && (
        <p role="status" className="theme-notice">
          {tr(notice)}
        </p>
      )}
    </>
  );
}
