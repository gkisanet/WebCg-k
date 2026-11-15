import { Link, useLocation } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowUpRight,
  FileText,
  MessageSquare,
  PanelRight,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { projectScheduleLabel } from "../../components/broadcast-date";
import { DetailHint } from "../../components/DetailPanel";
import { Status } from "../../components/ui";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import { htmlEditorPath } from "../html-editor/html-graphic-document";
import { htmlPublication } from "../html-editor/html-publication";
import { UsagePreview } from "../library/UsagePreview";
import {
  type Cue,
  cuePath,
  editorPath,
  programPath,
  refLabel,
  usePrograms,
} from "../program/program-data";
import { CueTheme } from "./CueTheme";

export function CueDetail({
  cue,
  missing,
  onClose,
  onRestoreFocus,
}: {
  cue: Cue | undefined;
  missing: boolean;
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
  const cueId = cue?.id;
  useEffect(() => {
    if (cueId && wide) heading.current?.focus({ preventScroll: true });
  }, [cueId, wide]);
  useEffect(() => {
    if (!cueId || !wide) return;
    // Returning from a linked page can restore focus to the selected table row.
    // Escape must still close that row's detail before switching to a narrow Sheet.
    const dismiss = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        document.querySelector('[role="dialog"]')
      )
        return;
      if (
        event.target instanceof Element &&
        event.target.closest("input,textarea,select")
      )
        return;
      event.preventDefault();
      onClose();
      onRestoreFocus();
    };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [cueId, wide, onClose, onRestoreFocus]);
  if (!cue)
    return (
      <aside
        className="panel resource-detail-placeholder"
        aria-label={tr("큐시트 상세 패널")}
      >
        <PanelRight size={28} strokeWidth={1.3} />
        <h2>
          {missing ? tr("큐시트를 찾을 수 없습니다") : tr("회차를 선택하세요")}
        </h2>
        <p>
          {missing
            ? tr("현재 작업공간의 큐시트를 다시 선택해 주세요.")
            : tr("항목을 선택하세요.")}
        </p>
      </aside>
    );
  const body = (
    <>
      <div className="resource-detail-heading">
        <div>
          <span>{tr("큐시트")}</span>
          <h2 ref={heading} tabIndex={-1}>
            {cue.title}
          </h2>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={tr("큐시트 상세 닫기")}
          onClick={() => {
            onClose();
            if (wide) onRestoreFocus();
          }}
        >
          <X size={16} />
        </Button>
      </div>
      <CueDetailBody key={cue.id} cue={cue} />
    </>
  );
  return wide ? (
    <aside
      id="cue-detail"
      className="panel resource-detail-panel cue-detail"
      aria-label={tr("큐시트 상세 패널")}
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
        id="cue-detail"
        side="right"
        showCloseButton={false}
        className="resource-detail-sheet cue-detail"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!matchMedia("(min-width: 1200px)").matches) onRestoreFocus();
        }}
      >
        <SheetHeader className="sr-only">
          <SheetTitle>{cue.title}</SheetTitle>
          <SheetDescription>
            {tr("적용 테마와 미리보기, 내 작업과 관련 소통")}
          </SheetDescription>
        </SheetHeader>
        {body}
      </SheetContent>
    </Sheet>
  );
}

