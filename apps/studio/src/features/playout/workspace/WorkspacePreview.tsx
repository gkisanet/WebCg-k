import {
  ChevronDown,
  LayoutPanelTop,
  ListPlus,
  Monitor,
  RotateCcw,
  Save,
  Square,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../../components/ui/dropdown-menu";
import { Input } from "../../../components/ui/input";
import { formatLocale, tr, useLocale } from "../../../i18n";
import { WorkHeader } from "../../../shell/WorkHeader";
import { WorkSettingsContent } from "../../../shell/work-context";
import { useMock } from "../../../state";
import { HtmlControls } from "../../html-editor/HtmlControls";
import {
  type HtmlPreviewControl,
  HtmlRuntimePreview,
  initialHtmlPreview,
} from "../../html-editor/HtmlRuntimePreview";
import { htmlControlExample } from "../../html-editor/html-control-examples";
import {
  type HtmlDocument,
  type HtmlValue,
  htmlLayout,
} from "../../html-editor/html-graphic-document";
import { ReferenceBackdropMenu } from "../../preview-backdrop/ReferenceBackdropControls";
import {
  type ReferenceBackdropState,
  useReferenceBackdropMedia,
} from "../../preview-backdrop/useReferenceBackdropMedia";
import { PlayoutActivityDialog } from "../PlayoutActivity";
import { PanelWorkspace } from "./PanelWorkspace";
import {
  BoardInk,
  type InkStroke,
  type PreviewBoard,
  PreviewWhiteboard,
} from "./PreviewWhiteboard";
import {
  canPlacePanel,
  groupIds,
  groupNames,
  moveWorkspacePanel,
  openWorkspacePanel,
  type PanelLayout,
  panelIds,
  parsePanelLayout,
  type WorkspacePanel,
  workspacePanels,
  workspacePreset,
  workspacePresetNames,
} from "./workspace-layout";
import "./workspace-preview.css";

type Kind = "scoreboard" | "timer";
const rulerStops = Array.from({ length: 25 }, (_, n) => n);
type Values = Record<string, HtmlValue>;
type StoredPreview = {
  layout: PanelLayout;
  saved: { name: string; layout: PanelLayout }[];
  boards: PreviewBoard[];
  selectedBoard: string;
};
const emptyBoard = (name: string): PreviewBoard => ({
  id: crypto.randomUUID(),
  name,
  strokes: [],
  redo: [],
});
function validBoard(value: unknown): value is PreviewBoard {
  if (!value || typeof value !== "object") return false;
  const v = value as PreviewBoard;
  return (
    typeof v.id === "string" &&
    v.id.length > 0 &&
    v.id.length < 100 &&
    typeof v.name === "string" &&
    v.name.length <= 80 &&
    [v.strokes, v.redo].every(
      (strokes) =>
        Array.isArray(strokes) &&
        strokes.length <= 500 &&
        strokes.every(
          (s) =>
            s &&
            typeof s.id === "string" &&
            ["pen", "highlighter", "eraser"].includes(s.tool) &&
            /^#[\da-f]{6}$/i.test(s.color) &&
            Number.isFinite(s.width) &&
            s.width > 0 &&
            s.width <= 100 &&
            Array.isArray(s.points) &&
            s.points.length <= 4000 &&
            s.points.every(
              (p) =>
                p &&
                Number.isFinite(p.x) &&
                p.x >= 0 &&
                p.x <= 1920 &&
                Number.isFinite(p.y) &&
                p.y >= 0 &&
                p.y <= 1080 &&
                Number.isFinite(p.pressure) &&
                p.pressure >= 0 &&
                p.pressure <= 1,
            ),
        ),
    )
  );
}
function readPreview(key: string): StoredPreview {
  const board = emptyBoard("경기 분석");
  const fallback: StoredPreview = {
    layout: workspacePreset(),
    saved: [],
    boards: [board],
    selectedBoard: board.id,
  };
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!value || typeof value !== "object") return fallback;
    const boards: PreviewBoard[] = Array.isArray(value.boards)
      ? Array.from(
          new Map<string, PreviewBoard>(
            value.boards
              .filter(validBoard)
              .map((item: PreviewBoard) => [item.id, item]),
          ).values(),
        ).slice(0, 12)
      : [];
    const saved: StoredPreview["saved"] = Array.isArray(value.saved)
      ? value.saved
          .filter(
            (v: { name?: unknown }) =>
              typeof v?.name === "string" && v.name.trim().length > 0,
          )
          .slice(0, 12)
          .map((v: { name: string; layout: unknown }) => ({
            name: v.name.slice(0, 40),
            layout: parsePanelLayout(v.layout),
          }))
      : [];
    return {
      layout: parsePanelLayout(value.layout),
      saved,
      boards: boards.length ? boards : [board],
      selectedBoard: boards.some((b) => b.id === value.selectedBoard)
        ? value.selectedBoard
        : (boards[0]?.id ?? board.id),
    };
  } catch {
    return fallback;
  }
}

