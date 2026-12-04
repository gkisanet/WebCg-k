import {
  Link,
  useLocation,
  useNavigate,
  useParams,
} from "@tanstack/react-router";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Copy,
  FileText,
  IndentDecrease,
  IndentIncrease,
  Plus,
  Redo2,
  Sparkles,
  Trash2,
  Undo2,
} from "lucide-react";
import { type CSSProperties, useRef, useState } from "react";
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
import { tr, useLocale } from "../../i18n";
import { allowed, pageById } from "../../model";
import { Missing } from "../../shell/Pages";
import { WorkHeader } from "../../shell/WorkHeader";
import { WorkSettings } from "../../shell/WorkSettings";
import { useMock } from "../../state";
import { CueRequests } from "../communication/DesignRequests";
import {
  createUsageSession,
  inputValue,
  publicationDocument,
  setUsageInput,
} from "../graphic-editor/graphic-usage";
import { HtmlCueFields, hasHtmlCueDraft } from "../html-editor/HtmlCueFields";
import {
  type Cue,
  type CueSection,
  cuePath,
  editorPath,
  newId,
  refLabel,
  usePrograms,
} from "../program/program-data";
import { CueDuplicateDialog } from "./CueDuplicateDialog";
import { CueEditing, useCueEditing } from "./CueEditing";
import { CueFieldPage } from "./CueFieldPage";
import { CueEntryPreview, CueImageInput } from "./CueImageInput";
import { CueItemEditor, hasCueUsageDraft } from "./CueItemEditor";
import { CreateCueBundle, CueLibrary } from "./CueLibrary";
import { CueOutline } from "./CueOutline";
import { CuePanelSeparator, useCuePanels } from "./CuePanels";
import { CueProofread } from "./CueProofread";
import { CueReadiness } from "./CueReadiness";
import { CueTheme } from "./CueTheme";
import { cueBranch, cueSiblings, indentCueBranch } from "./cue-tree";
import { type CueEntry, workPermissions } from "./cue-work";
import "./cue-workspace.css";
import "../communication/communication.css";

const selections = new Map<string, string>();
const sectionDrafts = new Map<
  string,
  Pick<CueSection, "title" | "task" | "notes">
>();
const entryDrafts = new Map<
  string,
  Pick<CueEntry, "headline" | "image" | "imageSource" | "inputs">
>();
const creationDrafts = new Map<string, string>();
const focusDetail = () =>
  requestAnimationFrame(() => {
    document.getElementById("cue-work-detail-title")?.focus();
  });

export function CueWorkspace() {
  useLocale();
  const { cueId } = useParams({ strict: false });
  const { person, workspace } = useMock();
  const { data } = usePrograms();
  if (!allowed(pageById("cuesheets"), person)) return <Missing denied />;
  const cue = data.cues.find((item) => item.id === cueId);
  if (!cue) return <Missing />;
  return (
    <CueEditing key={`${workspace.id}:${person.id}:${cue.id}`} cue={cue}>
      <Work cue={cue} />
    </CueEditing>
  );
}

