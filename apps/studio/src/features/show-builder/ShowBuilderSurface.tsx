import {
  type AdaptiveSlotLayout,
  buildShowStoryboardFromMaterial,
  generateSeededThemeTokens,
  SHOW_CORNER_STYLES,
  SHOW_EFFECT_META,
  SHOW_FORMAT_PROFILES,
  SHOW_MOOD_META,
  SHOW_PLUGIN_CATALOG,
  SHOW_ROLE_META,
  SHOW_SURFACE_EFFECTS,
  type ShowCornerStyle,
  type ShowCueDraft,
  type ShowFormatId,
  type ShowPluginId,
  type ShowRoleKey,
  type ShowSceneDraft,
  type ShowSurfaceEffect,
  type ShowThemeMood,
  type ShowThemeTokens,
  type ShowZoneRect,
  solveAdaptiveSlotLayout,
} from "@webcg/contracts";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookmarkPlus,
  Check,
  Dices,
  ExternalLink,
  Layers,
  LayoutTemplate,
  Palette,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wand2,
} from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import { type WorkDestination, WorkHeader } from "../../shell/WorkHeader";
import {
  ReferenceBackdropMenu,
  ReferenceMediaLayer,
} from "../preview-backdrop/ReferenceBackdropControls";
import { useReferenceBackdropMedia } from "../preview-backdrop/useReferenceBackdropMedia";
import {
  type CompiledShowPackagePlan,
  compileShowPackagePlan,
} from "./compile-show-package";
import { ShowBuilderPreviewCard } from "./ShowBuilderPreviewCard";
import "./show-builder.css";

export type BuiltPackageAsset = {
  id: string;
  title: string;
  kind: "native" | "html";
  roleOrPlugin: string;
  editHref?: string;
  promotedId?: string;
};

export type BuiltShowPackageResult = {
  showTitle: string;
  cuesheetId?: string;
  cuesheetHref?: string;
  playoutProjectId?: string;
  playoutHref?: string;
  cueCount: number;
  assets: BuiltPackageAsset[];
  warnings: string[];
  mode: "connected" | "reference";
};

export type ShowBuilderSurfaceProps = {
  parents: WorkDestination[];
  mode: "connected" | "reference";
  programs?: Array<{ id: string; title: string }>;
  selectedProgramId?: string;
  onSelectProgram?: (programId: string) => void;
  canBuild?: boolean;
  onBuildPackage: (
    plan: CompiledShowPackagePlan,
  ) => Promise<BuiltShowPackageResult>;
  onPromoteAsset?: (asset: BuiltPackageAsset) => Promise<string | null>;
  onOpenHref?: (href: string) => void;
};

type WizardStep = 1 | 2 | 3 | 4;

const FORMAT_ORDER: ShowFormatId[] = [
  "explainer",
  "news",
  "variety",
  "gaming-sports",
];

const MOOD_ORDER: ShowThemeMood[] = ["news", "pastel", "gaming", "variety"];

const ROLE_ORDER: ShowRoleKey[] = [
  "chapter",
  "fact-tip",
  "lower-third",
  "quote",
  "alert",
];

const CORNER_LABELS: Record<ShowCornerStyle, string> = {
  sharp: "각진 (2px)",
  soft: "부드러운 (8px)",
  rounded: "라운드 (14px)",
};