function CueDetailBody({ cue }: { cue: Cue }) {
  useLocale();
  const search = useLocation({ select: (location) => location.searchStr });
  const { data, canContent, canDesign } = usePrograms();
  const { person } = useMock();
  const program = data.programs.find((p) => p.id === cue.programId);
  const first = cue.entries[0]?.ref;
  const graphic = data.graphics.find((g) => g.id === first?.graphicId);
  const publication = graphic?.publications.find(
    (p) => p.revision === first?.revision,
  );
  const projects = data.projects.filter(
    (p) => !p.archivedAt && p.source?.cueId === cue.id,
  );
  const canPlayout = allowed(pageById("playout"), person);
  return (
    <div className="resource-detail-body">
      <section
        className="resource-detail-section cue-design"
        aria-label={tr("적용 디자인 테마")}
      >
        <div className="cue-section-heading">
          <h3>{tr("적용 디자인 테마")}</h3>
          {program && (
            <Button asChild variant="ghost" size="icon-sm">
              <Link
                to={programPath(program.id)}
                search={{ tab: "design" }}
                aria-label={tr("프로그램 디자인 테마 관리")}
                title={tr("프로그램 디자인 테마 관리")}
              >
                <ArrowUpRight size={15} />
              </Link>
            </Button>
          )}
        </div>
        <CueTheme cue={cue} />
        {publication || (first && htmlPublication(data, first)) ? (
          <div className="cue-preview">
            {cue.entries[0] && (
              <UsagePreview entry={cue.entries[0]} title={cue.program} />
            )}
            <p>{tr("{{value0}} · 예시", { value0: refLabel(data, first) })}</p>
          </div>
        ) : (
          <p className="cue-empty-preview">
            {tr("연결된 그래픽 게시본이 없습니다.")}
          </p>
        )}
      </section>
      <section
        className="resource-detail-section cue-actions"
        aria-label={tr("내 작업")}
      >
        <h3>
          {tr("내 작업")}{" "}
          {cue.archivedAt && (
            <DetailHint label={tr("보관된 큐시트 안내")}>
              {tr(
                "보관된 큐시트입니다. 내용을 변경하려면 목록에서 복원해 주세요.",
              )}
            </DetailHint>
          )}
        </h3>
        <Button asChild>
          <Link
            to={cuePath(cue.id)}
            search={Object.fromEntries(new URLSearchParams(search))}
          >
            {tr("큐시트 작업하기 ")}
            <ArrowUpRight size={14} />
          </Link>
        </Button>
        {(canContent || canDesign) && (
          <Dialog>
            <DialogTrigger asChild>
              <Button
                variant={canDesign && !canContent ? "default" : "outline"}
              >
                {tr("연결 그래픽 열기 ")}
                <span>{cue.entries.length}</span>
                <ArrowUpRight size={14} />
              </Button>
            </DialogTrigger>
            <DialogContent
              className="cue-action-dialog"
              onEscapeKeyDown={(e) => e.stopPropagation()}
            >
              <DialogHeader>
                <DialogTitle>{tr("연결 그래픽")}</DialogTitle>
                <DialogDescription>
                  {tr("{{value0}}에 적용된 그래픽 게시본입니다.", {
                    value0: cue.title,
                  })}
                </DialogDescription>
              </DialogHeader>
              <div className="cue-related-items">
                {cue.entries.length ? (
                  cue.entries.map((entry) => {
                    const found = (
                      entry.ref.kind === "html"
                        ? data.htmlGraphics
                        : data.graphics
                    ).some((g) => g.id === entry.ref.graphicId);
                    return (
                      <div key={entry.id}>
                        <div>
                          <strong>
                            {program?.slots.find((s) => s.id === entry.slotId)
                              ?.name ?? tr("그래픽")}
                          </strong>
                          <p>{refLabel(data, entry.ref)}</p>
                        </div>
                        {found ? (
                          <Button asChild variant="outline" size="sm">
                            <Link
                              to={
                                entry.ref.kind === "html"
                                  ? htmlEditorPath(entry.ref.graphicId)
                                  : editorPath(entry.ref.graphicId)
                              }
                              search={{
                                cue: cue.id,
                                revision: `r${entry.ref.revision ?? ""}`,
                              }}
                              aria-label={tr("{{value0}} 열기", {
                                value0: refLabel(data, entry.ref),
                              })}
                            >
                              {tr("열기 ")}
                              <ArrowUpRight size={14} />
                            </Link>
                          </Button>
                        ) : (
                          <span>{tr("연결 필요")}</span>
                        )}
                      </div>
                    );
                  })
                ) : (
                  <p>
                    {tr(
                      "아직 연결된 그래픽이 없습니다. 프로그램에서 디자인 테마를 준비해 주세요.",
                    )}
                  </p>
                )}
              </div>
            </DialogContent>
          </Dialog>
        )}
        {canPlayout && (
          <Dialog>
            <DialogTrigger asChild>
              <Button
                variant={!canContent && !canDesign ? "default" : "outline"}
              >
                {tr("송출 프로젝트 확인 ")}
                <span>{projects.length}</span>
                <ArrowUpRight size={14} />
              </Button>
            </DialogTrigger>
            <DialogContent
              className="cue-action-dialog"
              onEscapeKeyDown={(e) => e.stopPropagation()}
            >
              <DialogHeader>
                <DialogTitle>{tr("연결된 송출 프로젝트")}</DialogTitle>
                <DialogDescription>
                  {tr("{{value0}} · {{value1}}개 프로젝트", {
                    value0: cue.title,
                    value1: projects.length,
                  })}
                </DialogDescription>
              </DialogHeader>
              <div className="cue-related-items">
                {projects.length ? (
                  projects.map((project) => (
                    <div key={project.id}>
                      <div>
                        <strong>{project.title}</strong>
                        <p>
                          {project.outlet} · {projectScheduleLabel(project)}
                        </p>
                        <Status>{project.status}</Status>
                      </div>
                      <Button asChild variant="outline" size="sm">
                        <Link
                          to="/playout/"
                          search={{ project: project.id, cue: cue.id }}
                          aria-label={tr("{{value0}} 확인", {
                            value0: project.title,
                          })}
                        >
                          {tr("확인 ")}
                          <ArrowUpRight size={14} />
                        </Link>
                      </Button>
                    </div>
                  ))
                ) : (
                  <p>{tr("이 회차에 연결된 송출 프로젝트가 없습니다.")}</p>
                )}
              </div>
            </DialogContent>
          </Dialog>
        )}
      </section>
      <Button asChild variant="ghost" className="cue-conversation-link">
        <Link
          to="/communication/"
          search={{ resourcePage: "cuesheets", resource: cue.id }}
        >
          <MessageSquare size={15} />
          {tr("관련 소통 ")}
          <span>{cue.workflow.requests.length}</span>
          <ArrowUpRight size={14} />
        </Link>
      </Button>
    </div>
  );
}

