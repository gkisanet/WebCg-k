import { useWorkPreference } from "../../connected/shell/use-work-preference";
import { tr, useLocale } from "../../i18n";
import "./grid-editor.css";
import { useBlocker } from "@tanstack/react-router";
import {
  Check,
  Columns2,
  ImagePlus,
  Maximize2,
  Merge,
  MousePointer2,
  Redo2,
  Rows2,
  Save,
  Scissors,
  Settings2,
  Trash2,
  TriangleAlert,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ResourceSaveAs,
  type SaveAsRecovery,
} from "../../components/ResourceSaveAs";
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
import type { Item } from "../../model";
import { WorkHeader } from "../../shell/WorkHeader";
import { GridPreview } from "./GridPreview";
import {
  clearGridDraft,
  type GridDraft as Draft,
  type GridDraftLease,
  gridDraftIdentity,
  readGridDraft,
  type StoredGridDraft,
  gridDraftSignature as signature,
  writeGridDraft,
} from "./grid-draft-store";
import {
  createGrid,
  createUniformGrid,
  deleteGridBoundary,
  type GridDocument,
  type GridPreset,
  gridAreaLimit,
  gridAxisLimit,
  gridLayout,
  gridMergeIssue,
  gridPixels,
  gridPresets,
  gridSplitPreview,
  mergeGridAreas,
  moveGridBoundary,
  replaceGridNode,
  splitGridArea,
} from "./grid-model";

type EditState = {
  present: Draft;
  past: Draft[];
  future: Draft[];
  saved: string;
  baseRevision: number | null;
  selected: string;
  selection?: string[];
};
const drafts = new Map<string, EditState>();
const draftLeases = new Map<string, GridDraftLease>();
const initialState = (
  draft: Draft,
  revision: number | null = null,
): EditState => ({
  present: draft,
  past: [],
  future: [],
  saved: signature(draft),
  baseRevision: revision,
  selected: gridLayout(draft.grid.root).areas[0]?.node.id ?? "",
});

type GridEditorProps = {
  item: Item & { grid: GridDocument };
  draftKey: string;
  canDesign: boolean;
  onSave: (draft: {
    title: string;
    grid: GridDocument;
  }) => void | number | Promise<void> | Promise<number>;
  connected?: boolean;
  workspaceId?: string;
  sourceRevision?: number;
  saveBlocked?: boolean;
  saveRecovery?: ReactNode;
  onSaveAs?: (draft: {
    title: string;
    grid: GridDocument;
  }) => void | Promise<void>;
  saveAsRecovery?: SaveAsRecovery;
};

export function GridEditorSurface(props: GridEditorProps) {
  useLocale();
  return (
    <GridEditorBody
      key={gridDraftIdentity(props.draftKey, props.connected ?? false)}
      {...props}
    />
  );
}

function GridDraftComparison({
  label,
  draft,
}: {
  label: string;
  draft: Draft;
}) {
  useLocale();
  const { reference, ...grid } = draft.grid;
  const comparison = {
    title: draft.title,
    grid: {
      ...grid,
      reference: reference
        ? {
            name: reference.name,
            opacity: reference.opacity,
            visible: reference.visible,
          }
        : null,
    },
  };
  return (
    <section aria-label={tr("{{value0}} 상세 비교", { value0: label })}>
      <p>{label}</p>
      {reference && (
        <img
          src={reference.url}
          alt={tr("{{value0}} 참고 이미지: {{value1}}", {
            value0: label,
            value1: reference.name,
          })}
          style={{ width: 160, maxHeight: 100, objectFit: "contain" }}
        />
      )}
      <pre
        style={{
          maxHeight: 240,
          overflow: "auto",
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
        }}
      >
        {JSON.stringify(comparison, null, 2)}
      </pre>
    </section>
  );
}