function PreviewMonitor({
  name,
  doc,
  values,
  ink,
  referenceMedia,
  empty,
}: {
  name: "PVW" | "PGM";
  doc: HtmlDocument;
  values: Values;
  ink: InkStroke[];
  referenceMedia?: ReferenceBackdropState | null;
  empty?: boolean;
}) {
  useLocale();
  const control = useRef<HtmlPreviewControl | null>(null);
  const [status, setStatus] = useState(initialHtmlPreview);
  return (
    <section
      className="wp-monitor"
      data-monitor={name}
      aria-label={tr("{{value0}} 예시 모니터", { value0: name })}
    >
      <header>
        <strong>{name}</strong>
        <span>
          {name === "PVW" ? tr("개인 미리보기") : tr("출력 화면 예시")}
        </span>
        <small>
          {status.phase === "error" ? tr("확인 필요") : "1920 × 1080"}
        </small>
      </header>
      <div className="wp-monitor-body">
        <div className="wp-runtime" data-empty={empty || undefined}>
          <HtmlRuntimePreview
            doc={doc}
            data={values}
            focused={false}
            guides={false}
            control={control}
            onStatus={setStatus}
            referenceMedia={referenceMedia}
            caption={tr("{{value0}} 예시", { value0: name })}
            initialDisplay="animated"
          />
        </div>
        {!empty && <BoardInk strokes={ink} className="wp-monitor-ink" />}
        {empty && <p className="wp-monitor-empty">{tr("예시 화면 적용 전")}</p>}
        {status.error && (
          <p className="wp-monitor-error" role="alert">
            {status.error}
          </p>
        )}
      </div>
    </section>
  );
}