const QUICK_ZONE_PRESETS: Array<{
  id: string;
  label: string;
  rect: ShowZoneRect;
}> = [
  {
    id: "lower-strap",
    label: "하단 가로 띠",
    rect: { x: 0.05, y: 0.78, width: 0.62, height: 0.14 },
  },
  {
    id: "right-card",
    label: "우측 세로 팁 카드",
    rect: { x: 0.61, y: 0.14, width: 0.34, height: 0.64 },
  },
  {
    id: "top-left-badge",
    label: "좌측 상단 챕터",
    rect: { x: 0.05, y: 0.07, width: 0.42, height: 0.11 },
  },
  {
    id: "center-wide",
    label: "중앙 와이드 인용",
    rect: { x: 0.16, y: 0.32, width: 0.68, height: 0.32 },
  },
];

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function ShowBuilderSurface({
  parents,
  mode,
  programs = [],
  selectedProgramId = "",
  onSelectProgram,
  canBuild = true,
  onBuildPackage,
  onPromoteAsset,
  onOpenHref,
}: ShowBuilderSurfaceProps) {
  useLocale();

  const initialFormat: ShowFormatId = "explainer";
  const initialProfile = SHOW_FORMAT_PROFILES[initialFormat];

  // --- Tier 1: Builder In-Memory State (Zero DB pollution during exploration) ---
  const [step, setStep] = useState<WizardStep>(1);
  const [formatId, setFormatId] = useState<ShowFormatId>(initialFormat);
  const [showTitle, setShowTitle] = useState<string>(
    initialProfile.sampleTitle,
  );
  const [scriptText, setScriptText] = useState<string>(
    initialProfile.sampleScript,
  );
  const [researchText, setResearchText] = useState<string>(
    initialProfile.sampleResearch,
  );
  const [selectedPlugins, setSelectedPlugins] = useState<ShowPluginId[]>([
    ...initialProfile.recommendedPlugins,
  ]);

  // Stage 2: Editable Scenes & Role-Tagged Cue Cards
  const [scenes, setScenes] = useState<ShowSceneDraft[]>(
    () =>
      buildShowStoryboardFromMaterial({
        formatId: initialFormat,
        script: initialProfile.sampleScript,
        research: initialProfile.sampleResearch,
        showTitle: initialProfile.sampleTitle,
      }).scenes,
  );

  // Stage 3: Controlled Theme & Effect Randomizer
  const [mood, setMood] = useState<ShowThemeMood>(initialProfile.defaultMood);
  const [paletteSeed, setPaletteSeed] = useState<number>(0);
  const [effect, setEffect] = useState<ShowSurfaceEffect>(
    initialProfile.defaultEffect,
  );
  const [corner, setCorner] = useState<ShowCornerStyle>(
    initialProfile.defaultCorner,
  );
  const [previewRole, setPreviewRole] = useState<ShowRoleKey>("fact-tip");

  // Stage 4: Adaptive Slot Layout Zones & Build Execution
  const [zones, setZones] = useState<Record<ShowRoleKey, ShowZoneRect>>(() => ({
    ...initialProfile.defaultZones,
  }));
  const [layoutRole, setLayoutRole] = useState<ShowRoleKey>("fact-tip");
  const [preferNative, setPreferNative] = useState<boolean>(true);
  const [building, setBuilding] = useState<boolean>(false);
  const [buildError, setBuildError] = useState<string>("");
  const [builtResult, setBuiltResult] = useState<BuiltShowPackageResult | null>(
    null,
  );
  const [promotingId, setPromotingId] = useState<string>("");

  const backdrop = useReferenceBackdropMedia();
  const stageRef = useRef<HTMLElement>(null);

  const theme: ShowThemeTokens = useMemo(
    () =>
      generateSeededThemeTokens({
        mood,
        paletteSeed,
        effect,
        corner,
      }),
    [mood, paletteSeed, effect, corner],
  );

  const currentProfile = SHOW_FORMAT_PROFILES[formatId];

  // Aggregate live Role deduplication counts and representative cues from Stage 2
  const roleStats = useMemo(() => {
    const counts: Record<ShowRoleKey, number> = {
      chapter: 0,
      "fact-tip": 0,
      "lower-third": 0,
      quote: 0,
      alert: 0,
    };
    const samples: Partial<
      Record<
        ShowRoleKey,
        { badge: string; headline: string; body: string; source: string }
      >
    > = {};
    const maxHeadline: Record<ShowRoleKey, number> = {
      chapter: 18,
      "fact-tip": 22,
      "lower-third": 18,
      quote: 24,
      alert: 22,
    };
    const maxBody: Record<ShowRoleKey, number> = {
      chapter: 32,
      "fact-tip": 64,
      "lower-third": 36,
      quote: 48,
      alert: 44,
    };
    let totalCues = 0;
    for (const scene of scenes) {
      for (const cue of scene.cues) {
        totalCues += 1;
        counts[cue.role] += 1;
        if (!samples[cue.role]) {
          samples[cue.role] = {
            badge: cue.badge || SHOW_ROLE_META[cue.role].defaultBadge,
            headline: cue.headline,
            body: cue.body,
            source: cue.source,
          };
        }
        maxHeadline[cue.role] = Math.max(
          maxHeadline[cue.role],
          cue.headline.length,
        );
        maxBody[cue.role] = Math.max(maxBody[cue.role], cue.body.length);
      }
    }
    const activeRoles = ROLE_ORDER.filter((r) => counts[r] > 0);
    return {
      counts,
      samples,
      maxHeadline,
      maxBody,
      totalCues,
      activeRoles: activeRoles.length
        ? activeRoles
        : currentProfile.activeRoles,
    };
  }, [scenes, currentProfile.activeRoles]);

  const compiledPlan = useMemo(
    () =>
      compileShowPackagePlan({
        showTitle,
        formatId,
        scenes,
        theme,
        zones,
        selectedPlugins,
        preferNative,
      }),
    [showTitle, formatId, scenes, theme, zones, selectedPlugins, preferNative],
  );

  // Helper to get sample text for any Role in Stage 3 / Stage 4 preview
  const getRoleSample = useCallback(
    (role: ShowRoleKey) =>
      roleStats.samples[role] ?? {
        badge: SHOW_ROLE_META[role].defaultBadge,
        headline: `${showTitle || currentProfile.name} · ${SHOW_ROLE_META[role].label}`,
        body: SHOW_ROLE_META[role].description,
        source: showTitle || currentProfile.name,
      },
    [roleStats.samples, showTitle, currentProfile.name],
  );

  // Stage 3 solved preview layout
  const stage3Layout: AdaptiveSlotLayout = useMemo(() => {
    const sample = getRoleSample(previewRole);
    return solveAdaptiveSlotLayout({
      zone: zones[previewRole],
      role: previewRole,
      maxHeadlineChars: roleStats.maxHeadline[previewRole],
      maxBodyChars: roleStats.maxBody[previewRole],
      hasBody: Boolean(sample.body.trim()),
      hasSource: Boolean(sample.source.trim()),
    });
  }, [
    zones,
    previewRole,
    roleStats.maxHeadline,
    roleStats.maxBody,
    getRoleSample,
  ]);

  // Stage 4 solved interactive layout
  const stage4Layout: AdaptiveSlotLayout = useMemo(() => {
    const sample = getRoleSample(layoutRole);
    return solveAdaptiveSlotLayout({
      zone: zones[layoutRole],
      role: layoutRole,
      maxHeadlineChars: roleStats.maxHeadline[layoutRole],
      maxBodyChars: roleStats.maxBody[layoutRole],
      hasBody: Boolean(sample.body.trim()),
      hasSource: Boolean(sample.source.trim()),
    });
  }, [
    zones,
    layoutRole,
    roleStats.maxHeadline,
    roleStats.maxBody,
    getRoleSample,
  ]);

  // --- Stage 1 Actions ---
  const handleSelectFormat = (nextFormat: ShowFormatId, loadSample = false) => {
    const nextProfile = SHOW_FORMAT_PROFILES[nextFormat];
    setFormatId(nextFormat);
    setMood(nextProfile.defaultMood);
    setEffect(nextProfile.defaultEffect);
    setCorner(nextProfile.defaultCorner);
    setZones({ ...nextProfile.defaultZones });
    setSelectedPlugins([...nextProfile.recommendedPlugins]);
    setBuiltResult(null);
    if (loadSample) {
      setShowTitle(nextProfile.sampleTitle);
      setScriptText(nextProfile.sampleScript);
      setResearchText(nextProfile.sampleResearch);
      const nextScenes = buildShowStoryboardFromMaterial({
        formatId: nextFormat,
        script: nextProfile.sampleScript,
        research: nextProfile.sampleResearch,
        showTitle: nextProfile.sampleTitle,
      }).scenes;
      setScenes(nextScenes);
    }
  };

  const togglePlugin = (pluginId: ShowPluginId) => {
    setSelectedPlugins((prev) =>
      prev.includes(pluginId)
        ? prev.filter((id) => id !== pluginId)
        : [...prev, pluginId],
    );
  };

  const runScriptSplitToStage2 = () => {
    const nextScenes = buildShowStoryboardFromMaterial({
      formatId,
      script: scriptText,
      research: researchText,
      showTitle,
    }).scenes;
    setScenes(nextScenes);
    setBuiltResult(null);
    const allRoles = nextScenes.flatMap((s) => s.cues.map((c) => c.role));
    const preferredRole: ShowRoleKey = allRoles.includes("fact-tip")
      ? "fact-tip"
      : allRoles.includes("lower-third")
        ? "lower-third"
        : (allRoles[0] ?? "fact-tip");
    setPreviewRole(preferredRole);
    setLayoutRole(preferredRole);
    setStep(2);
  };

  // --- Stage 2 Scene & Cue CRUD Actions ---
  const updateSceneTitle = (sceneId: string, title: string) => {
    setScenes((prev) =>
      prev.map((s) => (s.id === sceneId ? { ...s, title } : s)),
    );
  };

  const addScene = () => {
    const nextNum = scenes.length + 1;
    const newSceneId = `scene-${Date.now()}-${nextNum}`;
    setScenes((prev) => [
      ...prev,
      {
        id: newSceneId,
        title: `장면 ${nextNum}`,
        cues: [
          {
            id: `cue-${Date.now()}-1`,
            role: "fact-tip",
            badge: SHOW_ROLE_META["fact-tip"].defaultBadge,
            headline: "새 자막 제목을 입력하세요",
            body: "핵심 설명이나 데이터 수치를 1~2줄로 입력하세요.",
            source: showTitle,
            sourceQuote: "",
          },
        ],
      },
    ]);
  };

  const deleteScene = (sceneId: string) => {
    setScenes((prev) =>
      prev.length > 1 ? prev.filter((s) => s.id !== sceneId) : prev,
    );
  };

  const addCueToScene = (sceneId: string, role: ShowRoleKey = "fact-tip") => {
    const newCue: ShowCueDraft = {
      id: `cue-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      role,
      badge: SHOW_ROLE_META[role].defaultBadge,
      headline: "새 자막 항목",
      body: "",
      source: showTitle,
      sourceQuote: "",
    };
    setScenes((prev) =>
      prev.map((s) =>
        s.id === sceneId ? { ...s, cues: [...s.cues, newCue] } : s,
      ),
    );
  };

  const updateCue = (
    sceneId: string,
    cueId: string,
    patch: Partial<ShowCueDraft>,
  ) => {
    setScenes((prev) =>
      prev.map((s) =>
        s.id === sceneId
          ? {
              ...s,
              cues: s.cues.map((c) =>
                c.id === cueId ? { ...c, ...patch } : c,
              ),
            }
          : s,
      ),
    );
  };

  const deleteCue = (sceneId: string, cueId: string) => {
    setScenes((prev) =>
      prev.map((s) =>
        s.id === sceneId
          ? { ...s, cues: s.cues.filter((c) => c.id !== cueId) }
          : s,
      ),
    );
  };

  const moveCue = (sceneId: string, cueId: string, dir: -1 | 1) => {
    setScenes((prev) =>
      prev.map((s) => {
        if (s.id !== sceneId) return s;
        const idx = s.cues.findIndex((c) => c.id === cueId);
        const nextIdx = idx + dir;
        if (idx < 0 || nextIdx < 0 || nextIdx >= s.cues.length) return s;
        const nextCues = [...s.cues];
        const [moved] = nextCues.splice(idx, 1);
        if (moved) nextCues.splice(nextIdx, 0, moved);
        return { ...s, cues: nextCues };
      }),
    );
  };

  // --- Stage 3 Randomizer Actions ---
  const shufflePalette = () => setPaletteSeed((s) => s + 1);

  const randomizeEffect = () => {
    const idx = SHOW_SURFACE_EFFECTS.indexOf(effect);
    const next = SHOW_SURFACE_EFFECTS[(idx + 1) % SHOW_SURFACE_EFFECTS.length];
    if (next) setEffect(next);
  };

  const randomizeAllTheme = () => {
    const nextSeed = paletteSeed + 1 + Math.floor(Math.random() * 3);
    const nextEffect =
      SHOW_SURFACE_EFFECTS[nextSeed % SHOW_SURFACE_EFFECTS.length] ?? "solid";
    const nextCorner =
      SHOW_CORNER_STYLES[nextSeed % SHOW_CORNER_STYLES.length] ?? "soft";
    setPaletteSeed(nextSeed);
    setEffect(nextEffect);
    setCorner(nextCorner);
  };

  // --- Stage 4 Interactive Pointer Drag & Resize ---
  const updateZone = useCallback(
    (role: ShowRoleKey, patch: Partial<ShowZoneRect>) => {
      setZones((prev) => {
        const cur = prev[role];
        const width = round3(clamp(patch.width ?? cur.width, 0.16, 0.92));
        const height = round3(clamp(patch.height ?? cur.height, 0.08, 0.8));
        const x = round3(clamp(patch.x ?? cur.x, 0.02, 1 - width - 0.02));
        const y = round3(clamp(patch.y ?? cur.y, 0.02, 1 - height - 0.02));
        return {
          ...prev,
          [role]: { x, y, width, height },
        };
      });
    },
    [],
  );

  const startZoneDrag = (
    event: ReactPointerEvent<HTMLElement>,
    action: "move" | "e" | "s" | "se",
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const startX = event.clientX;
    const startY = event.clientY;
    const origin = zones[layoutRole];

    const onMove = (moveEvent: PointerEvent) => {
      const dx = (moveEvent.clientX - startX) / rect.width;
      const dy = (moveEvent.clientY - startY) / rect.height;

      if (action === "move") {
        updateZone(layoutRole, { x: origin.x + dx, y: origin.y + dy });
      } else if (action === "e") {
        updateZone(layoutRole, { width: origin.width + dx });
      } else if (action === "s") {
        updateZone(layoutRole, { height: origin.height + dy });
      } else {
        updateZone(layoutRole, {
          width: origin.width + dx,
          height: origin.height + dy,
        });
      }
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // --- Build Package Execution ---
  const handleBuild = async () => {
    if (building || !canBuild) return;
    setBuilding(true);
    setBuildError("");
    try {
      const result = await onBuildPackage(compiledPlan);
      setBuiltResult(result);
    } catch (err) {
      setBuildError(
        err instanceof Error
          ? err.message
          : tr("쇼 패키지를 생성하지 못했습니다."),
      );
    } finally {
      setBuilding(false);
    }
  };

  const handlePromoteBuiltAsset = async (asset: BuiltPackageAsset) => {
    if (!onPromoteAsset || promotingId) return;
    setPromotingId(asset.id);
    try {
      const promotedId = await onPromoteAsset(asset);
      if (promotedId) {
        setBuiltResult((prev) =>
          prev
            ? {
                ...prev,
                assets: prev.assets.map((item) =>
                  item.id === asset.id ? { ...item, promotedId } : item,
                ),
              }
            : prev,
        );
      }
    } finally {
      setPromotingId("");
    }
  };

  const currentZone = zones[layoutRole];

  return (
    <section className="sb-shell" aria-label={tr("AI 쇼 빌더")}>
      <WorkHeader parents={parents} title={tr("AI 쇼 빌더")}>
        <span className="work-revision">
          {mode === "reference"
            ? tr("4단계 패키지 미리보기 모드")
            : tr("대본 분할 · 테마 랜덤 · 지능형 레이아웃")}
        </span>
        {programs.length > 0 && onSelectProgram && (
          <select
            className="sb-select"
            aria-label={tr("대상 프로그램 선택")}
            value={selectedProgramId}
            onChange={(e) => onSelectProgram(e.target.value)}
          >
            <option value="">{tr("프로그램 미지정 (공용)")}</option>
            {programs.map((prog) => (
              <option key={prog.id} value={prog.id}>
                {prog.title}
              </option>
            ))}
          </select>
        )}
      </WorkHeader>

      {/* Top 4-Stage Progressive Stepper */}
      <nav className="sb-stepper" aria-label={tr("쇼 빌더 진행 단계")}>
        <ol className="sb-stepper-list">
          {(
            [
              { n: 1 as WizardStep, label: tr("형식 · 플러그인 · 자료") },
              { n: 2 as WizardStep, label: tr("장면별 큐시트 편집") },
              { n: 3 as WizardStep, label: tr("테마 · 질감 랜덤") },
              { n: 4 as WizardStep, label: tr("지능형 레이아웃 · 생성") },
            ] as const
          ).map((item) => (
            <li key={item.n}>
              <button
                type="button"
                className="sb-step-btn"
                data-active={step === item.n}
                data-done={step > item.n}
                aria-current={step === item.n ? "step" : undefined}
                onClick={() => setStep(item.n)}
              >
                <span className="sb-step-num">
                  {step > item.n ? <Check size={12} /> : item.n}
                </span>
                <span>{item.label}</span>
              </button>
            </li>
          ))}
        </ol>
        <div className="sb-stepper-meta">
          <span>
            {tr("장면 {{value0}}개 · 큐 {{value1}}개", {
              value0: scenes.length,
              value1: roleStats.totalCues,
            })}
          </span>
          <span>·</span>
          <span>
            {tr("역할 마스터 {{value0}}개", {
              value0: compiledPlan.roleMasters.length,
            })}
            {selectedPlugins.length > 0 &&
              tr(" + 플러그인 {{value0}}개", {
                value0: selectedPlugins.length,
              })}
          </span>
        </div>
      </nav>

      {/* =================================================================
          STAGE 1: Program Format Profile + Real-Time Plugins + Script Input
         ================================================================= */}
      {step === 1 && (
        <div className="sb-body" data-stage="1">
          <div className="sb-stage-header">
            <div>
              <h2>{tr("1단계 · 방송 형식과 대본·자료 준비")}</h2>
              <p>
                {tr(
                  "프로그램 성격을 고르면 전체 문맥·추천 역할·실시간 HTML 플러그인이 자동으로 잡힙니다. 긴 대본과 자료조사를 그대로 붙여넣으세요.",
                )}
              </p>
            </div>
            <div className="sb-stage-actions">
              <Button
                type="button"
                variant="outline"
                onClick={() => handleSelectFormat(formatId, true)}
              >
                <Sparkles size={15} />
                {tr("현재 형식 샘플 불러오기")}
              </Button>
              <Button type="button" onClick={runScriptSplitToStage2}>
                <Wand2 size={15} />
                {tr("장면·큐시트로 분할하기")}
                <ArrowRight size={15} />
              </Button>
            </div>
          </div>

          <div className="sb-grid-2">
            {/* Left: Format Profile & HTML Plugins */}
            <div className="sb-panel">
              <div className="sb-field">
                <label htmlFor="sb-show-title">
                  {tr("방송 회차 / 패키지 제목")}
                </label>
                <Input
                  id="sb-show-title"
                  value={showTitle}
                  onChange={(e) => setShowTitle(e.target.value)}
                  placeholder={tr("예: 코스모스 랩 · 블랙홀과 시간 지연")}
                />
              </div>

              <div className="sb-panel-title">
                <h3>{tr("프로그램 형식 프로필")}</h3>
                <span>{tr("4가지 방송 프리셋")}</span>
              </div>
              <fieldset
                className="sb-format-grid sb-fieldset-reset"
                aria-label={tr("프로그램 형식 선택")}
              >
                {FORMAT_ORDER.map((id) => {
                  const profile = SHOW_FORMAT_PROFILES[id];
                  const selected = formatId === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      className="sb-format-card"
                      aria-pressed={selected}
                      data-selected={selected}
                      onClick={() => handleSelectFormat(id, false)}
                    >
                      <strong>{tr(profile.name)}</strong>
                      <small>{tr(profile.tagline)}</small>
                      <p>{tr(profile.description)}</p>
                    </button>
                  );
                })}
              </fieldset>

              <div className="sb-panel-title">
                <h3>{tr("실시간 데이터 HTML 플러그인 (선택)")}</h3>
                <span>
                  {tr("{{value0}}개 선택됨", {
                    value0: selectedPlugins.length,
                  })}
                </span>
              </div>
              <div className="sb-plugin-list">
                {SHOW_PLUGIN_CATALOG.map((plugin) => {
                  const active = selectedPlugins.includes(plugin.id);
                  const recommended = plugin.recommendedFor.includes(formatId);
                  return (
                    <button
                      key={plugin.id}
                      type="button"
                      className="sb-plugin-chip"
                      aria-pressed={active}
                      data-selected={active}
                      onClick={() => togglePlugin(plugin.id)}
                    >
                      <div className="sb-plugin-chip-head">
                        <strong>{tr(plugin.title)}</strong>
                        <span
                          className="sb-plugin-tag"
                          data-recommended={recommended}
                        >
                          {recommended ? tr("추천") : plugin.category}
                        </span>
                      </div>
                      <span>{tr(plugin.description)}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Right: Long Script + Separate Research Data */}
            <div className="sb-panel">
              <div className="sb-field">
                <label htmlFor="sb-script-input">
                  <span>
                    {tr("방송 대본 (장문 · 챕터 마크다운/빈 줄 구분 지원)")}
                  </span>
                  <small>
                    {tr("{{value0}}자", { value0: scriptText.length })}
                  </small>
                </label>
                <textarea
                  id="sb-script-input"
                  className="sb-textarea"
                  value={scriptText}
                  onChange={(e) => setScriptText(e.target.value)}
                  placeholder={tr(
                    "[오프닝] 또는 ## 챕터 제목으로 단락을 나누어 대본을 붙여넣으면 장면별로 자동 분할됩니다.",
                  )}
                />
              </div>

              <div className="sb-field">
                <label htmlFor="sb-research-input">
                  <span>{tr("자료조사 · 수치 · 출처 메모 (선택)")}</span>
                  <small>
                    {tr("{{value0}}줄", {
                      value0: researchText
                        .split(/\r?\n/)
                        .filter((l) => l.trim()).length,
                    })}
                  </small>
                </label>
                <textarea
                  id="sb-research-input"
                  className="sb-textarea sb-textarea--research"
                  value={researchText}
                  onChange={(e) => setResearchText(e.target.value)}
                  placeholder={tr(
                    "예: 사건의 지평선: 빛조차 탈출할 수 없는 중력 경계 (출처: NASA)",
                  )}
                />
              </div>

              <div className="sb-hygiene-note">
                <strong>{tr("어떻게 분할되나요?")}</strong>{" "}
                {tr(
                  "대본을 1차로 장면(Scene) 단위로 나눈 뒤, 각 장면에 겹치는 참고 자료를 매칭해 챕터·팁·로어서드·인용·알림 역할로 분류합니다. 다음 단계에서 모든 자막 문구를 자유롭게 수정·추가·삭제할 수 있습니다.",
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =================================================================
          STAGE 2: Scene & Role-Tagged Cue Sheet Pre-Edit Gate
         ================================================================= */}
      {step === 2 && (
        <div className="sb-body" data-stage="2">
          <div className="sb-stage-header">
            <div>
              <h2>{tr("2단계 · 장면별 추천 큐시트 사전 편집")}</h2>
              <p>
                {tr(
                  "그래픽을 생성하기 전에 장면별 자막 문구, 역할, 순서를 자유롭게 다듬으세요. 이 단계에서는 아직 라이브러리에 아무 파일도 저장되지 않습니다.",
                )}
              </p>
            </div>
            <div className="sb-stage-actions">
              <Button
                type="button"
                variant="outline"
                onClick={() => setStep(1)}
              >
                <ArrowLeft size={15} />
                {tr("1단계 대본으로")}
              </Button>
              <Button type="button" onClick={() => setStep(3)}>
                <Palette size={15} />
                {tr("3단계 테마·질감 꾸미기")}
                <ArrowRight size={15} />
              </Button>
            </div>
          </div>

          <div className="sb-grid-editor">
            {/* Left: Editable Scenes & Cues */}
            <div className="sb-scene-stack">
              {scenes.map((scene, sceneIdx) => (
                <article
                  key={scene.id}
                  className="sb-scene-card"
                  data-scene-index={sceneIdx}
                >
                  <div className="sb-scene-head">
                    <span className="sb-scene-index">
                      S{String(sceneIdx + 1).padStart(2, "0")}
                    </span>
                    <Input
                      className="sb-scene-title-input"
                      aria-label={tr("장면 {{value0}} 제목", {
                        value0: sceneIdx + 1,
                      })}
                      value={scene.title}
                      onChange={(e) =>
                        updateSceneTitle(scene.id, e.target.value)
                      }
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => addCueToScene(scene.id)}
                    >
                      <Plus size={14} />
                      {tr("자막 큐 추가")}
                    </Button>
                    {scenes.length > 1 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={tr("장면 삭제")}
                        onClick={() => deleteScene(scene.id)}
                      >
                        <Trash2 size={14} />
                      </Button>
                    )}
                  </div>

                  <div className="sb-cue-list">
                    {scene.cues.map((cue, cueIdx) => (
                      <div
                        key={cue.id}
                        className="sb-cue-row"
                        data-cue-role={cue.role}
                      >
                        <div className="sb-cue-row-top">
                          <select
                            className="sb-select"
                            aria-label={tr("자막 역할 선택")}
                            value={cue.role}
                            onChange={(e) => {
                              const nextRole = e.target.value as ShowRoleKey;
                              updateCue(scene.id, cue.id, {
                                role: nextRole,
                                badge: SHOW_ROLE_META[nextRole].defaultBadge,
                              });
                            }}
                          >
                            {ROLE_ORDER.map((r) => (
                              <option key={r} value={r}>
                                {tr(SHOW_ROLE_META[r].label)}
                              </option>
                            ))}
                          </select>

                          <div className="sb-cue-row-controls">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              aria-label={tr("위로 이동")}
                              disabled={cueIdx === 0}
                              onClick={() => moveCue(scene.id, cue.id, -1)}
                            >
                              <ArrowUp size={14} />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              aria-label={tr("아래로 이동")}
                              disabled={cueIdx === scene.cues.length - 1}
                              onClick={() => moveCue(scene.id, cue.id, 1)}
                            >
                              <ArrowDown size={14} />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              aria-label={tr("큐 삭제")}
                              onClick={() => deleteCue(scene.id, cue.id)}
                            >
                              <Trash2 size={14} />
                            </Button>
                          </div>
                        </div>

                        <div className="sb-cue-fields">
                          <Input
                            aria-label={tr("배지 문구")}
                            placeholder={tr("배지")}
                            value={cue.badge}
                            onChange={(e) =>
                              updateCue(scene.id, cue.id, {
                                badge: e.target.value,
                              })
                            }
                          />
                          <Input
                            aria-label={tr("핵심 제목")}
                            placeholder={tr("핵심 제목")}
                            value={cue.headline}
                            onChange={(e) =>
                              updateCue(scene.id, cue.id, {
                                headline: e.target.value,
                              })
                            }
                          />
                          <Input
                            className="sb-cue-fields-full"
                            aria-label={tr("보조 설명")}
                            placeholder={tr("보조 설명 · 핵심 수치 (선택)")}
                            value={cue.body}
                            onChange={(e) =>
                              updateCue(scene.id, cue.id, {
                                body: e.target.value,
                              })
                            }
                          />
                          <Input
                            className="sb-cue-fields-full"
                            aria-label={tr("출처 · 하단 바")}
                            placeholder={tr("출처 또는 회차 정보 (선택)")}
                            value={cue.source}
                            onChange={(e) =>
                              updateCue(scene.id, cue.id, {
                                source: e.target.value,
                              })
                            }
                          />
                        </div>

                        {cue.sourceQuote && (
                          <p className="sb-cue-source-quote">
                            {tr("근거 문장")}: {cue.sourceQuote}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </article>
              ))}

              <Button type="button" variant="outline" onClick={addScene}>
                <Plus size={15} />
                {tr("새 장면 추가")}
              </Button>
            </div>

            {/* Right: Sticky Deduplication & Master Reuse Summary */}
            <aside className="sb-panel sb-sticky-panel">
              <div className="sb-panel-title">
                <h3>{tr("자동 재사용 역할 마스터")}</h3>
                <span>
                  {tr("큐 {{value0}}개 → 마스터 {{value1}}개", {
                    value0: roleStats.totalCues,
                    value1: compiledPlan.roleMasters.length,
                  })}
                </span>
              </div>

              <div className="sb-role-summary-list">
                {ROLE_ORDER.map((role) => {
                  const count = roleStats.counts[role];
                  if (count === 0) return null;
                  return (
                    <div key={role} className="sb-role-summary-item">
                      <div>
                        <strong>{tr(SHOW_ROLE_META[role].label)}</strong>
                        <small>{tr(SHOW_ROLE_META[role].description)}</small>
                      </div>
                      <span className="sb-count-pill">
                        {tr("{{value0}}회 재사용", { value0: count })}
                      </span>
                    </div>
                  );
                })}
              </div>

              {selectedPlugins.length > 0 && (
                <div className="sb-hygiene-note">
                  <strong>{tr("선택된 실시간 HTML 플러그인")}</strong>:{" "}
                  {selectedPlugins
                    .map((id) =>
                      tr(
                        SHOW_PLUGIN_CATALOG.find((p) => p.id === id)?.title ??
                          id,
                      ),
                    )
                    .join(", ")}
                </div>
              )}

              <Button type="button" onClick={() => setStep(3)}>
                {tr("다음: 테마 & 질감 꾸미기")}
                <ArrowRight size={15} />
              </Button>
            </aside>
          </div>
        </div>
      )}

      {/* =================================================================
          STAGE 3: Controlled Mood Theme & Seeded Effect Randomizer
         ================================================================= */}
      {step === 3 && (
        <div className="sb-body" data-stage="3">
          <div className="sb-stage-header">
            <div>
              <h2>{tr("3단계 · 그래픽 무드 테마 & 제어된 랜덤마이저")}</h2>
              <p>
                {tr(
                  "방송 분위기에 맞는 기본 무드를 고른 뒤, 팔레트·그라데이션·글래스 블러(Blur)·모서리를 자유롭게 섞어보세요. 모든 조합은 WCAG 4.5:1 이상 고대비를 보장합니다.",
                )}
              </p>
            </div>
            <div className="sb-stage-actions">
              <Button
                type="button"
                variant="outline"
                onClick={() => setStep(2)}
              >
                <ArrowLeft size={15} />
                {tr("2단계 큐시트로")}
              </Button>
              <Button type="button" onClick={() => setStep(4)}>
                <LayoutTemplate size={15} />
                {tr("4단계 지능형 레이아웃 배치")}
                <ArrowRight size={15} />
              </Button>
            </div>
          </div>

          <div className="sb-grid-preview">
            {/* Left: Controlled Theme & Effect Randomizer */}
            <div className="sb-panel">
              <div className="sb-panel-title">
                <h3>{tr("기본 무드 패밀리")}</h3>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={randomizeAllTheme}
                >
                  <Dices size={14} />
                  {tr("전체 스타일 믹스")}
                </Button>
              </div>

              <fieldset
                className="sb-mood-grid sb-fieldset-reset"
                aria-label={tr("무드 패밀리 선택")}
              >
                {MOOD_ORDER.map((m) => {
                  const meta = SHOW_MOOD_META[m];
                  const active = mood === m;
                  return (
                    <button
                      key={m}
                      type="button"
                      className="sb-mood-btn"
                      aria-pressed={active}
                      data-selected={active}
                      onClick={() => setMood(m)}
                    >
                      <div>
                        <strong>{tr(meta.label)}</strong>
                        <span>{tr(meta.subtitle)}</span>
                      </div>
                    </button>
                  );
                })}
              </fieldset>

              <div className="sb-panel-title">
                <h3>{tr("색상 팔레트 셔플")}</h3>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={shufflePalette}
                >
                  <Dices size={14} />
                  {tr("팔레트 셔플")}
                </Button>
              </div>

              <div className="sb-token-telemetry">
                <fieldset
                  className="sb-swatch-row sb-fieldset-reset"
                  aria-label={tr("현재 팔레트 색상")}
                >
                  <span
                    className="sb-swatch"
                    style={{ background: theme.surfaceBg }}
                    title={theme.surfaceBg}
                  />
                  <span
                    className="sb-swatch"
                    style={{ background: theme.surfaceBgAlt }}
                    title={theme.surfaceBgAlt}
                  />
                  <span
                    className="sb-swatch"
                    style={{ background: theme.accent }}
                    title={theme.accent}
                  />
                  <span
                    className="sb-swatch"
                    style={{ background: theme.accentSecondary }}
                    title={theme.accentSecondary}
                  />
                </fieldset>
                <span className="sb-telemetry-chip">
                  <ShieldCheck size={14} />
                  {tr("대비 {{value0}}:1 · 안전", {
                    value0: theme.contrastRatio,
                  })}
                </span>
                <span className="sb-telemetry-chip">
                  Seed #{theme.paletteSeed}
                </span>
              </div>

              <div className="sb-panel-title">
                <h3>{tr("표면 질감 효과 (Blur · 그라데이션)")}</h3>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={randomizeEffect}
                >
                  <Dices size={14} />
                  {tr("질감 랜덤")}
                </Button>
              </div>
              <div className="sb-segmented">
                {SHOW_SURFACE_EFFECTS.map((eff) => (
                  <Button
                    key={eff}
                    type="button"
                    size="sm"
                    variant={effect === eff ? "default" : "outline"}
                    onClick={() => setEffect(eff)}
                  >
                    {tr(SHOW_EFFECT_META[eff].label)}
                  </Button>
                ))}
              </div>
              <p className="sb-cue-source-quote">
                {tr(SHOW_EFFECT_META[effect].description)}
              </p>

              <div className="sb-panel-title">
                <h3>{tr("모서리 곡률")}</h3>
                <span>
                  {mood === "news"
                    ? tr("뉴스 무드는 2px 각진 프레임 유지")
                    : `${theme.radiusPx}px`}
                </span>
              </div>
              <div className="sb-segmented">
                {SHOW_CORNER_STYLES.map((c) => (
                  <Button
                    key={c}
                    type="button"
                    size="sm"
                    variant={corner === c ? "default" : "outline"}
                    disabled={mood === "news" && c !== "sharp"}
                    onClick={() => setCorner(c)}
                  >
                    {tr(CORNER_LABELS[c])}
                  </Button>
                ))}
              </div>
            </div>

            {/* Right: Live 16:9 Stage Preview across Role Archetypes */}
            <div className="sb-stage-wrap">
              <div className="sb-stage-toolbar">
                <div
                  className="sb-segmented"
                  role="tablist"
                  aria-label={tr("미리볼 역할 선택")}
                >
                  {roleStats.activeRoles.map((r) => (
                    <Button
                      key={r}
                      type="button"
                      size="sm"
                      role="tab"
                      aria-selected={previewRole === r}
                      variant={previewRole === r ? "default" : "outline"}
                      onClick={() => setPreviewRole(r)}
                    >
                      {tr(SHOW_ROLE_META[r].label)}
                    </Button>
                  ))}
                </div>
                <ReferenceBackdropMenu
                  media={backdrop.state}
                  onSelectFile={(file) => void backdrop.selectMediaFile(file)}
                  onStartCamera={(id) => backdrop.startCamera(id)}
                  onClear={backdrop.clearBackdrop}
                  onRefreshDevices={backdrop.refreshDevices}
                  buttonLabel={tr("배경 영상/사진")}
                  ariaLabel={tr("미리보기 배경 미디어 선택")}
                />
              </div>

              <section
                className="sb-stage-frame"
                aria-label={tr("테마 실시간 16:9 프리뷰")}
              >
                <ReferenceMediaLayer
                  state={backdrop.state}
                  className="sb-stage-backdrop-media"
                  alt={tr("방송 화면 배경")}
                />
                <div className="sb-stage-safe-guide">
                  <span className="sb-stage-safe-label">TITLE SAFE 90%</span>
                </div>
                <div
                  style={{
                    position: "absolute",
                    left: `${zones[previewRole].x * 100}%`,
                    top: `${zones[previewRole].y * 100}%`,
                    width: `${zones[previewRole].width * 100}%`,
                    height: `${zones[previewRole].height * 100}%`,
                  }}
                >
                  <ShowBuilderPreviewCard
                    layout={stage3Layout}
                    theme={theme}
                    values={getRoleSample(previewRole)}
                  />
                </div>
              </section>

              <div className="sb-token-telemetry">
                <span className="sb-telemetry-chip">
                  {theme.effect === "glass-blur"
                    ? tr("컴파일 대상: HTML 그래픽 (Blur 지원)")
                    : tr("컴파일 대상: Figma 네이티브 그래픽 호환")}
                </span>
                <span className="sb-telemetry-chip">
                  {stage3Layout.flow === "horizontal"
                    ? tr("현재 구도: 가로형 (Horizontal)")
                    : tr("현재 구도: 세로형 (Vertical)")}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =================================================================
          STAGE 4: Intelligent Adaptive Slot Layout & Package Compilation
         ================================================================= */}
      {step === 4 && (
        <div className="sb-body" data-stage="4">
          <div className="sb-stage-header">
            <div>
              <h2>
                {tr("4단계 · 지능형 반응형 그리드 배치 & 쇼 패키지 생성")}
              </h2>
              <p>
                {tr(
                  "역할별 그리드 영역을 드래그하거나 크기를 조절하면, 가로형/세로형 구조와 제목·본문 글자 크기가 자동으로 재배치됩니다.",
                )}
              </p>
            </div>
            <div className="sb-stage-actions">
              <Button
                type="button"
                variant="outline"
                onClick={() => setStep(3)}
              >
                <ArrowLeft size={15} />
                {tr("3단계 테마로")}
              </Button>
              <Button
                type="button"
                disabled={building || !canBuild}
                onClick={() => void handleBuild()}
              >
                <Layers size={15} />
                {building ? tr("패키지 생성 중…") : tr("쇼 패키지 일괄 생성")}
              </Button>
            </div>
          </div>

          <div className="sb-grid-editor">
            {/* Left: Interactive 16:9 Adaptive Canvas */}
            <div className="sb-stage-wrap">
              <div className="sb-stage-toolbar">
                <div
                  className="sb-segmented"
                  role="tablist"
                  aria-label={tr("배치할 역할 선택")}
                >
                  {roleStats.activeRoles.map((r) => (
                    <Button
                      key={r}
                      type="button"
                      size="sm"
                      role="tab"
                      aria-selected={layoutRole === r}
                      variant={layoutRole === r ? "default" : "outline"}
                      onClick={() => setLayoutRole(r)}
                    >
                      {tr(SHOW_ROLE_META[r].label)}
                    </Button>
                  ))}
                </div>
                <div className="sb-segmented">
                  <ReferenceBackdropMenu
                    media={backdrop.state}
                    onSelectFile={(file) => void backdrop.selectMediaFile(file)}
                    onStartCamera={(id) => backdrop.startCamera(id)}
                    onClear={backdrop.clearBackdrop}
                    onRefreshDevices={backdrop.refreshDevices}
                    buttonLabel={tr("배경")}
                    ariaLabel={tr("레이아웃 배경 미디어")}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setZones((prev) => ({
                        ...prev,
                        [layoutRole]: currentProfile.defaultZones[layoutRole],
                      }))
                    }
                  >
                    <RotateCcw size={14} />
                    {tr("기본 배치")}
                  </Button>
                </div>
              </div>

              {/* Live Adaptive Telemetry Ribbon */}
              <div
                className="sb-token-telemetry"
                data-testid="adaptive-telemetry"
              >
                <span
                  className="sb-telemetry-chip"
                  data-testid="adaptive-flow-badge"
                >
                  {stage4Layout.flow === "horizontal"
                    ? tr("자동 판정: 가로형 (Horizontal)")
                    : tr("자동 판정: 세로형 (Vertical)")}{" "}
                  · W/H {stage4Layout.aspectRatio}
                </span>
                <span className="sb-telemetry-chip">
                  {stage4Layout.box.width} × {stage4Layout.box.height} px
                </span>
                <span className="sb-telemetry-chip">
                  {tr(
                    "제목 {{value0}}px · 본문 {{value1}}px · 배지 {{value2}}px",
                    {
                      value0: stage4Layout.typography.titleSize,
                      value1: stage4Layout.typography.bodySize,
                      value2: stage4Layout.typography.badgeSize,
                    },
                  )}
                </span>
              </div>

              {/* Draggable & Resizable 16:9 Stage */}
              <section
                ref={stageRef}
                className="sb-stage-frame"
                aria-label={tr("지능형 레이아웃 16:9 배치 캔버스")}
              >
                <ReferenceMediaLayer
                  state={backdrop.state}
                  className="sb-stage-backdrop-media"
                  alt={tr("방송 화면 배경")}
                />
                <div className="sb-stage-safe-guide">
                  <span className="sb-stage-safe-label">TITLE SAFE 90%</span>
                </div>

                {/* Other active roles shown as subtle clickable ghosts */}
                {roleStats.activeRoles
                  .filter((r) => r !== layoutRole)
                  .map((r) => {
                    const z = zones[r];
                    return (
                      <button
                        key={r}
                        type="button"
                        className="sb-ghost-zone"
                        style={{
                          left: `${z.x * 100}%`,
                          top: `${z.y * 100}%`,
                          width: `${z.width * 100}%`,
                          height: `${z.height * 100}%`,
                        }}
                        onClick={() => setLayoutRole(r)}
                      >
                        <span>{tr(SHOW_ROLE_META[r].label)}</span>
                      </button>
                    );
                  })}

                {/* Active Draggable/Resizable Role Slot */}
                <div
                  className="sb-active-zone"
                  data-testid="active-layout-zone"
                  style={{
                    left: `${currentZone.x * 100}%`,
                    top: `${currentZone.y * 100}%`,
                    width: `${currentZone.width * 100}%`,
                    height: `${currentZone.height * 100}%`,
                  }}
                  onPointerDown={(e) => startZoneDrag(e, "move")}
                >
                  <ShowBuilderPreviewCard
                    layout={stage4Layout}
                    theme={theme}
                    values={getRoleSample(layoutRole)}
                  />
                  <span
                    className="sb-resize-handle sb-resize-handle--e"
                    aria-hidden="true"
                    onPointerDown={(e) => startZoneDrag(e, "e")}
                  />
                  <span
                    className="sb-resize-handle sb-resize-handle--s"
                    aria-hidden="true"
                    onPointerDown={(e) => startZoneDrag(e, "s")}
                  />
                  <span
                    className="sb-resize-handle sb-resize-handle--se"
                    aria-hidden="true"
                    onPointerDown={(e) => startZoneDrag(e, "se")}
                  />
                </div>
              </section>

              {/* Quick Shape Presets */}
              <div className="sb-segmented">
                {QUICK_ZONE_PRESETS.map((preset) => (
                  <Button
                    key={preset.id}
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => updateZone(layoutRole, preset.rect)}
                  >
                    {tr(preset.label)}
                  </Button>
                ))}
              </div>

              {/* Precision Numeric Sliders */}
              <div className="sb-zone-sliders">
                <div className="sb-slider-item">
                  <label htmlFor="sb-slider-x">
                    <span>X</span>
                    <span>{Math.round(currentZone.x * 100)}%</span>
                  </label>
                  <input
                    id="sb-slider-x"
                    type="range"
                    min={2}
                    max={80}
                    value={Math.round(currentZone.x * 100)}
                    onChange={(e) =>
                      updateZone(layoutRole, {
                        x: Number(e.target.value) / 100,
                      })
                    }
                  />
                </div>
                <div className="sb-slider-item">
                  <label htmlFor="sb-slider-y">
                    <span>Y</span>
                    <span>{Math.round(currentZone.y * 100)}%</span>
                  </label>
                  <input
                    id="sb-slider-y"
                    type="range"
                    min={2}
                    max={88}
                    value={Math.round(currentZone.y * 100)}
                    onChange={(e) =>
                      updateZone(layoutRole, {
                        y: Number(e.target.value) / 100,
                      })
                    }
                  />
                </div>
                <div className="sb-slider-item">
                  <label htmlFor="sb-slider-w">
                    <span>{tr("너비")}</span>
                    <span>{Math.round(currentZone.width * 100)}%</span>
                  </label>
                  <input
                    id="sb-slider-w"
                    type="range"
                    min={18}
                    max={90}
                    value={Math.round(currentZone.width * 100)}
                    onChange={(e) =>
                      updateZone(layoutRole, {
                        width: Number(e.target.value) / 100,
                      })
                    }
                  />
                </div>
                <div className="sb-slider-item">
                  <label htmlFor="sb-slider-h">
                    <span>{tr("높이")}</span>
                    <span>{Math.round(currentZone.height * 100)}%</span>
                  </label>
                  <input
                    id="sb-slider-h"
                    type="range"
                    min={8}
                    max={76}
                    value={Math.round(currentZone.height * 100)}
                    onChange={(e) =>
                      updateZone(layoutRole, {
                        height: Number(e.target.value) / 100,
                      })
                    }
                  />
                </div>
              </div>
            </div>

            {/* Right: Compilation Manifest & 3-Tier Asset Hygiene */}
            <aside className="sb-panel">
              <div className="sb-panel-title">
                <h3>{tr("생성될 쇼 패키지 구성")}</h3>
                <span>
                  {tr("마스터 {{value0}}개", {
                    value0: compiledPlan.totalMasterCount,
                  })}
                </span>
              </div>

              {theme.effect !== "glass-blur" && (
                <div className="sb-segmented">
                  <Button
                    type="button"
                    size="sm"
                    variant={preferNative ? "default" : "outline"}
                    onClick={() => setPreferNative(true)}
                  >
                    {tr("Figma 네이티브 우선")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={!preferNative ? "default" : "outline"}
                    onClick={() => setPreferNative(false)}
                  >
                    {tr("모두 HTML 그래픽")}
                  </Button>
                </div>
              )}

              <div className="sb-master-list">
                {compiledPlan.roleMasters.map((master) => (
                  <div key={master.role} className="sb-master-row">
                    <div className="sb-master-row-info">
                      <strong>{tr(SHOW_ROLE_META[master.role].label)}</strong>
                      <small>
                        {master.targetKind === "native"
                          ? tr("네이티브 그래픽")
                          : tr("HTML 그래픽")}{" "}
                        ·{" "}
                        {master.solvedLayout.flow === "horizontal"
                          ? tr("가로형")
                          : tr("세로형")}{" "}
                        · {master.solvedLayout.box.width}×
                        {master.solvedLayout.box.height}
                      </small>
                    </div>
                    <span className="sb-count-pill">
                      {tr("큐 {{value0}}개 연결", { value0: master.cueCount })}
                    </span>
                  </div>
                ))}

                {compiledPlan.pluginMasters.map((plugin) => (
                  <div key={plugin.pluginId} className="sb-master-row">
                    <div className="sb-master-row-info">
                      <strong>{tr(plugin.title)}</strong>
                      <small>{tr("실시간 HTML 플러그인")}</small>
                    </div>
                    <span className="sb-count-pill">{plugin.category}</span>
                  </div>
                ))}
              </div>

              <div className="sb-hygiene-note">
                <strong>{tr("3계층 자산 격리 (라이브러리 보호)")}</strong>
                <br />
                {tr(
                  "생성되는 모든 마스터는 showpkg- 패키지로 격리 보관되어 기존 직접 만든 그래픽/HTML 목록을 더럽히지 않습니다. 마음에 드는 그래픽만 나중에 원클릭으로 공용 라이브러리로 승격할 수 있습니다.",
                )}
              </div>

              {buildError && (
                <p role="alert" className="sb-cue-source-quote">
                  {buildError}
                </p>
              )}

              <Button
                type="button"
                disabled={building || !canBuild}
                onClick={() => void handleBuild()}
              >
                <Layers size={15} />
                {building
                  ? tr("마스터·큐시트·송출 프로젝트 생성 중…")
                  : tr("쇼 패키지 일괄 생성")}
              </Button>

              {/* Built Package Dashboard */}
              {builtResult && (
                <div
                  className="sb-built-banner"
                  data-testid="built-package-result"
                >
                  <div>
                    <strong>
                      {builtResult.mode === "connected"
                        ? tr("쇼 패키지 생성 완료")
                        : tr("쇼 패키지 컴파일 검증 완료 (미리보기 모드)")}
                    </strong>
                    <p className="sb-cue-source-quote">
                      {tr(
                        "역할 마스터·플러그인 {{value0}}개와 장면별 자막 큐 {{value1}}개가 연결되었습니다.",
                        {
                          value0: builtResult.assets.length,
                          value1: builtResult.cueCount,
                        },
                      )}
                    </p>
                  </div>

                  <div className="sb-built-links">
                    {builtResult.cuesheetHref && onOpenHref && (
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => {
                          if (builtResult.cuesheetHref) {
                            onOpenHref(builtResult.cuesheetHref);
                          }
                        }}
                      >
                        {tr("큐시트 열기")}
                        <ExternalLink size={14} />
                      </Button>
                    )}
                    {builtResult.playoutHref && onOpenHref && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          if (builtResult.playoutHref) {
                            onOpenHref(builtResult.playoutHref);
                          }
                        }}
                      >
                        {tr("송출 프로젝트 열기")}
                        <ExternalLink size={14} />
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setStep(3)}
                    >
                      <Palette size={14} />
                      {tr("테마만 다시 바꾸기")}
                    </Button>
                  </div>

                  <div className="sb-master-list">
                    {builtResult.assets.map((asset) => (
                      <div key={asset.id} className="sb-master-row">
                        <div className="sb-master-row-info">
                          <strong>{asset.title}</strong>
                          <small>{asset.id}</small>
                        </div>
                        <div className="sb-cue-row-controls">
                          {asset.editHref && onOpenHref && (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                if (asset.editHref) {
                                  onOpenHref(asset.editHref);
                                }
                              }}
                            >
                              {tr("편집")}
                            </Button>
                          )}
                          {onPromoteAsset && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={
                                !!asset.promotedId || promotingId === asset.id
                              }
                              onClick={() =>
                                void handlePromoteBuiltAsset(asset)
                              }
                            >
                              <BookmarkPlus size={14} />
                              {asset.promotedId
                                ? tr("승격됨")
                                : tr("공용 승격")}
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  {builtResult.warnings.length > 0 && (
                    <div className="sb-cue-source-quote">
                      {builtResult.warnings.join(" · ")}
                    </div>
                  )}
                </div>
              )}
            </aside>
          </div>
        </div>
      )}
    </section>
  );
}
