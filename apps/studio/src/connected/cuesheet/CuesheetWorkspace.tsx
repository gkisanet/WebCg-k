import {
  Link,
  useBlocker,
  useLocation,
  useNavigate,
  useParams,
} from "@tanstack/react-router";
import {
  type CueAiText,
  canonicalJson,
  type GraphicOverrideValue,
  type GraphicPublication,
  type HtmlGraphicPublication,
  type ImageSource,
  isCuesheetGraphic,
  isCuesheetHtml,
  isCuesheetSection,
  isHtmlImageValue,
  type ProofreadChange,
  parseCuesheetItem,
  parseGraphicPublication,
} from "@webcg/contracts";
import {
  ArrowUpRight,
  MessageSquare,
  Plus,
  Redo2,
  Save,
  Trash2,
  Undo2,
} from "lucide-react";
import {
  type CSSProperties,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { DetailHint } from "../../components/DetailPanel";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { CueFieldPage } from "../../features/cuesheet/CueFieldPage";
import {
  CueOutline,
  cueKeyboardHelp,
} from "../../features/cuesheet/CueOutline";
import {
  CuePanelSeparator,
  useCuePanels,
} from "../../features/cuesheet/CuePanels";
import { HtmlAssetImage } from "../../features/html-editor/HtmlAssetImage";
import { tr, useLocale } from "../../i18n";
import {
  type CuesheetRecord,
  cuesheetMessageFor,
  RequestError,
} from "../../services/api";
import {
  type CuesheetCommand,
  CuesheetWrite,
} from "../../services/cuesheet-write";
import { WorkHeader } from "../../shell/WorkHeader";
import { CreateSectionBundle } from "../bundles/Bundles";
import { useWorkspaceApi } from "../context";
import { useDashboardOrigin } from "../dashboard/DashboardReturn";
import { cuesheetRequestedSelection } from "../graphic-editor/graphic-cue-context";
import {
  type HtmlCueDraft,
  HtmlCuesheetFields,
  HtmlCuesheetInsert,
  type HtmlInsertion,
  htmlEntry,
} from "../html-editor/HtmlCuesheet";
import { connectedSearchParams } from "../shell/route-search";
import { CueDesignRequests } from "./CueDesignRequests";
import { CuesheetActions } from "./CuesheetActions";
import { CuesheetDuplicate } from "./CuesheetDuplicate";
import { CuesheetGraphicPreview } from "./CuesheetGraphicPreview";
import { CuesheetHandoff } from "./CuesheetHandoff";
import { CuePhoto, CuesheetImageField } from "./CuesheetImageField";
import { CuesheetItemEditor } from "./CuesheetItemEditor";
import { CuesheetInsertDialog, CuesheetLibrary } from "./CuesheetLibrary";
import { CuesheetPlayoutStatus } from "./CuesheetPlayoutStatus";
import { CuesheetPreparation } from "./CuesheetPreparation";
import { CuesheetProofread } from "./CuesheetProofread";
import { CuesheetSectionForm } from "./CuesheetSectionForm";
import {
  CuesheetMoveTools,
  CuesheetStructureDialog,
} from "./CuesheetStructure";
import { CuesheetTheme } from "./CuesheetTheme";
import { adjustmentName } from "./cuesheet-adjustments";
import {
  clearCueDraft,
  cueDraftKey,
  readCueDraft,
  writeCueDraft,
} from "./cuesheet-draft-store";
import {
  displayEditorAdjustment,
  editorAdjustmentName,
} from "./cuesheet-editor-adjustments";
import {
  applyItemSession,
  changedItemUsages,
  type ItemEditorSession,
} from "./cuesheet-item-session";
import {
  bundleInsertionSave,
  canInsert,
  containingSection,
  type GraphicInsertion,
  insertionSave,
} from "./cuesheet-library";
import {
  commitCueHistory,
  cueHistoryTarget,
  emptyCueHistory,
  restoreCueHistory,
  travelCueHistory,
  wholeCueSave,
} from "./cuesheet-operations";
import { cuesheetOutline } from "./cuesheet-outline";
import { cuesheetPlayoutBadges } from "./cuesheet-playout-status";
import { proofreadSave } from "./cuesheet-proofread";
import {
  preserveGraphicDrafts,
  type SectionDraft,
  sectionSave,
} from "./cuesheet-sections";
import {
  isMoveCommand,
  type MoveCommand,
  movedItems,
  preserveMovedDrafts,
  type StructureDraft,
  structureSave,
} from "./cuesheet-structure";
import {
  canReviewText,
  editedUsage,
  reviewText,
  type TextDraft,
  textSave,
} from "./cuesheet-text";
import { useCuesheetPlayoutStatus } from "./useCuesheetPlayoutStatus";
import "../../features/cuesheet/cue-workspace.css";
import "./cuesheet-text.css";

type CueBuffer = {
  record: CuesheetRecord;
  selected: string;
  drafts: Record<string, TextDraft>;
  htmlDrafts: Record<string, HtmlCueDraft>;
  itemSessions: Record<string, ItemEditorSession>;
  sections: Record<string, SectionDraft>;
  creation: SectionDraft | null;
  insertion: GraphicInsertion | null;
  htmlInsertion: HtmlInsertion | null;
  structure: StructureDraft | null;
  history: ReturnType<typeof emptyCueHistory>;
  pending: CuesheetCommand | null;
  submitted?: {
    item: string | null;
    base: CuesheetRecord | null;
    travel: "undo" | "redo" | null;
    whole: { selected: string; label: string } | null;
    section: SectionDraft | null;
    insertion: GraphicInsertion | null;
    structure: StructureDraft | null;
    html: { kind: "insert" | "edit"; id: string; base: CuesheetRecord } | null;
    bundle: { base: CuesheetRecord; firstId: string } | null;
  };
};

export function CuesheetWorkspace() {
  useLocale();
  const { cueId } = useParams({ strict: false }) as { cueId: string };
  return <Workspace key={cueId} id={cueId} />;
}
function Workspace({ id }: { id: string }) {
  useLocale();
  const fromDashboard = useDashboardOrigin();
  const api = useWorkspaceApi();
  const navigate = useNavigate();
  const search = useLocation({ select: (location) => location.searchStr });
  const params = useMemo(() => connectedSearchParams(search), [search]);
  const requestedSelection = params.get("selection");
  const selectionRequest = useRef(requestedSelection);
  selectionRequest.current = requestedSelection;
  const appliedSelection = useRef<string | null | undefined>(undefined);
  const [designRefresh, requestDesignRefresh] = useState(0);
  const session = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const prepareWrite = useRef<(command: CuesheetCommand) => Promise<void>>(
    async () => {},
  );
  const receivedCommand = useRef<string | null>(null);
  const [acceptedCommand, setAcceptedCommand] = useState<string | null>(null);
  const writer = useMemo(
    () =>
      new CuesheetWrite(
        api,
        cuesheetMessageFor,
        (value) => {
          if (
            value.cuesheet.id !== id ||
            value.cuesheet.workspaceId !== api.workspace
          )
            throw Error("큐시트 저장 응답의 소속이 다릅니다.");
          for (const item of value.items) {
            parseCuesheetItem(item);
            if (item.workspaceId !== api.workspace || item.cuesheetId !== id)
              throw Error("저장한 항목의 소속이 다릅니다.");
          }
          return value;
        },
        (command) => prepareWrite.current(command),
        async (_result, command) => {
          receivedCommand.current = command.key;
        },
      ),
    [api, id],
  );
  const write = useSyncExternalStore(writer.subscribe, writer.snapshot);
  const [record, setRecord] = useState<CuesheetRecord | null>(null),
    [selected, setSelected] = useState("");
  const [history, setHistory] = useState(emptyCueHistory);
  const [bufferLoaded, setBufferLoaded] = useState(false);
  const [bufferError, setBufferError] = useState("");
  const bufferKey = cueDraftKey(api.owner, api.workspace, id);
  const hydrated = useRef("");
  const historyRef = useRef(history);
  const restoredPending = useRef(false);
  historyRef.current = history;
  const submittedBase = useRef<CuesheetRecord | null>(null);
  const submittedTravel = useRef<"undo" | "redo" | null>(null);
  const submittedWhole = useRef<{ selected: string; label: string } | null>(
    null,
  );
  const playout = useCuesheetPlayoutStatus(api, id, !!record);
  const playoutBadges = useMemo(
    () =>
      cuesheetPlayoutBadges(
        playout.observations,
        playout.nowMs,
        playout.paused,
      ),
    [playout.observations, playout.nowMs, playout.paused],
  );
  const [drafts, setDrafts] = useState<Record<string, TextDraft>>({});
  const [htmlDrafts, setHtmlDrafts] = useState<Record<string, HtmlCueDraft>>(
    {},
  );
  const [htmlInsertion, setHtmlInsertion] = useState<HtmlInsertion | null>(
    null,
  );
  const submittedHtml = useRef<{
    kind: "insert" | "edit";
    id: string;
    base: CuesheetRecord;
  } | null>(null);
  const [itemSessions, setItemSessions] = useState<
    Record<string, ItemEditorSession>
  >({});
  const itemSessionRef = useRef(itemSessions);
  itemSessionRef.current = itemSessions;
  const [sections, setSections] = useState<Record<string, SectionDraft>>({});
  const [creation, setCreation] = useState<SectionDraft | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const submittedBundle = useRef<{
    base: CuesheetRecord;
    firstId: string;
  } | null>(null);
  const submittedSection = useRef<SectionDraft | null>(null);
  const [structure, setStructure] = useState<StructureDraft | null>(null);
  const submittedStructure = useRef<StructureDraft | null>(null);
  const structureRef = useRef(structure);
  structureRef.current = structure;
  const [insertion, setInsertion] = useState<GraphicInsertion | null>(null);
  const submittedInsertion = useRef<GraphicInsertion | null>(null);
  const insertionRef = useRef(insertion);
  insertionRef.current = insertion;
  const htmlDraftRef = useRef(htmlDrafts);
  htmlDraftRef.current = htmlDrafts;
  const htmlInsertionRef = useRef(htmlInsertion);
  htmlInsertionRef.current = htmlInsertion;
  const sectionRef = useRef(sections),
    creationRef = useRef(creation);
  sectionRef.current = sections;
  creationRef.current = creation;
  const [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [notice, setNotice] = useState("");
  const [remote, setRemote] = useState<CuesheetRecord | null>(null),
    [reviewKeys, setReviewKeys] = useState<string[]>([]);
  const [reviewMotionStep, setReviewMotionStep] = useState(false);
  const [reviewOverrides, setReviewOverrides] = useState<string[]>([]);
  const [reviewEditorOverrides, setReviewEditorOverrides] = useState<string[]>(
    [],
  );
  const [attempt, setAttempt] = useState(0),
    [checking, setChecking] = useState(false);
  const [mobile, setMobile] = useState("tree");
  const [compositePreview, setCompositePreview] = useState(false);
  const [hoveredField, setHoveredField] = useState<{
    item: string;
    field: string;
  } | null>(null);
  const [focusedField, setFocusedField] = useState<{
    item: string;
    field: string;
  } | null>(null);
  const activeFieldId =
    (hoveredField?.item === selected ? hoveredField.field : null) ??
    (focusedField?.item === selected ? focusedField.field : null);
  const cueInputScrollRef = useRef<HTMLDivElement>(null);
  const setHoveredFieldId = (field: string | null) =>
    setHoveredField(field ? { item: selected, field } : null);
  const setFocusedFieldId = (field: string | null) =>
    setFocusedField(field ? { item: selected, field } : null);
  const selectFieldFromPreview = (fieldId: string) => {
    setFocusedField({ item: selected, field: fieldId });
    const cell = cueInputScrollRef.current?.querySelector<HTMLElement>(
      `.cue-field-cell[data-field-id="${CSS.escape(fieldId)}"]`,
    );
    cell?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    cell
      ?.querySelector<HTMLElement>("textarea, input, button, select")
      ?.focus();
  };
  const [publications, setPublications] = useState(
      new Map<string, GraphicPublication>(),
    ),
    [publicationError, setPublicationError] = useState("");
  const [publicationAttempt, retryPublication] = useState(0);
  const { layout, setLayout } = useCuePanels(
    `product:${JSON.stringify([api.owner, api.workspace, id])}`,
  );
  const panels = useRef<HTMLDivElement>(null),
    lifetime = useRef(true),
    submitted = useRef<string | null>(null),
    draftRef = useRef(drafts);
  draftRef.current = drafts;
  const path = `/cuesheets/${encodeURIComponent(id)}`;
  const canEdit = api.allowed("cuesheet.edit"),
    locked = !canEdit || !!write.pending || checking || !bufferLoaded;
  const selectedItem = record?.items.find((i) => i.id === selected);
  const graphic =
    selectedItem && isCuesheetGraphic(selectedItem) ? selectedItem : undefined;
  const htmlItem =
    selectedItem && isCuesheetHtml(selectedItem) ? selectedItem : undefined;
  const draft = drafts[selected];
  const current = graphic ? (draft ? editedUsage(draft) : graphic) : undefined;
  const pubRef = current?.instance.definitionRef;
  const publication = pubRef
    ? publications.get(`${pubRef.id}@${pubRef.revision}`)
    : undefined;
  const draftCount =
    Object.keys(drafts).length +
    Object.keys(htmlDrafts).length +
    (htmlInsertion ? 1 : 0) +
    Object.values(itemSessions).filter(
      (session) => changedItemUsages(session).length > 0,
    ).length +
    Object.keys(sections).length +
    (creation ? 1 : 0) +
    (insertion ? 1 : 0) +
    (structure ? 1 : 0);
  const dirty = draftCount > 0 || !!write.pending;
  prepareWrite.current = async (command) => {
    if (!record) throw Error("저장할 큐시트를 확인하세요.");
    await writeCueDraft(bufferKey, {
      record,
      selected,
      drafts,
      htmlDrafts,
      itemSessions,
      sections,
      creation,
      insertion,
      htmlInsertion,
      structure,
      history,
      pending: command,
      submitted: {
        item: submitted.current,
        base: submittedBase.current,
        travel: submittedTravel.current,
        whole: submittedWhole.current,
        section: submittedSection.current,
        insertion: submittedInsertion.current,
        structure: submittedStructure.current,
        html: submittedHtml.current,
        bundle: submittedBundle.current,
      },
    } satisfies CueBuffer);
  };
  useEffect(() => {
    if (!record || hydrated.current === bufferKey) return;
    if (!canEdit) {
      setBufferLoaded(true);
      return;
    }
    const current = record;
    let active = true;
    void readCueDraft<CueBuffer>(bufferKey)
      .then((saved) => {
        if (!active || !api.allowed("cuesheet.edit")) return;
        if (saved) {
          if (
            saved.record?.cuesheet.id !== id ||
            saved.record.cuesheet.workspaceId !== api.workspace ||
            !Array.isArray(saved.record.items)
          )
            throw Error("보관한 초안의 작업공간을 확인하지 못했습니다.");
          for (const item of saved.record.items) parseCuesheetItem(item);
          const restoredHistory = restoreCueHistory(
            saved.history,
            current,
            !!saved.pending,
          );
          for (const draft of Object.values(saved.drafts ?? {})) {
            const item = parseCuesheetItem(draft.item);
            if (item.workspaceId !== api.workspace || item.cuesheetId !== id)
              throw Error("보관한 입력의 소속을 확인하지 못했습니다.");
          }
          setDrafts(saved.drafts ?? {});
          setHtmlDrafts(saved.htmlDrafts ?? {});
          setItemSessions(saved.itemSessions ?? {});
          setSections(saved.sections ?? {});
          setCreation(saved.creation);
          setInsertion(saved.insertion);
          setHtmlInsertion(saved.htmlInsertion);
          setStructure(saved.structure);
          setSelected(
            cuesheetRequestedSelection(
              current,
              saved.selected,
              selectionRequest.current,
            ),
          );
          setHistory(restoredHistory);
          if (saved.pending && saved.submitted) {
            submitted.current = saved.submitted.item;
            submittedBase.current = saved.submitted.base;
            submittedTravel.current = saved.submitted.travel;
            submittedWhole.current = saved.submitted.whole;
            submittedSection.current = saved.submitted.section;
            submittedInsertion.current = saved.submitted.insertion;
            submittedStructure.current = saved.submitted.structure;
            submittedHtml.current = saved.submitted.html;
            submittedBundle.current = saved.submitted.bundle;
          }
          if (saved.pending) {
            if (!writer.restore(saved.pending, path))
              throw Error("보관한 저장 요청을 확인하지 못했습니다.");
            restoredPending.current = true;
          }
          if (
            saved.record.cuesheet.revision !== current.cuesheet.revision &&
            (Object.keys(saved.drafts ?? {}).length ||
              Object.keys(saved.htmlDrafts ?? {}).length ||
              saved.structure ||
              Object.keys(saved.sections ?? {}).length)
          )
            setRemote(current);
          if (
            Object.keys(saved.drafts ?? {}).length ||
            Object.keys(saved.htmlDrafts ?? {}).length ||
            saved.pending ||
            saved.creation ||
            saved.structure ||
            Object.keys(saved.sections ?? {}).length ||
            Object.keys(saved.itemSessions ?? {}).length
          )
            setNotice(
              "이 기기에 보관한 초안을 복원했습니다. 최신 저장본을 확인한 뒤 저장하세요.",
            );
        }
      })
      .catch((cause) => {
        if (active)
          setBufferError(
            cause instanceof Error
              ? cause.message
              : "이 기기의 초안을 확인하지 못했습니다.",
          );
      })
      .finally(() => {
        if (active) {
          hydrated.current = bufferKey;
          setBufferLoaded(true);
        }
      });
    return () => {
      active = false;
    };
  }, [api, record, canEdit, bufferKey, id, path, writer]);
  useEffect(() => {
    if (!bufferLoaded || hydrated.current !== bufferKey || !record) return;
    if (!canEdit) {
      if (session.phase === "ready")
        void clearCueDraft(bufferKey).catch(() => undefined);
      return;
    }
    // The writer can notify React before accept has cleared the submitted input.
    // Keep the durable pending command until the whole acknowledgment commits.
    if (
      receivedCommand.current !== acceptedCommand ||
      write.pending !== writer.snapshot().pending
    )
      return;
    const value: CueBuffer = {
      record,
      selected,
      drafts,
      htmlDrafts,
      itemSessions,
      sections,
      creation,
      insertion,
      htmlInsertion,
      structure,
      history,
      pending: write.pending,
      submitted: write.pending
        ? {
            item: submitted.current,
            base: submittedBase.current,
            travel: submittedTravel.current,
            whole: submittedWhole.current,
            section: submittedSection.current,
            insertion: submittedInsertion.current,
            structure: submittedStructure.current,
            html: submittedHtml.current,
            bundle: submittedBundle.current,
          }
        : undefined,
    };
    const store =
      dirty || history.past.length || history.future.length
        ? writeCueDraft(bufferKey, value)
        : clearCueDraft(bufferKey);
    void store.catch(() =>
      setBufferError(
        "초안을 이 기기에 보관하지 못했습니다. 화면을 닫기 전에 서버에 저장하세요.",
      ),
    );
  }, [
    bufferKey,
    bufferLoaded,
    record,
    selected,
    drafts,
    htmlDrafts,
    itemSessions,
    sections,
    creation,
    insertion,
    htmlInsertion,
    structure,
    history,
    write.pending,
    writer,
    canEdit,
    session.phase,
    dirty,
    acceptedCommand,
  ]);
  const trackedExecute = (...args: Parameters<typeof writer.execute>) => {
    if (locked || !record) return Promise.resolve(null);
    const body = args[2] as { expectedRevision?: number };
    submittedBase.current =
      typeof body?.expectedRevision === "number" &&
      body.expectedRevision === remote?.cuesheet.revision
        ? remote
        : record;
    return writer.execute(...args);
  };
  useEffect(() => {
    lifetime.current = true;
    return () => {
      lifetime.current = false;
    };
  }, []);
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setLoading(true);
    setError("");
    void api
      .request<CuesheetRecord>(path, { signal: abort.signal })
      .then((value) => {
        if (abort.signal.aborted) return;
        setRecord(value);
        setSelected((s) =>
          cuesheetRequestedSelection(value, s, selectionRequest.current),
        );
      })
      .catch((e) => {
        if (!abort.signal.aborted) {
          setError(cuesheetMessageFor(e));
          if (e instanceof RequestError && e.status === 403)
            void api.session.refreshAccess().catch(() => {});
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [api, path, attempt]);
  const publicationRefs = JSON.stringify(
    record
      ? [
          ...new Map(
            record.items
              .filter(isCuesheetGraphic)
              .map((i) => [
                `${i.instance.definitionRef.id}@${i.instance.definitionRef.revision}`,
                i.instance.definitionRef,
              ]),
          ).values(),
        ]
      : [],
  );
  useEffect(() => {
    void publicationAttempt;
    const abort = new AbortController();
    setPublications(new Map());
    setPublicationError("");
    const refs = JSON.parse(publicationRefs) as {
      id: string;
      revision: number;
    }[];
    void Promise.all(
      refs.map(async (ref) => {
        const p = parseGraphicPublication(
          await api.request(
            `/publications/${encodeURIComponent(ref.id)}/revisions/${ref.revision}`,
            { signal: abort.signal },
          ),
        );
        if (
          p.workspaceId !== api.workspace ||
          p.definition.id !== ref.id ||
          p.definition.revision !== ref.revision
        )
          throw new Error("invalid_publication_response");
        return [`${ref.id}@${ref.revision}`, p] as const;
      }),
    )
      .then((ps) => {
        if (!abort.signal.aborted) setPublications(new Map(ps));
      })
      .catch((e) => {
        if (!abort.signal.aborted) setPublicationError(cuesheetMessageFor(e));
      });
    return () => abort.abort();
  }, [api, publicationRefs, publicationAttempt]);
  useBlocker({
    shouldBlockFn: () =>
      dirty &&
      !window.confirm(
        "저장하지 않은 입력이나 확인 중인 요청이 있습니다. 화면을 떠나시겠습니까?",
      ),
    enableBeforeUnload: dirty,
  });
  const applyAcceptedResult = (result: CuesheetRecord) => {
    if (record && record.cuesheet.revision > result.cuesheet.revision) {
      // A recovered receipt may precede another user's already loaded save.
      // Acknowledge our command while retaining that newer shared document.
      result = record;
      submittedBase.current = null;
      submittedTravel.current = null;
      setHistory(emptyCueHistory());
    }
    const resumeSelection = restoredPending.current
      ? cuesheetRequestedSelection(result, selected, selectionRequest.current)
      : null;
    restoredPending.current = false;
    if (submittedBase.current) {
      setHistory(
        submittedTravel.current
          ? travelCueHistory(
              historyRef.current,
              submittedTravel.current,
              result,
            )
          : commitCueHistory(
              historyRef.current,
              submittedBase.current,
              result,
              selected,
            ),
      );
      submittedBase.current = null;
      submittedTravel.current = null;
    }
    if (submittedWhole.current) {
      const command = submittedWhole.current;
      submittedWhole.current = null;
      setRecord(result);
      setSelected(
        resumeSelection ??
          (result.items.some((item) => item.id === command.selected)
            ? command.selected
            : (result.items[0]?.id ?? "")),
      );
      setRemote(null);
      setNotice(command.label);
      return;
    }
    setHtmlDrafts((previous) =>
      Object.fromEntries(
        Object.entries(previous).map(([id, draft]) => [
          id,
          draft.base.cuesheet.structureRevision ===
          record?.cuesheet.structureRevision
            ? {
                ...draft,
                base: {
                  ...draft.base,
                  cuesheet: {
                    ...draft.base.cuesheet,
                    structureRevision: result.cuesheet.structureRevision,
                  },
                },
              }
            : draft,
        ]),
      ),
    );
    const htmlCommand = submittedHtml.current;
    if (htmlCommand) {
      setRecord(result);
      setDrafts((previous) =>
        preserveGraphicDrafts(previous, htmlCommand.base, result),
      );
      setHtmlDrafts((previous) =>
        Object.fromEntries(
          Object.entries(previous).filter(([id]) => id !== htmlCommand.id),
        ),
      );
      setHtmlInsertion(null);
      submittedHtml.current = null;
      setSelected(resumeSelection ?? htmlCommand.id);
      void navigate({
        to: "/cuesheets/$cueId",
        params: { cueId: id },
        search: {
          ...Object.fromEntries(params),
          workspace: api.workspace,
          selection: resumeSelection ?? htmlCommand.id,
        },
        replace: true,
        resetScroll: false,
        ignoreBlocker: true,
      });
      setRemote(null);
      setMobile("detail");
      setLayout({ hideDetail: false });
      setNotice(
        "HTML의 고정 게시본과 입력·시작 단계를 저장했습니다. 송출 프로젝트의 고정본은 유지됩니다.",
      );
      return;
    }
    const bundleCommand = submittedBundle.current;
    if (bundleCommand) {
      setRecord(result);
      setDrafts((previous) =>
        preserveGraphicDrafts(previous, bundleCommand.base, result),
      );
      setSelected(resumeSelection ?? bundleCommand.firstId);
      submittedBundle.current = null;
      void navigate({
        to: "/cuesheets/$cueId",
        params: { cueId: id },
        search: {
          ...Object.fromEntries(params),
          workspace: api.workspace,
          selection: resumeSelection ?? bundleCommand.firstId,
        },
        replace: true,
        resetScroll: false,
        ignoreBlocker: true,
      });
      setRemote(null);
      setMobile("detail");
      setLayout({ hideDetail: false });
      setNotice(
        "묶음의 고정 게시본을 새 항목으로 담았습니다. 문구·사진을 입력하고 그래픽 준비를 확인하세요.",
      );
      return;
    }
    const structureCommand = submittedStructure.current;
    if (structureCommand) {
      setRecord(result);
      setDrafts((previous) =>
        preserveMovedDrafts(previous, structureCommand.base, result),
      );
      setStructure(null);
      submittedStructure.current = null;
      const deleting =
        structureCommand.command.type === "remove-entry" ||
        structureCommand.command.type === "remove-section";
      const nextSelected = deleting
        ? (result.items[
            Math.min(
              structureCommand.base.items.findIndex(
                (item) => item.id === structureCommand.command.id,
              ),
              result.items.length - 1,
            )
          ]?.id ?? "")
        : structureCommand.command.id;
      setSelected(resumeSelection ?? nextSelected);
      if (deleting)
        void navigate({
          to: "/cuesheets/$cueId",
          params: { cueId: id },
          search: {
            ...Object.fromEntries(params),
            workspace: api.workspace,
            selection: (resumeSelection ?? nextSelected) || undefined,
          },
          replace: true,
          resetScroll: false,
          ignoreBlocker: true,
        });
      setRemote(null);
      setMobile("tree");
      const reveal = new Set<string>([structureCommand.command.id]);
      const ownerSection = containingSection(
        result,
        structureCommand.command.id,
      );
      if (ownerSection) reveal.add(ownerSection);
      let parent = result.items.find(
        (i) => i.id === structureCommand.command.id,
      )?.parentId;
      while (parent && !reveal.has(parent)) {
        reveal.add(parent);
        parent = result.items.find((i) => i.id === parent)?.parentId;
      }
      setLayout({ closed: layout.closed.filter((id) => !reveal.has(id)) });
      setNotice(
        deleting
          ? "선택한 항목과 하위 항목을 삭제했습니다. 미저장 입력·원본 그래픽·송출 프로젝트와 현재 출력은 유지됩니다."
          : "배치를 저장했습니다. 미저장 입력과 송출 프로젝트 고정본은 유지됩니다.",
      );
      return;
    }
    const insertionCommand = submittedInsertion.current;
    if (insertionCommand) {
      setRecord(result);
      setDrafts((previous) =>
        preserveGraphicDrafts(previous, insertionCommand.base, result),
      );
      setInsertion(null);
      submittedInsertion.current = null;
      setSelected(resumeSelection ?? insertionCommand.id);
      setMobile("detail");
      setLayout({ hideDetail: false });
      setRemote(null);
      setNotice(
        "그래픽을 담았습니다. 문구와 사진을 입력해 저장하세요. 기존 송출 프로젝트의 고정본은 유지됩니다.",
      );
      return;
    }
    const sectionCommand = submittedSection.current;
    if (sectionCommand) {
      setRecord(result);
      setDrafts((previous) =>
        preserveGraphicDrafts(previous, sectionCommand.base, result),
      );
      setSections((previous) =>
        Object.fromEntries(
          Object.entries(previous).filter(([key]) => key !== sectionCommand.id),
        ),
      );
      if (sectionCommand.mode === "add") {
        setCreation(null);
        setCreateOpen(false);
      }
      setSelected(resumeSelection ?? sectionCommand.id);
      setMobile("detail");
      setLayout({ hideDetail: false });
      submittedSection.current = null;
      setRemote(null);
      setReviewKeys([]);
      setReviewMotionStep(false);
      setReviewOverrides([]);
      setReviewEditorOverrides([]);
      setNotice(
        "섹션을 저장했습니다. 그래픽 입력과 송출 프로젝트 고정본은 유지됩니다.",
      );
      return;
    }
    const itemId = submitted.current;
    setRecord(result);
    setDrafts((previous) =>
      Object.fromEntries(
        Object.entries(previous).filter(([key]) => key !== itemId),
      ),
    );
    submitted.current = null;
    setRemote(null);
    setReviewKeys([]);
    setReviewMotionStep(false);
    setReviewOverrides([]);
    setReviewEditorOverrides([]);
    setNotice("항목을 저장했습니다. 기존 송출 프로젝트의 고정본은 유지됩니다.");
  };
  const accept = (result: CuesheetRecord | null) => {
    if (!result || !lifetime.current || !api.allowed()) return;
    applyAcceptedResult(result);
    setAcceptedCommand(receivedCommand.current);
  };
  const save = async (value: TextDraft) => {
    const body = textSave(value);
    if (locked) return;
    submittedSection.current = null;
    submittedInsertion.current = null;
    submittedStructure.current = null;
    submitted.current = value.item.id;
    if (!body) {
      setRecord((current) =>
        current &&
        current.cuesheet.id === value.base.cuesheet.id &&
        current.cuesheet.workspaceId === value.base.cuesheet.workspaceId &&
        current.cuesheet.revision < value.base.cuesheet.revision
          ? value.base
          : current,
      );
      setDrafts((previous) =>
        Object.fromEntries(
          Object.entries(previous).filter(([key]) => key !== value.item.id),
        ),
      );
      submitted.current = null;
      setRemote(null);
      setReviewKeys([]);
      setReviewMotionStep(false);
      setReviewOverrides([]);
      setReviewEditorOverrides([]);
      setNotice(
        "선택한 내용이 최신 저장본과 같아 추가 저장 없이 반영했습니다.",
      );
      return;
    }
    setNotice("");
    setRemote(null);
    accept(
      await trackedExecute(`${path}/items`, "PUT", body, "cuesheet.items.save"),
    );
    if (writer.snapshot().errorStatus === 403)
      void api.session.refreshAccess().catch(() => {});
  };
  const saveHtmlInput = async (draft: HtmlCueDraft) => {
    if (locked) return false;
    const old = draft.base.items.find((item) => item.id === draft.item.id);
    if (!old || !isCuesheetHtml(old)) return false;
    submittedHtml.current = { kind: "edit", id: old.id, base: draft.base };
    const result = await trackedExecute(
      `${path}/items`,
      "PUT",
      {
        expectedStructureRevision: draft.base.cuesheet.structureRevision ?? 1,
        changes: [{ expectedRevision: old.revision, item: draft.item }],
      },
      "cuesheet.items.save",
    );
    accept(result);
    if (!result && !writer.snapshot().pending) submittedHtml.current = null;
    return !!result;
  };
  const saveHtmlInsertion = async (
    edit: HtmlInsertion,
    publication: HtmlGraphicPublication,
  ) => {
    if (locked || !canInsert(edit, edit.base)) return false;
    const start = edit.base.items.findIndex((i) => i.id === edit.sectionId);
    const end = edit.base.items.findIndex(
      (i, n) => n > start && isCuesheetSection(i),
    );
    const at = end < 0 ? edit.base.items.length : end;
    const item = htmlEntry(publication, edit.base, edit.id, edit.title.trim());
    submittedHtml.current = { kind: "insert", id: item.id, base: edit.base };
    const result = await trackedExecute(
      path,
      "PUT",
      {
        expectedRevision: edit.base.cuesheet.revision,
        title: edit.base.cuesheet.title,
        airDate: edit.base.cuesheet.airDate,
        programId: edit.base.cuesheet.programId,
        items: [
          ...edit.base.items.slice(0, at),
          item,
          ...edit.base.items.slice(at),
        ],
        itemDesignSources: { [item.id]: null },
      },
      "cuesheet.save",
    );
    accept(result);
    if (!result && !writer.snapshot().pending) submittedHtml.current = null;
    return !!result;
  };
  const edit = (key: string, value: string | ImageSource | undefined) => {
    if (!record || !graphic || locked) return;
    writer.clearError();
    setRemote(null);
    setNotice("");
    setDrafts((previous) => {
      const original: TextDraft = previous[graphic.id] ?? {
        base: record,
        item: graphic,
        values: {},
      };
      const values = { ...original.values, [key]: value };
      const field = publication?.definition.base.fields.find(
        (f) => f.id === key,
      );
      const fallback =
        field?.type === "string" && typeof field.default === "string"
          ? field.default
          : "";
      const before =
        typeof original.item.data.values[key] === "string"
          ? original.item.data.values[key]
          : fallback;
      if (
        field?.type === "image"
          ? canonicalJson(value) ===
            canonicalJson(original.item.data.values[key])
          : value === before
      )
        delete values[key];
      const next = { ...previous };
      if (
        Object.keys(values).length ||
        Object.keys(original.overrides ?? {}).length ||
        Object.keys(original.editorOverrides ?? {}).length ||
        original.motionStep !== undefined
      )
        next[graphic.id] = { ...original, values };
      else delete next[graphic.id];
      return next;
    });
  };
  const editMotionStep = (value: string) => {
    if (!record || !graphic || locked) return;
    writer.clearError();
    setRemote(null);
    setNotice("");
    setDrafts((previous) => {
      const original = previous[graphic.id] ?? {
        base: record,
        item: graphic,
        values: {},
      };
      const next: TextDraft = { ...original };
      const step = value || null;
      if (step === (original.item.motionStep ?? null)) delete next.motionStep;
      else next.motionStep = step;
      const result = { ...previous };
      if (
        Object.keys(next.values).length ||
        Object.keys(next.overrides ?? {}).length ||
        Object.keys(next.editorOverrides ?? {}).length ||
        next.motionStep !== undefined
      )
        result[graphic.id] = next;
      else delete result[graphic.id];
      return result;
    });
  };
  const motionSteps =
    publication?.definition.editorSource?.document.motion?.steps ?? [];
  const motionStepLabel = (value: string | null | undefined) =>
    value == null
      ? `첫 단계 (${motionSteps[0]?.name ?? "기본값"})`
      : (motionSteps.find((step) => step.id === value)?.name ?? value);
  const prepareMove = (command: MoveCommand) => {
    if (locked || !record || !movedItems(record.items, command)) return;
    setStructure({ base: record, command });
    setRemote(null);
    setError("");
    writer.clearError();
  };
  const saveWhole = async (
    target: CuesheetRecord,
    nextSelected: string,
    label = "큐시트에 저장했습니다.",
    direction: "undo" | "redo" | null = null,
  ) => {
    if (locked || dirty || !record) return false;
    const body = wholeCueSave(record, target);
    submitted.current = null;
    submittedSection.current = null;
    submittedInsertion.current = null;
    submittedStructure.current = null;
    submittedWhole.current = { selected: nextSelected, label };
    submittedTravel.current = direction;
    setRemote(null);
    setNotice("");
    const result = await trackedExecute(path, "PUT", body, "cuesheet.save");
    accept(result);
    if (!result && !writer.snapshot().pending) {
      submittedWhole.current = null;
      submittedTravel.current = null;
    }
    return !!result;
  };
  const travel = (direction: "undo" | "redo") => {
    if (!record || locked || dirty) return;
    try {
      const target = cueHistoryTarget(history, record, direction);
      void saveWhole(
        target.record,
        target.selected,
        direction === "undo"
          ? "마지막 저장을 되돌렸습니다."
          : "다시 실행해 저장했습니다.",
        direction,
      );
    } catch (cause) {
      setError(cuesheetMessageFor(cause));
    }
  };
  const saveProofread = async (
    base: CuesheetRecord,
    texts: CueAiText[],
    changes: ProofreadChange[],
  ) => {
    if (locked || dirty || !record) return false;
    const body = proofreadSave(base, texts, changes);
    submitted.current = null;
    submittedSection.current = null;
    submittedInsertion.current = null;
    submittedStructure.current = null;
    submittedHtml.current = null;
    submittedWhole.current = {
      selected,
      label: `${changes.length}개 교정 문구를 저장했습니다.`,
    };
    setRemote(null);
    setNotice("");
    const result = await trackedExecute(
      `${path}/items`,
      "PUT",
      body,
      "cuesheet.items.save",
    );
    accept(result);
    if (!result && !writer.snapshot().pending) submittedWhole.current = null;
    return !!result;
  };
  const travelRef = useRef(travel);
  travelRef.current = travel;
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        event.defaultPrevented ||
        event.isComposing ||
        (!event.ctrlKey && !event.metaKey) ||
        event.altKey ||
        target?.closest(
          "input, textarea, select, [contenteditable], [role=dialog]",
        )
      )
        return;
      const key = event.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      event.preventDefault();
      travelRef.current(key === "y" || event.shiftKey ? "redo" : "undo");
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  const saveStructure = async (edit: StructureDraft) => {
    if (locked) return;
    const body = structureSave(edit);
    if (!body) return;
    submitted.current = null;
    submittedSection.current = null;
    submittedInsertion.current = null;
    submittedStructure.current = edit;
    setStructure(edit);
    setRemote(null);
    setNotice("");
    accept(await trackedExecute(path, "PUT", body, "cuesheet.save"));
    if (writer.snapshot().errorStatus === 403)
      void api.session.refreshAccess().catch(() => {});
  };
  const saveInsertion = async (
    edit: GraphicInsertion,
    publication: GraphicPublication,
  ) => {
    if (locked) return;
    const body = insertionSave(edit, publication);
    if (!body) return;
    submitted.current = null;
    submittedSection.current = null;
    submittedStructure.current = null;
    submittedInsertion.current = edit;
    setInsertion(edit);
    setRemote(null);
    setNotice("");
    accept(await trackedExecute(path, "PUT", body, "cuesheet.save"));
    if (writer.snapshot().errorStatus === 403)
      void api.session.refreshAccess().catch(() => {});
  };
  const saveSection = async (edit: SectionDraft) => {
    if (locked) return;
    const body = sectionSave(edit);
    if (!body) return;
    submitted.current = null;
    submittedStructure.current = null;
    submittedSection.current = edit;
    submittedInsertion.current = null;
    if (edit.mode === "add") setCreation(edit);
    else setSections((old) => ({ ...old, [edit.id]: edit }));
    setRemote(null);
    setNotice("");
    accept(await trackedExecute(path, "PUT", body, "cuesheet.save"));
    if (writer.snapshot().errorStatus === 403)
      void api.session.refreshAccess().catch(() => {});
  };
  const discardSection = (edit: SectionDraft, next?: CuesheetRecord) => {
    if (
      write.pending ||
      (edit.title.trim() &&
        !window.confirm("저장하지 않은 섹션 이름을 버리시겠습니까?"))
    )
      return;
    if (edit.mode === "add") {
      setCreation(null);
      setCreateOpen(false);
    } else
      setSections((old) =>
        Object.fromEntries(
          Object.entries(old).filter(([key]) => key !== edit.id),
        ),
      );
    if (next) {
      setRecord(next);
      setSelected((id) =>
        next.items.some((i) => i.id === id) ? id : (next.items[0]?.id ?? ""),
      );
    }
    submittedSection.current = null;
    setRemote(null);
    writer.clearError();
  };
  const latest = async () => {
    if (write.pending || checking) return;
    setChecking(true);
    setError("");
    setNotice("");
    setRemote(null);
    setReviewKeys([]);
    setReviewMotionStep(false);
    setReviewOverrides([]);
    setReviewEditorOverrides([]);
    try {
      const value = await api.request<CuesheetRecord>(path);
      if (!lifetime.current || !api.allowed()) return;
      if (
        Object.keys(draftRef.current).length ||
        Object.keys(htmlDraftRef.current).length ||
        htmlInsertionRef.current ||
        Object.values(itemSessionRef.current).some(
          (session) => changedItemUsages(session).length > 0,
        ) ||
        Object.keys(sectionRef.current).length ||
        creationRef.current ||
        insertionRef.current ||
        structureRef.current
      ) {
        setRemote(value);
        setNotice("최신 저장본과 내 입력을 비교해 주세요.");
      } else {
        setRecord(value);
        setSelected((s) =>
          value.items.some((i) => i.id === s) ? s : (value.items[0]?.id ?? ""),
        );
        setNotice("최신 저장본을 확인했습니다.");
      }
    } catch (e) {
      if (lifetime.current) {
        setError(cuesheetMessageFor(e));
        if (e instanceof RequestError && e.status === 403)
          void api.session.refreshAccess().catch(() => {});
      }
    } finally {
      if (lifetime.current) setChecking(false);
    }
  };
  const latestRef = useRef(latest);
  latestRef.current = latest;
  useEffect(() => {
    if (!designRefresh || write.pending || checking) return;
    requestDesignRefresh(0);
    // A task owns its result write. Reuse the cue's comparison path so an
    // accepted design never replaces unsaved text, photos or local editing.
    void latestRef.current();
  }, [designRefresh, write.pending, checking]);
  const select = (itemId: string, detail = false) => {
    if (write.pending) return;
    setSelected(itemId);
    void navigate({
      to: "/cuesheets/$cueId",
      params: { cueId: id },
      search: {
        ...Object.fromEntries(params),
        workspace: api.workspace,
        selection: itemId,
      },
      replace: true,
      resetScroll: false,
      ignoreBlocker: true,
    });
    setRemote(null);
    setReviewKeys([]);
    setReviewMotionStep(false);
    setReviewOverrides([]);
    setReviewEditorOverrides([]);
    writer.clearError();
    setNotice("");
    if (detail) {
      setMobile("detail");
      if (layout.hideDetail) setLayout({ hideDetail: false });
    }
  };
  useEffect(() => {
    if (
      !record ||
      write.pending ||
      appliedSelection.current === requestedSelection
    )
      return;
    appliedSelection.current = requestedSelection;
    setSelected((previous) =>
      cuesheetRequestedSelection(record, previous, requestedSelection),
    );
  }, [record, requestedSelection, write.pending]);
  const preparationRecord = useMemo(
    () =>
      record
        ? {
            ...record,
            items: record.items.map((item) => {
              const draft = drafts[item.id];
              return draft
                ? editedUsage(draft)
                : (htmlDrafts[item.id]?.item ?? item);
            }),
          }
        : null,
    [record, drafts, htmlDrafts],
  );
  if (!record)
    return (
      <section className="page">
        <WorkHeader
          parents={[
            {
              to: "/cuesheets/",
              get label() {
                return tr("큐시트");
              },
              get ariaLabel() {
                return tr("큐시트 목록으로");
              },
              search: {
                workspace: api.workspace,
                ...(fromDashboard ? { fromDashboard } : {}),
              },
            },
          ]}
          title={tr("큐시트")}
        />
        <p role={error ? "alert" : "status"}>
          {error || tr("큐시트를 불러오는 중…")}
        </p>
        {error && (
          <Button onClick={() => setAttempt((n) => n + 1)}>
            {tr("다시 확인")}
          </Button>
        )}
      </section>
    );
  const tree = cuesheetOutline(record);
  const targetSectionId = containingSection(record, selected);
  const itemSessionKey = targetSectionId ?? "root";
  const targetSection = record.items.find((i) => i.id === targetSectionId);
  const fields =
    publication?.definition.base.fields.filter(
      (f) => f.type === "string" || f.type === "image",
    ) ?? [];
  const remoteItem = remote?.items.find((i) => i.id === selected);
  const remoteValues =
    remoteItem && isCuesheetGraphic(remoteItem) ? remoteItem.data.values : {};
  const sectionRecovery = write.error ? (
    <div className="connected-cue-recovery" role="alert">
      <p>{write.error}</p>
      {write.pending ? (
        <>
          <Button
            type="button"
            variant="outline"
            disabled={write.busy || !canEdit}
            onClick={() => void writer.recover().then(accept)}
          >
            {tr("저장 결과 확인")}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={write.busy || !canEdit}
            onClick={() => void writer.retry().then(accept)}
          >
            {tr("동일 요청 재시도")}
          </Button>
        </>
      ) : (
        write.conflict && (
          <Button
            type="button"
            variant="outline"
            disabled={checking}
            onClick={() => void latest()}
          >
            {tr("최신본 비교")}
          </Button>
        )
      )}
    </div>
  ) : null;
  const section =
    selectedItem && isCuesheetSection(selectedItem) ? selectedItem : undefined;
  const sectionEdit: SectionDraft | undefined = section
    ? (sections[section.id] ?? {
        base: record,
        id: section.id,
        title: section.title,
        mode: "rename",
      })
    : undefined;
  return (
    <section className="page cue-workspace connected-cue-workspace cue-compact-workspace">
      <WorkHeader
        parents={[
          {
            to: "/cuesheets/",
            get label() {
              return tr("큐시트");
            },
            get ariaLabel() {
              return tr("큐시트 목록으로");
            },
            search: {
              workspace: api.workspace,
              ...(fromDashboard ? { fromDashboard } : {}),
            },
          },
        ]}
        title={record.cuesheet.title}
      >
        <span
          className="connected-cue-state"
          title={tr("저장 r{{value0}}", { value0: record.cuesheet.revision })}
        >
          {!canEdit
            ? tr("읽기 전용")
            : write.busy
              ? tr("저장 중…")
              : write.pending
                ? tr("저장 결과 확인 필요")
                : draftCount
                  ? tr("미저장 {{value0}}개", { value0: draftCount })
                  : tr("저장됨")}
        </span>
        <CuesheetActions
          record={record}
          sectionId={targetSectionId ?? undefined}
          dirty={dirty}
          canEdit={canEdit}
          importDisabled={locked || dirty}
          refreshDisabled={!!write.pending || checking || loading}
          refresh={() => void latest()}
          save={(target, selected) =>
            saveWhole(target, selected, "새 섹션과 방송 입력을 가져왔습니다.")
          }
          recovery={sectionRecovery}
        />
      </WorkHeader>
      <div className="cue-work-statebar cue-document-statebar">
        <span className="cue-document-airdate">
          {tr("방송일 {{value0}}", {
            value0: record.cuesheet.airDate ?? tr("미정"),
          })}
        </span>
        <CuesheetTheme
          api={api}
          record={record}
          disabled={
            locked ||
            dirty ||
            !!insertion ||
            !!htmlInsertion ||
            !!structure ||
            createOpen
          }
          onApplied={(next) => {
            setRecord(next);
            setHistory(emptyCueHistory());
            setNotice("이 큐시트의 디자인 테마를 적용했습니다.");
          }}
        />

        {preparationRecord && (
          <CuesheetPreparation
            record={preparationRecord}
            onSelect={(id) => select(id, true)}
          />
        )}
        <div className="cue-document-playout">
          <CuesheetPlayoutStatus
            title={record.cuesheet.title}
            workspace={api.workspace}
            status={playout}
          />
          {api.allowed("playout.edit") && (
            <>
              {dirty && (
                <span className="cue-prepare-hint">
                  {draftCount
                    ? tr("미저장 {{value0}}개 · 저장 후 준비 가능", {
                        value0: draftCount,
                      })
                    : tr("저장 결과 확인 후 준비 가능")}
                </span>
              )}
              <Button
                type="button"
                size="sm"
                disabled={dirty || checking || loading}
                title={
                  dirty
                    ? tr("미저장 입력을 먼저 저장하세요.")
                    : tr("저장 r{{value0}}에서 송출 프로젝트 준비", {
                        value0: record.cuesheet.revision,
                      })
                }
                onClick={() =>
                  void navigate({
                    to: "/playout/",
                    search: {
                      workspace: api.workspace,
                      cue: id,
                      create: "project",
                    },
                  })
                }
              >
                {tr("송출 준비 ")}
                <ArrowUpRight size={15} aria-hidden="true" />
              </Button>
            </>
          )}
        </div>
      </div>
      {(notice || error || bufferError) && (
        <div className="connected-cue-status cue-document-feedback">
          {notice && <span role="status">{tr(notice)}</span>}
          {error && <span role="alert">{tr(error)}</span>}
          {bufferError && <span role="alert">{bufferError}</span>}
        </div>
      )}
      {!createOpen && !insertion && !structure && write.error && (
        <div className="connected-cue-recovery" role="alert">
          <p>{write.error}</p>
          {write.pending ? (
            <>
              <Button
                variant="outline"
                disabled={write.busy || !canEdit}
                onClick={() => void writer.recover().then(accept)}
              >
                {tr("저장 결과 확인")}
              </Button>
              <Button
                variant="outline"
                disabled={write.busy || !canEdit}
                onClick={() => void writer.retry().then(accept)}
              >
                {tr("동일 요청 재시도")}
              </Button>
            </>
          ) : (
            write.conflict && (
              <Button
                variant="outline"
                onClick={() => void latest()}
                disabled={checking}
              >
                {tr("최신본 비교")}
              </Button>
            )
          )}
        </div>
      )}
      {Object.entries(htmlDrafts)
        .filter(([key]) => !record.items.some((item) => item.id === key))
        .map(([key, orphan]) => (
          <details className="connected-cue-recovery" key={`html:${key}`}>
            <summary>
              {tr("삭제된 HTML 항목의 미저장 입력 · {{value0}}", {
                value0: orphan.item.title,
              })}
            </summary>
            <p>
              {tr(
                "항목은 삭제되었지만 작성하던 문구·사진·시작 단계는 남아 있습니다. 필요한 입력을 복사하거나 확인해 보관하세요.",
              )}
            </p>
            {Object.entries(orphan.item.htmlInputs).map(([field, value]) => (
              <div key={field}>
                {isHtmlImageValue(value) ||
                (typeof value === "string" &&
                  value.startsWith("data:image/")) ? (
                  <HtmlAssetImage
                    value={value}
                    alt={tr("보관한 미저장 사진")}
                  />
                ) : (
                  String(value)
                )}
              </div>
            ))}
            <p>
              {tr("시작 단계: {{value0}}", { value0: orphan.item.htmlStep })}
            </p>
            <Button
              variant="outline"
              disabled={!!write.pending}
              onClick={() => {
                if (
                  !window.confirm(
                    "삭제된 HTML 항목의 미저장 입력을 버리시겠습니까?",
                  )
                )
                  return;
                setHtmlDrafts((previous) =>
                  Object.fromEntries(
                    Object.entries(previous).filter(([id]) => id !== key),
                  ),
                );
              }}
            >
              {tr("보관 입력 버리기")}
            </Button>
          </details>
        ))}
      {Object.entries(drafts)
        .filter(([key]) => !record.items.some((item) => item.id === key))
        .map(([key, orphan]) => (
          <details className="connected-cue-recovery" key={key}>
            <summary>
              {tr("삭제된 항목의 미저장 입력 · {{value0}}", {
                value0: orphan.item.title,
              })}
            </summary>
            <p>
              {tr(
                "원본에서 항목이 사라졌습니다. 문구를 복사하거나 사진을 확인해 보관할 수 있습니다.",
              )}
            </p>
            {Object.entries(orphan.values).map(([field, value]) => (
              <div key={field}>
                {typeof value === "string" ? (
                  value
                ) : (
                  <CuePhoto
                    api={api}
                    source={value}
                    label={tr("{{value0}} 미저장 사진", { value0: field })}
                  />
                )}
              </div>
            ))}
            {!!Object.keys(orphan.overrides ?? {}).length && (
              <p>
                {tr("미저장 보정:{{value0}}{{value1}}", {
                  value0: " ",
                  value1: JSON.stringify(orphan.overrides, (_key, value) =>
                    value === undefined ? "게시본 기본값" : value,
                  ),
                })}
              </p>
            )}
            {orphan.motionStep !== undefined && (
              <p>
                {tr("미저장 시작 단계: {{value0}}", {
                  value0: orphan.motionStep ?? tr("첫 단계"),
                })}
              </p>
            )}
            <Button
              variant="outline"
              onClick={() => {
                if (
                  window.confirm("삭제된 항목의 미저장 입력을 버리시겠습니까?")
                )
                  setDrafts((previous) =>
                    Object.fromEntries(
                      Object.entries(previous).filter(([id]) => id !== key),
                    ),
                  );
              }}
            >
              {tr("보관 입력 버리기")}
            </Button>
          </details>
        ))}
      {Object.values(sections)
        .filter(
          (edit) =>
            !record.items.some((i) => i.id === edit.id && isCuesheetSection(i)),
        )
        .map((edit) => (
          <details className="connected-cue-recovery" key={edit.id}>
            <summary>{tr("삭제된 섹션의 미저장 이름")}</summary>
            <p>{edit.title}</p>
            <Button
              type="button"
              variant="outline"
              disabled={!!write.pending}
              onClick={() => discardSection(edit)}
            >
              {tr("보관 이름 버리기")}
            </Button>
          </details>
        ))}
      {structure && (
        <CuesheetStructureDialog
          edit={structure}
          remote={remote}
          active={api.allowed()}
          disabled={locked}
          pending={!!write.pending}
          save={(edit) => void saveStructure(edit)}
          close={(next) => {
            if (write.pending) return;
            setStructure(null);
            submittedStructure.current = null;
            setRemote(null);
            writer.clearError();
            if (next) {
              setRecord(next);
              setSelected((id) =>
                next.items.some((i) => i.id === id)
                  ? id
                  : (next.items[0]?.id ?? ""),
              );
            }
          }}
          recovery={
            <>
              {sectionRecovery}
              {error && <p role="alert">{tr(error)}</p>}
            </>
          }
        />
      )}
      {insertion && (
        <CuesheetInsertDialog
          key={insertion.id}
          api={api}
          edit={insertion}
          remote={remote}
          disabled={locked}
          pending={!!write.pending}
          change={(title) => {
            setInsertion({ ...insertion, title });
          }}
          save={(edit, publication) => void saveInsertion(edit, publication)}
          close={() => {
            if (write.pending) return;
            setInsertion(null);
            submittedInsertion.current = null;
            setRemote(null);
            writer.clearError();
          }}
          recovery={sectionRecovery}
        />
      )}
      {htmlInsertion && (
        <HtmlCuesheetInsert
          api={api}
          edit={htmlInsertion}
          remote={remote}
          disabled={locked}
          pending={!!write.pending}
          change={(title) => setHtmlInsertion({ ...htmlInsertion, title })}
          save={saveHtmlInsertion}
          close={() => {
            if (!write.pending) {
              setHtmlInsertion(null);
              submittedHtml.current = null;
              setRemote(null);
              writer.clearError();
            }
          }}
          recovery={sectionRecovery}
        />
      )}
      <nav className="cue-work-mobile-tabs" aria-label={tr("큐시트 작업 패널")}>
        {[
          ["library", "라이브러리"],
          ["tree", "큐시트"],
          ["detail", "상세"],
        ].map(([key, label]) => (
          <Button
            key={key}
            variant={mobile === key ? "default" : "outline"}
            onClick={() => setMobile(key ?? "tree")}
          >
            {label}
          </Button>
        ))}
      </nav>
      <div
        className="cue-work-panels"
        ref={panels}
        data-mobile-panel={mobile}
        data-hide-library={layout.hideLibrary}
        data-hide-detail={layout.hideDetail}
        style={
          {
            "--cue-columns": `
              ${layout.hideLibrary ? "" : `minmax(160px, min(${layout.libraryWidth}px, 25%)) 8px `}
              minmax(260px, 1fr)${layout.hideDetail ? "" : ` 8px minmax(280px, min(${layout.detailWidth}px, 45%))`}`,
          } as CSSProperties
        }
      >
        <CuesheetLibrary
          api={api}
          programId={record.cuesheet.programId ?? null}
          target={targetSection?.title}
          disabled={locked || !!insertion || !!htmlInsertion}
          chooseHtml={(summary) => {
            if (locked || !targetSectionId) return;
            setHtmlInsertion({
              base: record,
              sectionId: targetSectionId,
              id: crypto.randomUUID(),
              title: summary.title,
              ref: { id: summary.id, revision: summary.revision },
            });
            setRemote(null);
            writer.clearError();
          }}
          record={record}
          sectionId={targetSectionId}
          bundleRecovery={sectionRecovery}
          insertBundle={async (base, items, sources, destination) => {
            if (
              locked ||
              base.cuesheet.id !== record.cuesheet.id ||
              base.cuesheet.workspaceId !== record.cuesheet.workspaceId ||
              base.cuesheet.revision !== record.cuesheet.revision ||
              !items.length
            )
              return false;
            const body = bundleInsertionSave(base, items, sources, destination);
            if (!body) return false;
            submitted.current = null;
            submittedSection.current = null;
            submittedInsertion.current = null;
            submittedStructure.current = null;
            submittedBundle.current = { base, firstId: items[0]?.id ?? "" };
            const result = await trackedExecute(
              path,
              "PUT",
              body,
              "cuesheet.save",
            );
            accept(result);
            if (!result && !writer.snapshot().pending)
              submittedBundle.current = null;
            return !!result;
          }}
          choose={(summary) => {
            if (locked || !targetSectionId) return;
            setInsertion({
              base: record,
              sectionId: targetSectionId,
              id: crypto.randomUUID(),
              title: summary.metadata.title,
              ref: { id: summary.graphicId, revision: summary.revision },
            });
            setRemote(null);
            writer.clearError();
          }}
        />
        <CuePanelSeparator
          side="library"
          group={panels}
          value={layout.libraryWidth}
          onChange={(libraryWidth) => setLayout({ libraryWidth })}
        />
        <section className="panel cue-work-tree" aria-label={tr("큐시트 구성")}>
          <header>
            <div className="cue-tree-heading">
              <h2>{tr("큐시트 구성")}</h2>
              <DetailHint label={tr("큐시트 키보드 조작")}>
                {cueKeyboardHelp(!locked)}
              </DetailHint>
              <p>
                {tr("섹션 {{value0}} · 그래픽 {{value1}}", {
                  value0: tree.sections?.length ?? 0,
                  value1: tree.entries.length,
                })}
              </p>
            </div>
            {canEdit && (
              <Button
                type="button"
                size="sm"
                disabled={locked}
                onClick={() => {
                  if (!creation)
                    setCreation({
                      base: record,
                      id: crypto.randomUUID(),
                      title: "",
                      mode: "add",
                    });
                  writer.clearError();
                  setRemote(null);
                  setCreateOpen(true);
                }}
              >
                <Plus size={15} />
                {tr("섹션 추가")}
              </Button>
            )}
          </header>
          <fieldset
            className="cue-tree-edit-tools"
            aria-label={tr("큐시트 편집 도구")}
          >
            {canEdit && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tr("큐시트 되돌리기")}
                  title={
                    dirty
                      ? tr("미저장 입력을 먼저 저장하세요.")
                      : tr("마지막 저장 되돌리기 · Ctrl+Z")
                  }
                  disabled={
                    locked ||
                    dirty ||
                    history.expected !== record.cuesheet.revision ||
                    !history.past.length
                  }
                  onClick={() => travel("undo")}
                >
                  <Undo2 size={16} aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tr("큐시트 다시 실행")}
                  title={tr("다시 실행 · Ctrl+Shift+Z")}
                  disabled={
                    locked ||
                    dirty ||
                    history.expected !== record.cuesheet.revision ||
                    !history.future.length
                  }
                  onClick={() => travel("redo")}
                >
                  <Redo2 size={16} aria-hidden="true" />
                </Button>
                <CuesheetProofread
                  record={record}
                  selectedId={selected}
                  disabled={locked || dirty}
                  apply={saveProofread}
                  recovery={sectionRecovery}
                />
              </>
            )}
            <details className="cue-readiness connected-previous-handoff">
              <summary title={tr("기존 섹션 업무 인계 기록")}>
                {tr("이전 인계")}
              </summary>
              <div>
                <p>{tr("이전 의뢰·검토 이력")}</p>
                <CuesheetHandoff
                  record={record}
                  selected={selected}
                  dirty={dirty}
                />
              </div>
            </details>
          </fieldset>
          <Dialog
            open={createOpen && api.allowed()}
            onOpenChange={(open) => {
              if (!write.pending) setCreateOpen(open);
            }}
          >
            {creation && (
              <DialogContent className="cue-work-dialog connected-cue-section-dialog">
                <DialogHeader>
                  <DialogTitle>{tr("새 섹션")}</DialogTitle>
                  <DialogDescription>
                    {tr("새 섹션 · 큐시트 맨 뒤에 추가")}
                  </DialogDescription>
                </DialogHeader>
                <CuesheetSectionForm
                  edit={creation}
                  dirty={true}
                  disabled={locked}
                  remote={remote}
                  change={(title) => {
                    setCreation({ ...creation, title });
                    setRemote(null);
                    writer.clearError();
                  }}
                  save={(edit) => void saveSection(edit)}
                  discard={() => discardSection(creation)}
                  adopt={(next) => discardSection(creation, next)}
                  recovery={sectionRecovery}
                />
              </DialogContent>
            )}
          </Dialog>
          {canEdit && (
            <CuesheetMoveTools
              record={record}
              selected={selected}
              disabled={locked}
              move={prepareMove}
            />
          )}
          <fieldset
            className="cue-work-outline"
            disabled={!!write.pending}
            aria-label={tr("큐시트 항목")}
          >
            <CueOutline
              cue={tree}
              playoutStatus={playoutBadges}
              selected={selected}
              onSelect={select}
              closed={layout.closed}
              onClosed={(closed) => setLayout({ closed })}
              canStructure={!locked}
              canGraphics={!locked}
              onCommand={(command) => {
                if (isMoveCommand(command)) prepareMove(command);
              }}
              onExit={() => {
                setMobile("detail");
                setLayout({ hideDetail: false });
                requestAnimationFrame(() =>
                  document.getElementById("cue-work-detail-title")?.focus(),
                );
              }}
              describe={(entry) =>
                `${drafts[entry.id] ? "미저장 입력 · " : ""}게시 r${entry.ref.revision}`
              }
            />
          </fieldset>
        </section>
        <CuePanelSeparator
          side="detail"
          group={panels}
          value={layout.detailWidth}
          onChange={(detailWidth) => setLayout({ detailWidth })}
        />
        <section
          className="panel cue-work-inspector"
          aria-label={tr("선택 항목 상세")}
        >
          <header>
            <div className="cue-inspector-heading">
              <h2 id="cue-work-detail-title" tabIndex={-1}>
                {selectedItem?.title ?? tr("선택 항목")}
              </h2>
              <DetailHint label={tr("선택 항목 안내")}>
                {tr(
                  "{{value0}}{{value1}}송출 프로젝트는 고정본을 사용하며 여기서 저장한 내용이 자동으로 출력에 반영되지는 않습니다.",
                  {
                    value0: htmlItem
                      ? tr("HTML 방송 입력·시작 단계")
                      : graphic
                        ? tr("방송 문구·사진을 큐시트에 저장합니다.")
                        : tr("섹션의 작업과 전달사항을 작성합니다."),
                    value1: " ",
                  },
                )}
              </DetailHint>
              {selectedItem &&
                isCuesheetSection(selectedItem) &&
                targetSectionId && (
                  <CreateSectionBundle
                    key={targetSectionId}
                    api={api}
                    record={record}
                    sectionId={targetSectionId}
                    disabled={locked}
                  />
                )}
            </div>
            {canEdit && selectedItem && (
              <CuesheetDuplicate
                key={selectedItem.id}
                record={record}
                selected={selectedItem.id}
                disabled={locked || dirty}
                pending={!!write.pending}
                save={(target, selected) =>
                  saveWhole(
                    target,
                    selected,
                    "하위 항목과 방송 입력을 복제했습니다.",
                  )
                }
                recovery={sectionRecovery}
              />
            )}
            {publication && api.allowed("draft.read") && (
              <Button variant="ghost" size="icon-sm" asChild>
                <Link
                  aria-label={tr("그래픽 원본 열기")}
                  title={tr("그래픽 원본 열기")}
                  to="/graphics/$graphicId/edit"
                  params={{ graphicId: publication.sourceDraft.id }}
                  search={{
                    workspace: api.workspace,
                    cue: record.cuesheet.id,
                    revision: `r${publication.definition.revision}`,
                    fromCueWork: current?.id,
                  }}
                >
                  <ArrowUpRight size={15} />
                </Link>
              </Button>
            )}
            {canEdit && selectedItem && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={tr("선택 항목 삭제")}
                title={tr("선택 항목 삭제")}
                disabled={locked}
                onClick={() =>
                  prepareMove({
                    type: isCuesheetSection(selectedItem)
                      ? "remove-section"
                      : "remove-entry",
                    id: selectedItem.id,
                  })
                }
              >
                <Trash2 size={15} />
              </Button>
            )}
          </header>
          {htmlItem ? (
            <HtmlCuesheetFields
              key={htmlItem.id}
              api={api}
              record={record}
              item={htmlItem}
              draft={htmlDrafts[htmlItem.id]}
              renderPreview={(tools) => (
                <CuesheetGraphicPreview
                  api={api}
                  record={record}
                  selected={selected}
                  drafts={drafts}
                  htmlDrafts={htmlDrafts}
                  publications={publications}
                  publicationError={publicationError}
                  retryPublication={() => retryPublication((n) => n + 1)}
                  tools={tools}
                  composite={compositePreview}
                  onCompositeChange={setCompositePreview}
                />
              )}
              remote={remote}
              disabled={locked}
              change={(item) => {
                if (locked) return;
                setHtmlDrafts((old) => {
                  const next = { ...old };
                  if (canonicalJson(item) === canonicalJson(htmlItem))
                    delete next[item.id];
                  else
                    next[item.id] = {
                      base: old[item.id]?.base ?? record,
                      item,
                    };
                  return next;
                });
              }}
              save={saveHtmlInput}
              review={async (next) => {
                setHtmlDrafts((old) => ({ ...old, [next.item.id]: next }));
                return saveHtmlInput(next);
              }}
              adopt={() => {
                if (!remote || write.pending) return;
                if (
                  !window.confirm(
                    "선택한 HTML 항목의 미저장 입력을 버리고 최신 저장본을 사용하시겠습니까?",
                  )
                )
                  return;
                setRecord(remote);
                setHtmlDrafts((old) =>
                  Object.fromEntries(
                    Object.entries(old).filter(([key]) => key !== htmlItem.id),
                  ),
                );
                setRemote(null);
                writer.clearError();
              }}
              discard={() =>
                setHtmlDrafts((old) =>
                  Object.fromEntries(
                    Object.entries(old).filter(([id]) => id !== htmlItem.id),
                  ),
                )
              }
              place={(sectionId) =>
                prepareMove({
                  type: "reorder",
                  id: htmlItem.id,
                  targetId: sectionId,
                  placement: "inside",
                })
              }
            />
          ) : current ? (
            <>
              <CuesheetGraphicPreview
                api={api}
                record={record}
                selected={selected}
                drafts={drafts}
                htmlDrafts={htmlDrafts}
                publications={publications}
                publicationError={publicationError}
                retryPublication={() => retryPublication((n) => n + 1)}
                composite={compositePreview}
                onCompositeChange={setCompositePreview}
                activeFieldId={activeFieldId}
                onHoverField={setHoveredFieldId}
                onSelectField={selectFieldFromPreview}
              />
              <form
                className="cue-work-fields cue-native-fields"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (draft) void save(draft);
                }}
              >
                <div className="cue-input-scroll" ref={cueInputScrollRef}>
                  {publicationError && (
                    <p role="alert">
                      {publicationError}
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => retryPublication((n) => n + 1)}
                      >
                        {tr("게시본 다시 확인")}
                      </Button>
                    </p>
                  )}
                  {!publication && !publicationError && (
                    <p role="status">{tr("게시본을 불러오는 중…")}</p>
                  )}
                  {motionSteps.length > 0 && (
                    <label className="connected-cue-field">
                      {tr("시작 단계")}
                      <select
                        aria-label={tr("모션 시작 단계")}
                        value={current.motionStep ?? ""}
                        disabled={locked}
                        onChange={(event) => editMotionStep(event.target.value)}
                      >
                        <option value="">{motionStepLabel(null)}</option>
                        {motionSteps.map((step) => (
                          <option key={step.id} value={step.id}>
                            {step.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <CueFieldPage
                    key={`fields:${current.id}`}
                    fields={fields}
                    label={draft ? tr("방송 입력 · 미저장") : tr("방송 입력")}
                    activeFieldId={activeFieldId}
                    onFieldHover={setHoveredFieldId}
                    onFieldFocus={setFocusedFieldId}
                  >
                    {(field) =>
                      field.type === "image" ? (
                        <CuesheetImageField
                          key={`${current.id}:${field.id}`}
                          api={api}
                          label={field.label}
                          required={field.required}
                          disabled={locked}
                          source={
                            typeof current.data.values[field.id] === "object"
                              ? (current.data.values[field.id] as ImageSource)
                              : field.default
                          }
                          selected={Object.hasOwn(
                            current.data.values,
                            field.id,
                          )}
                          onChange={(source) => edit(field.id, source)}
                        />
                      ) : (
                        <div className="connected-cue-field" key={field.id}>
                          <label htmlFor={`cue-field-${field.id}`}>
                            {field.label}
                            {field.required ? tr(" · 필수") : ""}
                          </label>
                          <textarea
                            id={`cue-field-${field.id}`}
                            aria-label={tr("방송 문구 {{value0}}", {
                              value0: field.label,
                            })}
                            disabled={locked}
                            rows={2}
                            value={
                              typeof current.data.values[field.id] === "string"
                                ? (current.data.values[field.id] as string)
                                : typeof field.default === "string"
                                  ? field.default
                                  : ""
                            }
                            onChange={(e) => edit(field.id, e.target.value)}
                          />
                        </div>
                      )
                    }
                  </CueFieldPage>
                  {publication && !fields.length && (
                    <p className="connected-cue-field-empty">
                      {tr(
                        "입력 연결이 없습니다. 원본에서 텍스트·사진을 ‘큐시트 입력’에 연결한 뒤 게시하세요. 이 항목은 현재 게시본을 유지합니다.",
                      )}
                    </p>
                  )}
                </div>
                <div className="cue-input-actions">
                  {publication && (
                    <CuesheetItemEditor
                      key={`editor:${current.id}`}
                      api={api}
                      record={record}
                      publications={publications}
                      item={current}
                      items={record.items
                        .filter(isCuesheetGraphic)
                        .map((item) => {
                          const draft = drafts[item.id];
                          return draft ? editedUsage(draft) : item;
                        })}
                      session={itemSessions[itemSessionKey]}
                      onSession={(session) =>
                        setItemSessions((previous) => {
                          const entries = new Map(Object.entries(previous));
                          if (session) entries.set(itemSessionKey, session);
                          else entries.delete(itemSessionKey);
                          return Object.fromEntries(entries);
                        })
                      }
                      disabled={locked}
                      apply={(session) => {
                        if (locked)
                          throw Error("지금은 입력을 적용할 수 없습니다.");
                        const next = applyItemSession(
                          record,
                          drafts,
                          session,
                          publications,
                        );
                        setDrafts(next);
                        setRemote(null);
                        writer.clearError();
                        setNotice(
                          "편집 초안을 적용했습니다. 변경한 항목을 저장하세요. 송출 고정본은 유지됩니다.",
                        );
                      }}
                    />
                  )}
                  {canEdit && (
                    <div className="cue-work-form-actions">
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!draft || !!write.pending || checking}
                        onClick={() => {
                          if (
                            !window.confirm(
                              "선택한 항목의 미저장 입력을 버리시겠습니까?",
                            )
                          )
                            return;
                          setDrafts((previous) =>
                            Object.fromEntries(
                              Object.entries(previous).filter(
                                ([key]) => key !== selected,
                              ),
                            ),
                          );
                          setRemote(null);
                          writer.clearError();
                        }}
                      >
                        {tr("입력 취소")}
                      </Button>
                      <Button
                        type="submit"
                        disabled={
                          !draft || locked || !publication || !!publicationError
                        }
                      >
                        <Save size={15} />
                        {write.busy ? tr("저장 확인 중…") : tr("항목 저장")}
                      </Button>
                    </div>
                  )}
                </div>
              </form>
              {remote && draft && (
                <section
                  className="connected-cue-conflict"
                  aria-label={tr("입력 변경 비교")}
                >
                  <h3>{tr("최신 저장본과 비교")}</h3>
                  <p>
                    {tr(
                      "선택한 입력만 다시 저장합니다. 선택하지 않은 입력은 서버 값을 사용합니다.",
                    )}
                  </p>
                  {Object.entries(draft.values).map(([key, value]) => (
                    <div className="connected-cue-comparison" key={key}>
                      <span>
                        <input
                          type="checkbox"
                          aria-label={tr("{{value0}} 변경 선택", {
                            value0:
                              fields.find((f) => f.id === key)?.label ?? key,
                          })}
                          checked={reviewKeys.includes(key)}
                          disabled={!canReviewText(draft, remote) || locked}
                          onChange={(e) =>
                            setReviewKeys((keys) =>
                              e.target.checked
                                ? [...keys, key]
                                : keys.filter((k) => k !== key),
                            )
                          }
                        />
                        {fields.find((f) => f.id === key)?.label ?? key}
                      </span>
                      <span>
                        {tr("수정 시작 값:")}{" "}
                        {typeof draft.item.data.values[key] === "object" ? (
                          <CuePhoto
                            api={api}
                            source={draft.item.data.values[key] as ImageSource}
                            label={tr("수정 시작 사진")}
                          />
                        ) : (
                          String(draft.item.data.values[key] ?? "기본값")
                        )}
                      </span>
                      <span>
                        {tr("서버 입력:")}{" "}
                        {typeof remoteValues[key] === "string" ? (
                          remoteValues[key]
                        ) : (
                          <CuePhoto
                            api={api}
                            source={
                              remoteValues[key] as ImageSource | undefined
                            }
                            label={tr("서버 사진")}
                          />
                        )}
                      </span>
                      <strong>
                        {tr("내 입력:")}{" "}
                        {typeof value === "string" ? (
                          value
                        ) : (
                          <CuePhoto
                            api={api}
                            source={value}
                            label={tr("내 사진")}
                          />
                        )}
                      </strong>
                    </div>
                  ))}
                  {Object.entries(draft.overrides ?? {}).map(([key, value]) => {
                    const exposed =
                      publication?.definition.exposedProperties.find(
                        (p) => p.id === key,
                      );
                    const label =
                      publication && exposed
                        ? adjustmentName(publication, exposed)
                        : key;
                    const display = (v: GraphicOverrideValue | undefined) =>
                      v === undefined
                        ? "게시본 기본값"
                        : typeof v === "object"
                          ? `가로 ${v.x} · 세로 ${v.y} · 너비 ${v.width} · 높이 ${v.height}`
                          : String(v);
                    return (
                      <div
                        className="connected-cue-comparison"
                        key={`override:${key}`}
                      >
                        <label>
                          <input
                            type="checkbox"
                            aria-label={tr("{{value0}} 보정 선택", {
                              value0: label,
                            })}
                            checked={reviewOverrides.includes(key)}
                            disabled={!canReviewText(draft, remote) || locked}
                            onChange={(e) =>
                              setReviewOverrides((keys) =>
                                e.target.checked
                                  ? [...keys, key]
                                  : keys.filter((k) => k !== key),
                              )
                            }
                          />
                          {label}
                        </label>
                        <span>
                          {tr("수정 시작 보정:{{value0}}{{value1}}", {
                            value0: " ",
                            value1: display(draft.item.instance.overrides[key]),
                          })}
                        </span>
                        <span>
                          {tr("서버 보정:{{value0}}{{value1}}", {
                            value0: " ",
                            value1: display(
                              remoteItem && isCuesheetGraphic(remoteItem)
                                ? remoteItem.instance.overrides[key]
                                : undefined,
                            ),
                          })}
                        </span>
                        <strong>
                          {tr("내 보정: {{value0}}", {
                            value0: display(value),
                          })}
                        </strong>
                      </div>
                    );
                  })}
                  {Object.entries(draft.editorOverrides ?? {}).map(
                    ([key, value]) => {
                      const target =
                        publication?.definition.editorExposedProperties?.find(
                          (p) => p.id === key,
                        );
                      const label =
                        publication && target
                          ? editorAdjustmentName(publication, target)
                          : key;
                      return (
                        <div
                          className="connected-cue-comparison"
                          key={`editor-override:${key}`}
                        >
                          <label>
                            <input
                              type="checkbox"
                              aria-label={tr("{{value0}} 보정 선택", {
                                value0: label,
                              })}
                              checked={reviewEditorOverrides.includes(key)}
                              disabled={!canReviewText(draft, remote) || locked}
                              onChange={(event) =>
                                setReviewEditorOverrides((keys) =>
                                  event.target.checked
                                    ? [...keys, key]
                                    : keys.filter((value) => value !== key),
                                )
                              }
                            />
                            {label}
                          </label>
                          <span>
                            {tr("수정 시작 보정:{{value0}}{{value1}}", {
                              value0: " ",
                              value1: displayEditorAdjustment(
                                draft.item.instance.editorOverrides?.[key],
                              ),
                            })}
                          </span>
                          <span>
                            {tr("서버 보정:{{value0}}{{value1}}", {
                              value0: " ",
                              value1: displayEditorAdjustment(
                                remoteItem && isCuesheetGraphic(remoteItem)
                                  ? remoteItem.instance.editorOverrides?.[key]
                                  : undefined,
                              ),
                            })}
                          </span>
                          <strong>
                            {tr("내 보정: {{value0}}", {
                              value0: displayEditorAdjustment(value),
                            })}
                          </strong>
                        </div>
                      );
                    },
                  )}
                  {draft.motionStep !== undefined && (
                    <div className="connected-cue-comparison">
                      <label>
                        <input
                          type="checkbox"
                          aria-label={tr("모션 시작 단계 변경 선택")}
                          checked={reviewMotionStep}
                          disabled={!canReviewText(draft, remote) || locked}
                          onChange={(event) =>
                            setReviewMotionStep(event.target.checked)
                          }
                        />
                        {tr("시작 단계")}
                      </label>
                      <span>
                        {tr("수정 시작: {{value0}}", {
                          value0: motionStepLabel(draft.item.motionStep),
                        })}
                      </span>
                      <span>
                        {tr("서버:{{value0}}{{value1}}", {
                          value0: " ",
                          value1: motionStepLabel(
                            remoteItem && isCuesheetGraphic(remoteItem)
                              ? remoteItem.motionStep
                              : undefined,
                          ),
                        })}
                      </span>
                      <strong>
                        {tr("내 입력: {{value0}}", {
                          value0: motionStepLabel(draft.motionStep),
                        })}
                      </strong>
                    </div>
                  )}
                  {!canReviewText(draft, remote) && (
                    <p role="alert">
                      {tr(
                        "항목 구조 또는 게시본이 바뀌었습니다. 현재 입력을 보관해 두고 최신 저장본에서 다시 수정해 주세요.",
                      )}
                    </p>
                  )}
                  <Button
                    variant="outline"
                    disabled={!!write.pending || checking}
                    onClick={() => {
                      if (
                        !window.confirm(
                          "선택한 항목의 미저장 입력을 버리고 최신 저장본을 사용하시겠습니까?",
                        )
                      )
                        return;
                      setRecord(remote);
                      setDrafts((previous) =>
                        Object.fromEntries(
                          Object.entries(previous).filter(
                            ([key]) => key !== selected,
                          ),
                        ),
                      );
                      setRemote(null);
                      writer.clearError();
                    }}
                  >
                    {tr("이 항목은 서버 입력 사용")}
                  </Button>
                  <Button
                    disabled={
                      locked ||
                      (!reviewKeys.length &&
                        !reviewOverrides.length &&
                        !reviewEditorOverrides.length &&
                        !reviewMotionStep) ||
                      !canReviewText(draft, remote)
                    }
                    onClick={() => {
                      const next = reviewText(
                        draft,
                        remote,
                        reviewKeys,
                        reviewOverrides,
                        reviewEditorOverrides,
                        reviewMotionStep,
                      );
                      if (!next) return;
                      setRecord(remote);
                      setDrafts((previous) => ({
                        ...previous,
                        [selected]: next,
                      }));
                      void save(next);
                    }}
                  >
                    {tr("선택 입력 다시 저장")}
                  </Button>
                </section>
              )}
            </>
          ) : sectionEdit ? (
            <CuesheetSectionForm
              edit={sectionEdit}
              dirty={!!sections[sectionEdit.id]}
              disabled={locked}
              remote={remote}
              change={(title) => {
                const next = { ...sectionEdit, title };
                setSections((old) =>
                  title ===
                  sectionEdit.base.items.find((i) => i.id === sectionEdit.id)
                    ?.title
                    ? Object.fromEntries(
                        Object.entries(old).filter(
                          ([key]) => key !== sectionEdit.id,
                        ),
                      )
                    : { ...old, [sectionEdit.id]: next },
                );
                setRemote(null);
                writer.clearError();
                setNotice("");
              }}
              save={(edit) => void saveSection(edit)}
              discard={() => discardSection(sectionEdit)}
              adopt={(next) => discardSection(sectionEdit, next)}
            />
          ) : (
            <div className="cue-work-read-detail">
              <p>
                {selectedItem
                  ? tr(
                      "그래픽을 선택하면 미리보기와 방송 문구·사진을 수정할 수 있습니다.",
                    )
                  : tr("큐시트에 저장된 항목이 없습니다.")}
              </p>
            </div>
          )}
          {selectedItem && (
            <div className="cue-detail-requests">
              <Dialog>
                <DialogTrigger asChild>
                  <Button variant="ghost" size="sm">
                    <MessageSquare size={14} />
                    {tr("관련 디자인 요청")}
                  </Button>
                </DialogTrigger>
                <DialogContent className="cue-request-dialog">
                  <DialogHeader>
                    <DialogTitle>{tr("관련 디자인 요청")}</DialogTitle>
                    <DialogDescription>{selectedItem?.title}</DialogDescription>
                  </DialogHeader>
                  <CueDesignRequests
                    key={`${api.owner}:${api.workspace}:${id}:${selected}`}
                    record={record}
                    selection={selected}
                    disabled={dirty || locked}
                    onCuesheetApplied={() => requestDesignRefresh((n) => n + 1)}
                  />
                </DialogContent>
              </Dialog>
            </div>
          )}
        </section>
      </div>
    </section>
  );
}