export function WorkspacePreview() {
  useLocale();
  const { person, workspace } = useMock();
  return (
    <PreviewWork
      key={`${person.id}:${workspace.id}`}
      storageKey={`webcg:reference:panel-workspace:${person.id}:${workspace.id}`}
    />
  );
}
function PreviewWork({ storageKey }: { storageKey: string }) {
  useLocale();
  const [stored, setStored] = useState(() => readPreview(storageKey));
  const referenceBackdrop = useReferenceBackdropMedia();
  const [notice, setNotice] = useState("");
  const [saveName, setSaveName] = useState("");
  const [rename, setRename] = useState<{ name: string; value: string } | null>(
    null,
  );
  const [kind, setKind] = useState<Kind>("scoreboard");
  const documents = useMemo(
    () => ({
      scoreboard: htmlControlExample("scoreboard", htmlLayout()),
      timer: htmlControlExample("timer", htmlLayout()),
    }),
    [],
  );
  const [values, setValues] = useState<Record<Kind, Values>>(() => ({
    scoreboard: { ...documents.scoreboard.values },
    timer: { ...documents.timer.values },
  }));
  const [program, setProgram] = useState<{ kind: Kind; values: Values } | null>(
    null,
  );
  const [controlTarget, setControlTarget] = useState<"preview" | "program">(
    "preview",
  );
  const [boardOnAir, setBoardOnAir] = useState<string | null>(null);
  const [inkDraft, setInkDraft] = useState<InkStroke | null>(null);
  const [selected, setSelected] = useState("경기 스코어");
  const [title, setTitle] = useState("시민과 함께하는 주말 스포츠");
  const [position, setPosition] = useState(0);
  const [history, setHistory] = useState<{ id: string; text: string }[]>([]);
  const [activityOpen, setActivityOpen] = useState(false);
  const [demoState, setDemoState] = useState<
    "normal" | "empty" | "error" | "dense"
  >("normal");
  const board =
    stored.boards.find((item) => item.id === stored.selectedBoard) ??
    stored.boards[0];
  const layout = stored.layout;
  const baseline =
    stored.saved.find((item) => item.name === layout.preset)?.layout ??
    workspacePreset(
      workspacePresetNames.find((name) => name === layout.preset),
    );
  const modified =
    JSON.stringify({ ...layout, preset: "", focus: "" }) !==
    JSON.stringify({ ...baseline, preset: "", focus: "" });
  const latest = useRef(stored);
  latest.current = stored;
  const [persisted, setPersisted] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(storageKey, JSON.stringify(stored));
        setPersisted("");
      } catch {
        setPersisted(
          "브라우저 보관을 사용할 수 없어 현재 화면에서만 유지됩니다.",
        );
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [stored, storageKey]);
  useEffect(() => {
    const flush = () => {
      try {
        localStorage.setItem(storageKey, JSON.stringify(latest.current));
      } catch {
        /* already shown by the autosave effect */
      }
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [storageKey]);
  const changeLayout = (next: PanelLayout) =>
    setStored((s) => ({ ...s, layout: next }));
  const log = (label: string) =>
    setHistory((old) =>
      [
        {
          id: crypto.randomUUID(),
          text: `${new Date().toLocaleTimeString(formatLocale())} · ${label}`,
        },
        ...old,
      ].slice(0, 100),
    );
  const open = (id: WorkspacePanel) =>
    changeLayout(openWorkspacePanel(layout, id));
  const choosePreset = (name: (typeof workspacePresetNames)[number]) => {
    changeLayout(workspacePreset(name));
    setNotice(`${name} 보기`);
  };
  const controlKind =
    controlTarget === "program" && program ? program.kind : kind;
  const controlValues =
    controlTarget === "program" && program ? program.values : values[kind];
  const controlDocument = documents[controlKind];
  const denseControl = controlDocument.controls?.find(
    (item) => item.kind === "action",
  );
  const controlsDocument =
    demoState === "dense" && denseControl
      ? {
          ...controlDocument,
          controls: Array.from({ length: 48 }, (_, index) => ({
            ...denseControl,
            id: `layout-example-${index}`,
            label: `${index + 1}. 홈팀 득점 반영 · Live control example`,
          })),
        }
      : controlDocument;
  const currentInk = board
    ? [...board.strokes, ...(inkDraft ? [inkDraft] : [])]
    : [];
  const outputBoard = stored.boards.find((item) => item.id === boardOnAir);
  const outputInk = outputBoard
    ? [
        ...outputBoard.strokes,
        ...(outputBoard.id === board?.id && inkDraft ? [inkDraft] : []),
      ]
    : [];
  const saveLayout = () => {
    const name = saveName.trim();
    if (!name) return;
    setStored((s) => ({
      ...s,
      saved: [
        ...s.saved.filter((v) => v.name !== name),
        { name, layout: structuredClone(s.layout) },
      ].slice(-12),
    }));
    setSaveName("");
    setNotice(`‘${name}’ 배치를 보관했습니다.`);
  };
  const renameLayout = () => {
    const name = rename?.value.trim();
    if (
      !rename ||
      !name ||
      stored.saved.some(
        (item) => item.name === name && item.name !== rename.name,
      )
    )
      return;
    setStored((s) => ({
      ...s,
      saved: s.saved.map((item) =>
        item.name === rename.name ? { ...item, name } : item,
      ),
      layout:
        s.layout.preset === rename.name
          ? { ...s.layout, preset: name }
          : s.layout,
    }));
    setRename(null);
    setNotice(`‘${name}’ 배치로 이름을 바꿨습니다.`);
  };
  if (!board) return null;
  const panelContents = {
    timeline: (
      <div className="wp-timeline">
        <div className="wp-timeline-tools">
          <span>{tr("정규 순서")}</span>
          <span className="wp-divider" />
          <label htmlFor="wp-preview-position">
            {tr("PVW 위치")}
            <Input
              type="number"
              min={0}
              max={24}
              id="wp-preview-position"
              aria-label={tr("예시 PVW 위치")}
              value={position}
              onChange={(e) =>
                setPosition(Math.max(0, Math.min(24, Number(e.target.value))))
              }
            />
          </label>
          <Button size="sm" variant="ghost" onClick={() => open("markers")}>
            {tr("마커")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => open("inspector")}>
            {tr("선택 그래픽")}
          </Button>
        </div>
        <div className="wp-timeline-scroll">
          <div
            className="wp-timeline-grid"
            style={{ "--wp-cursor": position } as React.CSSProperties}
          >
            <div className="wp-ruler">
              <span>GU</span>
              {rulerStops.map((n) => (
                <button
                  key={`gu-${n}`}
                  type="button"
                  aria-label={tr("{{value0}} GU 미리보기", { value0: n })}
                  onClick={() => setPosition(n)}
                >
                  {n}
                </button>
              ))}
            </div>
            {[
              ["메인", ["오프닝", "경기 스코어", "경기 분석", "경기 결과"]],
              ["자막", ["선수 소개", "기록 비교", "다음 경기 안내"]],
              ["상시", ["프로그램 로고", "토론 타이머"]],
            ].map(([track, blocks], row) => (
              <div className="wp-track" key={String(track)}>
                <span>{track}</span>
                {(blocks as string[]).map((name, index) => (
                  <button
                    type="button"
                    key={name}
                    data-selected={selected === name}
                    style={{
                      gridColumn: `${2 + index * 5 + row * 2} / span 4`,
                    }}
                    onClick={() => {
                      setSelected(name);
                      setPosition(index * 5 + row * 2);
                      if (name === "토론 타이머") setKind("timer");
                      else if (name === "경기 스코어") setKind("scoreboard");
                    }}
                  >
                    <strong>{name}</strong>
                    <small>
                      {tr("{{value0}} GU · 4칸", {
                        value0: index * 5 + row * 2,
                      })}
                    </small>
                  </button>
                ))}
              </div>
            ))}
            <div className="wp-playhead" aria-hidden="true" />
          </div>
        </div>
        <div className="wp-panel-status">
          {tr("선택: {{value0}} · 예시 타임라인", { value0: selected })}
        </div>
      </div>
    ),
    whiteboard: (
      <PreviewWhiteboard
        board={board}
        boards={stored.boards}
        select={(id) => {
          setInkDraft(null);
          setStored((s) => ({ ...s, selectedBoard: id }));
        }}
        create={() => {
          if (stored.boards.length >= 12) {
            setNotice("연습 보드는 최대 12개입니다.");
            return;
          }
          const next = emptyBoard(`새 보드 ${stored.boards.length + 1}`);
          setStored((s) => ({
            ...s,
            boards: [...s.boards, next],
            selectedBoard: next.id,
          }));
        }}
        change={(next) =>
          setStored((s) => ({
            ...s,
            boards: s.boards.map((b) => (b.id === next.id ? next : b)),
          }))
        }
        draftChange={setInkDraft}
        onAir={boardOnAir === board.id}
        toggleOutput={() => {
          setBoardOnAir(boardOnAir === board.id ? null : board.id);
          if (!program) setProgram({ kind, values: { ...values[kind] } });
          log("판서 PGM 예시 표시 변경");
        }}
      />
    ),
    html: (
      <div className="wp-html-panel">
        <div className="wp-control-target">
          <label>
            {tr("조작 대상")}
            <select
              aria-label={tr("HTML 조작 대상")}
              value={controlTarget}
              onChange={(e) =>
                setControlTarget(e.target.value as "preview" | "program")
              }
            >
              <option value="preview">{tr("PVW 준비")}</option>
              <option value="program" disabled={!program}>
                {tr("PGM 예시 제어")}
              </option>
            </select>
          </label>
          <label>
            {tr("그래픽")}
            <select
              aria-label={tr("HTML 그래픽")}
              value={controlKind}
              disabled={controlTarget === "program"}
              onChange={(e) => setKind(e.target.value as Kind)}
            >
              <option value="scoreboard">{tr("경기 스코어")}</option>
              <option value="timer">{tr("토론 타이머")}</option>
            </select>
          </label>
          <small>
            {controlTarget === "program"
              ? tr("PGM 예시의 그래픽에 고정")
              : tr("개인 미리보기에 반영")}
          </small>
        </div>
        <HtmlControls
          document={controlsDocument}
          values={controlValues}
          disabled={demoState === "error"}
          change={(patch) => {
            if (controlTarget === "program")
              setProgram((p) =>
                p ? { ...p, values: { ...p.values, ...patch } } : null,
              );
            else setValues((v) => ({ ...v, [kind]: { ...v[kind], ...patch } }));
            log(
              `${controlTarget === "program" ? "PGM 예시" : "PVW"} HTML 버튼 조작`,
            );
          }}
        />
        {demoState === "error" && (
          <p role="alert">
            {tr("예시 연결이 끊겼습니다. 입력은 보존되어 있습니다.")}
            <Button
              size="sm"
              variant="outline"
              onClick={() => setDemoState("normal")}
            >
              {tr("예시 연결 복구")}
            </Button>
          </p>
        )}
      </div>
    ),
    outline: (
      <div className="wp-list-panel">
        <div className="wp-panel-label">
          {tr("방송 순서 ")}
          <small>{tr("예시 · 6개")}</small>
        </div>
        {demoState === "empty" ? (
          <p className="wp-empty">{tr("아직 그래픽이 없습니다.")}</p>
        ) : (
          [
            "오프닝",
            "경기 스코어",
            "선수 소개",
            "경기 분석",
            "기록 비교",
            "경기 결과",
          ].map((name, i) => (
            <button
              type="button"
              key={name}
              aria-pressed={selected === name}
              onClick={() => {
                setSelected(name);
                setPosition(i * 4);
              }}
            >
              <span>{String(i + 1).padStart(2, "0")}</span>
              <strong>{name}</strong>
              <small>{i * 4} GU</small>
            </button>
          ))
        )}
      </div>
    ),
    inspector: (
      <div className="wp-form-panel">
        <div className="wp-panel-label">{selected}</div>
        <label>
          {tr("방송 문구")}
          <textarea
            aria-label={tr("예시 방송 문구")}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label htmlFor="wp-selected-position">
          {tr("시작 위치")}
          <Input
            type="number"
            id="wp-selected-position"
            aria-label={tr("선택 그래픽 시작 위치")}
            value={position}
            min={0}
            max={24}
            onChange={(e) =>
              setPosition(Math.max(0, Math.min(24, Number(e.target.value))))
            }
          />
        </label>
        <label htmlFor="wp-board-name">
          {tr("긴 이름 확인")}
          <Input
            id="wp-board-name"
            aria-label={tr("판서 보드 이름")}
            value={board.name}
            maxLength={80}
            onChange={(e) =>
              setStored((s) => ({
                ...s,
                boards: s.boards.map((b) =>
                  b.id === board.id ? { ...b, name: e.target.value } : b,
                ),
              }))
            }
          />
        </label>
        <p className="wp-muted">
          {tr("입력은 패널을 이동하거나 숨겨도 유지됩니다.")}
        </p>
      </div>
    ),
    changes: (
      <div className="wp-form-panel">
        <div className="wp-panel-label">
          {tr("큐시트 변경 ")}
          <small>{tr("예시")}</small>
        </div>
        <p>{tr("경기 결과 · 방송 문구 수정")}</p>
        <div className="wp-comparison">
          <small>{tr("프로젝트 문구")}</small>
          <p>{tr("경기 결과를 전해드립니다")}</p>
          <small>{tr("새 큐시트 문구")}</small>
          <p>{tr("접전 끝에 승리한 홈팀… 주요 장면 분석")}</p>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setTitle("접전 끝에 승리한 홈팀… 주요 장면 분석");
            log("예시 변경 문구 선택");
          }}
        >
          {tr("예시 문구 적용")}
        </Button>
      </div>
    ),
    history: (
      <div className="wp-form-panel">
        <div className="wp-panel-label">{tr("이 화면의 조작")}</div>
        {history.length ? (
          <ol className="wp-history">
            {history.map((entry) => (
              <li key={entry.id}>{entry.text}</li>
            ))}
          </ol>
        ) : (
          <p className="wp-empty">{tr("아직 조작 기록이 없습니다.")}</p>
        )}
      </div>
    ),
    markers: (
      <div className="wp-form-panel">
        <div className="wp-panel-label">
          {tr("마커 ")}
          <small>{tr("예시")}</small>
        </div>
        {[
          [0, "오프닝"],
          [8, "주요 장면"],
          [20, "경기 결과"],
        ].map(([gu, label]) => (
          <Button
            key={gu}
            size="sm"
            variant="outline"
            onClick={() => setPosition(Number(gu))}
          >
            {gu} GU · {label}
          </Button>
        ))}
        <label>
          {tr("작업 메모")}
          <textarea
            aria-label={tr("마커 작업 메모")}
            placeholder={tr("패널 전환 중에도 유지되는 메모")}
          />
        </label>
      </div>
    ),
  };
  return (
    <section className="page workspace-preview">
      <WorkHeader
        parents={[
          {
            get label() {
              return tr("송출 프로젝트");
            },
            to: "/playout/",
            get ariaLabel() {
              return tr("송출 프로젝트 목록");
            },
          },
        ]}
        title={tr("워크스페이스 배치 검토")}
        notification={
          <PlayoutActivityDialog
            open={activityOpen}
            change={setActivityOpen}
            projectTitle="워크스페이스 배치 검토 · 예시"
          >
            <div className="wp-form-panel">
              <p>{tr("이 화면의 예시 조작 기록")}</p>
              {history.length ? (
                <ol className="wp-history">
                  {history.map((entry) => (
                    <li key={entry.id}>{entry.text}</li>
                  ))}
                </ol>
              ) : (
                <p>{tr("아직 조작 기록이 없습니다.")}</p>
              )}
            </div>
          </PlayoutActivityDialog>
        }
      >
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="sm"
              variant="outline"
              aria-label={tr("워크스페이스 보기")}
            >
              <LayoutPanelTop aria-hidden="true" />
              <span className="wp-view-name" title={layout.preset}>
                {layout.preset}
                {modified ? tr(" · 변경됨") : ""}
              </span>
              <ChevronDown aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {workspacePresetNames.map((name) => (
              <DropdownMenuItem key={name} onSelect={() => choosePreset(name)}>
                {name}
              </DropdownMenuItem>
            ))}
            {stored.saved.length > 0 && <DropdownMenuSeparator />}
            {stored.saved.map((item) => (
              <DropdownMenuItem
                key={item.name}
                onSelect={() =>
                  changeLayout({
                    ...structuredClone(item.layout),
                    preset: item.name,
                  })
                }
              >
                {item.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </WorkHeader>
      <div className="wp-command-bar">
        <strong className="wp-preview-badge">{tr("배치 목업")}</strong>
        <span className="wp-muted">{tr("예시 데이터 · 브라우저 보관")}</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="outline">
              <ListPlus aria-hidden="true" />
              {tr("패널 열기")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {panelIds.map((id) => (
              <DropdownMenuItem key={id} onSelect={() => open(id)}>
                {workspacePanels[id].label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            changeLayout(workspacePreset());
            setNotice("기본 송출 배치로 복원했습니다.");
          }}
        >
          <RotateCcw aria-hidden="true" />
          {tr("배치 복원")}
        </Button>
        <span className="wp-command-spacer" />
        <ReferenceBackdropMenu
          media={referenceBackdrop.state}
          onSelectFile={referenceBackdrop.selectMediaFile}
          onStartCamera={referenceBackdrop.startCamera}
          onClear={referenceBackdrop.clearBackdrop}
          onRefreshDevices={referenceBackdrop.refreshDevices}
          buttonLabel={tr("카메라 배경")}
          variant="outline"
          size="sm"
        />
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setProgram({ kind, values: { ...values[kind] } });
            log("PVW를 PGM 예시에 적용");
          }}
        >
          <Monitor aria-hidden="true" />
          {tr("예시 화면 적용")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setProgram(null);
            setBoardOnAir(null);
            setControlTarget("preview");
            log("예시 화면 끄기");
          }}
        >
          <Square aria-hidden="true" />
          {tr("예시 화면 끄기")}
        </Button>
      </div>
      <PanelWorkspace
        layout={layout}
        change={changeLayout}
        panels={panelContents}
        monitors={
          <div className="wp-monitor-pair">
            <PreviewMonitor
              name="PVW"
              doc={documents[kind]}
              values={values[kind]}
              ink={currentInk}
              referenceMedia={referenceBackdrop.state}
            />
            <PreviewMonitor
              name="PGM"
              doc={documents[program?.kind ?? "scoreboard"]}
              values={program?.values ?? documents.scoreboard.values}
              ink={outputInk}
              referenceMedia={referenceBackdrop.state}
              empty={!program}
            />
          </div>
        }
      />
      <footer className="wp-footer">
        <span role="status">
          {persisted ||
            notice ||
            tr("패널 탭을 이동하거나 메뉴에서 나란히 볼 수 있습니다.")}
        </span>
        <span>{tr("외부 송출 연결 없음")}</span>
      </footer>
      <WorkSettingsContent
        section="workspace"
        label={tr("작업공간·배치")}
        order={10}
      >
        <fieldset className="work-settings-section wp-layout-settings">
          <legend>{tr("작업공간·배치")}</legend>
          <label>
            {tr("기본 보기")}
            <select
              aria-label={tr("기본 워크스페이스 보기")}
              value={
                workspacePresetNames.includes(layout.preset as "송출")
                  ? layout.preset
                  : ""
              }
              onChange={(e) => choosePreset(e.target.value as "송출")}
            >
              <option value="" disabled>
                {tr("내 배치")}
              </option>
              {workspacePresetNames.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          <label htmlFor="wp-layout-name">
            {tr("내 배치 이름")}
            <Input
              id="wp-layout-name"
              aria-label={tr("내 배치 이름")}
              maxLength={40}
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
            />
          </label>
          <Button
            variant="outline"
            disabled={
              !saveName.trim() ||
              (stored.saved.length >= 12 &&
                !stored.saved.some((s) => s.name === saveName.trim()))
            }
            onClick={saveLayout}
          >
            <Save aria-hidden="true" />
            {tr("현재 배치 저장")}
          </Button>
          {stored.saved.map((item) => (
            <div className="wp-saved-layout" key={item.name}>
              {rename?.name === item.name ? (
                <>
                  <Input
                    aria-label={tr("배치 새 이름")}
                    maxLength={40}
                    value={rename.value}
                    onChange={(event) =>
                      setRename({ ...rename, value: event.target.value })
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter") renameLayout();
                    }}
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={renameLayout}
                    disabled={
                      !rename.value.trim() ||
                      stored.saved.some(
                        (entry) =>
                          entry.name === rename.value.trim() &&
                          entry.name !== rename.name,
                      )
                    }
                  >
                    {tr("이름 변경 적용")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setRename(null)}
                  >
                    {tr("취소")}
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant="outline"
                    onClick={() =>
                      changeLayout({
                        ...structuredClone(item.layout),
                        preset: item.name,
                      })
                    }
                  >
                    {tr("{{value0}} 불러오기", { value0: item.name })}
                  </Button>
                  <Button
                    variant="ghost"
                    aria-label={tr("{{value0}} 배치 이름 변경", {
                      value0: item.name,
                    })}
                    onClick={() =>
                      setRename({ name: item.name, value: item.name })
                    }
                  >
                    {tr("이름 변경")}
                  </Button>
                  <Button
                    variant="ghost"
                    aria-label={tr("{{value0}} 배치 삭제", {
                      value0: item.name,
                    })}
                    onClick={() =>
                      setStored((s) => ({
                        ...s,
                        saved: s.saved.filter((v) => v.name !== item.name),
                      }))
                    }
                  >
                    {tr("삭제")}
                  </Button>
                </>
              )}
            </div>
          ))}
          <p>{tr("목업 · 브라우저에 개인 배치 보관")}</p>
          <label>
            {tr("검토할 예시 상태")}
            <select
              aria-label={tr("목업 예시 상태")}
              value={demoState}
              onChange={(e) => setDemoState(e.target.value as typeof demoState)}
            >
              <option value="normal">{tr("정상")}</option>
              <option value="empty">{tr("빈 목록")}</option>
              <option value="error">{tr("연결 오류")}</option>
              <option value="dense">{tr("긴 이름 · HTML 조작 48개")}</option>
            </select>
          </label>
        </fieldset>
      </WorkSettingsContent>
      <WorkSettingsContent
        section="panels"
        label={tr("패널·모니터")}
        order={20}
      >
        <fieldset className="work-settings-section wp-layout-settings">
          <legend>{tr("패널 위치")}</legend>
          {panelIds.map((id) => (
            <label key={id}>
              {workspacePanels[id].label}
              <select
                aria-label={tr("{{value0}} 패널 위치", {
                  value0: workspacePanels[id].label,
                })}
                value={layout.panels[id]}
                onChange={(e) =>
                  changeLayout(
                    moveWorkspacePanel(
                      layout,
                      id,
                      e.target.value as PanelLayout["panels"][WorkspacePanel],
                    ),
                  )
                }
              >
                <option value="hidden">{tr("숨김")}</option>
                {groupIds
                  .filter((group) => canPlacePanel(id, group))
                  .map((group) => (
                    <option key={group} value={group}>
                      {tr(groupNames[group])}
                    </option>
                  ))}
              </select>
            </label>
          ))}
        </fieldset>
      </WorkSettingsContent>
    </section>
  );
}