export function CueConversation({ cue }: { cue: Cue }) {
  useLocale();
  return (
    <div className="page resource-conversation-page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">{tr("워크스페이스")}</div>
          <h1>{tr("알림·소통")}</h1>
          <p>{tr("이 회차의 디자인 요청과 전달 내용을 확인합니다.")}</p>
        </div>
        <Button asChild variant="outline">
          <Link to="/cuesheets/" search={{ item: cue.id }}>
            <ArrowLeft size={15} />
            {tr("큐시트로 돌아가기")}
          </Link>
        </Button>
      </div>
      <div className="panel resource-conversation-context">
        <FileText size={22} />
        <div>
          <span>{tr("큐시트 · {{value0}}", { value0: cue.program })}</span>
          <h2>{cue.title}</h2>
        </div>
        <Status>{cue.status}</Status>
      </div>
      <div className="resource-threads">
        {cue.workflow.requests.length ? (
          [...cue.workflow.requests].reverse().map((request) => (
            <article className="panel resource-thread" key={request.id}>
              <div>
                <span>{tr("디자인 요청")}</span>
                <small>
                  {request.author} · {request.time}
                </small>
              </div>
              <h2>
                {cue.sections?.find(
                  (section) => section.id === request.sectionId,
                )?.title ?? tr("디자인 작업 요청")}
              </h2>
              <p className="cue-request-message">{request.body}</p>
              {request.sectionId && (
                <Link
                  className="quiet-link"
                  to={cuePath(cue.id)}
                  search={{ selection: request.sectionId }}
                >
                  {tr("섹션에서 확인 ")}
                  <ArrowUpRight size={14} />
                </Link>
              )}
            </article>
          ))
        ) : (
          <div className="panel empty-state">
            <MessageSquare size={28} />
            <h3>{tr("아직 연결된 대화가 없습니다")}</h3>
            <p>{tr("이 회차에 남긴 디자인 요청이 여기에 표시됩니다.")}</p>
          </div>
        )}
      </div>
    </div>
  );
}