function Work({ cue }: { cue: Cue }) {
  useLocale();
  const { commit, travel, canUndo, canRedo, conflict, version } =
    useCueEditing();
  const { data } = usePrograms();
  const { person, workspace } = useMock();
  const permission = workPermissions(cue, person);
  const key = `${workspace.id}:${person.id}:${cue.id}`;
  const search = useLocation({ select: (location) => location.searchStr });
  const params = new URLSearchParams(search);
  const navigate = useNavigate();
  const sections = cue.sections ?? [];
  const requested = params.get("selection") ?? selections.get(key);
  const selectedId = [...sections, ...cue.entries].some(
    (item) => item.id === requested,
  )
    ? (requested ?? "")
    : (sections[0]?.id ?? cue.entries[0]?.id ?? "");
  const section = sections.find((item) => item.id === selectedId);
  const entry = cue.entries.find((item) => item.id === selectedId);
  const [mobile, setMobile] = useState("tree");
  const { layout, setLayout, reset } = useCuePanels(key);
  const closed = layout.closed;
  const setClosed = (change: (current: string[]) => string[]) =>
    setLayout({ closed: change(closed) });
  const [duplicating, setDuplicating] = useState(false);
  const panelGroup = useRef<HTMLDivElement>(null);
  const [notice, setNotice] = useState("");
  const [removing, setRemoving] = useState(false);
  const removeOpener = useRef<HTMLButtonElement>(null);
  const removed = useRef(false);
  const tree = useRef<HTMLFieldSetElement>(null);
  const select = (id: string, showDetail = true) => {
    selections.set(key, id);
    void navigate({
      to: cuePath(cue.id),
      search: { ...Object.fromEntries(params), selection: id },
      replace: true,
      resetScroll: false,
    });
    if (showDetail) {
      setMobile("detail");
      if (layout.hideDetail) setLayout({ hideDetail: false });
    }
  };
  const activeSection =
    section?.id ?? entry?.sectionId ?? sections[0]?.id ?? "";
  const mutate = (command: Parameters<typeof commit>[0], message: string) => {
    if (commit(command)) setNotice(message);
  };
  const historyAction = (direction: "undo" | "redo") => {
    const id = travel(direction);
    if (id === null) return;
    select(id, false);
    setNotice(
      direction === "undo"
        ? "이전 편집으로 되돌렸습니다."
        : "편집을 다시 실행했습니다.",
    );
  };
  const moveGroup = section ? sections : cueSiblings(cue, selectedId);
  const selectedIndex = moveGroup.findIndex((item) => item.id === selectedId);
  const canMove = section ? permission.content : permission.graphics;
  const move = (offset: -1 | 1) =>
    mutate(
      { type: section ? "move-section" : "move-entry", id: selectedId, offset },
      "순서를 변경했습니다.",
    );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Delegate document shortcuts from focused children; inputs and dialogs keep their native editing keys.
    <div
      className="page cue-workspace"
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.nativeEvent.keyCode === 229 ||
          !(event.metaKey || event.ctrlKey) ||
          event.altKey
        )
          return;
        const target = event.target;
        if (
          !(target instanceof HTMLElement) ||
          target.closest(
            'input, textarea, select, [contenteditable="true"], [role="dialog"]',
          )
        )
          return;
        const undo = event.key.toLowerCase() === "z" && !event.shiftKey;
        const redo =
          (event.key.toLowerCase() === "z" && event.shiftKey) ||
          event.key.toLowerCase() === "y";
        if ((undo && canUndo) || (redo && canRedo)) {
          event.preventDefault();
          historyAction(undo ? "undo" : "redo");
        }
      }}
    >
      <WorkHeader
        parents={[
          {
            get label() {
              return tr("큐시트");
            },
            get ariaLabel() {
              return tr("큐시트 목록으로");
            },
            to: "/cuesheets/",
            search: {
              item: cue.id,
              ...(params.get("fromDashboard")
                ? { fromDashboard: params.get("fromDashboard") ?? "" }
                : {}),
              ...(params.get("fromProject")
                ? { fromProject: params.get("fromProject") ?? "" }
                : {}),
            },
          },
        ]}
        title={cue.title}
      >
        <div className="cue-work-heading-tools">
          <Status>{cue.archivedAt ? tr("보관됨") : cue.status}</Status>
          <CueTheme cue={cue} />
        </div>
      </WorkHeader>
      <WorkSettings>
        <fieldset className="work-settings-section">
          <legend>{tr("큐시트 패널")}</legend>
          <label className="work-settings-toggle">
            <input
              type="checkbox"
              checked={!layout.hideLibrary}
              onChange={(event) =>
                setLayout({ hideLibrary: !event.target.checked })
              }
            />
            {tr("라이브러리 표시")}
          </label>
          <label className="work-settings-toggle">
            <input
              type="checkbox"
              checked={!layout.hideDetail}
              onChange={(event) =>
                setLayout({ hideDetail: !event.target.checked })
              }
            />
            {tr("상세 패널 표시")}
          </label>
          <Button variant="quiet" size="sm" onClick={reset}>
            {tr("패널 배치 초기화")}
          </Button>
        </fieldset>
      </WorkSettings>
      <CueReadiness cue={cue} onSelect={(id) => select(id)} />
      <div className="cue-work-toolbar">
        <div className="cue-work-history">
          {permission.content && (
            <Button
              variant="quiet"
              className="ui-tonal-action"
              size="sm"
              asChild
            >
              <Link
                to="/tools/ai-cuesheets/"
                search={{ program: cue.programId }}
              >
                <Sparkles size={15} />
                {tr("AI 초안 만들기")}
              </Link>
            </Button>
          )}
          {permission.content && (
            <CueProofread
              cue={cue}
              selectedId={selectedId}
              hasDrafts={() =>
                [...entryDrafts].some(
                  ([id, draft]) =>
                    id.startsWith(`${key}:`) &&
                    (() => {
                      const entry = cue.entries.find(
                        (e) => `${key}:${e.id}` === id,
                      );
                      return (
                        entry &&
                        (entry.headline !== draft.headline ||
                          entry.image !== draft.image ||
                          entry.imageSource !== draft.imageSource)
                      );
                    })(),
                ) ||
                hasHtmlCueDraft(key) ||
                hasCueUsageDraft(key)
              }
              onApplied={(count) =>
                setNotice(`방송 문구 ${count}개에 교정안을 적용했습니다.`)
              }
            />
          )}
          <Button
            variant="quiet"
            size="sm"
            disabled={!canUndo}
            onClick={() => historyAction("undo")}
            title="Ctrl/⌘ + Z"
          >
            <Undo2 size={15} />
            {tr("되돌리기")}
          </Button>
          <Button
            variant="quiet"
            size="sm"
            disabled={!canRedo}
            onClick={() => historyAction("redo")}
            title="Ctrl/⌘ + Shift + Z"
          >
            <Redo2 size={15} />
            {tr("다시 실행")}
          </Button>
        </div>
      </div>
      {conflict && (
        <p className="cue-work-readonly" role="status">
          {tr(
            "다른 화면에서 큐시트가 변경되어 이전 편집 기록을 사용할 수 없습니다. 다음 편집부터 새로 기록합니다.",
          )}
        </p>
      )}
      {cue.archivedAt ? (
        <p className="cue-work-readonly">
          {tr("보관된 큐시트입니다. 목록에서 복원하면 작업할 수 있습니다.")}
        </p>
      ) : (
        !permission.content && (
          <p className="cue-work-readonly">
            {permission.graphics ? tr("그래픽 구성 권한") : tr("읽기 전용")}
          </p>
        )
      )}
      <nav className="cue-work-mobile-tabs" aria-label={tr("큐시트 작업 패널")}>
        {[
          ["library", "라이브러리"],
          ["tree", "큐시트"],
          ["detail", "상세"],
        ].map(([id, label]) => (
          <Button
            key={id}
            variant={mobile === id ? "default" : "outline"}
            aria-pressed={mobile === id}
            onClick={() => setMobile(id ?? "tree")}
          >
            {label}
          </Button>
        ))}
      </nav>
      <div
        ref={panelGroup}
        className="cue-work-panels"
        data-mobile-panel={mobile}
        data-hide-library={layout.hideLibrary}
        data-hide-detail={layout.hideDetail}
        style={
          {
            "--cue-columns": `${layout.hideLibrary ? "" : `minmax(160px, min(${layout.libraryWidth}px, 26%)) 8px `}minmax(260px, 1fr)${layout.hideDetail ? "" : ` 8px minmax(280px, min(${layout.detailWidth}px, 44%))`}`,
          } as CSSProperties
        }
      >
        <CueLibrary
          cue={cue}
          sectionId={activeSection}
          onAdded={(id) => {
            select(id);
            setNotice("선택한 그래픽을 큐시트에 담았습니다.");
            focusDetail();
          }}
        />
        <CuePanelSeparator
          side="library"
          group={panelGroup}
          value={layout.libraryWidth}
          onChange={(libraryWidth) => setLayout({ libraryWidth })}
        />
        <section className="panel cue-work-tree" aria-label={tr("큐시트 구성")}>
          <header>
            <div>
              <h2>{tr("큐시트 구성")}</h2>
              <p>
                {tr("섹션 {{value0}} · 그래픽 {{value1}}", {
                  value0: sections.length,
                  value1: cue.entries.length,
                })}
              </p>
            </div>
            {permission.content && (
              <AddSection
                draftKey={key}
                onAdded={(id) => {
                  select(id);
                  setNotice("새 섹션을 만들었습니다.");
                }}
              />
            )}
          </header>
          {entry && permission.graphics && (
            <div className="cue-tree-group-tools">
              <Button
                variant="quiet"
                size="sm"
                disabled={!indentCueBranch(cue, entry.id)}
                title={tr("들여쓰기 · Tab (트리에서)")}
                onClick={() =>
                  mutate(
                    { type: "indent-entry", id: entry.id },
                    "이전 그래픽 아래로 묶었습니다.",
                  )
                }
              >
                <IndentIncrease size={14} />
                {tr("이전 항목 아래 묶기")}
              </Button>
              <Button
                variant="quiet"
                size="sm"
                disabled={!entry.parentId}
                title={tr("내어쓰기 · Shift+Tab (트리에서)")}
                onClick={() =>
                  mutate(
                    { type: "outdent-entry", id: entry.id },
                    "상위 묶음 밖으로 옮겼습니다.",
                  )
                }
              >
                <IndentDecrease size={14} />
                {tr("묶음 밖으로")}
              </Button>
            </div>
          )}
          <fieldset
            className="cue-work-outline"
            aria-label={tr("큐시트 항목")}
            tabIndex={-1}
            ref={tree}
          >
            <CueOutline
              cue={cue}
              selected={selectedId}
              onSelect={select}
              onExit={() => {
                select(selectedId);
                focusDetail();
              }}
              closed={closed}
              onClosed={(ids) => setClosed(() => ids)}
              canStructure={permission.content}
              canGraphics={permission.graphics}
              onCommand={(command) =>
                mutate(command, "순서와 묶음을 변경했습니다.")
              }
              describe={(item) =>
                `${data.programs.find((p) => p.id === cue.programId)?.slots.find((s) => s.id === item.slotId)?.name ?? "그래픽"} · ${refLabel(data, item.ref)}`
              }
            />
          </fieldset>
        </section>
        <CuePanelSeparator
          side="detail"
          group={panelGroup}
          value={layout.detailWidth}
          onChange={(detailWidth) => setLayout({ detailWidth })}
        />
        <section
          className="panel cue-work-inspector"
          aria-label={tr("선택 항목 상세")}
        >
          <header>
            <div>
              <h2 id="cue-work-detail-title" tabIndex={-1}>
                {section
                  ? tr("섹션 상세")
                  : entry
                    ? tr("그래픽 상세")
                    : tr("선택 항목")}
              </h2>
              <p>
                {section
                  ? tr("작업 · 전달사항")
                  : entry
                    ? tr("미리보기 · 입력")
                    : tr("큐시트에서 항목을 선택하세요")}
              </p>
            </div>
            {selectedId && canMove && (
              <div className="cue-work-item-actions">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tr("선택 항목 복제")}
                  title={tr("선택 항목 복제")}
                  onClick={() => setDuplicating(true)}
                >
                  <Copy size={15} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tr("선택 항목 위로")}
                  disabled={selectedIndex <= 0}
                  onClick={() => move(-1)}
                >
                  <ArrowUp size={15} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tr("선택 항목 아래로")}
                  disabled={selectedIndex >= moveGroup.length - 1}
                  onClick={() => move(1)}
                >
                  <ArrowDown size={15} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tr("선택 항목 삭제")}
                  ref={removeOpener}
                  onClick={() => {
                    removed.current = false;
                    setRemoving(true);
                  }}
                >
                  <Trash2 size={15} />
                </Button>
              </div>
            )}
          </header>
          {section && (
            <CreateCueBundle
              key={`bundle:${key}:${section.id}`}
              cue={cue}
              sectionId={section.id}
            />
          )}
          {section ? (
            <SectionFields
              key={`${key}:${section.id}:${version}`}
              section={section}
              draftKey={`${key}:${section.id}`}
              editable={permission.content}
              onSaved={() => setNotice("섹션의 작업·전달사항을 저장했습니다.")}
            />
          ) : entry?.ref.kind === "html" ? (
            <HtmlCueFields
              key={`${key}:${entry.id}:${version}`}
              cue={cue}
              entry={entry}
              draftKey={`${key}:${entry.id}`}
              editable={permission.input}
              canPlace={permission.graphics}
              onSaved={() =>
                setNotice("HTML 그래픽의 방송 입력과 시작 단계를 저장했습니다.")
              }
            />
          ) : entry ? (
            <EntryFields
              key={`${key}:${entry.id}:${version}`}
              cue={cue}
              entry={entry}
              draftKey={`${key}:${entry.id}`}
              editable={permission.input}
              canPlace={permission.graphics}
              onSaved={() => setNotice("그래픽 문구·이미지를 저장했습니다.")}
            />
          ) : (
            <div className="empty-state">
              <FileText size={26} />
              <p>{tr("섹션·그래픽 선택")}</p>
            </div>
          )}
          {selectedId && (
            <CueRequests
              key={`${key}:${selectedId}`}
              cue={cue}
              selection={selectedId}
              readBody={() =>
                sectionDrafts.get(`${key}:${selectedId}`)?.task ??
                section?.task ??
                ""
              }
            />
          )}
        </section>
      </div>
      <p className="cue-work-save-status" role="status">
        {notice || tr("목업 · 세션 저장")}
      </p>
      <CueDuplicateDialog
        key={selectedId}
        cue={cue}
        id={selectedId}
        open={duplicating}
        onOpenChange={setDuplicating}
        onCopied={(id) => {
          select(id);
          setNotice("선택 항목을 복제했습니다.");
          focusDetail();
        }}
      />
      <Dialog open={removing} onOpenChange={setRemoving}>
        <DialogContent
          className="cue-work-dialog"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            (removed.current ? tree.current : removeOpener.current)?.focus({
              preventScroll: true,
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {section ? tr("섹션 삭제") : tr("그래픽 삭제")}
            </DialogTitle>
            <DialogDescription>
              {section
                ? tr(
                    "‘{{value0}}’ 섹션과 안에 있는 그래픽 {{value1}}개를 큐시트에서 삭제합니다.",
                    {
                      value0: section.title,
                      value1: cue.entries.filter(
                        (item) => item.sectionId === section.id,
                      ).length,
                    },
                  )
                : tr(
                    "하위 항목을 포함한 그래픽 {{value0}}개를 삭제합니다. 원본 그래픽은 유지됩니다.",
                    { value0: cueBranch(cue.entries, selectedId).length },
                  )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(false)}>
              {tr("취소")}
            </Button>
            <Button
              onClick={() => {
                mutate(
                  {
                    type: section ? "remove-section" : "remove-entry",
                    id: selectedId,
                  },
                  "선택 항목을 삭제했습니다.",
                );
                removed.current = true;
                setRemoving(false);
                setMobile("tree");
                select("", false);
              }}
            >
              {tr("삭제")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function AddSection({
  draftKey,
  onAdded,
}: {
  draftKey: string;
  onAdded: (id: string) => void;
}) {
  useLocale();
  const { commit } = useCueEditing();
  const { person } = useMock();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(() => creationDrafts.get(draftKey) ?? "");
  const submitted = useRef(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (value) submitted.current = false;
        setOpen(value);
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm">
          <Plus size={15} />
          {tr("섹션 추가")}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="cue-work-dialog"
        onCloseAutoFocus={(event) => {
          if (submitted.current) {
            event.preventDefault();
            focusDetail();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{tr("새 섹션")}</DialogTitle>
          <DialogDescription>
            {tr("기사·꼭지 이름으로 섹션을 만듭니다.")}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!title.trim()) return;
            const id = newId();
            if (
              !commit({
                type: "add-section",
                section: {
                  id,
                  title,
                  author: person.name,
                  task: "",
                  notes: "",
                },
              })
            )
              return;
            creationDrafts.delete(draftKey);
            submitted.current = true;
            setTitle("");
            setOpen(false);
            onAdded(id);
          }}
        >
          <label htmlFor="new-cue-section">{tr("섹션 이름")}</label>
          <Input
            id="new-cue-section"
            required
            maxLength={160}
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
              creationDrafts.set(draftKey, event.target.value);
            }}
            placeholder={tr("예: 지역 축제 현장")}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
            >
              {tr("취소")}
            </Button>
            <Button type="submit" disabled={!title.trim()}>
              {tr("섹션 만들기")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SectionFields({
  section,
  draftKey,
  editable,
  onSaved,
}: {
  section: CueSection;
  draftKey: string;
  editable: boolean;
  onSaved: () => void;
}) {
  useLocale();
  const { commit } = useCueEditing();
  const current = {
    title: section.title,
    task: section.task,
    notes: section.notes,
  };
  const [draft, setDraft] = useState(
    () => sectionDrafts.get(draftKey) ?? current,
  );
  const dirty = JSON.stringify(draft) !== JSON.stringify(current);
  const change = (patch: Partial<typeof current>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    sectionDrafts.set(draftKey, next);
  };
  if (!editable)
    return (
      <div className="cue-work-read-detail">
        <h3>{section.title}</h3>
        <h4>{tr("필요한 작업")}</h4>
        <p>{section.task || tr("아직 작성된 작업이 없습니다.")}</p>
        <h4>{tr("전달사항")}</h4>
        <p>{section.notes || tr("전달사항이 없습니다.")}</p>
      </div>
    );
  return (
    <form
      className="cue-work-fields"
      onSubmit={(event) => {
        event.preventDefault();
        if (!draft.title.trim()) return;
        const requestId = newId();
        if (
          !commit({
            type: "section",
            id: section.id,
            ...draft,
            requestId,
          })
        )
          return;
        const saved = {
          title: draft.title.trim(),
          task: draft.task.trim(),
          notes: draft.notes.trim(),
        };
        setDraft(saved);
        sectionDrafts.delete(draftKey);
        onSaved();
      }}
    >
      <label htmlFor="work-section-title">{tr("섹션 이름")}</label>
      <Input
        id="work-section-title"
        value={draft.title}
        required
        maxLength={160}
        onChange={(event) => change({ title: event.target.value })}
      />
      <label htmlFor="work-section-task">{tr("필요한 작업")}</label>
      <textarea
        id="work-section-task"
        value={draft.task}
        maxLength={2000}
        rows={5}
        onChange={(event) => change({ task: event.target.value })}
        placeholder={tr("예: 지역별 투표율 비교 그래픽, 인터뷰 이름 자막 2개")}
      />
      <label htmlFor="work-section-notes">{tr("전달사항")}</label>
      <textarea
        id="work-section-notes"
        value={draft.notes}
        maxLength={4000}
        rows={6}
        onChange={(event) => change({ notes: event.target.value })}
        placeholder={tr(
          "표현 방법, 사용할 문구, 참고 자료와 제작 시 유의할 내용을 적어 주세요.",
        )}
      />
      <div className="cue-work-form-actions">
        <span>{dirty ? tr("저장하지 않은 입력") : tr("저장됨")}</span>
        <Button
          type="button"
          variant="quiet"
          disabled={!dirty}
          onClick={() => {
            setDraft(current);
            sectionDrafts.delete(draftKey);
          }}
        >
          {tr("변경 취소")}
        </Button>
        <Button type="submit" disabled={!dirty || !draft.title.trim()}>
          {tr("내용 저장")}
        </Button>
      </div>
    </form>
  );
}

function EntryFields({
  cue,
  entry,
  draftKey,
  editable,
  canPlace,
  onSaved,
}: {
  cue: Cue;
  entry: CueEntry;
  draftKey: string;
  editable: boolean;
  canPlace: boolean;
  onSaved: () => void;
}) {
  useLocale();
  const { data } = usePrograms();
  const { person } = useMock();
  const { commit } = useCueEditing();
  const current = {
    headline: entry.headline,
    image: entry.image,
    imageSource: entry.imageSource,
    inputs: entry.inputs ?? {},
  };
  const [draft, setDraft] = useState(
    () => entryDrafts.get(draftKey) ?? current,
  );
  const [hoveredFieldId, setHoveredFieldId] = useState<string | null>(null);
  const [focusedFieldId, setFocusedFieldId] = useState<string | null>(null);
  const activeFieldId = hoveredFieldId ?? focusedFieldId;
  const dirty = JSON.stringify(draft) !== JSON.stringify(current);
  const values = editable ? draft : current;
  const graphic = data.graphics.find((item) => item.id === entry.ref.graphicId);
  const publication = graphic?.publications.find(
    (item) => item.revision === entry.ref.revision,
  );
  const document = publication ? publicationDocument(publication) : null;
  const fields = document?.fields ?? [];
  const change = (patch: Partial<typeof current>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    entryDrafts.set(draftKey, next);
  };
  return (
    <div className="cue-work-fields">
      {publication ? (
        <div className="cue-work-preview">
          <CueEntryPreview
            title={cue.program}
            variant={publication.variant}
            headline={values.headline || "문구를 입력하세요"}
            imageSource={values.imageSource}
            entry={{ ...entry, ...values }}
          />
          <p>
            {tr("{{value0}} · 예시 미리보기", {
              value0: refLabel(data, entry.ref),
            })}
          </p>
        </div>
      ) : (
        <p role="alert">{tr("적용된 그래픽 게시본을 찾을 수 없습니다.")}</p>
      )}
      {publication && (
        <CueItemEditor
          cue={cue}
          entry={entry}
          draftEntry={{ ...entry, ...values }}
          onApplied={(entries) => {
            const prefix = draftKey.slice(0, draftKey.lastIndexOf(":"));
            for (const item of entries)
              entryDrafts.delete(`${prefix}:${item.id}`);
            onSaved();
          }}
        />
      )}
      {graphic && allowed(pageById("graphics"), person) && (
        <Link
          className="quiet-link"
          to={editorPath(graphic.id)}
          search={{
            cue: cue.id,
            revision: `r${entry.ref.revision}`,
            fromCueWork: entry.id,
          }}
        >
          {tr("그래픽 원본 열기 ")}
          <ArrowUpRight size={14} />
        </Link>
      )}
      <label htmlFor="work-entry-section">{tr("소속 섹션")}</label>
      <select
        id="work-entry-section"
        value={entry.sectionId ?? ""}
        disabled={!canPlace}
        onChange={(event) => {
          const sectionId = event.target.value;
          commit({
            type: "place-entry",
            id: entry.id,
            sectionId,
          });
        }}
      >
        {!cue.sections?.some((section) => section.id === entry.sectionId) && (
          <option value="">{tr("미지정")}</option>
        )}
        {cue.sections?.map((section) => (
          <option key={section.id} value={section.id}>
            {section.title}
          </option>
        ))}
      </select>
      <form
        className="cue-work-entry-form"
        onSubmit={(event) => {
          event.preventDefault();
          const session = createUsageSession(cue, entry.id);
          session.drafts = session.drafts.map((item) =>
            item.id === entry.id ? { ...item, ...draft } : item,
          );
          if (
            !commit({
              type: "usage",
              id: entry.id,
              session,
            })
          )
            return;
          entryDrafts.delete(draftKey);
          onSaved();
        }}
      >
        {document && (
          <CueFieldPage
            fields={fields}
            activeFieldId={activeFieldId}
            onFieldHover={setHoveredFieldId}
            onFieldFocus={setFocusedFieldId}
          >
            {(field) => {
              const value = inputValue(
                document,
                { ...entry, ...values },
                field,
              );
              const updateInput = (
                next: Parameters<typeof setUsageInput>[2],
              ) => {
                const updated = setUsageInput(
                  { ...entry, ...draft },
                  field,
                  next,
                );
                change({
                  headline: updated.headline,
                  image: updated.image,
                  imageSource: updated.imageSource,
                  inputs: updated.inputs ?? {},
                });
              };
              return field.type === "text" ? (
                <>
                  <label htmlFor={`work-entry-${field.id}`}>
                    {field.id === "headline" ? tr("방송 문구") : field.label}
                  </label>
                  <textarea
                    id={`work-entry-${field.id}`}
                    value={typeof value === "string" ? value : ""}
                    readOnly={!editable}
                    maxLength={field.id === "headline" ? 500 : 4000}
                    rows={2}
                    onChange={(event) => updateInput(event.target.value)}
                  />
                </>
              ) : (
                <>
                  <label htmlFor={`work-entry-${field.id}`}>
                    {field.id === "image"
                      ? tr("이미지·자료 이름")
                      : field.label}
                  </label>
                  <Input
                    id={`work-entry-${field.id}`}
                    value={typeof value !== "string" ? value.name : ""}
                    readOnly={!editable}
                    maxLength={160}
                    onChange={(event) =>
                      updateInput({
                        name: event.target.value,
                        source: typeof value !== "string" ? value.source : "",
                      })
                    }
                  />
                  {editable && (
                    <CueImageInput
                      image={typeof value !== "string" ? value.name : ""}
                      imageSource={
                        typeof value !== "string" ? value.source : ""
                      }
                      onChange={(patch) =>
                        updateInput({
                          name: patch.image ?? "",
                          source: patch.imageSource ?? "",
                        })
                      }
                    />
                  )}
                </>
              );
            }}
          </CueFieldPage>
        )}
        {!fields.length && <p className="muted">{tr("연결된 입력 없음")}</p>}
        {editable && !!fields.length && (
          <div className="cue-work-form-actions">
            <span>{dirty ? tr("저장하지 않은 입력") : tr("저장됨")}</span>
            <Button
              type="button"
              variant="quiet"
              disabled={!dirty}
              onClick={() => {
                setDraft(current);
                entryDrafts.delete(draftKey);
              }}
            >
              {tr("변경 취소")}
            </Button>
            <Button type="submit" disabled={!dirty}>
              {tr("입력 저장")}
            </Button>
          </div>
        )}
      </form>
    </div>
  );
}
