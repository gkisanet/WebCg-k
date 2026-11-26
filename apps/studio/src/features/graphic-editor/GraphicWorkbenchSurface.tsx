import type { SvgImageSource } from "@webcg/contracts";
import {
  AlertTriangle,
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  ArrowDown,
  ArrowUp,
  Check,
  ClipboardPaste,
  Combine,
  Copy,
  Folder,
  Group,
  ImagePlus,
  Layers,
  MousePointer2,
  Paintbrush,
  PanelLeft,
  PanelRight,
  RectangleEllipsis,
  Redo2,
  Rows3,
  Save,
  Settings2,
  Sparkles,
  Split,
  Square,
  Trash2,
  Type,
  Undo2,
  Ungroup,
  X,
} from "lucide-react";
import {
  type ComponentType,
  type ReactNode,
  useEffect,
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
import { tr, useLocale } from "../../i18n";
import { type WorkDestination, WorkHeader } from "../../shell/WorkHeader";
import type { GridDocument } from "../grid/grid-model";
import { GraphicArtwork } from "./GraphicArtwork";
import { GraphicBooleanDialog } from "./GraphicBooleanDialog";
import { GraphicCanvas } from "./GraphicCanvas";
import { GraphicCanvasWorkspace } from "./GraphicCanvasWorkspace";
import {
  GraphicFieldSettings,
  type GraphicImageDialogProps,
  GraphicInputFormView,
} from "./GraphicFieldControls";
import { GraphicGroupProperties } from "./GraphicGroupProperties";
import { GraphicImagePreview } from "./GraphicImageSource";
import { GraphicLayers } from "./GraphicLayers";
import { GraphicTemplateDialog } from "./GraphicLayoutDialogs";
import { GraphicMotionPanel } from "./GraphicMotionPanel";
import { GraphicProperties } from "./GraphicProperties";
import { GraphicSlotChips, type GraphicSlotContext } from "./GraphicSlotChips";
import { GraphicSvgDialog } from "./GraphicSvgDialog";
import { GraphicTrialCases } from "./GraphicTrialCases";
import {
  autoBoxSelectionError,
  createGraphicAutoBox,
  freezeGraphicAutoBox,
  resolveGraphicAutoBoxes,
} from "./graphic-auto-box";
import {
  booleanSelectionError,
  combineGraphicElements,
  graphicElementCount,
  releaseGraphicCompound,
} from "./graphic-boolean";
import { withLinkedCueEditing } from "./graphic-cue-editing";
import {
  alignGraphicElements,
  createGraphicDocument,
  duplicateGraphicElements,
  type GraphicDocument,
  type GraphicElement,
  graphicSignature,
  groupGraphicElements,
  moveGraphicLayer,
  newGraphicElement,
  patchElements,
  removeGraphicElements,
  selectionIds,
  ungroupGraphicElements,
} from "./graphic-document";
import { reconcileGraphicFieldInputs } from "./graphic-fields";
import {
  moveGraphicSelection,
  nodeIsHidden,
  nodeIsLocked,
  selectedGraphicGroup,
  selectedGraphicLeafIds,
  toggleGraphicSelection,
} from "./graphic-groups";
import {
  emptyMotion,
  type MotionTrack,
  setGraphicMotion,
} from "./graphic-motion";
import { nextGraphicName } from "./graphic-names";
import {
  copyGraphicStyle,
  createGraphicFlow,
  flowSelectionError,
  type GraphicStyle,
  pasteGraphicStyle,
} from "./graphic-production";
import { type SvgAiTransport, svgElement } from "./graphic-svg";
import { measuredLayout } from "./graphic-text-browser";
import { resolveGraphic } from "./graphic-usage";
import { useGraphicEffects } from "./useGraphicEffects";
import { useGraphicMotion } from "./useGraphicMotion";
import { useGraphicPaint } from "./useGraphicPaint";
import "./graphic-production.css";

export type GraphicEditorDraft = { title: string; document: GraphicDocument };
type Draft = GraphicEditorDraft;
type Edit = {
  present: Draft;
  saved: string;
  past: Draft[];
  future: Draft[];
  batch: string;
};
const drafts = new Map<string, Edit>();
const styleClipboards = new Map<string, GraphicStyle>();
const signature = (draft: Draft) => JSON.stringify(draft);
const initial = (draft: Draft): Edit => ({
  present: draft,
  saved: signature(draft),
  past: [],
  future: [],
  batch: "",
});

export type GraphicWorkbenchRecord = {
  id: string;
  title: string;
  variant: number;
  document?: GraphicDocument;
  publications: {
    revision: number;
    variant: number;
    title?: string;
    document?: GraphicDocument;
  }[];
};
export type GraphicWorkbenchSurfaceProps = {
  parents: WorkDestination[];
  graphic: GraphicWorkbenchRecord;
  initialPreview: string;
  initialMapping: boolean;
  slotContext?: GraphicSlotContext;
  identity: string;
  canDesign: boolean;
  canPublish?: boolean;
  externallyBusy?: boolean;
  publicationReview?: ReactNode;
  publicationPreview?: ReactNode;
  publishReady?: boolean;
  onPublishOpenChange?: (open: boolean) => void;
  onUnsavedChange?: (dirty: boolean) => void;
  writeRecovery?: {
    action: "save" | "publish";
    busy: boolean;
    phase: "check" | "retry";
    error: string;
    onRecover: () => Promise<GraphicEditorDraft | null>;
  };
  grids: { id: string; title: string; grid: GridDocument }[];
  imageAssets: { name: string; source: string; mimeType?: string }[];
  resolveImageAsset?: (
    source: string,
    signal: AbortSignal,
  ) => Promise<SvgImageSource | undefined>;
  ImageDialog: ComponentType<GraphicImageDialogProps>;
  mapping: ReactNode;
  createDocument?: typeof createGraphicDocument;
  motionEnabled: boolean;
  svgAi?: SvgAiTransport;
  labels: {
    save: string;
    saved: string;
    published: string;
    footer: string;
    conflict: string;
  };
  onSave: (draft: GraphicEditorDraft) => void | Promise<void>;
  onSaveAs?: (draft: GraphicEditorDraft) => void | Promise<void>;
  saveAsRecovery?: SaveAsRecovery;
  onPublish: (draft: GraphicEditorDraft) => void | Promise<void>;
};

/** Reviewed layout shared by reference and API adapters. Storage success comes from the adapter. */
export function GraphicWorkbenchSurface(props: GraphicWorkbenchSurfaceProps) {
  useLocale();
  // A route can reuse this surface after Save As. Keep every local state and
  // cache write inside the source boundary, including dirty drafts and undo.
  return (
    <GraphicWorkbenchSession
      key={JSON.stringify([
        props.identity,
        props.graphic.id,
        props.initialPreview,
      ])}
      {...props}
    />
  );
}

function GraphicWorkbenchSession({
  parents,
  graphic,
  initialPreview,
  initialMapping,
  slotContext,
  identity,
  canDesign,
  canPublish = canDesign,
  externallyBusy = false,
  publicationReview,
  publicationPreview,
  publishReady = true,
  onPublishOpenChange,
  onUnsavedChange,
  writeRecovery,
  grids,
  imageAssets,
  resolveImageAsset,
  ImageDialog,
  mapping,
  createDocument = createGraphicDocument,
  motionEnabled,
  svgAi,
  labels,
  onSave,
  onSaveAs,
  saveAsRecovery,
  onPublish,
}: GraphicWorkbenchSurfaceProps) {
  useLocale();
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [assetLoading, setAssetLoading] = useState("");
  const assetLoad = useRef<AbortController | null>(null);
  const stored: Draft = useMemo(
    () => ({
      title: graphic.title,
      document:
        graphic.document ??
        createGraphicDocument(
          graphic.publications.length ? "person" : "empty",
          graphic.variant,
        ),
    }),
    [
      graphic.title,
      graphic.document,
      graphic.publications.length,
      graphic.variant,
    ],
  );
  const draftKey = `${identity}:${graphic.id}`;
  const [edit, setEdit] = useState<Edit>(() => {
    const previous = drafts.get(draftKey);
    return previous &&
      (signature(previous.present) !== previous.saved ||
        previous.saved === signature(stored))
      ? previous
      : initial(stored);
  });
  const [trial, setTrial] = useState<
    import("./graphic-document").GraphicInputs
  >({});
  const [preview, setPreview] = useState(initialPreview);
  const [selected, setSelected] = useState<string[]>([]);
  const [leftTab, setLeftTab] = useState<"layers" | "assets">("layers");
  const [rightTab, setRightTab] = useState<
    "properties" | "trial" | "mapping" | "versions"
  >(initialMapping ? "mapping" : "properties");
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [motionEdit, setMotionEdit] = useState<{
    stepId: string;
    trackId: string;
  } | null>(null);
  const [booleanDraft, setBooleanDraft] = useState<{
    document: GraphicDocument;
    id: string;
  } | null>(null);
  const [notice, setNotice] = useState("");
  const [templateOpen, setTemplateOpen] = useState(false),
    [imageOpen, setImageOpen] = useState(false),
    [publishOpen, setPublishOpen] = useState(false);
  const [imageTarget, setImageTarget] = useState("");
  const [svgOpen, setSvgOpen] = useState(false),
    [svgTargetId, setSvgTargetId] = useState("");
  const [referencePicker, setReferencePicker] = useState(false);
  const [viewGuideId, setViewGuideId] = useState<string>();
  const [styleAvailable, setStyleAvailable] = useState(() =>
    styleClipboards.has(identity),
  );
  const modalOpener = useRef<HTMLElement | null>(null);
  const publication = graphic.publications.find(
    (entry) => String(entry.revision) === preview,
  );
  const doc = publication
    ? (publication.document ??
      createGraphicDocument("person", publication.variant))
    : edit.present.document;
  const guideId = viewGuideId ?? doc.authoring?.guideId ?? "";
  const { revision: svgRevision } = useMemo(
    () => ({ source: doc, revision: crypto.randomUUID() }),
    [doc],
  );
  const editable =
    canDesign &&
    preview === "draft" &&
    !pending &&
    !writeRecovery &&
    !externallyBusy;
  const publishable =
    canPublish &&
    preview === "draft" &&
    !pending &&
    !writeRecovery &&
    !externallyBusy;
  const assetContext = useRef({ doc, editable });
  assetContext.current = { doc, editable };
  useEffect(() => () => assetLoad.current?.abort(), []);
  useEffect(() => {
    if (!editable) assetLoad.current?.abort();
  }, [editable]);
  const motion = useGraphicMotion(doc, `${draftKey}:${preview}`);
  const activeMotionTrack = motionEdit
    ? doc.motion?.steps
        .find((s) => s.id === motionEdit.stepId)
        ?.tracks.find((t) => t.id === motionEdit.trackId && t.kind === "change")
    : undefined;
  const activeMotionEdit =
    editable && !motion.active && motionEdit && activeMotionTrack
      ? { stepId: motionEdit.stepId, track: activeMotionTrack }
      : null;
  const ids = selected.filter(
    (id) =>
      doc.elements.some((node) => node.id === id) ||
      doc.groups.some((group) => group.id === id),
  );
  const leafIds = selectedGraphicLeafIds(doc, ids);
  const nodes = doc.elements.filter((node) => leafIds.includes(node.id));
  const selectedGroup = selectedGraphicGroup(doc, ids);
  const movable =
    editable &&
    nodes.length > 0 &&
    nodes.every((node) => !nodeIsLocked(doc, node));
  const paint = useGraphicPaint(
    doc,
    selectedGroup?.autoBox ? [selectedGroup.autoBox.backgroundId] : leafIds,
    `${draftKey}:${rightTab}:${preview}`,
    movable,
  );
  const effects = useGraphicEffects(
    doc,
    leafIds,
    `${draftKey}:${rightTab}:${preview}`,
    movable,
  );
  const previewDocument = resolveGraphic(
    (effects.draft ? effects.document : paint.document) ?? doc,
    rightTab === "trial" ? trial : {},
    {},
    { mode: rightTab === "trial" ? "trial" : "design" },
  );
  const single = !selectedGroup && nodes.length === 1 ? nodes[0] : undefined;
  const copyStyle = () => {
    const node = nodes[0];
    if (nodes.length !== 1 || !node || node.type === "image") return;
    styleClipboards.set(identity, copyGraphicStyle(node));
    setStyleAvailable(true);
    setNotice("스타일을 복사했습니다.");
  };
  const pasteStyle = () => {
    const style = styleClipboards.get(identity);
    if (!movable || !style) return;
    commit(pasteGraphicStyle(doc, ids, style));
    setNotice("문구와 위치를 유지하고 스타일을 적용했습니다.");
  };
  const dirty = signature(edit.present) !== edit.saved,
    conflict = signature(stored) !== edit.saved;
  const latest = graphic.publications.at(-1);
  const changed =
    !latest ||
    (latest.title !== undefined && latest.title !== edit.present.title) ||
    graphicSignature(
      latest.document ?? createGraphicDocument("person", latest.variant),
    ) !== graphicSignature(edit.present.document);
  useEffect(() => {
    drafts.set(draftKey, edit);
  }, [draftKey, edit]);
  useEffect(() => {
    onUnsavedChange?.(dirty);
  }, [dirty, onUnsavedChange]);
  useEffect(() => {
    onPublishOpenChange?.(publishOpen);
  }, [publishOpen, onPublishOpenChange]);
  useEffect(() => {
    if (
      !writeRecovery &&
      !pendingRef.current &&
      !dirty &&
      signature(stored) !== edit.saved
    )
      setEdit(initial(stored));
  }, [stored, edit.saved, dirty, writeRecovery]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 5500);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const endBatch = () => setEdit((current) => ({ ...current, batch: "" }));
  const commit = (
    document: GraphicDocument,
    batch = "",
    title = edit.present.title,
  ) => {
    if (!editable) return;
    const next = { title, document: withLinkedCueEditing(document) };
    setTrial((current) => reconcileGraphicFieldInputs(doc, document, current));
    setEdit((current) =>
      signature(next) === signature(current.present)
        ? current
        : {
            ...current,
            present: next,
            past:
              batch && current.batch === batch
                ? current.past
                : [...current.past.slice(-39), current.present],
            future: [],
            batch,
          },
    );
  };
  const travel = (redo = false) => {
    if (!editable) return;
    const target = redo ? edit.future[0] : edit.past.at(-1);
    if (target)
      setTrial((current) =>
        reconcileGraphicFieldInputs(doc, target.document, current),
      );
    setEdit((current) => {
      const next = redo ? current.future[0] : current.past.at(-1);
      return !next
        ? current
        : {
            ...current,
            present: next,
            past: redo
              ? [...current.past, current.present]
              : current.past.slice(0, -1),
            future: redo
              ? current.future.slice(1)
              : [current.present, ...current.future],
            batch: "",
          };
    });
    setNotice("");
  };
  const select = (id: string, additive = false, individual = false) => {
    motion.design();
    endBatch();
    const group = selectionIds(doc, id, individual);
    setSelected((current) =>
      additive ? toggleGraphicSelection(doc, current, group) : group,
    );
    setRightTab("properties");
  };
  const write = async (publish: boolean) => {
    if (
      pendingRef.current ||
      !(publish ? publishable && publishReady : editable) ||
      conflict ||
      !edit.present.title.trim()
    )
      return;
    if (publish ? dirty || !changed : !dirty) return;
    const next = structuredClone({
      ...edit.present,
      title: edit.present.title.trim(),
      document: publish
        ? edit.present.document
        : withLinkedCueEditing(edit.present.document),
    });
    pendingRef.current = true;
    setPending(true);
    try {
      if (publish) {
        await onPublish(next);
        closeModal(setPublishOpen)(false);
        setNotice(labels.published);
      } else {
        await onSave(next);
        setEdit((current) => ({
          ...current,
          present: next,
          saved: signature(next),
          batch: "",
        }));
        setNotice(labels.saved);
      }
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : "저장 결과를 확인하지 못했습니다. 편집 내용을 유지합니다.",
      );
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };
  const save = () => {
    void write(false);
  };
  const recover = async () => {
    if (!writeRecovery || writeRecovery.busy || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    try {
      const next = await writeRecovery.onRecover();
      if (!next) return;
      if (writeRecovery.action === "publish") {
        closeModal(setPublishOpen)(false);
        setNotice(labels.published);
      } else {
        setEdit((current) => ({
          ...current,
          present: next,
          saved: signature(next),
          batch: "",
        }));
        setNotice(labels.saved);
      }
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : "처리 결과를 확인하지 못했습니다.",
      );
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };
  const recoveryLabel =
    writeRecovery?.phase === "retry" ? "같은 요청 재시도" : "결과 확인";
  const duplicate = () => {
    if (!movable) return;
    const result = duplicateGraphicElements(doc, ids);
    if (!result.ids.length) {
      setNotice("요소는 최대 100개까지 만들 수 있습니다.");
      return;
    }
    commit(result.doc);
    setSelected(result.ids);
  };
  const remove = () => {
    if (!movable) return;
    commit(removeGraphicElements(doc, ids));
    setSelected([]);
  };
  const add = (
    type: GraphicElement["type"],
    source?: string,
    name?: string,
    vector?: SvgImageSource,
  ) => {
    if (!editable) return;
    if (graphicElementCount(doc) >= 100) {
      setNotice("요소는 최대 100개까지 만들 수 있습니다.");
      return;
    }
    const node = newGraphicElement(type, doc.elements.length % 8);
    if (source) node.source = source;
    if (vector) {
      node.vector = structuredClone(vector);
      node.fit = "contain";
      const scale = Math.min(
        1,
        doc.width / 2 / vector.width,
        doc.height / 2 / vector.height,
      );
      node.width = vector.width * scale;
      node.height = vector.height * scale;
    }
    node.name = nextGraphicName(doc, name ?? node.name);
    commit({ ...doc, elements: [...doc.elements, node] });
    setSelected([node.id]);
    setRightTab("properties");
  };
  const addAsset = async (asset: { name: string; source: string }) => {
    if (!editable || assetLoading) return;
    if (!resolveImageAsset) {
      add("image", asset.source, asset.name);
      return;
    }
    const abort = new AbortController();
    assetLoad.current?.abort();
    assetLoad.current = abort;
    setAssetLoading(asset.source);
    try {
      const vector = await resolveImageAsset(asset.source, abort.signal);
      abort.signal.throwIfAborted();
      if (assetContext.current.doc !== doc || !assetContext.current.editable)
        throw Error("문서가 변경되었습니다. 자산을 다시 선택하세요.");
      add("image", asset.source, asset.name, vector);
    } catch (error) {
      if (!abort.signal.aborted)
        setNotice(
          error instanceof Error
            ? error.message
            : "자산을 불러올 수 없습니다. 다시 선택하세요.",
        );
    } finally {
      if (assetLoad.current === abort) {
        assetLoad.current = null;
        setAssetLoading("");
      }
    }
  };
  const openModal = (setOpen: (value: boolean) => void) => {
    modalOpener.current = document.activeElement as HTMLElement;
    setOpen(true);
  };
  const closeModal = (setOpen: (value: boolean) => void) => (open: boolean) => {
    setOpen(open);
    if (!open)
      requestAnimationFrame(() =>
        modalOpener.current?.focus({ preventScroll: true }),
      );
  };
  const keyboard = (event: React.KeyboardEvent) => {
    if (
      event.currentTarget.querySelector('.ga-stage[data-interacting="true"]')
    ) {
      const typing = (event.target as HTMLElement).closest(
        "input,textarea,select,[contenteditable=true]",
      );
      if (
        !typing ||
        ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s")
      )
        event.preventDefault();
      return;
    }
    if (
      (event.target as HTMLElement).closest('[data-slot="dialog-content"]') ||
      event.nativeEvent.isComposing ||
      imageOpen ||
      svgOpen ||
      templateOpen ||
      publishOpen ||
      booleanDraft
    )
      return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      save();
      return;
    }
    if (
      (event.target as HTMLElement).closest(
        "input,textarea,select,[contenteditable=true]",
      )
    )
      return;
    if (event.key === "Escape") {
      motion.design();
      setMotionEdit(null);
      setSelected([]);
      return;
    }
    if (!editable || motion.active) return;
    const modifier = event.ctrlKey || event.metaKey;
    if (modifier && event.altKey && event.key.toLowerCase() === "c") {
      event.preventDefault();
      copyStyle();
    } else if (modifier && event.altKey && event.key.toLowerCase() === "v") {
      event.preventDefault();
      pasteStyle();
    } else if (modifier && event.key.toLowerCase() === "z") {
      event.preventDefault();
      travel(event.shiftKey);
    } else if (modifier && event.key.toLowerCase() === "g") {
      event.preventDefault();
      if (event.shiftKey) ungroup();
      else group();
    } else if (modifier && event.key.toLowerCase() === "d") {
      event.preventDefault();
      duplicate();
    } else if (modifier && event.key.toLowerCase() === "a") {
      event.preventDefault();
      setSelected(
        doc.elements
          .filter((node) => !nodeIsHidden(doc, node))
          .map((node) => node.id),
      );
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      remove();
    } else if (
      movable &&
      ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)
    ) {
      event.preventDefault();
      const step = event.shiftKey ? 10 : 1;
      commit(
        moveGraphicSelection(doc, ids, {
          x:
            event.key === "ArrowLeft"
              ? -step
              : event.key === "ArrowRight"
                ? step
                : 0,
          y:
            event.key === "ArrowUp"
              ? -step
              : event.key === "ArrowDown"
                ? step
                : 0,
        }),
      );
    }
  };
  const group = () => {
    if (!movable || selectedGroup) return;
    const next = groupGraphicElements(doc, ids);
    if (next === doc) {
      setNotice(
        "기존 그룹의 일부만 다시 묶을 수 없습니다. 그룹 전체를 선택하거나 먼저 해제하세요.",
      );
      return;
    }
    commit(next);
    const created = next.groups.find(
      (entry) => !doc.groups.some((old) => old.id === entry.id),
    );
    setSelected(created ? [created.id] : leafIds);
  };
  const autoBox = () => {
    if (!movable) return;
    try {
      const next = createGraphicAutoBox(doc, ids, measuredLayout);
      commit(next.document);
      setSelected([next.id]);
      setRightTab("properties");
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : "자동 상자를 만들지 못했습니다.",
      );
    }
  };
  const openBoolean = () => {
    if (!movable) return;
    paint.cancel();
    effects.cancel();
    endBatch();
    modalOpener.current = document.activeElement as HTMLElement;
    if (single?.compound && !single.locked) {
      setBooleanDraft({ document: doc, id: single.id });
      return;
    }
    const error = booleanSelectionError(doc, leafIds);
    if (error) {
      setNotice(error);
      return;
    }
    try {
      const next = combineGraphicElements(doc, leafIds, "union");
      setBooleanDraft({ document: next.doc, id: next.id });
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : "도형을 계산하지 못했습니다.",
      );
    }
  };
  const ungroup = () => {
    if (!editable) return;
    const targets = new Set(
      ids.map((id) =>
        doc.groups.some((g) => g.id === id)
          ? id
          : doc.elements.find((n) => n.id === id)?.groupId,
      ),
    );
    const frozen = [...targets].reduce(
      (current, id) =>
        id ? freezeGraphicAutoBox(current, id, measuredLayout) : current,
      doc,
    );
    const next = ungroupGraphicElements(frozen, ids);
    if (next === doc) {
      setNotice(
        "잠긴 구성원이 있는 그룹은 해제할 수 없습니다. 먼저 잠금을 해제하세요.",
      );
      return;
    }
    commit(next);
    setSelected(leafIds);
  };
  const closeBoolean = () => {
    setBooleanDraft(null);
    requestAnimationFrame(() =>
      modalOpener.current?.focus({ preventScroll: true }),
    );
  };
  const releaseBoolean = () => {
    if (!movable || !single?.compound) return;
    try {
      const next = releaseGraphicCompound(doc, single.id);
      commit(next.doc);
      setSelected(next.ids);
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : "결합을 해제하지 못했습니다.",
      );
    }
  };
  const changePreview = (value: string) => {
    setViewGuideId(undefined);
    setTrial({});
    setPreview(value);
    setMotionEdit(null);
    setSelected([]);
    setNotice("");
  };
  return (
    <section
      className="ga-workbench"
      aria-label={tr("그래픽 제작 작업대")}
      onKeyDown={keyboard}
    >
      {booleanDraft && (
        <GraphicBooleanDialog
          doc={booleanDraft.document}
          id={booleanDraft.id}
          onClose={closeBoolean}
          onApply={(next) => {
            commit(next);
            setSelected([booleanDraft.id]);
            closeBoolean();
          }}
        />
      )}
      <WorkHeader
        parents={parents}
        title={edit.present.title || tr("이름 없는 그래픽")}
      >
        <div className="ga-save-actions">
          <span>
            {publication
              ? tr("게시 r{{value0}} 열람 · ", { value0: publication.revision })
              : !canDesign
                ? tr("원본 열람 · ")
                : ""}
            {conflict
              ? tr("다른 사용자의 저장본 있음")
              : dirty
                ? tr("저장 전 변경 있음")
                : tr("저장됨")}
          </span>
          <select
            className="ga-version-select"
            aria-label={tr("미리볼 그래픽 게시본")}
            value={preview}
            onChange={(event) => changePreview(event.target.value)}
          >
            <option value="draft">{tr("작업 중인 초안")}</option>
            {graphic.publications.map((entry) => (
              <option key={entry.revision} value={entry.revision}>
                {tr("게시 r{{value0}} · 읽기 전용", { value0: entry.revision })}
              </option>
            ))}
          </select>
          {onSaveAs && (
            <ResourceSaveAs
              title={edit.present.title}
              disabled={!editable}
              recovery={saveAsRecovery}
              onSave={(title) =>
                onSaveAs({ title, document: structuredClone(doc) })
              }
            />
          )}
          <Button
            variant="outline"
            disabled={
              writeRecovery?.action === "save"
                ? pending || writeRecovery.busy || !canDesign
                : !editable || !dirty || conflict || !edit.present.title.trim()
            }
            onClick={
              writeRecovery?.action === "save" ? () => void recover() : save
            }
          >
            <Save size={16} />
            {writeRecovery?.action === "save" ? recoveryLabel : tr(labels.save)}
          </Button>
          <Button
            disabled={
              writeRecovery?.action === "publish"
                ? !canPublish
                : !publishable || dirty || conflict || !changed
            }
            onClick={() => openModal(setPublishOpen)}
          >
            {tr("게시")}
          </Button>
        </div>
      </WorkHeader>
      {conflict && (
        <div className="ga-conflict" role="alert">
          {tr(labels.conflict)}
          <Button
            variant="outline"
            onClick={() => {
              setEdit(initial(stored));
              setSelected([]);
            }}
          >
            {tr("저장본 불러오기")}
          </Button>
        </div>
      )}
      <section className="ga-toolbar" aria-label={tr("그래픽 제작 도구")}>
        <div className="ga-panel-toggles">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={tr("레이어 패널 표시")}
            title={tr("레이어 패널 접기/펼치기")}
            aria-pressed={leftOpen}
            onClick={() => setLeftOpen((value) => !value)}
          >
            <PanelLeft size={16} />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={tr("속성 패널 표시")}
            title={tr("속성 패널 접기/펼치기")}
            aria-pressed={rightOpen}
            onClick={() => setRightOpen((value) => !value)}
          >
            <PanelRight size={16} />
          </Button>
        </div>
        <div>
          <Button
            variant="ghost"
            size="icon"
            aria-label={tr("되돌리기")}
            disabled={!editable || !edit.past.length}
            onClick={() => travel()}
          >
            <Undo2 size={17} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={tr("다시 실행")}
            disabled={!editable || !edit.future.length}
            onClick={() => travel(true)}
          >
            <Redo2 size={17} />
          </Button>
        </div>
        <div>
          <Button
            variant="ghost"
            onClick={() => {
              setSelected([]);
            }}
          >
            <MousePointer2 size={16} />
            {tr("선택")}
          </Button>
          <Button
            variant="ghost"
            disabled={!editable}
            onClick={() => add("text")}
          >
            <Type size={17} />
            {tr("텍스트")}
          </Button>
          <Button
            variant="ghost"
            disabled={!editable}
            onClick={() => add("rect")}
          >
            <Square size={16} />
            {tr("사각형")}
          </Button>
          <Button
            variant="ghost"
            disabled={!editable}
            onClick={() => {
              setImageTarget("");
              setReferencePicker(false);
              openModal(setImageOpen);
            }}
          >
            <ImagePlus size={17} />
            {tr("이미지")}
          </Button>
          <Button
            variant="ghost"
            disabled={!editable || !svgAi}
            onClick={() => {
              motion.design();
              setSvgTargetId("");
              openModal(setSvgOpen);
            }}
          >
            <Sparkles size={17} aria-hidden="true" />
            AI SVG
          </Button>
        </div>
        <div>
          <Button
            variant="ghost"
            size="icon"
            aria-label={tr("선택 요소 복제")}
            title={tr("복제 (Ctrl+D)")}
            disabled={!movable}
            onClick={duplicate}
          >
            <Copy size={16} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={
              nodes.length === 1
                ? tr("자동 배경 만들기")
                : tr("자동 상자로 묶기")
            }
            title={
              autoBoxSelectionError(doc, ids) ??
              tr("텍스트 길이에 맞춰 배경 크기 조절")
            }
            disabled={!movable || !!autoBoxSelectionError(doc, ids)}
            onClick={autoBox}
          >
            <RectangleEllipsis size={18} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={tr("그룹 만들기")}
            title={tr("그룹 만들기 (Ctrl+G)")}
            disabled={!movable || ids.length < 2 || !!selectedGroup}
            onClick={group}
          >
            <Group size={18} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={tr("그룹 해제")}
            title={tr("그룹 해제 (Ctrl+Shift+G)")}
            disabled={!movable || !nodes.some((node) => node.groupId)}
            onClick={ungroup}
          >
            <Ungroup size={18} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={
              single?.compound ? tr("도형 결합 편집") : tr("도형 결합")
            }
            title={tr("도형 결합 · 합치기/빼기/교차/겹침 제외")}
            disabled={!editable || !ids.length}
            onClick={openBoolean}
          >
            <Combine size={17} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={tr("도형 결합 해제")}
            title={tr("원본 도형으로 결합 해제")}
            disabled={!movable || !single?.compound}
            onClick={releaseBoolean}
          >
            <Split size={17} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={tr("선택 요소 삭제")}
            disabled={!movable}
            onClick={remove}
          >
            <Trash2 size={16} />
          </Button>
        </div>
        <div className="ga-align-tools">
          <Button
            variant="ghost"
            size="icon"
            aria-label={tr("스타일 복사")}
            title={tr("스타일 복사 (Ctrl+Alt+C)")}
            disabled={nodes.length !== 1 || nodes[0]?.type === "image"}
            onClick={copyStyle}
          >
            <Paintbrush size={16} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={tr("스타일 붙여넣기")}
            title={tr("스타일 붙여넣기 (Ctrl+Alt+V)")}
            disabled={
              !movable ||
              !styleAvailable ||
              nodes.every((n) => n.type !== styleClipboards.get(identity)?.kind)
            }
            onClick={pasteStyle}
          >
            <ClipboardPaste size={16} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={tr("가로 자동 배치 만들기")}
            title={
              flowSelectionError(doc, ids) ??
              tr("문구 길이에 맞춰 간격을 유지하는 가로 배치")
            }
            disabled={!movable || !!flowSelectionError(doc, ids)}
            onClick={() => {
              const next = createGraphicFlow(doc, ids);
              commit(next.document);
              setSelected([next.id]);
            }}
          >
            <Rows3 size={16} />
          </Button>
          {(
            [
              { mode: "left", name: "왼쪽 정렬", Icon: AlignStartVertical },
              {
                mode: "center",
                name: "가로 가운데 정렬",
                Icon: AlignCenterVertical,
              },
              { mode: "right", name: "오른쪽 정렬", Icon: AlignEndVertical },
              { mode: "top", name: "위쪽 정렬", Icon: AlignStartHorizontal },
              {
                mode: "middle",
                name: "세로 가운데 정렬",
                Icon: AlignCenterHorizontal,
              },
              { mode: "bottom", name: "아래쪽 정렬", Icon: AlignEndHorizontal },
            ] as const
          ).map(({ mode, name, Icon }) => (
            <Button
              key={mode}
              variant="ghost"
              size="icon"
              aria-label={tr(name)}
              title={tr(name)}
              disabled={!movable}
              onClick={() =>
                commit(
                  alignGraphicElements(
                    doc,
                    ids,
                    mode,
                    resolveGraphicAutoBoxes(doc, measuredLayout),
                  ),
                )
              }
            >
              <Icon size={16} />
            </Button>
          ))}
        </div>
        <Button
          className="ga-template-trigger"
          variant="outline"
          disabled={!editable}
          onClick={() => openModal(setTemplateOpen)}
        >
          <Settings2 size={16} />
          {tr("시작 구성")}
        </Button>
      </section>
      <div
        className="graphic-editor-layout ga-layout"
        data-left-open={leftOpen}
        data-right-open={rightOpen}
      >
        <aside className="ga-layers" aria-label={tr("그래픽 레이어와 자산")}>
          <nav className="ga-panel-tabs" aria-label={tr("왼쪽 패널")}>
            <button
              type="button"
              aria-pressed={leftTab === "layers"}
              onClick={() => setLeftTab("layers")}
            >
              <Layers size={15} />
              {tr("레이어")}
            </button>
            <button
              type="button"
              aria-pressed={leftTab === "assets"}
              onClick={() => setLeftTab("assets")}
            >
              <Folder size={15} />
              {tr("자산")}
            </button>
          </nav>
          {leftTab === "layers" ? (
            <>
              <GraphicSlotChips
                doc={doc}
                slotContext={slotContext}
                selectedNodes={nodes}
                editable={editable}
                onChange={commit}
                onSelect={(id) => select(id, false, true)}
                onNotice={setNotice}
              />
              <GraphicLayers
                doc={doc}
                ids={ids}
                editable={editable}
                select={select}
                onChange={commit}
              />
              <div className="ga-layer-footer">
                <span>
                  {tr("{{value0}}개 요소 · {{value1}}개 선택", {
                    value0: doc.elements.length,
                    value1: ids.length,
                  })}
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={tr("앞으로 이동")}
                  disabled={!movable}
                  onClick={() => commit(moveGraphicLayer(doc, ids, 1))}
                >
                  <ArrowUp size={15} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={tr("뒤로 이동")}
                  disabled={!movable}
                  onClick={() => commit(moveGraphicLayer(doc, ids, -1))}
                >
                  <ArrowDown size={15} />
                </Button>
              </div>
            </>
          ) : (
            <div className="ga-assets">
              <p className="ga-hint">{tr("이미지 자산")}</p>
              {imageAssets.map((asset) => (
                <button
                  type="button"
                  key={asset.source}
                  disabled={!editable || !!assetLoading}
                  aria-busy={assetLoading === asset.source}
                  onClick={() => void addAsset(asset)}
                >
                  <GraphicImagePreview
                    source={asset.source}
                    alt=""
                    className={
                      asset.mimeType === "image/svg+xml"
                        ? "ga-vector-thumbnail"
                        : undefined
                    }
                  />
                  <span>{asset.name}</span>
                </button>
              ))}
              <Button
                variant="outline"
                disabled={!editable}
                onClick={() => {
                  setImageTarget("");
                  setReferencePicker(false);
                  openModal(setImageOpen);
                }}
              >
                {tr("이미지 파일 불러오기")}
              </Button>
            </div>
          )}
        </aside>
        <GraphicCanvasWorkspace
          key={identity}
          storageKey={identity}
          minimumTimelineHeight={doc.motion?.steps.length ? 300 : 144}
          animation={
            motionEnabled ? (
              <GraphicMotionPanel
                doc={doc}
                selected={leafIds}
                editable={editable}
                controller={motion}
                motionEdit={motionEdit}
                onMotionEdit={setMotionEdit}
                onChange={commit}
                onSelect={(id) => select(id, false, true)}
                onNotice={setNotice}
                beforePreview={() => {
                  paint.cancel();
                  effects.cancel();
                  endBatch();
                }}
              />
            ) : (
              <section
                className="ga-hint"
                aria-label={tr("애니메이션 준비 중")}
                aria-disabled="true"
              >
                {tr(
                  "애니메이션 연결 준비 중 · 현재는 정적 그래픽을 저장·게시합니다.",
                )}
              </section>
            )
          }
        >
          <GraphicCanvas
            motion={motion}
            motionEdit={activeMotionEdit}
            onMotionTrackChange={(stepId: string, updated: MotionTrack) => {
              const current = doc.motion ?? emptyMotion();
              commit(
                setGraphicMotion(doc, {
                  ...current,
                  steps: current.steps.map((s) =>
                    s.id === stepId
                      ? {
                          ...s,
                          tracks: s.tracks.map((t) =>
                            t.id === updated.id ? updated : t,
                          ),
                        }
                      : s,
                  ),
                }),
              );
            }}
            onMotionEditClose={() => setMotionEdit(null)}
            onSelectMotionStep={(stepId: string, nodeId: string) => {
              motion.selectForEdit(stepId);
              select(nodeId, false, true);
            }}
            effects={effects}
            paint={paint}
            document={previewDocument}
            title={graphic.title}
            selected={ids}
            editable={editable && !motion.active}
            onSelect={(value) => {
              motion.design();
              endBatch();
              setSelected(value);
              setRightTab("properties");
            }}
            textEditable={
              rightTab !== "trial" || Object.keys(trial).length === 0
            }
            onChange={(value) =>
              commit({
                ...value,
                elements: value.elements.map((node) => {
                  const original = doc.elements.find((n) => n.id === node.id);
                  return rightTab === "trial" &&
                    node.fieldId &&
                    trial[node.fieldId] !== undefined &&
                    original
                    ? { ...node, text: original.text, source: original.source }
                    : node;
                }),
              })
            }
            grids={grids}
            selectedGridId={guideId}
            onGridChange={(guideId) => {
              if (editable)
                commit({
                  ...doc,
                  authoring: {
                    ...doc.authoring,
                    guideId: guideId || undefined,
                  },
                });
              else setViewGuideId(guideId);
            }}
            onReference={() => {
              setReferencePicker(true);
              setImageTarget("");
              openModal(setImageOpen);
            }}
            onReferenceChange={(reference, batch) =>
              commit(
                { ...doc, authoring: { ...doc.authoring, reference } },
                batch,
              )
            }
            onReferenceEditEnd={endBatch}
            onSampleColor={(color) => {
              if (!movable) return;
              paint.cancel();
              effects.cancel();
              commit(
                patchElements(
                  doc,
                  (selectedGroup?.autoBox
                    ? [selectedGroup.autoBox.backgroundId]
                    : leafIds
                  ).filter(
                    (id) =>
                      doc.elements.find((n) => n.id === id)?.type !== "image",
                  ),
                  { color, fill: null },
                ),
              );
              setNotice(`추출한 색 ${color}를 적용했습니다.`);
            }}
            canSampleColor={movable && nodes.some((n) => n.type !== "image")}
          />
        </GraphicCanvasWorkspace>
        <aside className="ga-properties" aria-label={tr("그래픽 속성")}>
          <nav className="ga-panel-tabs" aria-label={tr("오른쪽 패널")}>
            {(
              [
                {
                  id: "properties",
                  name: "속성",
                  get label() {
                    return tr("속성");
                  },
                },
                {
                  id: "trial",
                  name: "시험 입력",
                  get label() {
                    return tr("시험 입력");
                  },
                },
                {
                  id: "mapping",
                  name: "연결",
                  get label() {
                    return tr("프로그램·테마");
                  },
                },
                {
                  id: "versions",
                  name: "이력",
                  get label() {
                    return tr("게시 이력");
                  },
                },
              ] as const
            ).map((tab) => (
              <button
                type="button"
                key={tab.id}
                aria-label={tr(tab.label)}
                title={tr(tab.label)}
                aria-pressed={rightTab === tab.id}
                onClick={() => setRightTab(tab.id)}
              >
                {tr(tab.name)}
              </button>
            ))}
          </nav>
          {rightTab === "properties" ? (
            <>
              {selectedGroup ? (
                <GraphicGroupProperties
                  doc={doc}
                  group={selectedGroup}
                  editable={movable}
                  onChange={commit}
                  endBatch={endBatch}
                  paint={paint}
                />
              ) : (
                <GraphicProperties
                  effects={effects}
                  paint={paint}
                  onAutoBox={autoBox}
                  autoBoxError={autoBoxSelectionError(doc, ids)}
                  doc={doc}
                  previewDocument={previewDocument}
                  selected={nodes}
                  title={edit.present.title}
                  editable={
                    editable && nodes.every((node) => !nodeIsLocked(doc, node))
                  }
                  onPatch={(patch, batch) =>
                    commit(
                      patchElements(doc, leafIds, patch),
                      batch ? `${ids.join(",")}:${batch}` : "",
                    )
                  }
                  onDocument={(value) => {
                    commit(value);
                    const created = value.groups.find(
                      (g) => !doc.groups.some((old) => old.id === g.id),
                    );
                    if (created) setSelected([created.id]);
                  }}
                  onTitle={(value) => commit(doc, "title", value)}
                  onImage={() => {
                    setImageTarget(single?.id ?? "");
                    setReferencePicker(false);
                    openModal(setImageOpen);
                  }}
                  onSvg={
                    svgAi
                      ? () => {
                          motion.design();
                          setSvgTargetId(single?.id ?? "");
                          openModal(setSvgOpen);
                        }
                      : undefined
                  }
                  endBatch={endBatch}
                />
              )}
              {single && !single.vector && (
                <GraphicFieldSettings
                  key={single.id}
                  doc={doc}
                  node={single}
                  publication={!!publication}
                  slotFields={slotContext?.fields}
                  editable={editable && !nodeIsLocked(doc, single)}
                  onChange={(value) => commit(value)}
                />
              )}
            </>
          ) : rightTab === "trial" ? (
            <>
              <GraphicInputFormView
                ImageDialog={ImageDialog}
                doc={doc}
                values={trial}
                trial
                onReset={() => setTrial({})}
                onChange={(field, value) =>
                  setTrial((current) => ({ ...current, [field.id]: value }))
                }
              />
              <GraphicTrialCases
                doc={doc}
                values={trial}
                editable={editable}
                onChange={commit}
                onApply={setTrial}
              />
            </>
          ) : rightTab === "mapping" ? (
            <div className="ga-property-content">{mapping}</div>
          ) : (
            <div className="ga-property-content">
              <h2>{tr("이 원본의 게시 이력")}</h2>
              {[...graphic.publications].reverse().map((entry) => (
                <button
                  className="ga-version"
                  type="button"
                  key={entry.revision}
                  aria-pressed={preview === String(entry.revision)}
                  onClick={() => changePreview(String(entry.revision))}
                >
                  <GraphicArtwork
                    document={
                      entry.document ??
                      createGraphicDocument("person", entry.variant)
                    }
                    title={tr("게시 r{{value0}}", { value0: entry.revision })}
                  />
                  <span>
                    {tr("게시 r{{value0}}", { value0: entry.revision })}
                  </span>
                </button>
              ))}
              {!graphic.publications.length && (
                <p className="ga-hint">{tr("아직 게시본이 없습니다.")}</p>
              )}
            </div>
          )}
        </aside>
      </div>
      <GraphicTemplateDialog
        createDocument={createDocument}
        open={templateOpen}
        onOpenChange={closeModal(setTemplateOpen)}
        onApply={(preset) => {
          commit(createDocument(preset));
          setTrial({});
          setSelected([]);
        }}
      />
      {svgOpen && (
        <GraphicSvgDialog
          key={`${draftKey}:svg:${svgTargetId}`}
          open={svgOpen}
          onOpenChange={closeModal(setSvgOpen)}
          cacheKey={`${draftKey}:svg:${svgTargetId}`}
          graphicId={graphic.id}
          revision={svgRevision}
          document={doc}
          editable={
            editable &&
            (!svgTargetId ||
              doc.elements.some(
                (node) =>
                  node.id === svgTargetId &&
                  !!node.vector &&
                  !nodeIsLocked(doc, node),
              ))
          }
          grids={grids}
          guideId={guideId}
          transport={svgAi}
          target={doc.elements.find((node) => node.id === svgTargetId)}
          onApply={(vector, source, baseRevision) => {
            if (!editable || baseRevision !== svgRevision || pendingRef.current)
              throw Error("원본이 변경되었습니다. 시안을 다시 확인하세요.");
            if (svgTargetId) {
              const node = doc.elements.find((node) => node.id === svgTargetId);
              if (!node?.vector || nodeIsLocked(doc, node))
                throw Error("수정할 SVG를 확인하세요.");
              commit(
                patchElements(doc, [node.id], {
                  source,
                  vector,
                  fit: "contain",
                }),
              );
              setSelected([node.id]);
            } else {
              if (!("layout" in vector))
                throw Error("SVG 제작 정보를 확인하세요.");
              const node = svgElement(vector, source);
              node.name = nextGraphicName(doc, "SVG");
              commit({
                ...doc,
                elements: [...doc.elements, node],
                ...(vector.layout.sourceId
                  ? {
                      authoring: {
                        ...doc.authoring,
                        guideId: vector.layout.sourceId,
                      },
                    }
                  : {}),
              });
              setSelected([node.id]);
            }
            setRightTab("properties");
            setNotice(
              svgAi?.reference
                ? "예시 SVG를 삽입했습니다."
                : "SVG를 적용했습니다.",
            );
          }}
        />
      )}
      <ImageDialog
        open={imageOpen}
        onOpenChange={closeModal(setImageOpen)}
        onApply={(source, name, vector) => {
          if (referencePicker)
            commit({
              ...doc,
              authoring: {
                ...doc.authoring,
                reference: { name, source, opacity: 45, visible: true },
              },
            });
          else if (imageTarget)
            commit(
              patchElements(doc, [imageTarget], {
                source,
                name,
                imageFamily: undefined,
                vector: doc.elements.find((node) => node.id === imageTarget)
                  ?.fieldId
                  ? undefined
                  : vector,
                ...(vector &&
                !doc.elements.find((node) => node.id === imageTarget)?.fieldId
                  ? {
                      fit: "contain" as const,
                      imageCrop: undefined,
                      imageAdjust: undefined,
                    }
                  : {}),
              }),
            );
          else add("image", source, name, vector);
        }}
      />
      <Dialog
        open={publishOpen}
        onOpenChange={(open) => {
          if (!pendingRef.current && writeRecovery?.action !== "publish")
            closeModal(setPublishOpen)(open);
        }}
      >
        <DialogContent className="ga-dialog">
          <DialogHeader>
            <DialogTitle>{tr("그래픽 게시")}</DialogTitle>
            <DialogDescription>
              {tr("저장한 초안으로 새 게시본을 만듭니다.")}
            </DialogDescription>
          </DialogHeader>
          {publicationPreview ?? (
            <GraphicArtwork
              document={edit.present.document}
              title={edit.present.title}
            />
          )}
          <p>
            {tr("{{value0}} · {{value1}}개 요소 · r{{value2}}", {
              value0: edit.present.title,
              value1: edit.present.document.elements.length,
              value2: (latest?.revision ?? 0) + 1,
            })}
          </p>
          {(() => {
            const boundIds = new Set(
              edit.present.document.elements.flatMap((n) =>
                n.fieldId ? [n.fieldId] : [],
              ),
            );
            const missingSlot = (slotContext?.fields ?? []).filter(
              (f) => !boundIds.has(f.key),
            );
            const missingDoc = (edit.present.document.fields ?? []).filter(
              (f) =>
                !boundIds.has(f.id) &&
                !(slotContext?.fields ?? []).some((sf) => sf.key === f.id),
            );
            const unbound = [...missingSlot, ...missingDoc];
            if (!unbound.length) return null;
            return (
              <div className="ga-publish-slot-warning" role="status">
                <AlertTriangle size={15} aria-hidden="true" />
                <span>
                  {tr("연결되지 않은 입력 슬롯이 있습니다: {{value0}}", {
                    value0: unbound.map((f) => f.label).join(", "),
                  })}
                </span>
              </div>
            );
          })()}
          {publicationReview}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={pending || writeRecovery?.action === "publish"}
              onClick={() => closeModal(setPublishOpen)(false)}
            >
              {tr("취소")}
            </Button>
            <Button
              disabled={
                writeRecovery?.action === "publish"
                  ? pending || writeRecovery.busy || !canPublish
                  : dirty ||
                    conflict ||
                    !publishable ||
                    !changed ||
                    !publishReady
              }
              onClick={() => {
                if (writeRecovery?.action === "publish") void recover();
                else void write(true);
              }}
            >
              {writeRecovery?.action === "publish"
                ? recoveryLabel
                : tr("게시본 만들기")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {(notice || writeRecovery?.error) &&
        createPortal(
          <div className="ga-notice" role="status">
            <Check size={17} />
            <span>{notice || writeRecovery?.error}</span>
            <Button
              variant="ghost"
              size="icon"
              aria-label={tr("안내 닫기")}
              onClick={() => setNotice("")}
            >
              <X size={16} />
            </Button>
          </div>,
          document.body,
        )}
    </section>
  );
}