function GridEditorBody({
  item,
  draftKey,
  canDesign: editable,
  onSave,
  connected = false,
  workspaceId,
  sourceRevision,
  saveBlocked = false,
  saveRecovery,
  onSaveAs,
  saveAsRecovery,
}: GridEditorProps) {
  useLocale();
  const identity = gridDraftIdentity(draftKey, connected);
  const [storageLease] = useState(() => {
    const lease = draftLeases.get(identity) ?? { token: null };
    draftLeases.set(identity, lease);
    return lease;
  });
  const [busy, setBusy] = useState(false);
  const pendingWrite = useRef(false);
  const stored = { title: item.title, grid: item.grid };
  const [localEdit, setEdit] = useState<EditState>(() => {
    const previous = editable ? drafts.get(identity) : undefined;
    return previous &&
      (signature(previous.present) !== previous.saved ||
        previous.saved === signature(stored))
      ? previous
      : initialState(stored, sourceRevision ?? null);
  });
  const [readOnlySelection, setReadOnlySelection] = useState<{
    selected: string;
    selection?: string[];
  }>({ selected: "" });
  // Revoked editors can still read the saved guide, but their private draft
  // must not remain visible or be re-persisted as the server's document.
  const edit = editable
    ? localEdit
    : { ...initialState(stored, sourceRevision ?? null), ...readOnlySelection };
  const [hydratedFor, setHydratedFor] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<StoredGridDraft | null>(null);
  const [storageError, setStorageError] = useState("");
  const [storageReadFailed, setStorageReadFailed] = useState(false);
  const [storageState, setStorageState] = useState<
    "pending" | "saved" | "failed"
  >("pending");
  const [storageAttempt, retryStorage] = useState(0);
  const hydrationKey = `${editable}:${storageAttempt}`;
  const hydrated = hydratedFor === hydrationKey;
  const canDesign =
    editable && !busy && hydrated && !recovery && !storageReadFailed;
  const currentAccess = useRef(editable);
  currentAccess.current = editable;
  const [notice, setNotice] = useState("");
  const [presetOpen, setPresetOpen] = useState(false);
  const [preset, setPreset] = useState<GridPreset | "custom">("columns");
  const [customColumns, setCustomColumns] = useState("3");
  const [customRows, setCustomRows] = useState("2");
  const [multiple, setMultiple] = useState(false);
  const [quickSplit, setQuickSplit] = useState(false);
  const [splitPoint, setSplitPoint] = useState<{ x: number; y: number } | null>(
    null,
  );
  const [splitHorizontal, setSplitHorizontal] = useState(false);
  const [splitSnapDisabled, setSplitSnapDisabled] = useState(false);
  const quickOpener = useRef<HTMLButtonElement>(null);
  const quickCanvas = useRef<HTMLButtonElement>(null);
  const quickPointerDown = useRef<{ x: number; y: number } | null>(null);
  const quickHelp = useId();
  const [boundarySelection, setBoundarySelection] = useState("");
  const [zoom, setZoom] = useState<number | null>(null);
  const [stageSize, setStageSize] = useState({ width: 600, height: 480 });
  const viewport = useRef<HTMLDivElement>(null);
  const board = useRef<HTMLDivElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const presetOpener = useRef<HTMLButtonElement>(null);
  const uploadGeneration = useRef(0);
  const drag = useRef<{ before: Draft; boundaryId: string } | null>(null);
  const { grid, title } = edit.present;
  const { value: gridPreferences } = useWorkPreference("grid");
  const showSafe = connected
    ? (gridPreferences.showSafe ?? grid.showSafe)
    : grid.showSafe;
  const referenceGuide = connected
    ? (gridPreferences.guide ?? grid.guide)
    : grid.guide;
  useEffect(() => {
    if (!canDesign) {
      setQuickSplit(false);
      setSplitPoint(null);
    }
  }, [canDesign]);
  useEffect(() => {
    if (!quickSplit) return;
    const resetPointer = () => {
      quickPointerDown.current = null;
      setSplitHorizontal(false);
      setSplitSnapDisabled(false);
      setSplitPoint(null);
    };
    const key = (event: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      if (event.key === "Shift") setSplitHorizontal(event.shiftKey);
      if (event.key === "Alt") {
        setSplitSnapDisabled(event.altKey);
        if (document.activeElement === quickCanvas.current)
          event.preventDefault();
      }
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        setQuickSplit(false);
        resetPointer();
        if (document.activeElement === quickCanvas.current)
          quickOpener.current?.focus();
      }
    };
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", key);
    window.addEventListener("blur", resetPointer);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", key);
      window.removeEventListener("blur", resetPointer);
    };
  }, [quickSplit]);
  const customGrid = useMemo(
    () =>
      createUniformGrid(
        Number(customColumns),
        Number(customRows),
        grid.width,
        grid.height,
      ),
    [customColumns, customRows, grid.width, grid.height],
  );
  const { areas, boundaries } = useMemo(
    () => gridLayout(grid.root),
    [grid.root],
  );
  const activeIds = (edit.selection ?? [edit.selected]).filter((id) =>
    areas.some((area) => area.node.id === id),
  );
  const selectedIds = activeIds.length
    ? activeIds
    : areas[0]
      ? [areas[0].node.id]
      : [];
  const selected =
    areas.find(
      (entry) =>
        entry.node.id === edit.selected && selectedIds.includes(entry.node.id),
    ) ?? areas.find((entry) => selectedIds.includes(entry.node.id));
  const selectedBoundary = boundaries.find(
    (entry) => entry.node.id === boundarySelection,
  );
  const parent =
    selectedBoundary ??
    boundaries.find((entry) => entry.node.id === selected?.parent);
  const mergeIssue = gridMergeIssue(grid, selectedIds);
  const selectArea = (id: string, additive: boolean) => {
    setNotice("");
    setBoundarySelection("");
    const next =
      additive || multiple
        ? selectedIds.includes(id)
          ? selectedIds.filter((value) => value !== id)
          : [...selectedIds, id]
        : [id];
    const selection = next.length ? next : [id];
    if (!editable) {
      setReadOnlySelection({ selected: selection.at(-1) ?? id, selection });
      return;
    }
    setEdit((current) => ({
      ...current,
      selected: selection.at(-1) ?? id,
      selection,
    }));
  };
  const pixels = selected ? gridPixels(selected, grid) : null;
  const dirty = signature(edit.present) !== edit.saved;
  const storedSignature = signature(stored);
  const conflict =
    storedSignature !== edit.saved ||
    (sourceRevision !== undefined && edit.baseRevision !== sourceRevision);
  const fit = Math.max(
    0.02,
    Math.min(
      (stageSize.width - 56) / grid.width,
      (stageSize.height - 56) / grid.height,
    ),
  );
  const scale = zoom === null ? fit : zoom / 100;
  const quickPreview =
    quickSplit && canDesign && splitPoint
      ? gridSplitPreview(
          grid,
          splitPoint,
          splitHorizontal ? "y" : "x",
          splitSnapDisabled ? 0 : 8 / scale,
        )
      : null;
  const percent = Math.round(scale * 100);
  useEffect(() => {
    void scale;
    setSplitPoint(null);
  }, [scale]);
  const latest = useRef({ stored, sourceRevision, localEdit });
  latest.current = { stored, sourceRevision, localEdit };
  useEffect(() => {
    if (!editable) {
      setRecovery(null);
      setHydratedFor(hydrationKey);
      return;
    }
    let active = true;
    void storageAttempt;
    setHydratedFor(null);
    void readGridDraft(identity)
      .then(async (record) => {
        if (!active) return;
        // Saving can finish just before the tab closes and leave its redundant
        // backup behind. Remove only that exact token, without acquiring a
        // write lease from a read or touching another tab's newer draft.
        if (
          record &&
          signature(record.present) === signature(latest.current.stored)
        ) {
          await clearGridDraft(identity, { token: record.token });
          if (!active) return;
          record = null;
        }
        setStorageReadFailed(false);
        const memory = drafts.get(identity);
        if (memory && signature(memory.present) !== memory.saved) {
          setEdit(memory);
        } else if (
          record &&
          signature(record.present) !== signature(record.base) &&
          signature(record.present) !== signature(latest.current.stored)
        ) {
          setRecovery(record);
        } else if (
          memory &&
          memory.saved === signature(latest.current.stored) &&
          memory.baseRevision === (latest.current.sourceRevision ?? null)
        ) {
          setEdit(memory);
        } else {
          setEdit(
            initialState(
              latest.current.stored,
              latest.current.sourceRevision ?? null,
            ),
          );
        }
      })
      .catch(() => {
        if (active) {
          setStorageReadFailed(true);
          setStorageState("failed");
          setStorageError("이 브라우저의 초안을 확인하지 못했습니다.");
        }
      })
      .finally(() => {
        if (active) setHydratedFor(hydrationKey);
      });
    return () => {
      active = false;
    };
  }, [identity, editable, storageAttempt, hydrationKey]);
  useEffect(() => {
    if (!editable || !hydrated || recovery || busy || saveBlocked) return;
    if (signature(localEdit.present) === storedSignature) {
      if (
        localEdit.saved !== storedSignature ||
        localEdit.baseRevision !== (sourceRevision ?? null)
      )
        setEdit((current) => ({
          ...current,
          saved: storedSignature,
          baseRevision: sourceRevision ?? null,
        }));
    } else if (!dirty && conflict) {
      setEdit(initialState(latest.current.stored, sourceRevision ?? null));
    }
  }, [
    editable,
    hydrated,
    recovery,
    busy,
    saveBlocked,
    localEdit,
    storedSignature,
    sourceRevision,
    dirty,
    conflict,
  ]);
  useEffect(() => {
    if (!editable || !hydrated || recovery || storageReadFailed) return;
    drafts.set(identity, localEdit);
    let active = true;
    void storageAttempt;
    setStorageState("pending");
    const operation = dirty
      ? writeGridDraft(
          identity,
          JSON.parse(localEdit.saved) as Draft,
          localEdit.present,
          localEdit.baseRevision,
          storageLease,
        )
      : clearGridDraft(identity, storageLease);
    void operation
      .then(() => {
        if (active) {
          setStorageState("saved");
          setStorageError("");
        }
      })
      .catch((cause) => {
        if (active) {
          setStorageState("failed");
          setStorageError(
            cause instanceof Error && cause.message.startsWith("다른 탭")
              ? cause.message
              : "초안을 이 브라우저에 보관하지 못했습니다. 화면을 닫기 전에 저장하세요.",
          );
        }
      });
    return () => {
      active = false;
    };
  }, [
    identity,
    localEdit,
    editable,
    hydrated,
    recovery,
    dirty,
    storageAttempt,
    storageReadFailed,
    storageLease,
  ]);
  useBlocker({
    shouldBlockFn: () =>
      busy ||
      saveBlocked ||
      (editable &&
        dirty &&
        storageState !== "saved" &&
        !window.confirm(
          "초안 보관을 완료하지 못했습니다. 저장하지 않은 편집을 남겨 두고 이동하시겠습니까?",
        )),
    enableBeforeUnload: editable && (dirty || busy || saveBlocked),
  });
  useEffect(() => {
    if (!editable) {
      uploadGeneration.current++;
      drag.current = null;
    }
  }, [editable]);
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry)
        setStageSize({
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(
    () => () => {
      uploadGeneration.current++;
    },
    [],
  );
  const commit = (next: Draft) => {
    if (!canDesign) return;
    setNotice("");
    setEdit((current) =>
      signature(current.present) === signature(next)
        ? current
        : {
            ...current,
            past: [...current.past.slice(-39), current.present],
            present: next,
            future: [],
          },
    );
  };
  const changeGrid = (next: GridDocument) =>
    commit({ ...edit.present, grid: next });
  const pointAt = (event: { clientX: number; clientY: number }) => {
    const rect = board.current?.getBoundingClientRect();
    return rect && rect.width > 0 && rect.height > 0
      ? {
          x: (event.clientX - rect.left) / rect.width,
          y: (event.clientY - rect.top) / rect.height,
        }
      : null;
  };
  const commitQuickSplit = (
    point: { x: number; y: number },
    horizontal: boolean,
    snapDisabled: boolean,
  ) => {
    if (!canDesign || !quickSplit) return;
    const preview = gridSplitPreview(
      grid,
      point,
      horizontal ? "y" : "x",
      snapDisabled ? 0 : 8 / scale,
    );
    if (!preview?.valid) {
      setNotice(
        `양쪽 영역이 각각 48px 이상이어야 하며, 최대 ${gridAreaLimit}개까지 나눌 수 있습니다.`,
      );
      return;
    }
    changeGrid(
      splitGridArea(grid, preview.area.id, preview.axis, preview.ratio),
    );
    setEdit((current) => ({
      ...current,
      selected: preview.area.id,
      selection: undefined,
    }));
    setBoundarySelection("");
    setNotice(
      `${horizontal ? "가로" : "세로"}로 나눴습니다. 계속 클릭해 나누거나 Esc로 종료하세요.`,
    );
  };
  const undo = () => {
    setNotice("");
    setEdit((current) => {
      const last = current.past.at(-1);
      return !canDesign || !last
        ? current
        : {
            ...current,
            present: last,
            past: current.past.slice(0, -1),
            future: [current.present, ...current.future],
          };
    });
  };
  const redo = () => {
    setNotice("");
    setEdit((current) => {
      const first = current.future[0];
      return !canDesign || !first
        ? current
        : {
            ...current,
            present: first,
            past: [...current.past, current.present],
            future: current.future.slice(1),
          };
    });
  };
  const deleteBoundary = () => {
    if (!canDesign || !selectedBoundary || drag.current) return;
    const next = deleteGridBoundary(grid, selectedBoundary.node.id);
    if (next === grid) return;
    changeGrid(next);
    const adjacentIds = [
      ...selectedBoundary.node.before,
      ...selectedBoundary.node.after,
    ];
    const remaining = gridLayout(next.root).areas.find((area) =>
      adjacentIds.includes(area.node.id),
    );
    setEdit((current) => ({
      ...current,
      selected: remaining?.node.id ?? current.selected,
      selection: undefined,
    }));
    setBoundarySelection("");
    setNotice("분할선을 삭제했습니다. 되돌리기로 복원할 수 있습니다.");
    requestAnimationFrame(() => {
      board.current
        ?.querySelector<HTMLButtonElement>('.grid-area[aria-pressed="true"]')
        ?.focus({ preventScroll: true });
    });
  };
  const save = async () => {
    if (
      !canDesign ||
      !dirty ||
      !title.trim() ||
      conflict ||
      saveBlocked ||
      pendingWrite.current
    )
      return;
    const next = structuredClone({ ...edit.present, title: title.trim() });
    pendingWrite.current = true;
    setBusy(true);
    try {
      const nextRevision = await onSave(next);
      setEdit((current) => ({
        ...current,
        present: next,
        saved: signature(next),
        baseRevision:
          typeof nextRevision === "number"
            ? nextRevision
            : (sourceRevision ?? null),
      }));
      setNotice(
        connected
          ? "서버에 저장했습니다. 목록과 제작 가이드에 반영됩니다."
          : "목업에 저장했습니다. 목록 미리보기에도 반영됩니다.",
      );
    } catch (cause) {
      setNotice(
        cause instanceof Error ? cause.message : "저장하지 못했습니다.",
      );
    } finally {
      pendingWrite.current = false;
      setBusy(false);
    }
  };
  // Keep text-field undo native; document shortcuts apply while working on the canvas.
  const keyboard = (event: React.KeyboardEvent) => {
    if (presetOpen || event.defaultPrevented || event.nativeEvent.isComposing)
      return;
    const textInput = (event.target as HTMLElement).closest(
      "input, textarea, select, [contenteditable='true']",
    );
    if (
      quickSplit &&
      !textInput &&
      ["Delete", "Backspace"].includes(event.key)
    ) {
      event.preventDefault();
      return;
    }
    if (
      !textInput &&
      selectedBoundary &&
      (event.key === "Delete" || event.key === "Backspace") &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();
      deleteBoundary();
      return;
    }
    if (!(event.ctrlKey || event.metaKey)) return;
    if (event.key.toLowerCase() === "s") {
      event.preventDefault();
      save();
    }
    if (textInput) return;
    if (event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    }
  };
  const split = (axis: "x" | "y") => {
    setQuickSplit(false);
    setSplitPoint(null);
    if (!selected) return;
    const next = splitGridArea(grid, selected.node.id, axis);
    if (next === grid) {
      setNotice(
        `영역은 최대 ${gridAreaLimit}개이며, 나눌 방향의 크기가 96px 이상이어야 합니다.`,
      );
      return;
    }
    changeGrid(next);
    const index = areas.findIndex((area) => area.node.id === selected.node.id);
    setEdit((current) => ({
      ...current,
      selected: gridLayout(next.root).areas[index]?.node.id ?? current.selected,
    }));
  };
  const endDrag = () => {
    const gesture = drag.current;
    if (!gesture) return;
    drag.current = null;
    setEdit((current) =>
      signature(gesture.before) === signature(current.present)
        ? current
        : {
            ...current,
            past: [...current.past.slice(-39), gesture.before],
            future: [],
          },
    );
  };
  const chooseReference = (file: File | undefined) => {
    if (!file || !canDesign) return;
    if (
      !["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
      file.size > 8 * 1024 * 1024
    ) {
      setNotice("참고 이미지는 8MB 이하 PNG, JPG, WebP로 선택해 주세요.");
      return;
    }
    const generation = ++uploadGeneration.current;
    const reader = new FileReader();
    reader.onerror = () => {
      if (generation === uploadGeneration.current)
        setNotice("이미지를 읽지 못했습니다. 다른 파일을 선택해 주세요.");
    };
    reader.onload = () => {
      if (typeof reader.result !== "string") return;
      const url = reader.result;
      const image = new Image();
      image.onerror = () => {
        if (generation === uploadGeneration.current)
          setNotice("이미지를 열 수 없습니다. 파일을 확인해 주세요.");
      };
      image.onload = () => {
        if (generation !== uploadGeneration.current || !currentAccess.current)
          return;
        setEdit((current) => ({
          ...current,
          past: [...current.past.slice(-39), current.present],
          future: [],
          present: {
            ...current.present,
            grid: {
              ...current.present.grid,
              reference: { name: file.name, url, opacity: 50, visible: true },
            },
          },
        }));
        setNotice("참고 이미지를 불러왔습니다. 이 편집 화면에서만 표시됩니다.");
      };
      image.src = url;
    };
    reader.readAsDataURL(file);
  };
  return (
    <section
      className="page grid-editor-page"
      aria-label={tr("그리드 편집 작업대")}
      onKeyDown={keyboard}
    >
      <WorkHeader
        parents={[
          {
            get label() {
              return tr("그리드");
            },
            get ariaLabel() {
              return tr("그리드 목록으로 돌아가기");
            },
            to: "/grids/",
            search: {
              item: item.id,
              ...(workspaceId ? { workspace: workspaceId } : {}),
            },
          },
        ]}
        title={title}
      >
        <div className="grid-save-actions">
          <span className="grid-save-state">
            {busy ? (
              tr("저장 중…")
            ) : !editable ? (
              tr("읽기 전용")
            ) : !hydrated ? (
              tr("초안 확인 중…")
            ) : recovery ? (
              tr("보관된 초안 있음")
            ) : dirty ? (
              tr("저장 전 변경 있음")
            ) : (
              <>
                <Check size={14} />{" "}
                {connected ? tr("서버 저장본") : tr("목업 저장본")}
              </>
            )}
          </span>
          {onSaveAs && (
            <ResourceSaveAs
              title={title}
              disabled={
                busy || saveBlocked || (editable && (!hydrated || !!recovery))
              }
              recovery={saveAsRecovery}
              onSave={(title) =>
                onSaveAs({ title, grid: structuredClone(grid) })
              }
            />
          )}
          {canDesign && (
            <Button
              onClick={save}
              disabled={!dirty || !title.trim() || conflict || saveBlocked}
            >
              <Save size={16} />
              {connected ? tr("저장") : tr("목업 저장")}
            </Button>
          )}
        </div>
      </WorkHeader>
      <fieldset
        className="grid-editor-toolbar"
        aria-label={tr("그리드 편집 도구")}
      >
        <div className="grid-toolbar-group">
          <Button
            variant="ghost"
            size="icon"
            aria-label={tr("되돌리기")}
            title={tr("되돌리기 (Ctrl+Z)")}
            disabled={!canDesign || !edit.past.length}
            onClick={undo}
          >
            <Undo2 size={18} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={tr("다시 실행")}
            title={tr("다시 실행 (Ctrl+Shift+Z)")}
            disabled={!canDesign || !edit.future.length}
            onClick={redo}
          >
            <Redo2 size={18} />
          </Button>
        </div>
        <div className="grid-toolbar-group">
          <Button
            ref={quickOpener}
            variant="ghost"
            aria-pressed={quickSplit}
            disabled={
              !canDesign || (!quickSplit && areas.length >= gridAreaLimit)
            }
            title={tr(
              "커서 위치에서 클릭해 분할 · Shift 가로선 · Alt 스냅 해제 · Esc 종료",
            )}
            onClick={() => {
              setQuickSplit(!quickSplit);
              setSplitPoint(null);
              setSplitHorizontal(false);
              setSplitSnapDisabled(false);
              setMultiple(false);
              setBoundarySelection("");
              if (!quickSplit)
                requestAnimationFrame(() =>
                  quickCanvas.current?.focus({ preventScroll: true }),
                );
            }}
          >
            <Scissors size={17} />
            {tr(" 빠른 분할")}
          </Button>
          <Button
            variant="ghost"
            disabled={
              !canDesign ||
              selectedIds.length !== 1 ||
              areas.length >= gridAreaLimit
            }
            onClick={() => split("x")}
          >
            <Columns2 size={17} />
            {tr("세로로 나누기")}
          </Button>
          <Button
            variant="ghost"
            disabled={
              !canDesign ||
              selectedIds.length !== 1 ||
              areas.length >= gridAreaLimit
            }
            onClick={() => split("y")}
          >
            <Rows2 size={17} />
            {tr("가로로 나누기")}
          </Button>
          <Button
            variant="ghost"
            disabled={!canDesign || !!mergeIssue}
            onClick={() => {
              if (mergeIssue) return;
              const next = mergeGridAreas(grid, selectedIds);
              changeGrid(next);
              const merged = gridLayout(next.root).areas.find((entry) =>
                selectedIds.includes(entry.node.id),
              );
              setEdit((current) => ({
                ...current,
                selected: merged?.node.id ?? current.selected,
                selection: undefined,
              }));
              setBoundarySelection("");
              setNotice(
                `${selectedIds.length}개 영역을 합쳤습니다. 되돌리기로 복원할 수 있습니다.`,
              );
            }}
            title={mergeIssue ?? tr("선택한 영역의 내부 경계만 제거합니다.")}
          >
            <Merge size={17} />
            {tr("선택 영역 합치기")}
          </Button>
          <Button
            variant="ghost"
            disabled={!canDesign || !selectedBoundary}
            onClick={deleteBoundary}
            title={tr("분할선을 선택한 뒤 삭제합니다. (Delete / Backspace)")}
          >
            <Trash2 size={17} />
            {tr("분할선 삭제")}
          </Button>
        </div>
        {canDesign && (
          <Button
            variant={multiple ? "secondary" : "ghost"}
            aria-pressed={multiple}
            onClick={() => {
              setQuickSplit(false);
              setSplitPoint(null);
              setMultiple((value) => !value);
            }}
            title={tr("Ctrl·Shift 클릭 또는 이 버튼으로 여러 영역 선택")}
          >
            <MousePointer2 size={16} />
            {tr("여러 영역 선택")}
          </Button>
        )}
        {canDesign && (
          <span className="grid-preset-actions">
            <Button
              variant="outline"
              ref={presetOpener}
              onClick={() => setPresetOpen(true)}
            >
              <Settings2 size={16} />
              {tr("기본 분할")}
            </Button>
            <Button variant="outline" onClick={() => upload.current?.click()}>
              <ImagePlus size={16} />
              {tr("참고이미지")}
            </Button>
          </span>
        )}
      </fieldset>
      <input
        ref={upload}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="sr-only"
        tabIndex={-1}
        aria-label={tr("참고 이미지 파일")}
        disabled={!canDesign}
        onChange={(event) => {
          chooseReference(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      {saveRecovery}
      {editable && storageError && (
        <p role="alert" className="grid-conflict">
          {storageError}{" "}
          <Button
            variant="outline"
            onClick={() => retryStorage((value) => value + 1)}
          >
            {storageReadFailed
              ? tr("초안 다시 확인")
              : tr("초안 보관 다시 시도")}
          </Button>
        </p>
      )}
      {editable && recovery && (
        <div role="status" className="grid-conflict">
          {tr(
            "이 브라우저에 저장하지 않은 그리드 초안이 있습니다. 복구해도 서버 저장본은 바뀌지 않습니다.",
          )}{" "}
          <Button
            variant="outline"
            disabled={busy || saveBlocked}
            onClick={() => {
              storageLease.token = recovery.token;
              setEdit({
                ...initialState(recovery.base, recovery.baseRevision),
                present: recovery.present,
                past: [recovery.base],
                selected:
                  gridLayout(recovery.present.grid.root).areas[0]?.node.id ??
                  "",
              });
              setRecovery(null);
              setNotice("보관된 초안을 복구했습니다. 확인한 뒤 저장하세요.");
            }}
          >
            {tr("초안 복구")}
          </Button>{" "}
          <Button
            variant="ghost"
            disabled={busy || saveBlocked}
            onClick={() => {
              storageLease.token = recovery.token;
              setEdit(initialState(stored, sourceRevision ?? null));
              setRecovery(null);
              setNotice("초안을 버리고 현재 저장본을 열었습니다.");
            }}
          >
            {tr("초안 버리기")}
          </Button>
        </div>
      )}
      {editable && hydrated && !recovery && conflict && (
        <div role="alert" className="grid-conflict">
          {connected ? tr("다른 사용자가") : tr("다른 예시 사용자가")}
          {tr(" 저장본을 변경했습니다. 내 초안과 현재 저장본을 확인해 주세요.")}
          <dl>
            <dt>
              {tr("내 초안{{value0}}", {
                value0: edit.baseRevision
                  ? ` · 기준 r${edit.baseRevision}`
                  : "",
              })}
            </dt>
            <dd>
              {tr(
                "{{value0}} · {{value1}} × {{value2}}{{value3}}· 영역 {{value4}}개",
                {
                  value0: edit.present.title || tr("제목 없음"),
                  value1: grid.width,
                  value2: grid.height,
                  value3: " ",
                  value4: areas.length,
                },
              )}
            </dd>
            <dt>
              {tr("현재 저장본{{value0}}", {
                value0: sourceRevision ? ` · r${sourceRevision}` : "",
              })}
            </dt>
            <dd>
              {tr(
                "{{value0}} · {{value1}} × {{value2}} · 영역{{value3}}{{value4}}개",
                {
                  value0: stored.title,
                  value1: stored.grid.width,
                  value2: stored.grid.height,
                  value3: " ",
                  value4: gridLayout(stored.grid.root).areas.length,
                },
              )}
            </dd>
          </dl>
          <details>
            <summary>{tr("그리드 내용 비교")}</summary>
            <GridDraftComparison label={tr("내 초안")} draft={edit.present} />
            <GridDraftComparison label={tr("현재 저장본")} draft={stored} />
          </details>
          <Button
            variant="outline"
            disabled={busy || saveBlocked}
            onClick={() => {
              setEdit((current) => ({
                ...current,
                saved: storedSignature,
                baseRevision: sourceRevision ?? null,
              }));
              setNotice(
                "내 초안을 유지했습니다. 현재 저장본을 기준으로 검토한 뒤 저장하세요.",
              );
            }}
          >
            {tr("내 초안으로 계속")}
          </Button>{" "}
          <Button
            variant="outline"
            disabled={busy || saveBlocked}
            onClick={() => {
              setEdit((current) => ({
                ...initialState(stored, sourceRevision ?? null),
                past: [...current.past.slice(-39), current.present],
              }));
              setNotice(
                "현재 저장본을 불러왔습니다. 이전 초안은 되돌리기로 복원할 수 있습니다.",
              );
            }}
          >
            {tr("저장본 불러오기")}
          </Button>
        </div>
      )}
      <div className="grid-editor-layout">
        <aside
          className="grid-area-panel panel"
          aria-label={tr("그리드 영역 목록")}
        >
          <div className="grid-panel-heading">
            <h2>{tr("영역")}</h2>
            <span>{areas.length}</span>
          </div>
          <div className="grid-area-list">
            {areas.map((entry, index) => (
              <button
                type="button"
                key={entry.node.id}
                aria-pressed={selectedIds.includes(entry.node.id)}
                onClick={(event) =>
                  selectArea(
                    entry.node.id,
                    event.ctrlKey || event.metaKey || event.shiftKey,
                  )
                }
              >
                <span className="grid-area-number">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <span>
                  {entry.node.name}
                  <small className="grid-area-list-dimensions">
                    {gridPixels(entry, grid).width} ×{" "}
                    {gridPixels(entry, grid).height}
                  </small>
                </span>
              </button>
            ))}
          </div>
        </aside>
        <section className="grid-workspace" aria-label={tr("그리드 작업 화면")}>
          <div className="grid-canvas-toolbar">
            <span>
              {grid.width} × {grid.height}
            </span>
            <div>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={tr("축소")}
                onClick={() => setZoom(Math.max(5, percent - 10))}
              >
                <ZoomOut size={16} />
              </Button>
              <output aria-label={tr("확대 비율")}>{percent}%</output>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={tr("확대")}
                onClick={() => setZoom(Math.min(150, percent + 10))}
              >
                <ZoomIn size={16} />
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setZoom(null)}>
                <Maximize2 size={14} />
                {tr("화면 맞춤")}
              </Button>
            </div>
          </div>
          <div
            className="grid-viewport"
            ref={viewport}
            onScroll={() => setSplitPoint(null)}
          >
            <div
              className="grid-board-surround"
              style={{
                width: `max(100%, ${grid.width * scale + 56}px)`,
                height: `max(100%, ${grid.height * scale + 56}px)`,
              }}
            >
              <div
                className="grid-board"
                ref={board}
                style={{
                  width: grid.width * scale,
                  height: grid.height * scale,
                }}
              >
                {grid.reference?.visible && (
                  <img
                    className="grid-reference-image"
                    src={grid.reference.url}
                    alt={tr("참고 이미지: {{value0}}", {
                      value0: grid.reference.name,
                    })}
                    draggable={false}
                    style={{ opacity: grid.reference.opacity / 100 }}
                  />
                )}
                {referenceGuide > 0 && (
                  <div
                    className="grid-guide-overlay"
                    style={{
                      backgroundSize: `${100 / referenceGuide}% ${100 / referenceGuide}%`,
                    }}
                  />
                )}
                {areas.map((entry, index) => (
                  <button
                    type="button"
                    key={entry.node.id}
                    className="grid-area"
                    tabIndex={quickSplit ? -1 : 0}
                    aria-label={tr("영역 선택: {{value0}}", {
                      value0: entry.node.name,
                    })}
                    aria-pressed={selectedIds.includes(entry.node.id)}
                    onClick={(event) =>
                      selectArea(
                        entry.node.id,
                        event.ctrlKey || event.metaKey || event.shiftKey,
                      )
                    }
                    style={{
                      left: `${entry.x * 100}%`,
                      top: `${entry.y * 100}%`,
                      width: `${entry.width * 100}%`,
                      height: `${entry.height * 100}%`,
                    }}
                  >
                    <span className="grid-area-label">
                      <small>{String(index + 1).padStart(2, "0")}</small>
                      <strong>{entry.node.name}</strong>
                      <small className="grid-area-dimensions">
                        {gridPixels(entry, grid).width} ×{" "}
                        {gridPixels(entry, grid).height}
                      </small>
                    </span>
                  </button>
                ))}
                {showSafe && (
                  <div
                    className="grid-safe-overlay"
                    style={{ inset: `${grid.safe}%` }}
                  >
                    <span>
                      {tr("안전 영역 {{value0}}%", { value0: grid.safe })}
                    </span>
                  </div>
                )}
                {boundaries.map((boundary, index) => {
                  const vertical = boundary.node.axis === "x";
                  const documentExtent = vertical ? grid.width : grid.height;
                  const localExtent = vertical
                    ? boundary.width
                    : boundary.height;
                  const position = Math.round(
                    ((vertical ? boundary.x : boundary.y) +
                      localExtent * boundary.node.ratio) *
                      documentExtent,
                  );
                  return (
                    <div
                      key={boundary.node.id}
                      role="slider"
                      tabIndex={canDesign && !quickSplit ? 0 : -1}
                      aria-disabled={!canDesign}
                      aria-label={tr("{{value0}} 분할선 {{value1}}", {
                        value0: vertical ? tr("세로") : tr("가로"),
                        value1: index + 1,
                      })}
                      aria-valuemin={1}
                      aria-valuemax={documentExtent - 1}
                      aria-valuenow={position}
                      aria-valuetext={`${position}px`}
                      aria-orientation={vertical ? "horizontal" : "vertical"}
                      data-selected={
                        boundary.node.id === selectedBoundary?.node.id
                      }
                      className={`grid-boundary ${vertical ? "vertical" : "horizontal"}`}
                      style={
                        vertical
                          ? {
                              left: `${(boundary.x + boundary.width * boundary.node.ratio) * 100}%`,
                              top: `${boundary.y * 100}%`,
                              height: `${boundary.height * 100}%`,
                            }
                          : {
                              top: `${(boundary.y + boundary.height * boundary.node.ratio) * 100}%`,
                              left: `${boundary.x * 100}%`,
                              width: `${boundary.width * 100}%`,
                            }
                      }
                      onKeyDown={(event) => {
                        if (
                          !canDesign ||
                          ![
                            "ArrowLeft",
                            "ArrowRight",
                            "ArrowUp",
                            "ArrowDown",
                            "Home",
                            "End",
                          ].includes(event.key)
                        )
                          return;
                        event.preventDefault();
                        const delta = ["ArrowLeft", "ArrowUp"].includes(
                          event.key,
                        )
                          ? -1
                          : 1;
                        changeGrid(
                          moveGridBoundary(
                            grid,
                            boundary.node.id,
                            event.key === "Home"
                              ? 0
                              : event.key === "End"
                                ? 1
                                : boundary.node.ratio +
                                  (delta * (event.shiftKey ? 10 : 1)) /
                                    (localExtent * documentExtent),
                          ),
                        );
                      }}
                      onFocus={() => {
                        setNotice("");
                        setBoundarySelection(boundary.node.id);
                      }}
                      onPointerDown={(event) => {
                        if (!canDesign) return;
                        event.preventDefault();
                        event.currentTarget.focus();
                        event.currentTarget.setPointerCapture(event.pointerId);
                        drag.current = {
                          before: edit.present,
                          boundaryId: boundary.node.id,
                        };
                      }}
                      onPointerMove={(event) => {
                        if (
                          drag.current?.boundaryId !== boundary.node.id ||
                          !board.current
                        )
                          return;
                        const rect = board.current.getBoundingClientRect();
                        const ratio = vertical
                          ? (Math.round(
                              ((event.clientX - rect.left) / rect.width) *
                                grid.width,
                            ) /
                              grid.width -
                              boundary.x) /
                            boundary.width
                          : (Math.round(
                              ((event.clientY - rect.top) / rect.height) *
                                grid.height,
                            ) /
                              grid.height -
                              boundary.y) /
                            boundary.height;
                        setEdit((current) => ({
                          ...current,
                          present: {
                            ...current.present,
                            grid: moveGridBoundary(
                              current.present.grid,
                              boundary.node.id,
                              ratio,
                            ),
                          },
                        }));
                      }}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                      onLostPointerCapture={endDrag}
                    >
                      <i />
                    </div>
                  );
                })}
                {quickSplit && canDesign && (
                  <button
                    ref={quickCanvas}
                    type="button"
                    className="grid-quick-split"
                    aria-label={tr("빠른 분할 캔버스")}
                    aria-describedby={quickHelp}
                    onPointerMove={(event) => {
                      setSplitPoint(pointAt(event));
                      setSplitHorizontal(event.shiftKey);
                      setSplitSnapDisabled(event.altKey);
                    }}
                    onPointerDown={(event) => {
                      quickPointerDown.current =
                        event.button === 0 && !event.ctrlKey && !event.metaKey
                          ? { x: event.clientX, y: event.clientY }
                          : null;
                    }}
                    onPointerUp={(event) => {
                      const start = quickPointerDown.current;
                      quickPointerDown.current = null;
                      if (
                        !start ||
                        event.button !== 0 ||
                        event.ctrlKey ||
                        event.metaKey ||
                        Math.hypot(
                          event.clientX - start.x,
                          event.clientY - start.y,
                        ) > 4
                      )
                        return;
                      // PointerEvent retains subpixel coordinates; MouseEvent click
                      // can round them and place the cut one document pixel off.
                      const point = pointAt(event);
                      if (point) {
                        setSplitPoint(point);
                        setSplitHorizontal(event.shiftKey);
                        setSplitSnapDisabled(event.altKey);
                        commitQuickSplit(point, event.shiftKey, event.altKey);
                      }
                    }}
                    onPointerLeave={() => {
                      quickPointerDown.current = null;
                      setSplitPoint(null);
                    }}
                    onPointerCancel={() => {
                      quickPointerDown.current = null;
                      setSplitPoint(null);
                    }}
                    onKeyDown={(event) => {
                      // Browsers may reserve Alt+Enter instead of synthesizing
                      // a button click. Keep free placement available by keyboard.
                      if (
                        event.altKey &&
                        !event.ctrlKey &&
                        !event.metaKey &&
                        (event.key === "Enter" || event.key === " ")
                      ) {
                        event.preventDefault();
                        if (!event.repeat && !event.nativeEvent.isComposing)
                          commitQuickSplit(
                            splitPoint ?? {
                              x:
                                (selected?.x ?? 0) + (selected?.width ?? 1) / 2,
                              y:
                                (selected?.y ?? 0) +
                                (selected?.height ?? 1) / 2,
                            },
                            event.shiftKey,
                            true,
                          );
                        return;
                      }
                      if (
                        ![
                          "ArrowLeft",
                          "ArrowRight",
                          "ArrowUp",
                          "ArrowDown",
                        ].includes(event.key)
                      )
                        return;
                      event.preventDefault();
                      const point = splitPoint ?? {
                        x: (selected?.x ?? 0) + (selected?.width ?? 1) / 2,
                        y: (selected?.y ?? 0) + (selected?.height ?? 1) / 2,
                      };
                      const horizontalMove =
                        event.key === "ArrowLeft" || event.key === "ArrowRight";
                      const axis = horizontalMove ? "x" : "y";
                      const extent = horizontalMove ? grid.width : grid.height;
                      const delta =
                        event.key === "ArrowLeft" || event.key === "ArrowUp"
                          ? -1
                          : 1;
                      setSplitPoint({
                        ...point,
                        [axis]: Math.max(
                          0,
                          Math.min(
                            (extent - 1) / extent,
                            point[axis] + delta / extent,
                          ),
                        ),
                      });
                      setSplitHorizontal(event.shiftKey);
                      setSplitSnapDisabled(event.altKey);
                    }}
                    onClick={(event) => {
                      if (
                        event.detail !== 0 ||
                        event.ctrlKey ||
                        event.metaKey ||
                        event.button !== 0
                      )
                        return;
                      const point = splitPoint ?? {
                        x: (selected?.x ?? 0) + (selected?.width ?? 1) / 2,
                        y: (selected?.y ?? 0) + (selected?.height ?? 1) / 2,
                      };
                      commitQuickSplit(point, event.shiftKey, event.altKey);
                    }}
                  >
                    {quickPreview && (
                      <span
                        className={`grid-quick-split-line ${quickPreview.axis === "x" ? "vertical" : "horizontal"}`}
                        data-valid={quickPreview.valid}
                        data-snapped={quickPreview.snapped}
                        data-position={quickPreview.position}
                        data-label-before={
                          quickPreview.position /
                            (quickPreview.axis === "x"
                              ? grid.width
                              : grid.height) >
                          0.8
                        }
                        aria-hidden="true"
                        style={
                          quickPreview.axis === "x"
                            ? {
                                left: `${quickPreview.coordinate * 100}%`,
                                top: `${quickPreview.area.y * 100}%`,
                                height: `${quickPreview.area.height * 100}%`,
                              }
                            : {
                                top: `${quickPreview.coordinate * 100}%`,
                                left: `${quickPreview.area.x * 100}%`,
                                width: `${quickPreview.area.width * 100}%`,
                              }
                        }
                      >
                        <span>
                          {quickPreview.valid
                            ? `${quickPreview.snapped ? "스냅 · " : ""}${quickPreview.position}px`
                            : tr("분할 불가")}
                        </span>
                      </span>
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>
          <div className="sr-only">
            <span id={quickHelp}>
              {quickSplit
                ? tr(
                    "클릭·Enter 분할 · Shift 가로선 · Alt 스냅 해제 · 방향키 1px 이동 · Esc 종료",
                  )
                : canDesign
                  ? tr("분할선: 방향키 1px · Shift 10px · Delete 삭제")
                  : tr("저장된 영역과 가이드 미리보기")}
            </span>
          </div>
        </section>
        <aside className="grid-properties panel" aria-label={tr("그리드 속성")}>
          <div className="grid-property-section">
            <h2>{tr("선택한 영역")}</h2>
            {selectedIds.length > 1 && <p>{tr("영역 한 개 선택")}</p>}
            {selected && selectedIds.length === 1 && (
              <>
                <label htmlFor="grid-area-name">{tr("영역 이름")}</label>
                <Input
                  id="grid-area-name"
                  maxLength={60}
                  value={selected.node.name}
                  readOnly={!canDesign}
                  onChange={(event) =>
                    changeGrid({
                      ...grid,
                      root: replaceGridNode(
                        grid.root,
                        selected.node.id,
                        (node) =>
                          node.kind === "area"
                            ? { ...node, name: event.target.value }
                            : node,
                      ),
                    })
                  }
                  onBlur={() => {
                    if (!selected.node.name.trim())
                      changeGrid({
                        ...grid,
                        root: replaceGridNode(
                          grid.root,
                          selected.node.id,
                          (node) =>
                            node.kind === "area"
                              ? { ...node, name: "이름 없는 영역" }
                              : node,
                        ),
                      });
                  }}
                />
                {pixels && (
                  <dl className="grid-coordinates">
                    <div>
                      <dt>X</dt>
                      <dd>{pixels.x}</dd>
                    </div>
                    <div>
                      <dt>Y</dt>
                      <dd>{pixels.y}</dd>
                    </div>
                    <div>
                      <dt>{tr("너비")}</dt>
                      <dd>
                        {pixels.width} <small>px</small>
                      </dd>
                    </div>
                    <div>
                      <dt>{tr("높이")}</dt>
                      <dd>
                        {pixels.height} <small>px</small>
                      </dd>
                    </div>
                  </dl>
                )}
                {parent && (
                  <NumberField
                    label={tr("분할선 위치 (px)")}
                    value={Math.round(
                      parent.node.axis === "x"
                        ? (parent.x + parent.width * parent.node.ratio) *
                            grid.width
                        : (parent.y + parent.height * parent.node.ratio) *
                            grid.height,
                    )}
                    min={1}
                    max={
                      (parent.node.axis === "x" ? grid.width : grid.height) - 1
                    }
                    disabled={!canDesign}
                    onCommit={(value) =>
                      changeGrid(
                        moveGridBoundary(
                          grid,
                          parent.node.id,
                          parent.node.axis === "x"
                            ? (value / grid.width - parent.x) / parent.width
                            : (value / grid.height - parent.y) / parent.height,
                        ),
                      )
                    }
                  />
                )}
              </>
            )}
          </div>
          <div className="grid-property-section">
            <h2>{tr("문서")}</h2>
            <label htmlFor="grid-document-name">{tr("그리드 이름")}</label>
            <Input
              id="grid-document-name"
              maxLength={160}
              value={title}
              readOnly={!canDesign}
              onChange={(event) =>
                commit({ ...edit.present, title: event.target.value })
              }
              aria-invalid={!title.trim()}
            />
            {!title.trim() && (
              <p className="grid-field-error">
                {tr("그리드 이름을 입력해 주세요.")}
              </p>
            )}
            <div className="grid-field-pair">
              <NumberField
                label={tr("화면 너비")}
                value={grid.width}
                min={240}
                max={7680}
                disabled={!canDesign}
                onCommit={(value) => changeGrid({ ...grid, width: value })}
              />
              <NumberField
                label={tr("화면 높이")}
                value={grid.height}
                min={240}
                max={7680}
                disabled={!canDesign}
                onCommit={(value) => changeGrid({ ...grid, height: value })}
              />
            </div>
          </div>
          <div className="grid-property-section">
            <h2>{tr("가이드")}</h2>
            {!connected && (
              <label className="grid-toggle">
                <input
                  type="checkbox"
                  checked={grid.showSafe}
                  disabled={!canDesign}
                  onChange={(event) =>
                    changeGrid({ ...grid, showSafe: event.target.checked })
                  }
                />
                {tr("안전 영역 표시")}
              </label>
            )}
            <NumberField
              label={tr("안전 여백 (%)")}
              value={grid.safe}
              min={0}
              max={20}
              disabled={!canDesign}
              onCommit={(value) => changeGrid({ ...grid, safe: value })}
            />
            {!connected && (
              <>
                <label htmlFor="grid-guide">{tr("참고 격자")}</label>
                <select
                  id="grid-guide"
                  value={grid.guide}
                  disabled={!canDesign}
                  onChange={(event) =>
                    changeGrid({ ...grid, guide: Number(event.target.value) })
                  }
                >
                  <option value={0}>{tr("표시 안 함")}</option>
                  {[2, 3, 4, 8].map((value) => (
                    <option key={value} value={value}>
                      {value} × {value}
                    </option>
                  ))}
                </select>
              </>
            )}
            <p className="grid-property-note">
              {tr("가이드 표시는 개인설정의 그래픽·HTML에서 변경합니다.")}
            </p>
          </div>
        </aside>
      </div>
      <div className="grid-editor-status">
        <p role="status">
          {notice ||
            (editable && dirty
              ? storageState === "saved"
                ? tr("미저장 · 초안 보관됨")
                : tr("미저장 · 초안 보관 중…")
              : tr("변경 없음"))}
        </p>
        {!connected && <span>{tr("목업 · 세션 저장")}</span>}
      </div>
      {canDesign && selectedIds.length > 1 && !presetOpen && (
        <GridSelectionNotice
          key={JSON.stringify([selectedIds, mergeIssue])}
          count={selectedIds.length}
          issue={mergeIssue}
          onClear={() =>
            setEdit((current) => ({
              ...current,
              selected: selectedIds[0] ?? current.selected,
              selection: undefined,
            }))
          }
          onDismiss={() =>
            board.current
              ?.querySelector<HTMLButtonElement>(
                '.grid-area[aria-pressed="true"]',
              )
              ?.focus({ preventScroll: true })
          }
        />
      )}
      <Dialog open={presetOpen} onOpenChange={setPresetOpen}>
        <DialogContent
          className="grid-preset-dialog"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            presetOpener.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{tr("기본 분할 선택")}</DialogTitle>
            <DialogDescription>
              {tr("현재 영역 구성을 교체합니다.")}
            </DialogDescription>
          </DialogHeader>
          <div
            className="grid-custom-preset"
            data-selected={preset === "custom"}
          >
            <div className="grid-custom-controls">
              <Button
                variant={preset === "custom" ? "secondary" : "outline"}
                aria-pressed={preset === "custom"}
                disabled={!canDesign}
                onClick={() => setPreset("custom")}
              >
                <Columns2 size={16} />
                {tr("직접 분할")}
              </Button>
              <div className="grid-custom-inputs">
                <div className="grid-number-field">
                  <label htmlFor="grid-custom-columns">
                    {tr("가로 칸 수")}
                  </label>
                  <Input
                    id="grid-custom-columns"
                    type="number"
                    min={1}
                    max={gridAxisLimit}
                    step={1}
                    value={customColumns}
                    disabled={!canDesign}
                    aria-invalid={preset === "custom" && !customGrid}
                    aria-describedby="grid-custom-summary"
                    onFocus={() => setPreset("custom")}
                    onChange={(event) => setCustomColumns(event.target.value)}
                  />
                </div>
                <span aria-hidden="true">×</span>
                <div className="grid-number-field">
                  <label htmlFor="grid-custom-rows">{tr("세로 칸 수")}</label>
                  <Input
                    id="grid-custom-rows"
                    type="number"
                    min={1}
                    max={gridAxisLimit}
                    step={1}
                    value={customRows}
                    disabled={!canDesign}
                    aria-invalid={preset === "custom" && !customGrid}
                    aria-describedby="grid-custom-summary"
                    onFocus={() => setPreset("custom")}
                    onChange={(event) => setCustomRows(event.target.value)}
                  />
                </div>
              </div>
              {customGrid ? (
                <p id="grid-custom-summary" className="grid-field-hint">
                  {tr("{{value0}} × {{value1}} ·{{value2}}{{value3}}개 영역", {
                    value0: customColumns,
                    value1: customRows,
                    value2: " ",
                    value3: Number(customColumns) * Number(customRows),
                  })}
                </p>
              ) : (
                <p
                  id="grid-custom-summary"
                  className="grid-field-error"
                  role="alert"
                >
                  {tr(
                    "가로·세로 칸 수를 1–{{value0}}의 정수로 입력해 주세요.",
                    { value0: gridAxisLimit },
                  )}
                </p>
              )}
            </div>
            {customGrid && (
              <GridPreview grid={customGrid} title={tr("직접 분할")} />
            )}
          </div>
          <div className="grid-preset-options">
            {gridPresets.map((option) => (
              <button
                type="button"
                key={option.id}
                aria-pressed={preset === option.id}
                disabled={!canDesign}
                onClick={() => setPreset(option.id)}
              >
                <GridPreview
                  title={option.name}
                  grid={createGrid(option.id, grid.width, grid.height)}
                />
                <span>{option.name}</span>
              </button>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPresetOpen(false)}>
              {tr("취소")}
            </Button>
            <Button
              disabled={!canDesign || (preset === "custom" && !customGrid)}
              onClick={() => {
                if (!canDesign) return;
                const next =
                  preset === "custom" ? customGrid : createGrid(preset);
                if (!next) return;
                changeGrid({ ...grid, root: next.root });
                setEdit((current) => ({
                  ...current,
                  selected: gridLayout(next.root).areas[0]?.node.id ?? "",
                  selection: undefined,
                }));
                setBoundarySelection("");
                setPresetOpen(false);
              }}
            >
              {tr("분할 적용")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function GridSelectionNotice({
  count,
  issue,
  onClear,
  onDismiss,
}: {
  count: number;
  issue: string | null;
  onClear: () => void;
  onDismiss: () => void;
}) {
  useLocale();
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return createPortal(
    <div
      className={`grid-selection-notice${issue ? " grid-merge-warning" : ""}`}
      role={issue ? "alert" : "status"}
      aria-atomic="true"
    >
      {issue ? (
        <TriangleAlert size={16} aria-hidden="true" />
      ) : (
        <Check size={16} aria-hidden="true" />
      )}
      <div className="grid-selection-notice-text">
        <strong>
          {issue
            ? tr("합치기 불가:")
            : tr("{{value0}}개 영역 선택 —", { value0: count })}
        </strong>
        <span>{issue ?? tr("하나의 직사각형으로 합칠 수 있습니다.")}</span>
      </div>
      <Button
        variant="ghost"
        size="sm"
        className="grid-selection-notice-action"
        onClick={() => {
          onClear();
          onDismiss();
        }}
      >
        {tr("선택 해제")}
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="grid-selection-notice-close"
        aria-label={issue ? tr("합치기 경고 닫기") : tr("선택 안내 닫기")}
        onClick={() => {
          setDismissed(true);
          onDismiss();
        }}
      >
        <X size={16} aria-hidden="true" />
      </Button>
    </div>,
    document.body,
  );
}

function NumberField({
  label,
  value,
  min,
  max,
  step = 1,
  disabled,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  onCommit: (value: number) => void;
}) {
  useLocale();
  const id = useId();
  const [text, setText] = useState(String(value));
  const [error, setError] = useState(false);
  useEffect(() => {
    setText(String(value));
    setError(false);
  }, [value]);
  return (
    <div className="grid-number-field">
      <label htmlFor={id}>{label}</label>
      <Input
        id={id}
        type="number"
        min={min}
        max={max}
        step={step}
        value={text}
        disabled={disabled}
        aria-invalid={error}
        onChange={(event) => {
          setText(event.target.value);
          setError(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
        onBlur={() => {
          const next = Number(text);
          if (
            !text.trim() ||
            !Number.isFinite(next) ||
            next < min ||
            next > max ||
            (step === 1 && !Number.isInteger(next))
          ) {
            setError(true);
            setText(String(value));
            return;
          }
          if (next !== value) onCommit(next);
          setText(String(value));
        }}
      />
      {error && (
        <small role="alert" className="grid-field-error">
          {tr("{{value0}}–{{value1}} 범위로 입력해 주세요.", {
            value0: min,
            value1: max,
          })}
        </small>
      )}
    </div>
  );
}
