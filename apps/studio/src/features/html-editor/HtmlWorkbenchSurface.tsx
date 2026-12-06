import { useWorkPreference } from "../../connected/shell/use-work-preference";
import { preferredAiModel } from "../../connected/shell/work-preferences";
import { tr, useLocale } from "../../i18n";
import { useHtmlAssets } from "./HtmlAssetSource";
import { HtmlControls } from "./HtmlControls";
import { HtmlPromptTemplates } from "./HtmlPromptTemplates";
import { HtmlToolsPanel } from "./HtmlToolsPanel";
import { HtmlValueInput } from "./HtmlValueInput";
import { htmlControlledFields } from "./html-control-layout";
import { formatHtmlCode } from "./html-format-client";
import { appendHtmlRequestTemplate } from "./html-request-templates";
import { htmlShowcaseKeyboard } from "./html-showcase-keyboard";
import "./html-graphic-editor.css";
import { useLocation } from "@tanstack/react-router";
import {
  Check,
  ChevronRight,
  Code2,
  GalleryHorizontalEnd,
  GitCompareArrows,
  Grid2X2,
  MessageSquare,
  MoreHorizontal,
  Play,
  Redo2,
  RotateCcw,
  Save,
  Send,
  Sparkles,
  Square,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type KeyboardEvent,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../../components/ui/tabs";
import { WorkHeader } from "../../shell/WorkHeader";
import { WorkSettingsContent as WorkSettings } from "../../shell/work-context";
import { ReferenceBackdropMenu } from "../preview-backdrop/ReferenceBackdropControls";
import { useReferenceBackdropMedia } from "../preview-backdrop/useReferenceBackdropMedia";
import type { ProgramData } from "../program/program-data";
import { HtmlGraphicPreview } from "./HtmlGraphicPreview";
import { HtmlGridDialogSurface } from "./HtmlGridDialogSurface";
import {
  type HtmlPreviewControl,
  HtmlRuntimePreview,
  initialHtmlPreview,
} from "./HtmlRuntimePreview";
import {
  applyHtmlAiResponse,
  type HtmlAiConfig,
  htmlAiModels,
  htmlAiRequest,
} from "./html-ai";
import {
  generateHtmlAi,
  getHtmlAiConfig,
  validateHtmlAiPreview,
} from "./html-ai-client";
import {
  applyHtmlCodeDraft,
  commitHtmlSession,
  gridSignature,
  type HtmlCodeEdit,
  type HtmlDocument,
  type HtmlField,
  type HtmlGraphic,
  type HtmlSession,
  type HtmlValue,
  htmlCodeDraft,
  htmlDefinition,
  htmlTargets,
  htmlTestData,
  layoutIssue,
  layoutLabel,
  mockHtmlChange,
  newHtmlRevision,
  newHtmlSession,
  portraitExample,
  readHtmlSession,
  sameHtmlCodeDraft,
  validHtmlValue,
  writeHtmlSession,
} from "./html-graphic-document";

const HtmlCodeEditor = lazy(() =>
  import("./HtmlCodeEditor").then((module) => ({
    default: module.HtmlCodeEditor,
  })),
);

const HtmlImportDialog = lazy(() =>
  import("./HtmlImportDialog").then((module) => ({
    default: module.HtmlImportDialog,
  })),
);

const HtmlShowcaseDialog = lazy(() =>
  import("./HtmlShowcaseDialog").then((module) => ({
    default: module.HtmlShowcaseDialog,
  })),
);

const examples = [
  "인물 소개 만들어줘",
  "구도는 유지하고 더 밝게",
  "두 번째 단계에 경력 추가",
  "제목을 작게",
];

export function HtmlWorkbenchSurface({
  graphic,
  storageKey,
  workspaceId,
  theme,
  data,
  canDesign: editable,
  htmlStorageUnavailable = false,
  onSave,
  onSaveAs,
  saveAsRecovery,
  publicationActions,
  photoInput,
  fontTools,
  connected = false,
  aiClient,
  themeReturn,
  cueReturn,
  saveBlocked = false,
  saveRecovery,
}: {
  graphic: HtmlGraphic;
  storageKey: string;
  workspaceId: string;
  theme: "light" | "dark";
  data: ProgramData;
  canDesign: boolean;
  htmlStorageUnavailable?: boolean;
  connected?: boolean;
  aiClient?: {
    config: (signal?: AbortSignal) => Promise<HtmlAiConfig>;
    generate: typeof generateHtmlAi;
  };
  themeReturn?: import("../../shell/WorkHeader").WorkDestination;
  cueReturn?: import("../../shell/WorkHeader").WorkDestination;
  saveBlocked?: boolean;
  saveRecovery?: React.ReactNode;
  onSaveAs?: (document: HtmlDocument, title: string) => void | Promise<void>;
  saveAsRecovery?: SaveAsRecovery;
  onSave: (
    document: HtmlDocument,
    expectedVersion: number,
  ) => number | Promise<number>;
  publicationActions: (blocked: boolean) => React.ReactNode;
  fontTools?: (
    doc: HtmlDocument,
    change: (doc: HtmlDocument) => void,
    disabled: boolean,
  ) => React.ReactNode;
  photoInput?: (
    field: HtmlField,
    value: HtmlValue,
    change: (value: HtmlValue) => void,
    input: { id: string; disabled: boolean },
  ) => React.ReactNode;
}) {
  useLocale();
  const fetchAsset = useHtmlAssets();
  const workspace = { id: workspaceId };
  const search = new URLSearchParams(
    useLocation({ select: (l) => l.searchStr }),
  );
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const canDesign = editable && !saving;
  const sourceCue = data.cues.find((c) => c.id === search.get("cue"));
  const [session, setSession] = useState(() =>
    canDesign ? readHtmlSession(storageKey, graphic) : newHtmlSession(graphic),
  );
  const [storageFailed, setStorageFailed] = useState(false);
  const [gridOpen, setGridOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [showcaseOpen, setShowcaseOpen] = useState(false);
  const showcaseButton = useRef<HTMLButtonElement>(null);
  const [importText, setImportText] = useState("");
  const [allInputs, setAllInputs] = useState(false);
  const [formattingCode, setFormattingCode] = useState(false);
  const [compare, setCompare] = useState<number | null>(null);
  const [serverCompare, setServerCompare] = useState(false);
  const [independentOpen, setIndependentOpen] = useState(false);
  const [runtime, setRuntime] = useState(initialHtmlPreview);
  const runtimeControl = useRef<HtmlPreviewControl | null>(null);
  const [notice, setNotice] = useState("");
  const [aiConfig, setAiConfig] = useState<HtmlAiConfig | null>(null);
  const [aiConnection, setAiConnection] = useState("AI 연결 확인 중");
  const abortAi = useRef<AbortController | null>(null);
  const htmlPreferences = useWorkPreference("html", {
    legacy: () => {
      try {
        const old = JSON.parse(
          sessionStorage.getItem(storageKey) ??
            localStorage.getItem(storageKey) ??
            "null",
        );
        return old &&
          (old.panelWidth !== undefined || old.toolsHeight !== undefined)
          ? { panelWidth: old.panelWidth, toolsHeight: old.toolsHeight }
          : undefined;
      } catch {
        return undefined;
      }
    },
  });
  const [referenceGuides, setReferenceGuides] = useState(true);
  const [referenceChatHidden, setChatHidden] = useState(false);
  const guides = connected ? htmlPreferences.value.guides : referenceGuides;
  const chatHidden = connected
    ? htmlPreferences.value.chatHidden
    : referenceChatHidden;
  const panelWidth = connected
    ? htmlPreferences.value.panelWidth
    : session.panelWidth;
  const toolsHeight = connected
    ? htmlPreferences.value.toolsHeight
    : (session.toolsHeight ?? 340);
  const setGuides = (guides: boolean) =>
    connected ? htmlPreferences.patch({ guides }) : setReferenceGuides(guides);
  const referenceBackdrop = useReferenceBackdropMedia();
  const changePanels = (values: {
    panelWidth?: number;
    toolsHeight?: number;
  }) => (connected ? htmlPreferences.patch(values) : patch(values));
  const aiPreferences = useWorkPreference("ai");
  const preferredModel = useRef(aiPreferences.value.htmlModel);
  preferredModel.current = aiPreferences.value.htmlModel;
  const [compact, setCompact] = useState(
    () => matchMedia("(max-width: 1000px)").matches,
  );
  const job = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const current = useRef(session);
  current.current = session;
  const panels = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const toolsContent = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const gridButton = useRef<HTMLButtonElement>(null);
  const importButton = useRef<HTMLButtonElement>(null);
  const independentButton = useRef<HTMLButtonElement>(null);
  const compareButton = useRef<HTMLButtonElement>(null);
  const doc = session.history[session.cursor]?.doc ?? graphic.document;
  const step = doc.steps.find((s) => s.id === runtime.step) ?? doc.steps[0];
  const visible = runtime.visible;
  const testData = htmlTestData(doc, session.testValues);
  const inputData = session.inputMode === "defaults" ? doc.values : testData;
  const parkedTests = Object.keys(session.testValues).filter(
    (id) =>
      !doc.fields.some(
        (f) => f.id === id && validHtmlValue(f, session.testValues[id]),
      ),
  );
  const pending = session.turns.find((t) => t.status === "pending");
  const dirty = doc.revision !== session.savedRevision;
  const conflict = graphic.version !== session.savedVersion;
  const source = data.grids.find((g) => g.id === doc.layout.sourceId);
  const gridChanged =
    source && gridSignature(source.grid) !== doc.layout.sourceSignature;
  const selectedTarget = doc.fields.some((f) => f.id === session.target)
    ? session.target
    : "all";
  const lastTurn = session.turns.at(-1);
  useEffect(() => {
    const media = matchMedia("(max-width: 1000px)");
    const change = () => setCompact(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  const modelId = session.aiModel || (connected ? "" : "demo");
  const isDemo = !connected && modelId === "demo";
  const modelLabel =
    aiConfig?.models.find((m) => m.id === modelId)?.label ??
    htmlAiModels.find((m) => m.id === modelId)?.label ??
    "예시 응답";
  const aiReady =
    isDemo ||
    (aiConfig?.enabled !== false &&
      !!aiConfig?.models.some((m) => m.id === modelId && m.configured));
  const refreshAi = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const config = await (aiClient
          ? aiClient.config(signal)
          : getHtmlAiConfig(signal, workspace.id));
        setAiConfig(config);
        const first =
          config.models.find(
            (m) => m.id === preferredAiModel(config, preferredModel.current),
          ) ??
          (!connected ? config.models.find((m) => m.configured) : undefined);
        setAiConnection(
          config.enabled === false
            ? "관리 설정에서 이 작업의 AI 사용이 꺼져 있습니다."
            : first?.configured
              ? "API 키 등록됨 · 실제 호출 시 인증 확인"
              : config.models.some((m) => m.configured)
                ? "기본 모델을 사용할 수 없습니다. 사용할 모델을 직접 선택하세요."
                : "서버 API 키 설정 후 연결할 수 있습니다.",
        );
        setSession((s) =>
          (!connected && s.aiModel === "demo") ||
          config.models.some((m) => m.id === s.aiModel)
            ? s
            : {
                ...s,
                aiModel: first?.configured ? first.id : connected ? "" : "demo",
              },
        );
      } catch {
        if (!signal?.aborted)
          setAiConnection(
            connected
              ? "AI 서버 연결을 확인하지 못했습니다. 코드는 직접 편집할 수 있습니다."
              : "AI 서버 연결을 확인하지 못했습니다. 예시 모드는 사용할 수 있습니다.",
          );
      }
    },
    [workspace.id, connected, aiClient],
  );
  useEffect(() => {
    const controller = new AbortController();
    void refreshAi(controller.signal);
    return () => controller.abort();
  }, [refreshAi]);
  useEffect(() => {
    if (canDesign)
      setStorageFailed(
        !writeHtmlSession(storageKey, session, {
          separatePreferences: connected,
        }),
      );
  }, [session, storageKey, canDesign, connected]);
  useEffect(
    () => () => {
      job.current++;
      if (timer.current) clearTimeout(timer.current);
      abortAi.current?.abort();
    },
    [],
  );
  useEffect(() => {
    if (lastTurn?.id && lastTurn.status)
      log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [lastTurn?.id, lastTurn?.status]);
  const patch = (value: Partial<HtmlSession>) =>
    setSession((s) => ({ ...s, ...value }));
  const commit = (change: (d: HtmlDocument) => HtmlDocument, label: string) => {
    if (!canDesign) return;
    setSession((s) => {
      const before = s.history[s.cursor]?.doc;
      return before
        ? commitHtmlSession(s, change(structuredClone(before)), label)
        : s;
    });
    setNotice(label);
  };
  const undo = (direction: -1 | 1) => {
    if (!canDesign) return;
    setSession((s) => ({
      ...s,
      cursor: Math.max(0, Math.min(s.history.length - 1, s.cursor + direction)),
    }));
    setNotice(
      direction === -1
        ? "이전 문서와 제작 영역으로 되돌렸습니다."
        : "다시 적용했습니다.",
    );
  };
  const cancel = () => {
    job.current++;
    if (timer.current) clearTimeout(timer.current);
    abortAi.current?.abort();
    setSession((s) => ({
      ...s,
      prompt: s.prompt || pending?.request || "",
      turns: s.turns.map((t) =>
        t.status === "pending"
          ? {
              ...t,
              status: "cancelled",
              reply: "생성을 취소했습니다. 현재 작업본을 유지합니다.",
            }
          : t,
      ),
    }));
    composer.current?.focus();
  };
  const send = (request: string, codeEdit?: HtmlCodeEdit) => {
    if (!canDesign || pending || !request.trim()) return;
    if (!aiReady) {
      setNotice("선택한 모델의 서버 연결을 먼저 확인하세요.");
      return;
    }
    if (codeEdit && isDemo) {
      setNotice(
        "AI 코드 수정 제안은 연결된 OpenRouter 모델을 선택한 뒤 사용할 수 있습니다.",
      );
      return;
    }
    if (current.current.codeDraft && !codeEdit) {
      setNotice(
        "작성 중인 코드를 먼저 미리보기에 적용하거나 편집을 취소한 뒤 AI에 요청하세요.",
      );
      return;
    }
    const base = current.current.history[current.current.cursor]?.doc;
    if (!base) return;
    const frozen = structuredClone(base);
    const edit = codeEdit ? structuredClone(codeEdit) : undefined;
    if (
      edit &&
      (!sameHtmlCodeDraft(current.current.codeDraft, edit.draft) ||
        (edit.draft && edit.draft.baseRevision !== frozen.revision))
    ) {
      setNotice(
        "편집 기준이 바뀌었습니다. 현재 코드에서 다시 수정안을 요청하세요.",
      );
      return;
    }
    const id = newHtmlRevision(),
      generation = ++job.current;
    setSession((s) => ({
      ...s,
      prompt: "",
      view: "chat",
      turns: [
        ...s.turns,
        {
          id,
          request: request.trim(),
          reply: "",
          status: "pending",
          baseRevision: frozen.revision,
          model: isDemo ? "demo" : modelLabel,
          phase: "generating",
          codeEdit: edit,
          context: {
            layout: frozen.layout,
            fieldIds: frozen.fields.map((f) => f.id),
            stepIds: frozen.steps.map((st) => st.id),
            target: selectedTarget,
          },
        },
      ],
    }));
    if (!isDemo && aiConfig) {
      const input = htmlAiRequest(
        current.current,
        id,
        request,
        {
          step: runtime.step,
          error: runtime.error,
          outdated: runtime.outdated,
        },
        edit,
      );
      const controller = new AbortController();
      abortAi.current = controller;
      void (async () => {
        let candidate: HtmlDocument | undefined;
        try {
          const response = await (aiClient?.generate ?? generateHtmlAi)(
            aiConfig,
            input,
            controller.signal,
          );
          if (job.current !== generation) return;
          const result = applyHtmlAiResponse(frozen, response.proposal, id);
          if (edit && result.changed)
            result.review.unshift(
              "편집 중인 코드와 AI 수정안을 확인한 뒤 현재 작업본에 적용합니다.",
            );
          candidate = result.doc;
          if (result.changed) {
            setSession((s) => ({
              ...s,
              turns: s.turns.map((t) =>
                t.id === id ? { ...t, phase: "preview" } : t,
              ),
            }));
            await validateHtmlAiPreview(
              result.doc,
              current.current.inputMode === "test"
                ? current.current.testValues
                : {},
              controller.signal,
              fetchAsset,
            );
          }
          if (job.current !== generation) return;
          setSession((s) => {
            if (!s.turns.some((t) => t.id === id && t.status === "pending"))
              return s;
            if (
              s.history[s.cursor]?.doc.revision !== frozen.revision ||
              (edit
                ? !sameHtmlCodeDraft(s.codeDraft, edit.draft)
                : !!s.codeDraft)
            )
              return {
                ...s,
                turns: s.turns.map((t) =>
                  t.id === id
                    ? {
                        ...t,
                        status: "stale",
                        candidate,
                        reply:
                          "생성 중 문서·제작 영역 또는 코드 편집이 바뀌었습니다. 현재 작업본에 다시 요청해 주세요.",
                      }
                    : t,
                ),
              };
            const next =
              result.changed && !result.review.length
                ? commitHtmlSession(s, result.doc, request.trim())
                : s;
            return {
              ...next,
              turns: next.turns.map((t) =>
                t.id === id
                  ? {
                      ...t,
                      status: result.review.length
                        ? "review"
                        : result.changed
                          ? "applied"
                          : "answered",
                      reply: result.reply,
                      review: result.review,
                      candidate: result.review.length ? candidate : undefined,
                      resultRevision:
                        result.changed && !result.review.length
                          ? next.history[next.cursor]?.doc.revision
                          : undefined,
                    }
                  : t,
              ),
            };
          });
        } catch (error) {
          if (job.current !== generation) return;
          setSession((s) => ({
            ...s,
            prompt: s.prompt || request.trim(),
            turns: s.turns.map((t) =>
              t.id === id
                ? {
                    ...t,
                    status: "failed",
                    candidate,
                    reply:
                      error instanceof Error
                        ? error.message
                        : "AI 변경안을 적용하지 못했습니다.",
                  }
                : t,
            ),
          }));
        } finally {
          if (abortAi.current === controller) abortAi.current = null;
        }
      })();
      return;
    }
    timer.current = setTimeout(() => {
      if (job.current !== generation) return;
      const result = mockHtmlChange(frozen, request, selectedTarget);
      setSession((s) => {
        if (!s.turns.some((t) => t.id === id && t.status === "pending"))
          return s;
        if (s.history[s.cursor]?.doc.revision !== frozen.revision)
          return {
            ...s,
            turns: s.turns.map((t) =>
              t.id === id
                ? {
                    ...t,
                    status: "stale",
                    reply:
                      "요청 후 문서나 제작 영역이 바뀌었습니다. 현재 작업본에 다시 요청해 주세요.",
                  }
                : t,
            ),
          };
        if (result.error || !result.doc)
          return {
            ...s,
            turns: s.turns.map((t) =>
              t.id === id
                ? {
                    ...t,
                    status: "failed",
                    reply: result.error ?? "예시를 준비하지 못했습니다.",
                  }
                : t,
            ),
          };
        const next = commitHtmlSession(s, result.doc, request.trim());
        const revision = next.history[next.cursor]?.doc.revision;
        return {
          ...next,
          turns: next.turns.map((t) =>
            t.id === id
              ? {
                  ...t,
                  status: "applied",
                  reply: result.reply,
                  resultRevision: revision,
                }
              : t,
          ),
        };
      });
    }, 700);
  };
  const acceptCandidate = async (turnId: string) => {
    if (!canDesign || pending) return;
    const turn = current.current.turns.find((t) => t.id === turnId);
    const base = current.current.history[current.current.cursor]?.doc;
    if (
      !turn?.candidate ||
      !base ||
      (turn.codeEdit
        ? !sameHtmlCodeDraft(current.current.codeDraft, turn.codeEdit.draft)
        : !!current.current.codeDraft) ||
      turn.baseRevision !== base.revision ||
      JSON.stringify(turn.candidate.layout) !== JSON.stringify(base.layout)
    ) {
      setNotice(
        "변경안의 기준 문서와 현재 작업본이 다릅니다. 현재 작업본에 다시 요청하세요.",
      );
      return;
    }
    const generation = ++job.current;
    const controller = new AbortController();
    abortAi.current = controller;
    setSession((s) => ({
      ...s,
      turns: s.turns.map((t) =>
        t.id === turnId ? { ...t, status: "pending", phase: "preview" } : t,
      ),
    }));
    try {
      await validateHtmlAiPreview(
        turn.candidate,
        current.current.inputMode === "test" ? current.current.testValues : {},
        controller.signal,
        fetchAsset,
      );
      if (job.current !== generation) return;
      setSession((s) => {
        if (
          s.history[s.cursor]?.doc.revision !== base.revision ||
          (turn.codeEdit
            ? !sameHtmlCodeDraft(s.codeDraft, turn.codeEdit.draft)
            : !!s.codeDraft)
        )
          return {
            ...s,
            turns: s.turns.map((t) =>
              t.id === turnId
                ? {
                    ...t,
                    status: "stale",
                    reply:
                      "검사 중 작업본이 바뀌어 변경안을 적용하지 않았습니다.",
                  }
                : t,
            ),
          };
        const next = commitHtmlSession(
          s,
          turn.candidate as HtmlDocument,
          turn.request,
        );
        return {
          ...next,
          codeDraft: turn.codeEdit ? null : next.codeDraft,
          turns: next.turns.map((t) =>
            t.id === turnId
              ? {
                  ...t,
                  status: "applied",
                  candidate: undefined,
                  resultRevision: next.history[next.cursor]?.doc.revision,
                }
              : t,
          ),
        };
      });
    } catch (error) {
      if (job.current === generation)
        setSession((s) => ({
          ...s,
          turns: s.turns.map((t) =>
            t.id === turnId
              ? {
                  ...t,
                  status: "failed",
                  reply:
                    error instanceof Error
                      ? error.message
                      : "변경안 검사에 실패했습니다.",
                }
              : t,
          ),
        }));
    } finally {
      if (abortAi.current === controller) abortAi.current = null;
    }
  };
  const save = async () => {
    if (
      !canDesign ||
      conflict ||
      !dirty ||
      savingRef.current ||
      saveBlocked ||
      pending ||
      session.codeDraft ||
      formattingCode
    )
      return;
    const saved = structuredClone(doc);
    const version = session.savedVersion;
    savingRef.current = true;
    setSaving(true);
    try {
      const nextVersion = await onSave(saved, version);
      patch({ savedVersion: nextVersion, savedRevision: saved.revision });
      setNotice(
        connected
          ? "HTML 코드·입력·단계를 서버에 저장했습니다."
          : "HTML 목업 저장본을 갱신했습니다.",
      );
    } catch (cause) {
      setNotice(
        cause instanceof Error ? cause.message : "저장하지 못했습니다.",
      );
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  const changeValue = (field: HtmlField, value: HtmlValue) => {
    if (!canDesign || !validHtmlValue(field, value)) return;
    if (session.inputMode === "defaults") {
      commit(
        (d) => ({ ...d, values: { ...d.values, [field.key]: value } }),
        `${field.label} 기본값 변경`,
      );
    } else {
      patch({ testValues: { ...session.testValues, [field.id]: value } });
      setNotice(`${field.label} 개인 시험값을 적용했습니다.`);
    }
  };
  const applyCode = async () => {
    if (!canDesign || !session.codeDraft || formattingCode) return;
    const draft = structuredClone(session.codeDraft);
    const revision = doc.revision;
    setFormattingCode(true);
    try {
      const [html, css, js, definition] = await Promise.all([
        formatHtmlCode("html", draft.html),
        formatHtmlCode("css", draft.css),
        formatHtmlCode("js", draft.js),
        formatHtmlCode("schema", draft.definition),
      ]);
      if (
        current.current.history[current.current.cursor]?.doc.revision !==
          revision ||
        JSON.stringify(current.current.codeDraft) !== JSON.stringify(draft)
      )
        throw new Error(
          "정렬 중 코드가 바뀌었습니다. 현재 입력을 다시 적용하세요.",
        );
      const next = applyHtmlCodeDraft(doc, {
        ...draft,
        html: html.formatted,
        css: css.formatted,
        js: js.formatted,
        definition: definition.formatted,
      });
      setSession((s) => ({
        ...commitHtmlSession(s, next, "코드·입력 구조 적용"),
        codeDraft: null,
      }));
      setNotice(
        "수정한 코드를 준비합니다. 오류가 있으면 직전 정상 화면을 유지합니다.",
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setFormattingCode(false);
    }
  };
  const keyboard = (event: KeyboardEvent) => {
    if (
      event.nativeEvent.isComposing ||
      (event.target instanceof HTMLElement &&
        event.target.closest("input, textarea, select, [contenteditable=true]"))
    )
      return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      undo(event.shiftKey ? 1 : -1);
    }
  };
  const comparison = compare === null ? null : session.history[compare];
  const closeGrid = () => {
    setGridOpen(false);
    requestAnimationFrame(() => gridButton.current?.focus());
  };
  const closeImport = () => {
    setImportOpen(false);
    requestAnimationFrame(() => importButton.current?.focus());
  };
  const closeShowcase = () => {
    setShowcaseOpen(false);
    requestAnimationFrame(() => showcaseButton.current?.focus());
  };
  return (
    <section
      className="page hg-page"
      aria-label={tr("HTML 그래픽 제작 작업대")}
      onKeyDown={keyboard}
    >
      <WorkHeader
        parents={[
          {
            get label() {
              return tr("HTML 그래픽");
            },
            get ariaLabel() {
              return tr("HTML 그래픽으로 돌아가기");
            },
            to: "/html-graphics/",
            search: {
              item: graphic.id,
              ...(connected ? { workspace: workspaceId } : {}),
            },
          },
          ...(themeReturn ? [themeReturn] : []),
          ...(cueReturn ? [cueReturn] : []),
          ...(!connected && sourceCue
            ? [
                {
                  label: sourceCue.title,
                  get ariaLabel() {
                    return tr("큐시트로 돌아가기");
                  },
                  to: search.get("fromCueWork")
                    ? `/cuesheets/${sourceCue.id}/`
                    : "/cuesheets/",
                  search: search.get("fromCueWork")
                    ? { selection: search.get("fromCueWork") ?? "" }
                    : { item: sourceCue.id },
                },
              ]
            : []),
        ]}
        title={graphic.title}
      >
        <div className="hg-actions">
          <span className="hg-save-state">
            {!editable
              ? tr("읽기 전용")
              : saving
                ? tr("저장 중…")
                : dirty
                  ? tr("저장 전 변경 있음")
                  : connected
                    ? tr("서버 저장본")
                    : tr("목업 저장본")}
          </span>
          <Button
            size="icon"
            variant="ghost"
            aria-label={tr("되돌리기")}
            title={tr("되돌리기 (Ctrl+Z)")}
            disabled={!canDesign || !session.cursor}
            onClick={() => undo(-1)}
          >
            <Undo2 size={17} />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={tr("다시 실행")}
            title={tr("다시 실행")}
            disabled={
              !canDesign || session.cursor >= session.history.length - 1
            }
            onClick={() => undo(1)}
          >
            <Redo2 size={17} />
          </Button>
          <Button
            variant="outline"
            ref={compareButton}
            disabled={session.cursor === 0}
            onClick={() => setCompare(session.cursor - 1)}
          >
            <GitCompareArrows size={16} />
            {tr(" 이전과 비교")}
          </Button>
          {onSaveAs && !showcaseOpen && (
            <ResourceSaveAs
              title={graphic.title}
              disabled={saving || saveBlocked || !!pending || formattingCode}
              recovery={saveAsRecovery}
              onSave={(title) =>
                onSaveAs(
                  structuredClone(
                    session.codeDraft
                      ? applyHtmlCodeDraft(doc, session.codeDraft)
                      : doc,
                  ),
                  title,
                )
              }
            />
          )}
          {editable && (
            <Button
              onClick={save}
              disabled={
                !dirty ||
                conflict ||
                saving ||
                saveBlocked ||
                !!pending ||
                !!session.codeDraft ||
                formattingCode
              }
              title={
                session.codeDraft
                  ? tr(
                      "미리보기 갱신으로 코드를 적용하거나 코드 수정을 취소한 뒤 저장하세요.",
                    )
                  : undefined
              }
            >
              <Save size={16} />
              {saving
                ? tr("저장 중…")
                : connected
                  ? tr("저장")
                  : tr("목업 저장")}
            </Button>
          )}
          {publicationActions(
            dirty ||
              conflict ||
              !!session.codeDraft ||
              !!pending ||
              saving ||
              saveBlocked ||
              formattingCode,
          )}
          {graphic.publications?.length ? (
            <span className="hg-save-state">
              {tr("게시 r{{value0}}", {
                value0: graphic.publications.at(-1)?.revision,
              })}
            </span>
          ) : null}
        </div>
      </WorkHeader>
      <WorkSettings>
        <fieldset className="work-settings-section">
          <legend>{tr("HTML 그래픽 AI")}</legend>
          <label>
            {tr("AI 모델")}
            <select
              aria-label={tr("AI 모델")}
              value={modelId}
              disabled={!canDesign || !!pending}
              onChange={(event) => patch({ aiModel: event.target.value })}
            >
              {connected && <option value="">{tr("모델 선택")}</option>}
              {(
                aiConfig?.models ??
                htmlAiModels.map((model) => ({ ...model, configured: false }))
              ).map((model) => (
                <option
                  key={model.id}
                  value={model.id}
                  disabled={!model.configured}
                >
                  {model.label}
                  {model.configured ? "" : tr(" · 연결 필요")}
                </option>
              ))}
              {!connected && <option value="demo">{tr("예시 모드")}</option>}
            </select>
          </label>
          <p role="status">{aiConnection}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!!pending}
            onClick={() => void refreshAi()}
          >
            {tr("연결 확인")}
          </Button>
          <label>
            {tr("유지할 제작 조건")}
            <textarea
              aria-label={tr("유지할 제작 조건")}
              placeholder={tr("예: 브랜드 색은 파랑, 이름은 항상 전체 표시.")}
              value={session.brief}
              maxLength={8000}
              rows={3}
              disabled={!canDesign || !!pending}
              onChange={(event) => patch({ brief: event.target.value })}
            />
          </label>
        </fieldset>
        {!connected && (
          <fieldset className="work-settings-section">
            <legend>{tr("패널 배치")}</legend>
            <label className="work-settings-toggle">
              <input
                type="checkbox"
                checked={!chatHidden}
                disabled={compact}
                onChange={(event) => setChatHidden(!event.target.checked)}
              />
              {tr("데스크톱 대화 패널 표시")}
            </label>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                patch({ panelWidth: 35, toolsHeight: 340, mobile: "chat" });
                setChatHidden(false);
              }}
            >
              {tr("패널 배치 초기화")}
            </Button>
          </fieldset>
        )}
      </WorkSettings>
      {(storageFailed ||
        htmlStorageUnavailable ||
        htmlPreferences.unavailable) && (
        <p role="alert" className="hg-error">
          {tr(
            "브라우저에 보관하지 못했습니다. 현재 화면의 작업은 유지되지만 새로고침하면 사라질 수 있습니다.",
          )}
        </p>
      )}
      {saveRecovery}
      {conflict && canDesign && (
        <div className="hg-warning" role="alert">
          {connected
            ? tr("서버 저장본이 변경되었습니다. 현재 초안은 보존했습니다.")
            : tr(
                "다른 예시 사용자가 저장본을 변경했습니다. 현재 초안은 보존했습니다.",
              )}
          <Button variant="outline" onClick={() => setServerCompare(true)}>
            <GitCompareArrows size={16} />
            {tr(" 저장본과 비교")}
          </Button>
          <Button
            variant="outline"
            disabled={saveBlocked || !!pending}
            onClick={() => {
              patch({
                savedVersion: graphic.version,
                savedRevision: graphic.document.revision,
              });
              setNotice(
                "내 초안을 유지하고 최신 저장본을 기준으로 계속합니다. 변경 내용을 저장하려면 저장을 누르세요.",
              );
            }}
          >
            {tr("내 초안으로 계속")}
          </Button>
          <Button
            variant="outline"
            disabled={saveBlocked || !!pending}
            onClick={() => {
              setSession((s) => {
                const next = commitHtmlSession(
                  s,
                  graphic.document,
                  "최신 저장본 불러오기",
                );
                return {
                  ...next,
                  savedVersion: graphic.version,
                  savedRevision:
                    next.history[next.cursor]?.doc.revision ??
                    graphic.document.revision,
                };
              });
              setNotice(
                "최신 저장본을 불러왔습니다. 이전 초안은 비교·되돌리기에 남아 있습니다.",
              );
            }}
          >
            {tr("저장본 불러오기")}
          </Button>
        </div>
      )}
      <Dialog open={serverCompare} onOpenChange={setServerCompare}>
        <DialogContent className="hg-compare-dialog">
          <DialogHeader>
            <DialogTitle>{tr("내 초안과 서버 저장본 비교")}</DialogTitle>
            <DialogDescription>
              {tr(
                "서버 r{{value0}}과 현재 초안을 비교합니다. 선택 전에는 어느 쪽도 바뀌지 않습니다.",
                { value0: graphic.version },
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="hg-comparison">
            {(
              [
                ["내 초안", doc],
                ["서버 저장본", graphic.document],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <h3>{label}</h3>
                <HtmlGraphicPreview
                  doc={value}
                  step={value.steps[0]?.id ?? "intro"}
                  label={tr("{{value0}} 미리보기", { value0: label })}
                />
                <p>
                  {tr(
                    "입력 {{value0}}개 · 단계 {{value1}}개 ·{{value2}}{{value3}}",
                    {
                      value0: value.fields.length,
                      value1: value.steps.length,
                      value2: " ",
                      value3: layoutLabel(value.layout),
                    },
                  )}
                </p>
                <details>
                  <summary>{tr("코드·입력·단계 확인")}</summary>
                  <textarea
                    aria-label={tr("{{value0}} 문서", { value0: label })}
                    readOnly
                    value={JSON.stringify(value, null, 2)}
                    rows={8}
                    style={{ width: "100%" }}
                  />
                </details>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setServerCompare(false)}>
              {tr("닫기")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {gridChanged && (
        <div className="hg-warning">
          {tr("원본 그리드가 변경되었습니다. 현재 제작 영역은 유지됩니다.")}
          <Button
            variant="ghost"
            onClick={() => setGridOpen(true)}
            disabled={!canDesign}
          >
            {tr("제작 영역 다시 선택")}
          </Button>
        </div>
      )}
      <fieldset className="hg-mobile-switch" aria-label={tr("작업 패널")}>
        {(["chat", "preview"] as const).map((p) => (
          <Button
            key={p}
            variant={session.mobile === p ? "secondary" : "ghost"}
            aria-pressed={session.mobile === p}
            onClick={() => patch({ mobile: p })}
          >
            {p === "chat" ? tr("대화·코드") : tr("미리보기·입력")}
          </Button>
        ))}
      </fieldset>
      <div
        className={`hg-panels ${chatHidden ? "hg-chat-hidden" : ""}`}
        data-mobile={session.mobile}
        ref={panels}
        style={{
          gridTemplateColumns: chatHidden
            ? "1fr"
            : `${panelWidth}% 8px minmax(0, 1fr)`,
        }}
      >
        <Tabs
          asChild
          value={session.view === "chat" ? "chat" : "code"}
          onValueChange={(value) =>
            patch({ view: value === "chat" ? "chat" : "html" })
          }
        >
          <section
            className="hg-conversation panel"
            aria-label={tr("AI 대화와 코드")}
          >
            <div className="hg-panel-heading">
              <TabsList
                variant="line"
                className="hg-tabs"
                aria-label={tr("대화와 코드 보기")}
              >
                <TabsTrigger value="chat">
                  <MessageSquare size={15} />
                  {tr(" AI 대화")}
                </TabsTrigger>
                <TabsTrigger value="code">
                  <Code2 size={15} />
                  {tr(" 코드 보기")}
                </TabsTrigger>
              </TabsList>
              <div className="hg-authoring-actions">
                <Button
                  ref={showcaseButton}
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowcaseOpen(true)}
                  aria-label={tr("예제 둘러보기")}
                  title={tr("예제 둘러보기")}
                >
                  <GalleryHorizontalEnd size={15} aria-hidden="true" />
                  {tr(" 예제")}
                </Button>
                <Button
                  ref={importButton}
                  size="sm"
                  variant="ghost"
                  disabled={!canDesign || !!pending || formattingCode}
                  onClick={() => setImportOpen(true)}
                >
                  <Upload size={15} aria-hidden="true" />
                  {tr("코드 가져오기")}
                </Button>
              </div>
            </div>
            {session.view === "chat" ? (
              <TabsContent value="chat" className="hg-chat-content">
                <div className="hg-response-label">
                  <Sparkles size={13} />{" "}
                  {isDemo
                    ? tr("예시 응답 · 실제 AI 호출 없음")
                    : aiReady
                      ? `AI · ${modelLabel}`
                      : tr("AI 연결 필요 · 작업 설정에서 확인")}
                </div>
                <div
                  className="hg-messages"
                  ref={log}
                  role="log"
                  aria-label={tr("제작 대화")}
                  aria-live="polite"
                >
                  {!session.turns.length && (
                    <div className="hg-welcome">
                      <span className="hg-welcome-icon">
                        <Sparkles size={25} strokeWidth={1.5} />
                      </span>
                      <h2>{tr("만들고 싶은 그래픽을 알려주세요.")}</h2>
                    </div>
                  )}
                  {session.turns.map((turn, index) => (
                    <article
                      className="hg-turn"
                      key={turn.id}
                      data-status={turn.status}
                    >
                      <div className="hg-request">
                        <small>
                          {tr("나 · {{value0}}", { value0: index + 1 })}
                        </small>
                        <p>{turn.request}</p>
                      </div>
                      <details className="hg-turn-context">
                        <summary>
                          {tr("제작 영역 · {{value0}}", {
                            value0: layoutLabel(turn.context.layout),
                          })}
                        </summary>
                        <p>
                          {tr(
                            "{{value0}} · 입력{{value1}}{{value2}}개 ·{{value3}}{{value4}}단계{{value5}}",
                            {
                              value0: turn.context.layout.sourceTitle,
                              value1: " ",
                              value2: turn.context.fieldIds.length,
                              value3: " ",
                              value4: turn.context.stepIds.length,
                              value5:
                                turn.model &&
                                ` · ${turn.model === "demo" ? "예시" : turn.model}`,
                            },
                          )}
                        </p>
                      </details>
                      <div
                        className={`hg-reply ${turn.status === "failed" || turn.status === "stale" ? "hg-error" : ""}`}
                      >
                        <small>
                          <Sparkles size={13} />{" "}
                          {turn.model && turn.model !== "demo"
                            ? tr("AI 응답")
                            : tr("예시 응답")}{" "}
                          {turn.status === "applied" &&
                          !session.history
                            .slice(0, session.cursor + 1)
                            .some((h) => h.doc.revision === turn.resultRevision)
                            ? tr("· 이전 시안")
                            : ""}
                        </small>
                        <p>
                          {turn.status === "pending"
                            ? turn.phase === "preview"
                              ? tr(
                                  "변경안의 입력·등장·단계·퇴장을 검사하고 있습니다…",
                                )
                              : turn.model && turn.model !== "demo"
                                ? tr(
                                    "현재 문서와 제작 영역으로 수정안을 만들고 있습니다…",
                                  )
                                : tr("예시 수정안을 준비하고 있습니다…")
                            : turn.reply}
                        </p>
                      </div>
                      {turn.candidate && (
                        <details className="hg-candidate">
                          <summary>
                            {turn.status === "review"
                              ? tr("입력·단계 변경 내용 확인")
                              : tr("적용하지 않은 변경안 보기")}
                          </summary>
                          {turn.review?.map((change) => (
                            <p key={change}>{change}</p>
                          ))}
                          <strong>{tr("변경 후 입력·기본값·단계")}</strong>
                          <pre>{htmlDefinition(turn.candidate)}</pre>
                          <strong>{tr("HTML / CSS / JS 변경안")}</strong>
                          <pre>{`${turn.candidate.html}\n\n${turn.candidate.css}\n\n${turn.candidate.js}`}</pre>
                        </details>
                      )}
                      {turn.status === "review" && canDesign && (
                        <div className="hg-actions">
                          <Button
                            size="sm"
                            disabled={
                              !!pending ||
                              (turn.codeEdit
                                ? !sameHtmlCodeDraft(
                                    session.codeDraft,
                                    turn.codeEdit.draft,
                                  )
                                : !!session.codeDraft) ||
                              turn.baseRevision !== doc.revision
                            }
                            onClick={() => void acceptCandidate(turn.id)}
                          >
                            {tr("변경 확인 후 적용")}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={!!pending}
                            onClick={() =>
                              setSession((s) => ({
                                ...s,
                                turns: s.turns.map((t) =>
                                  t.id === turn.id
                                    ? {
                                        ...t,
                                        status: "rejected",
                                        reply:
                                          "입력·단계 변경안을 적용하지 않았습니다. 기존 작업본을 유지합니다.",
                                      }
                                    : t,
                                ),
                              }))
                            }
                          >
                            {tr("기존 구조 유지")}
                          </Button>
                        </div>
                      )}
                      {["failed", "stale", "cancelled"].includes(turn.status) &&
                        canDesign && (
                          <Button
                            variant="ghost"
                            disabled={!!pending}
                            onClick={() =>
                              send(
                                turn.request,
                                turn.codeEdit
                                  ? {
                                      ...turn.codeEdit,
                                      draft: current.current.codeDraft,
                                    }
                                  : undefined,
                              )
                            }
                          >
                            {tr("현재 작업본에서 다시 요청")}
                          </Button>
                        )}
                    </article>
                  ))}
                </div>
                <fieldset
                  className="hg-suggestions"
                  aria-label={tr("예시 요청")}
                >
                  {examples.map((example) => (
                    <button
                      key={example}
                      type="button"
                      disabled={!canDesign || !!pending}
                      onClick={() => {
                        patch({ prompt: example });
                        composer.current?.focus();
                      }}
                    >
                      {example}
                    </button>
                  ))}
                </fieldset>
                <HtmlPromptTemplates
                  document={doc}
                  prompt={session.prompt}
                  disabled={!canDesign || !!pending}
                  demo={isDemo}
                  notify={setNotice}
                  focusInput={() => composer.current?.focus()}
                  insert={(template) => {
                    if (!canDesign || pending)
                      throw new Error("현재 요청을 마친 뒤 양식을 추가하세요.");
                    const prompt = appendHtmlRequestTemplate(
                      current.current.prompt,
                      template,
                    );
                    patch({ prompt });
                    setNotice(
                      "작성 양식을 넣었습니다. 원하는 항목을 고친 뒤 AI에 요청하세요.",
                    );
                  }}
                />
                <form
                  className="hg-composer"
                  onSubmit={(e) => {
                    e.preventDefault();
                    send(session.prompt);
                  }}
                >
                  <div className="hg-composer-context">
                    <span
                      title={`${doc.layout.sourceTitle} · ${layoutLabel(doc.layout)}`}
                    >
                      <Grid2X2 size={13} /> {layoutLabel(doc.layout)}
                    </span>
                    <label>
                      {tr("수정 대상")}
                      <select
                        aria-label={tr("이번 수정 대상")}
                        value={selectedTarget}
                        disabled={!canDesign}
                        onChange={(e) => patch({ target: e.target.value })}
                      >
                        <option value="all">{tr("전체 그래픽")}</option>
                        {doc.fields
                          .filter((f) => f.type !== "image")
                          .map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.label}
                            </option>
                          ))}
                      </select>
                    </label>
                  </div>
                  <textarea
                    ref={composer}
                    aria-label={tr("AI 수정 요청")}
                    placeholder={tr(
                      "‘작성 양식’으로 시작하거나 수정할 내용을 적으세요. 예: IN은 0.4초, 강조색은 #82DFCA",
                    )}
                    rows={3}
                    value={session.prompt}
                    disabled={!canDesign}
                    onChange={(e) => patch({ prompt: e.target.value })}
                    onKeyDown={(e) => {
                      if (
                        (e.ctrlKey || e.metaKey) &&
                        e.key === "Enter" &&
                        !e.nativeEvent.isComposing
                      ) {
                        e.preventDefault();
                        send(session.prompt);
                      }
                    }}
                  />
                  <div className="hg-composer-actions">
                    <span>Ctrl/⌘ + Enter</span>
                    {pending ? (
                      <Button
                        key="cancel"
                        type="button"
                        variant="outline"
                        onClick={(event) => {
                          event.preventDefault();
                          cancel();
                        }}
                      >
                        <Square size={14} />
                        {tr(" 생성 취소")}
                      </Button>
                    ) : (
                      <Button
                        key="send"
                        type="submit"
                        disabled={
                          !canDesign || !session.prompt.trim() || !aiReady
                        }
                      >
                        <Send size={14} />{" "}
                        {isDemo ? tr("예시 생성") : tr("AI로 수정")}
                      </Button>
                    )}
                  </div>
                </form>
              </TabsContent>
            ) : (
              <TabsContent value="code" asChild>
                <Tabs
                  className="hg-code-panel"
                  value={session.view}
                  onValueChange={(view) => {
                    if (
                      view === "html" ||
                      view === "css" ||
                      view === "js" ||
                      view === "schema"
                    )
                      patch({ view });
                  }}
                >
                  <TabsList
                    variant="line"
                    className="hg-tabs"
                    aria-label={tr("코드 언어")}
                  >
                    {(["html", "css", "js", "schema"] as const).map((v) => (
                      <TabsTrigger value={v} key={v}>
                        <Code2 size={14} aria-hidden="true" />{" "}
                        {v === "schema" ? tr("입력 구조") : v.toUpperCase()}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                  <TabsContent value={session.view}>
                    <Suspense
                      fallback={
                        <p role="status">{tr("코드 편집기를 불러오는 중…")}</p>
                      }
                    >
                      <HtmlCodeEditor
                        language={session.view}
                        readOnly={!canDesign}
                        hasDraft={!!session.codeDraft}
                        document={doc}
                        dark={theme === "dark"}
                        aiDisabled={!!pending || !aiReady || isDemo}
                        value={
                          session.view === "schema"
                            ? (session.codeDraft?.definition ??
                              htmlDefinition(doc))
                            : (session.codeDraft?.[session.view] ??
                              doc[session.view])
                        }
                        onChange={(value) => {
                          const key =
                            session.view === "schema"
                              ? "definition"
                              : session.view;
                          patch({
                            codeDraft: {
                              ...(session.codeDraft ?? htmlCodeDraft(doc)),
                              [key]: value,
                            },
                          });
                        }}
                        onAiReview={(diagnostics) =>
                          send(
                            `${session.view.toUpperCase()} 코드의 오류를 점검하고 수정안을 제안해 주세요. 편집 중인 다른 변경과 제작 영역·입력 필드·기본값·단계를 유지해 주세요.`,
                            {
                              language:
                                session.view as HtmlCodeEdit["language"],
                              draft: current.current.codeDraft,
                              diagnostics,
                            },
                          )
                        }
                      />
                    </Suspense>
                  </TabsContent>
                  <div className="hg-code-actions">
                    <Button
                      disabled={
                        !canDesign || !session.codeDraft || formattingCode
                      }
                      onClick={applyCode}
                    >
                      {formattingCode
                        ? tr("코드 정렬 중…")
                        : tr("미리보기 갱신")}
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={!session.codeDraft}
                      onClick={() => patch({ codeDraft: null })}
                    >
                      {tr("코드 수정 취소")}
                    </Button>
                    {session.importBackup?.baseRevision === doc.revision && (
                      <Button
                        variant="ghost"
                        disabled={!canDesign || formattingCode}
                        onClick={() =>
                          patch({
                            codeDraft: session.importBackup ?? null,
                            importBackup: null,
                          })
                        }
                      >
                        {tr("가져오기 전 코드 복원")}
                      </Button>
                    )}
                    {session.codeDraft && (
                      <span className="hg-muted">
                        {tr("적용 전 코드 · 브라우저에 보관 중")}
                      </span>
                    )}
                  </div>
                </Tabs>
              </TabsContent>
            )}
          </section>
        </Tabs>
        {!chatHidden && (
          <hr
            className="hg-resizer"
            aria-label={tr("대화 패널 너비")}
            aria-orientation="vertical"
            aria-valuemin={28}
            aria-valuemax={55}
            aria-valuenow={panelWidth}
            tabIndex={0}
            onKeyDown={(e) => {
              if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
                e.preventDefault();
                changePanels({
                  panelWidth:
                    e.key === "Home"
                      ? 28
                      : e.key === "End"
                        ? 55
                        : Math.max(
                            28,
                            Math.min(
                              55,
                              panelWidth + (e.key === "ArrowLeft" ? -2 : 2),
                            ),
                          ),
                });
              }
            }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              e.currentTarget.focus();
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const box = panels.current?.getBoundingClientRect();
              if (box)
                changePanels({
                  panelWidth: Math.max(
                    28,
                    Math.min(
                      55,
                      Math.round(((e.clientX - box.left) / box.width) * 100),
                    ),
                  ),
                });
            }}
            onPointerUp={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId))
                e.currentTarget.releasePointerCapture(e.pointerId);
            }}
          />
        )}
        <section
          className="hg-preview-panel panel"
          inert={compact && session.mobile === "chat"}
          aria-hidden={compact && session.mobile === "chat"}
          aria-label={tr("미리보기와 도구")}
        >
          <div className="hg-panel-heading">
            <div className="hg-region-controls">
              <Button
                ref={gridButton}
                variant="ghost"
                className="hg-region-trigger"
                aria-label={tr("제작 영역 선택")}
                title={`${doc.layout.sourceTitle} · ${layoutLabel(doc.layout)}`}
                onClick={() => setGridOpen(true)}
                disabled={!canDesign}
              >
                <Grid2X2 size={16} />
                <span>
                  <b>{tr("그리드·제작 영역")}</b> · {layoutLabel(doc.layout)}
                </span>
                <ChevronRight size={14} />
              </Button>
              {doc.layout.sourceDraft && (
                <span className="hg-muted">{tr("그리드 초안 기준")}</span>
              )}
            </div>
            <fieldset
              className="hg-tabs hg-preview-options"
              aria-label={tr("미리보기 표시")}
            >
              <Button
                variant={!session.focused ? "secondary" : "ghost"}
                aria-pressed={!session.focused}
                onClick={() => patch({ focused: false })}
              >
                {tr("전체 화면")}
              </Button>
              <Button
                variant={session.focused ? "secondary" : "ghost"}
                aria-pressed={session.focused}
                onClick={() => patch({ focused: true })}
              >
                {tr("영역 확대")}
              </Button>
              <Button
                variant={session.previewInteractive ? "secondary" : "ghost"}
                aria-pressed={session.previewInteractive === true}
                disabled={!canDesign}
                onClick={() =>
                  patch({ previewInteractive: !session.previewInteractive })
                }
              >
                {tr("내부 조작")}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={tr("제작 영역 가이드")}
                title={tr("제작 영역 가이드")}
                aria-pressed={guides}
                onClick={() => setGuides(!guides)}
              >
                <Grid2X2 size={16} />
              </Button>
              <ReferenceBackdropMenu
                media={referenceBackdrop.state}
                onSelectFile={referenceBackdrop.selectMediaFile}
                onStartCamera={referenceBackdrop.startCamera}
                onClear={referenceBackdrop.clearBackdrop}
                onRefreshDevices={referenceBackdrop.refreshDevices}
              />
            </fieldset>
          </div>
          <HtmlRuntimePreview
            doc={doc}
            data={inputData}
            control={runtimeControl}
            onStatus={setRuntime}
            focused={session.focused}
            guides={guides}
            referenceMedia={referenceBackdrop.state}
            interactive={canDesign && session.previewInteractive === true}
          />
          <div className="hg-transport">
            <span>
              {runtime.phase === "error"
                ? tr("오류")
                : runtime.phase === "loading"
                  ? tr("준비 중")
                  : visible
                    ? tr("표시 중 · {{value0}} / {{value1}} · {{value2}}", {
                        value0:
                          doc.steps.findIndex((s) => s.id === step?.id) + 1,
                        value1: doc.steps.length,
                        value2: step?.label,
                      })
                    : tr("숨김")}
            </span>
            <div className="hg-actions">
              <Button
                variant="ghost"
                disabled={!runtime.instance || runtime.busy || runtime.outdated}
                onClick={() => runtimeControl.current?.run("show")}
              >
                <Play size={14} />
                {tr(" 등장")}
              </Button>
              <Button
                variant="ghost"
                disabled={
                  !runtime.instance ||
                  runtime.busy ||
                  !visible ||
                  doc.steps.at(-1)?.id === step?.id ||
                  runtime.outdated
                }
                onClick={() =>
                  runtimeControl.current?.run("goto", {
                    step: doc.steps[
                      doc.steps.findIndex((s) => s.id === step?.id) + 1
                    ]?.id,
                  })
                }
              >
                {tr("다음 ")}
                <ChevronRight size={14} />
              </Button>
              <Button
                variant="ghost"
                disabled={
                  !visible ||
                  !runtime.instance ||
                  runtime.busy ||
                  runtime.outdated
                }
                onClick={() => runtimeControl.current?.run("out")}
              >
                {tr("퇴장")}
              </Button>
              <Button
                variant="ghost"
                className="hg-cut"
                title={tr(
                  "CUT · 모션을 기다리지 않고 즉시 숨깁니다. 실행 상태는 초기화하지 않습니다.",
                )}
                disabled={!runtime.instance}
                onClick={() => runtimeControl.current?.run("cut")}
              >
                {tr("즉시 숨김")}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={tr("미리보기 추가 메뉴")}
                  >
                    <MoreHorizontal size={16} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    disabled={!doc.html}
                    onSelect={() => runtimeControl.current?.restart()}
                  >
                    <RotateCcw size={14} />
                    {tr(" 미리보기 재시작")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
          {runtime.error && (
            <p className="hg-runtime-error" role="alert">
              {runtime.error}
              <Button
                variant="outline"
                size="sm"
                disabled={!doc.html}
                onClick={() => runtimeControl.current?.restart()}
              >
                {tr("미리보기 재시작")}
              </Button>
            </p>
          )}
          <HtmlToolsPanel
            height={toolsHeight}
            change={(toolsHeight) => changePanels({ toolsHeight })}
          >
            <fieldset className="hg-tool-tabs" aria-label={tr("미리보기 도구")}>
              {fontTools?.(
                doc,
                (next) => commit(() => next, "HTML 서체 변경"),
                !canDesign || !!pending,
              )}
              {(["inputs", "steps", "checks"] as const).map((t) => (
                <Button
                  key={t}
                  variant={session.tool === t ? "secondary" : "ghost"}
                  aria-pressed={session.tool === t}
                  onClick={() => patch({ tool: t })}
                >
                  {t === "inputs"
                    ? tr("입력값")
                    : t === "steps"
                      ? tr("단계")
                      : tr("검사")}
                </Button>
              ))}
            </fieldset>
            <div className="hg-tools" ref={toolsContent}>
              {session.tool === "inputs" && (
                <div className="hg-inputs">
                  <div className="hg-input-mode">
                    <strong>
                      {session.inputMode === "test"
                        ? tr("시험 중 · 저장·게시에는 포함되지 않음")
                        : tr("저장할 기본값")}
                    </strong>
                    <label>
                      <input
                        type="checkbox"
                        role="switch"
                        aria-checked={session.inputMode === "test"}
                        aria-label={tr("미리보기 시험 모드")}
                        checked={session.inputMode === "test"}
                        onChange={(event) =>
                          patch({
                            inputMode: event.target.checked
                              ? "test"
                              : "defaults",
                          })
                        }
                      />
                      {tr("미리보기 시험 모드")}
                    </label>
                    {session.inputMode === "test" && (
                      <>
                        <Button
                          variant="ghost"
                          disabled={
                            !canDesign ||
                            !Object.keys(session.testValues).length
                          }
                          onClick={() => patch({ testValues: {} })}
                        >
                          {tr("시험값 초기화")}
                        </Button>
                        <Button
                          variant="ghost"
                          disabled={
                            !canDesign ||
                            !Object.keys(session.testValues).length
                          }
                          onClick={() => {
                            commit(
                              (d) => ({
                                ...d,
                                values: htmlTestData(d, session.testValues),
                              }),
                              "시험값을 원본 기본값으로 적용",
                            );
                            patch({ inputMode: "defaults", testValues: {} });
                          }}
                        >
                          {tr("기본값으로 적용")}
                        </Button>
                      </>
                    )}
                    <p className="hg-muted">
                      {session.inputMode === "test"
                        ? tr("시험값 · 저장·게시 제외")
                        : tr("기본값 · 저장·게시 포함")}
                    </p>
                    {parkedTests.length > 0 && (
                      <p className="hg-error">
                        {tr(
                          "현재 입력 구조에 맞지 않는 시험값 {{value0}}개를 보관하고 있습니다. 되돌리면 다시 연결됩니다.",
                          { value0: parkedTests.length },
                        )}
                      </p>
                    )}
                  </div>
                  <HtmlControls
                    document={doc}
                    values={inputData}
                    disabled={!canDesign}
                    change={(values) => {
                      if (session.inputMode === "defaults") {
                        commit(
                          (d) => ({
                            ...d,
                            values: {
                              ...d.values,
                              ...Object.fromEntries(
                                d.fields
                                  .filter((f) => Object.hasOwn(values, f.id))
                                  .map((f) => [
                                    f.key,
                                    values[f.id] ?? d.values[f.key] ?? "",
                                  ]),
                              ),
                            },
                          }),
                          "그래픽 조작 기본값 변경",
                        );
                      } else
                        patch({
                          testValues: { ...session.testValues, ...values },
                        });
                    }}
                  />
                  {!doc.fields.length && (
                    <p className="hg-muted">{tr("연결된 입력 없음")}</p>
                  )}
                  <section
                    className="hg-input-fields"
                    aria-label={tr("그래픽 입력값")}
                  >
                    <header className="hg-section-heading">
                      <h3>{tr("입력 설정")}</h3>
                      {!!doc.controls?.length && (
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-pressed={allInputs}
                          onClick={() => setAllInputs((value) => !value)}
                        >
                          {allInputs ? tr("기본 입력만") : tr("전체 입력값")}
                        </Button>
                      )}
                    </header>
                    <div className="hg-field-grid">
                      {doc.fields
                        .filter(
                          (field) =>
                            allInputs ||
                            !htmlControlledFields(doc).has(field.id),
                        )
                        .map((field) => (
                          <div
                            key={field.id}
                            className={`hg-field hg-field-${field.type}`}
                          >
                            <label htmlFor={`hg-${field.id}`}>
                              {field.label}
                            </label>
                            {field.type === "image" ? (
                              photoInput ? (
                                photoInput(
                                  field,
                                  inputData[field.key] ?? "",
                                  (value) => changeValue(field, value),
                                  {
                                    id: `hg-${field.id}`,
                                    disabled: !canDesign,
                                  },
                                )
                              ) : (
                                <div className="hg-image-input">
                                  <img
                                    src={String(inputData[field.key] ?? "")}
                                    alt={tr("선택한 인물 예시")}
                                  />
                                  <Button
                                    id={`hg-${field.id}`}
                                    aria-label={tr("이미지 예시 변경")}
                                    variant="outline"
                                    disabled={!canDesign || connected}
                                    onClick={() =>
                                      changeValue(
                                        field,
                                        inputData[field.key] ===
                                          portraitExample()
                                          ? portraitExample(true)
                                          : portraitExample(),
                                      )
                                    }
                                  >
                                    {tr("이미지 예시 변경")}
                                  </Button>
                                </div>
                              )
                            ) : field.type === "boolean" ? (
                              <input
                                id={`hg-${field.id}`}
                                type="checkbox"
                                checked={inputData[field.key] === true}
                                disabled={!canDesign}
                                onChange={(e) =>
                                  changeValue(field, e.target.checked)
                                }
                              />
                            ) : field.type === "select" ? (
                              <select
                                id={`hg-${field.id}`}
                                value={String(inputData[field.key])}
                                disabled={!canDesign}
                                onChange={(e) =>
                                  changeValue(field, e.target.value)
                                }
                              >
                                {field.options?.map((option) => (
                                  <option key={option}>{option}</option>
                                ))}
                              </select>
                            ) : (
                              <HtmlValueInput
                                field={field}
                                document={doc}
                                values={inputData}
                                id={`hg-${field.id}`}
                                value={String(inputData[field.key] ?? "")}
                                type={
                                  field.type === "number" ||
                                  field.type === "color"
                                    ? field.type
                                    : "text"
                                }
                                multiline={field.type === "multiline"}
                                disabled={!canDesign}
                                change={(value) =>
                                  changeValue(
                                    field,
                                    field.type === "number"
                                      ? Number(value)
                                      : value,
                                  )
                                }
                              />
                            )}
                          </div>
                        ))}
                    </div>
                    {!allInputs &&
                      doc.fields.length > 0 &&
                      doc.fields.every((field) =>
                        htmlControlledFields(doc).has(field.id),
                      ) && (
                        <p className="hg-muted">
                          {tr("모든 입력이 조작 버튼에 연결됨")}
                        </p>
                      )}
                  </section>
                </div>
              )}
              {session.tool === "steps" && (
                <div className="hg-steps">
                  <fieldset
                    disabled={!canDesign || !!pending || !!session.codeDraft}
                  >
                    <legend>{tr("송출 자체 모션")}</legend>
                    <label>
                      <input
                        type="checkbox"
                        checked={!!doc.playoutMotion}
                        onChange={(event) =>
                          commit((value) => {
                            if (event.target.checked)
                              return {
                                ...value,
                                playoutMotion: { in: true, out: true },
                              };
                            const { playoutMotion: _motion, ...next } = value;
                            return next;
                          }, "송출 모션 지원 변경")
                        }
                      />{" "}
                      {tr("CUT·FADE와 자체 모션 선택 지원")}
                    </label>
                    {doc.playoutMotion &&
                      (["in", "out"] as const).map((side) => (
                        <label key={side}>
                          <input
                            type="checkbox"
                            checked={doc.playoutMotion?.[side]}
                            onChange={(event) =>
                              commit(
                                (value) => ({
                                  ...value,
                                  playoutMotion: {
                                    ...(value.playoutMotion ?? {
                                      in: false,
                                      out: false,
                                    }),
                                    [side]: event.target.checked,
                                  },
                                }),
                                "자체 모션 방향 변경",
                              )
                            }
                          />{" "}
                          {side === "in"
                            ? tr("IN · 등장 모션")
                            : tr("OUT · 퇴장 모션")}
                        </label>
                      ))}
                  </fieldset>
                  <section
                    className="hg-step-list"
                    aria-label={tr("단계 이동")}
                  >
                    {doc.steps.map((s, i) => (
                      <Button
                        key={s.id}
                        variant={
                          s.id === step?.id && visible ? "secondary" : "outline"
                        }
                        aria-pressed={s.id === step?.id && visible}
                        disabled={
                          !runtime.instance || runtime.busy || runtime.outdated
                        }
                        onClick={() =>
                          runtimeControl.current?.run("goto", { step: s.id })
                        }
                      >
                        <span>{String(i + 1).padStart(2, "0")}</span>
                        {s.label}
                      </Button>
                    ))}
                  </section>
                  {canDesign &&
                    isDemo &&
                    !doc.steps.some((s) => s.id === "career") && (
                      <Button
                        variant="ghost"
                        disabled={!!pending || !doc.html || !!session.codeDraft}
                        onClick={() => send("두 번째 단계에 경력 추가")}
                      >
                        {tr("경력 단계 예시 추가")}
                      </Button>
                    )}
                </div>
              )}
              {session.tool === "checks" && (
                <div className="hg-checks">
                  <h3>{tr("실행 검사")}</h3>
                  <div className="hg-check-actions">
                    <Button
                      ref={independentButton}
                      variant="outline"
                      disabled={!doc.html}
                      onClick={() => setIndependentOpen(true)}
                    >
                      {tr("기본값으로 별도 실행")}
                    </Button>
                    <Button
                      variant="outline"
                      disabled={
                        !runtime.instance || runtime.busy || runtime.outdated
                      }
                      onClick={() => runtimeControl.current?.run("dispose")}
                    >
                      {tr("실행 종료")}
                    </Button>
                  </div>
                  <div className="hg-check-results">
                    <p>
                      <Check size={16} />{" "}
                      {layoutIssue(doc.layout) ??
                        tr("{{value0}}개 제작 공간의 좌표 확인", {
                          value0: htmlTargets(doc.layout).length,
                        })}
                    </p>
                    <p>
                      <Check size={16} />
                      {tr(" 입력 ")}
                      {doc.fields.length}
                      {tr("개 · 단계")} {doc.steps.length}
                      {tr("개")}
                    </p>
                    <p className="hg-muted">
                      {runtime.operation || tr("실행 전")} ·{" "}
                      {runtime.build
                        ? tr("빌드 {{value0}}", {
                            value0: runtime.build.slice(0, 10),
                          })
                        : tr("빌드 없음")}
                    </p>
                  </div>
                  {lastTurn &&
                    ["failed", "stale"].includes(lastTurn.status) && (
                      <p className="hg-error">{lastTurn.reply}</p>
                    )}
                </div>
              )}
            </div>
          </HtmlToolsPanel>
        </section>
      </div>
      <div className="hg-status" role="status">
        {pending
          ? pending.phase === "preview"
            ? tr("변경안 실행 검사 중")
            : tr("수정안 생성 중")
          : notice ||
            (canDesign
              ? tr("브라우저 초안 보관")
              : connected
                ? tr("읽기 전용")
                : tr("목업 · 읽기 전용"))}
      </div>
      {importOpen && canDesign && (
        <Suspense fallback={<HtmlImportLoading close={closeImport} />}>
          <HtmlImportDialog
            document={doc}
            text={importText}
            changeText={setImportText}
            hasDraft={!!session.codeDraft}
            close={closeImport}
            apply={(candidate, classic) => {
              if (candidate.revision !== doc.revision)
                throw new Error("원본이 바뀌었습니다. 다시 가져오세요.");
              patch({
                previewInteractive: classic,
                importBackup: session.codeDraft ?? htmlCodeDraft(doc),
                codeDraft: htmlCodeDraft(candidate),
                view: "html",
              });
              setNotice(
                "외부 코드를 초안으로 가져왔습니다. 검토한 뒤 미리보기를 갱신하세요.",
              );
            }}
          />
        </Suspense>
      )}
      {showcaseOpen && (
        <Suspense
          fallback={
            <Dialog
              open
              onOpenChange={(open) => {
                if (!open) closeShowcase();
              }}
            >
              <DialogContent onKeyDown={htmlShowcaseKeyboard}>
                <DialogHeader>
                  <DialogTitle>{tr("방송 그래픽 쇼케이스")}</DialogTitle>
                  <DialogDescription>
                    {tr("예제와 선수 이미지를 준비하고 있습니다.")}
                  </DialogDescription>
                </DialogHeader>
                <Button onClick={closeShowcase}>{tr("갤러리 닫기")}</Button>
              </DialogContent>
            </Dialog>
          }
        >
          <HtmlShowcaseDialog
            blocked={
              !canDesign
                ? "편집 권한이 있어야 예제를 가져올 수 있습니다."
                : saving || saveBlocked
                  ? "저장 작업을 마친 뒤 예제를 가져오세요."
                  : pending
                    ? "현재 AI 요청을 마친 뒤 예제를 가져오세요."
                    : session.codeDraft
                      ? "코드 초안을 반영하거나 취소한 뒤 예제를 가져오세요."
                      : formattingCode
                        ? "코드 정리가 끝난 뒤 예제를 가져오세요."
                        : ""
            }
            close={closeShowcase}
            create={
              onSaveAs
                ? (candidate, title) => onSaveAs(candidate, title)
                : undefined
            }
            saveAsRecovery={saveAsRecovery}
            apply={(candidate, title) => {
              if (
                !canDesign ||
                pending ||
                current.current.codeDraft ||
                formattingCode
              )
                return;
              commit(() => candidate, `${title} 쇼케이스 불러오기`);
              patch({
                tool: "inputs",
                focused: false,
                previewInteractive: false,
                inputMode: "defaults",
              });
              runtimeControl.current?.restart();
              setShowcaseOpen(false);
              requestAnimationFrame(() => {
                showcaseButton.current?.focus();
                toolsContent.current?.scrollTo({ top: 0 });
              });
            }}
          />
        </Suspense>
      )}
      {gridOpen && canDesign && (
        <HtmlGridDialogSurface
          grids={data.grids}
          current={doc.layout}
          close={closeGrid}
          apply={(layout) => {
            commit((d) => ({ ...d, layout }), "제작 영역 변경");
            closeGrid();
          }}
        />
      )}
      {independentOpen && (
        <HtmlIndependentTrial
          doc={doc}
          close={() => {
            setIndependentOpen(false);
            requestAnimationFrame(() => independentButton.current?.focus());
          }}
        />
      )}
      {comparison && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) {
              setCompare(null);
              requestAnimationFrame(() => compareButton.current?.focus());
            }
          }}
        >
          <DialogContent className="hg-compare-dialog">
            <DialogHeader>
              <DialogTitle>{tr("시안 비교")}</DialogTitle>
              <DialogDescription>
                {tr("입력과 제작 영역을 포함한 문서 상태를 비교합니다.")}
              </DialogDescription>
            </DialogHeader>
            <label>
              {tr("이전 시안")}
              <select
                aria-label={tr("비교할 시안")}
                value={compare ?? 0}
                onChange={(e) => setCompare(Number(e.target.value))}
              >
                {session.history.slice(0, session.cursor).map((h, i) => (
                  <option key={h.doc.revision} value={i}>
                    {i + 1}. {h.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="hg-comparison">
              <div>
                <h3>{tr("이전 · {{value0}}", { value0: comparison.label })}</h3>
                <HtmlGraphicPreview
                  doc={comparison.doc}
                  step={comparison.doc.steps[0]?.id ?? "intro"}
                  label={tr("이전 시안 미리보기")}
                />
                <p>{layoutLabel(comparison.doc.layout)}</p>
              </div>
              <div>
                <h3>{tr("현재 작업본")}</h3>
                <HtmlGraphicPreview
                  doc={doc}
                  step={doc.steps[0]?.id ?? "intro"}
                  label={tr("현재 시안 미리보기")}
                />
                <p>{layoutLabel(doc.layout)}</p>
              </div>
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => {
                  setCompare(null);
                  requestAnimationFrame(() => compareButton.current?.focus());
                }}
              >
                {tr("닫기")}
              </Button>
              {canDesign && (
                <Button
                  onClick={() => {
                    commit(
                      () => structuredClone(comparison.doc),
                      "선택한 시안에서 이어가기",
                    );
                    setCompare(null);
                  }}
                >
                  {tr("이 시안에서 이어가기")}
                </Button>
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}

function HtmlImportLoading({ close }: { close: () => void }) {
  useLocale();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tr("외부 AI 코드 가져오기")}</DialogTitle>
          <DialogDescription role="status">
            {tr("가져오기 도구를 불러오는 중…")}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            {tr("취소")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function HtmlIndependentTrial({
  doc,
  close,
}: {
  doc: HtmlDocument;
  close: () => void;
}) {
  useLocale();
  const control = useRef<HtmlPreviewControl | null>(null);
  const [status, setStatus] = useState(initialHtmlPreview);
  const next = doc.steps[doc.steps.findIndex((s) => s.id === status.step) + 1];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="hg-independent-dialog">
        <DialogHeader>
          <DialogTitle>{tr("기본값으로 별도 실행")}</DialogTitle>
          <DialogDescription>
            {tr("원본 기본값으로 실행합니다. 개인 시험값은 제외합니다.")}
          </DialogDescription>
        </DialogHeader>
        <HtmlRuntimePreview
          doc={doc}
          data={doc.values}
          focused={false}
          guides
          control={control}
          onStatus={setStatus}
        />
        <p role="status">
          {status.error ||
            `${status.visible ? status.step : "퇴장"} · ${status.operation}`}
        </p>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={!status.instance || status.busy}
            onClick={() => control.current?.run("show")}
          >
            {tr("등장")}
          </Button>
          <Button
            variant="outline"
            disabled={!next || !status.instance || status.busy}
            onClick={() => control.current?.run("goto", { step: next?.id })}
          >
            {tr("다음")}
          </Button>
          <Button
            variant="outline"
            disabled={!status.instance || status.busy}
            onClick={() => control.current?.run("out")}
          >
            {tr("퇴장")}
          </Button>
          <Button
            variant="outline"
            disabled={!status.instance}
            onClick={() => control.current?.run("cut")}
          >
            {tr("즉시 숨김")}
          </Button>
          <Button onClick={close}>{tr("시험 닫기")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
