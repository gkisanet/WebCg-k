import { z } from "zod";
import { htmlDocumentSchema } from "./catalog-resources";
import { findLiveHtmlSecurityIssue } from "./live-studio";

export type ShowHtmlDocument = z.infer<typeof htmlDocumentSchema>;

/**
 * 3-Tier Asset Hygiene Prefix (Tier 2: Program-Scoped Package Asset).
 * Graphics/HTML records whose IDs start with this prefix belong to an
 * auto-compiled Show Builder package and are hidden by default from the
 * manual `/graphics` and `/html-graphics` libraries until explicitly
 * promoted (Tier 3) to a clean permanent ID.
 */
export const SHOW_PACKAGE_ID_PREFIX = "showpkg-";

export function isShowPackageAssetId(id: string): boolean {
  return id.startsWith(SHOW_PACKAGE_ID_PREFIX);
}

export function buildShowPackageAssetId(
  packageSlug: string,
  roleKey: string,
): string {
  const cleanPkg =
    packageSlug
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "show";
  const cleanRole =
    roleKey
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || "slot";
  return `${SHOW_PACKAGE_ID_PREFIX}${cleanPkg}-${cleanRole}`;
}

export function buildPromotedAssetId(
  packageAssetId: string,
  suffix = "",
): string {
  const base = packageAssetId.startsWith(SHOW_PACKAGE_ID_PREFIX)
    ? packageAssetId.slice(SHOW_PACKAGE_ID_PREFIX.length)
    : packageAssetId;
  const cleanSuffix = suffix
    ? `-${suffix.replace(/[^a-z0-9-]+/gi, "").toLowerCase()}`
    : "";
  return `${base}${cleanSuffix}`.slice(0, 120) || "promoted-graphic";
}

// ---------------------------------------------------------------------------
// 1. Program Format Profiles & Real-Time HTML Plugins
// ---------------------------------------------------------------------------

export const showFormatIdSchema = z.enum([
  "explainer",
  "news",
  "variety",
  "gaming-sports",
]);
export type ShowFormatId = z.infer<typeof showFormatIdSchema>;

export const showRoleKeySchema = z.enum([
  "chapter",
  "fact-tip",
  "lower-third",
  "quote",
  "alert",
]);
export type ShowRoleKey = z.infer<typeof showRoleKeySchema>;

export const showPluginIdSchema = z.enum([
  "match-scorebug",
  "table-tennis-scoreboard",
  "baseball-scorebug",
  "basketball-scorebug",
  "volleyball-scoreboard",
  "debate",
  "news-ticker",
]);
export type ShowPluginId = z.infer<typeof showPluginIdSchema>;

export const showZoneRectSchema = z
  .strictObject({
    x: z.number().min(0).max(0.95),
    y: z.number().min(0).max(0.95),
    width: z.number().min(0.14).max(1),
    height: z.number().min(0.06).max(0.85),
  })
  .refine((r) => r.x + r.width <= 1.001 && r.y + r.height <= 1.001, {
    message: "그리드 영역은 1920×1080 화면 경계 안에 있어야 합니다.",
  });
export type ShowZoneRect = z.infer<typeof showZoneRectSchema>;

export type ShowFormatProfile = {
  id: ShowFormatId;
  name: string;
  tagline: string;
  description: string;
  defaultMood: ShowThemeMood;
  defaultEffect: ShowSurfaceEffect;
  defaultCorner: ShowCornerStyle;
  activeRoles: ShowRoleKey[];
  recommendedPlugins: ShowPluginId[];
  defaultZones: Record<ShowRoleKey, ShowZoneRect>;
  sampleTitle: string;
  sampleScript: string;
  sampleResearch: string;
};

export type ShowPluginDescriptor = {
  id: ShowPluginId;
  title: string;
  category: string;
  description: string;
  recommendedFor: ShowFormatId[];
};

export const SHOW_PLUGIN_CATALOG: readonly ShowPluginDescriptor[] = [
  {
    id: "news-ticker",
    title: "하단 자동 스크롤 티커",
    category: "실시간 자막",
    description: "속보·공지·핵심 요약을 하단 띠로 연속 스크롤합니다.",
    recommendedFor: ["news", "explainer"],
  },
  {
    id: "debate",
    title: "발언/토론 스피킹 타이머",
    category: "타이머",
    description: "두 출연자의 독립 발언 시간과 마감 경고를 실시간 제어합니다.",
    recommendedFor: ["variety", "news"],
  },
  {
    id: "match-scorebug",
    title: "축구 스코어버그 (FIFA/EPL)",
    category: "스포츠",
    description: "점수·경기 시계·추가시간·점유율 통계를 실시간 조작합니다.",
    recommendedFor: ["gaming-sports"],
  },
  {
    id: "baseball-scorebug",
    title: "야구 스코어버그 (MLB/KBO)",
    category: "스포츠",
    description:
      "이닝·주자 다이아몬드·B-S-O·투수 구속과 라인스코어를 지원합니다.",
    recommendedFor: ["gaming-sports"],
  },
  {
    id: "basketball-scorebug",
    title: "농구 스코어바 (NBA/FIBA)",
    category: "스포츠",
    description: "+1/+2/+3 득점·쿼터 시계·24초 샷클락·BONUS를 조작합니다.",
    recommendedFor: ["gaming-sports"],
  },
  {
    id: "table-tennis-scoreboard",
    title: "탁구 스코어보드 (WTT)",
    category: "스포츠",
    description: "서브권·게임수·포인트·매치포인트와 게임별 요약을 제공합니다.",
    recommendedFor: ["gaming-sports"],
  },
  {
    id: "volleyball-scoreboard",
    title: "배구 스코어보드 (FIVB/VNL)",
    category: "스포츠",
    description: "세트·서브권·작전타임 핍·비디오 판독 배지를 조작합니다.",
    recommendedFor: ["gaming-sports"],
  },
];

export const SHOW_ROLE_META: Record<
  ShowRoleKey,
  {
    label: string;
    shortLabel: string;
    defaultBadge: string;
    description: string;
  }
> = {
  chapter: {
    label: "상단 챕터 · 주제 바",
    shortLabel: "챕터",
    defaultBadge: "CHAPTER",
    description: "현재 장면의 큰 주제나 코너 이름을 상단에 간결히 고정합니다.",
  },
  "fact-tip": {
    label: "우측 자료 · 팁 카드 (OTS)",
    shortLabel: "자료 팁",
    defaultBadge: "KEY FACT",
    description: "인물 옆 여백에 배경지식·연표·통계 수치를 보충 설명합니다.",
  },
  "lower-third": {
    label: "하단 인물 · 핵심 자막",
    shortLabel: "하단 자막",
    defaultBadge: "PROFILE",
    description: "출연자 이름·직함 또는 한 줄 핵심 요약을 하단에 띄웁니다.",
  },
  quote: {
    label: "핵심 발언 · 인용 스트랩",
    shortLabel: "핵심 인용",
    defaultBadge: "QUOTE",
    description: "역사적 발언이나 전문가 핵심 문장을 강조해 보여줍니다.",
  },
  alert: {
    label: "포인트 · 강조 알림 배너",
    shortLabel: "강조 알림",
    defaultBadge: "ALERT",
    description: "짧은 속보, 미션, 리액션 포인트를 화면에 빠르게 알립니다.",
  },
};

export const SHOW_THEME_MOODS = [
  "news",
  "pastel",
  "gaming",
  "variety",
] as const;
export const showThemeMoodSchema = z.enum(SHOW_THEME_MOODS);
export type ShowThemeMood = z.infer<typeof showThemeMoodSchema>;

export const SHOW_SURFACE_EFFECTS = [
  "solid",
  "glass-blur",
  "gradient",
  "accent-rail",
] as const;
export const showSurfaceEffectSchema = z.enum(SHOW_SURFACE_EFFECTS);
export type ShowSurfaceEffect = z.infer<typeof showSurfaceEffectSchema>;

export const SHOW_CORNER_STYLES = ["sharp", "soft", "rounded"] as const;
export const showCornerStyleSchema = z.enum(SHOW_CORNER_STYLES);
export type ShowCornerStyle = z.infer<typeof showCornerStyleSchema>;

const DEFAULT_ZONES_EXPLAINER: Record<ShowRoleKey, ShowZoneRect> = {
  chapter: { x: 0.05, y: 0.05, width: 0.36, height: 0.085 },
  "fact-tip": { x: 0.59, y: 0.16, width: 0.36, height: 0.39 },
  "lower-third": { x: 0.05, y: 0.77, width: 0.62, height: 0.15 },
  quote: { x: 0.08, y: 0.75, width: 0.84, height: 0.16 },
  alert: { x: 0.59, y: 0.05, width: 0.36, height: 0.085 },
};

const DEFAULT_ZONES_NEWS: Record<ShowRoleKey, ShowZoneRect> = {
  chapter: { x: 0.05, y: 0.05, width: 0.34, height: 0.08 },
  "fact-tip": { x: 0.61, y: 0.15, width: 0.34, height: 0.38 },
  "lower-third": { x: 0.05, y: 0.78, width: 0.9, height: 0.14 },
  quote: { x: 0.05, y: 0.76, width: 0.9, height: 0.16 },
  alert: { x: 0.05, y: 0.69, width: 0.44, height: 0.08 },
};

const DEFAULT_ZONES_VARIETY: Record<ShowRoleKey, ShowZoneRect> = {
  chapter: { x: 0.05, y: 0.05, width: 0.34, height: 0.09 },
  "fact-tip": { x: 0.62, y: 0.16, width: 0.33, height: 0.34 },
  "lower-third": { x: 0.12, y: 0.77, width: 0.76, height: 0.15 },
  quote: { x: 0.14, y: 0.73, width: 0.72, height: 0.18 },
  alert: { x: 0.6, y: 0.05, width: 0.35, height: 0.09 },
};

const DEFAULT_ZONES_GAMING: Record<ShowRoleKey, ShowZoneRect> = {
  chapter: { x: 0.04, y: 0.04, width: 0.28, height: 0.075 },
  "fact-tip": { x: 0.67, y: 0.14, width: 0.29, height: 0.32 },
  "lower-third": { x: 0.04, y: 0.82, width: 0.46, height: 0.12 },
  quote: { x: 0.18, y: 0.8, width: 0.64, height: 0.13 },
  alert: { x: 0.66, y: 0.04, width: 0.3, height: 0.08 },
};

export const SHOW_FORMAT_PROFILES: Record<ShowFormatId, ShowFormatProfile> = {
  explainer: {
    id: "explainer",
    name: "지식 · 역사 · 과학 해설",
    tagline: "챕터 + 우측 자료 팁 카드 + 핵심 인용",
    description:
      "긴 대본과 참고 자료를 장면별로 나누고, 진행자 옆 여백에 연표·수치·개념 팁 카드를 체계적으로 배치합니다.",
    defaultMood: "pastel",
    defaultEffect: "accent-rail",
    defaultCorner: "soft",
    activeRoles: ["chapter", "fact-tip", "lower-third", "quote"],
    recommendedPlugins: ["news-ticker"],
    defaultZones: DEFAULT_ZONES_EXPLAINER,
    sampleTitle: "코스모스 랩 · 블랙홀과 시간의 비밀",
    sampleScript: `## 1장. 사건의 지평선이란 무엇인가
진행자: 김서현 (물리학 해설가)
블랙홀은 모든 것을 무작정 빨아들이는 진공청소기가 아닙니다. 핵심은 탈출 속도가 빛의 속도를 넘어서는 경계, 즉 사건의 지평선입니다.
"빛조차 빠져나오지 못하는 경계 너머에서는 공간과 시간의 역할이 뒤바뀝니다."

## 2장. 중력이 시간을 느리게 만든다
블랙홀에 가까워질수록 시계는 외부 관찰자보다 훨씬 느리게 흘러갑니다. 영화 인터스텔라의 밀러 행성 장면도 아인슈타인의 일반상대성이론에서 나온 현상입니다.

## 3장. 호킹 복사와 블랙홀의 증발
영원할 것 같던 블랙홀도 양자역학 효과로 아주 천천히 에너지를 잃고 증발합니다. 스티븐 호킹이 1974년 제안한 호킹 복사 개념입니다.
"블랙홀은 생각만큼 완전히 검지 않습니다."`,
    sampleResearch: `[참고자료] 슈바르츠실트 반지름: R = 2GM / c² (빛의 속도 c = 299,792 km/s) · 태양 질량 블랙홀 반지름 약 3km
[참고자료] 중력 시간 지연: 1915년 아인슈타인 일반상대성이론 · 초대질량 블랙홀 근처 1시간이 지구 수년에 해당
[참고자료] 호킹 복사(1974): 사건의 지평선 부근 양자 요동으로 입자 쌍이 생성되어 질량이 서서히 감소`,
  },
  news: {
    id: "news",
    name: "정통 뉴스 · 시사 브리핑",
    tagline: "간결한 단문 속보 + 인물 애스턴 + 팩트 OTS",
    description:
      "긴 보도 원고에서 팩트 중심 단문 헤드라인과 출연자 직함, 핵심 통계만 간결하고 권위 있게 추출합니다.",
    defaultMood: "news",
    defaultEffect: "solid",
    defaultCorner: "sharp",
    activeRoles: ["chapter", "lower-third", "fact-tip", "alert"],
    recommendedPlugins: ["news-ticker", "debate"],
    defaultZones: DEFAULT_ZONES_NEWS,
    sampleTitle: "이브닝 브리핑 · 글로벌 AI 전력망 긴급 점검",
    sampleScript: `## 1부. 2030년 데이터센터 전력 수요 급증
앵커: 박도윤 (경제부 기자)
국제에너지기구 최신 보고서에 따르면 AI 데이터센터 전력 소비가 2030년까지 두 배 이상 늘어납니다.
속보: 주요국 송전망 대기 기간 평균 4~6년으로 확대

## 2부. 전문가 대담 — 전력망 병목 해법은?
게스트: 이지연 (에너지경제연구원 선임연구위원)
"발전소 건설보다 송전선 확충과 에너지 저장 장치가 2027년의 진짜 병목입니다."`,
    sampleResearch: `[통계] IEA 2024년 글로벌 데이터센터 전력: 415 TWh → 2030년 전망: 945 TWh (+128%)
[팩트] EU·미국 신규 전력망 연계 대기 평균 4~6년 소요 · 변압기 공급 리드타임 2배 증가`,
  },
  variety: {
    id: "variety",
    name: "예능 · 토크 · 크리에이터 쇼",
    tagline: "포인트 강조 자막 + 발화자 인용 + 톡톡 튀는 질감",
    description:
      "대담·토크 대본에서 웃음 포인트, 핵심 한마디, 질문 카드를 템포감 있게 쪼개고 다채로운 컬러·블러를 입힙니다.",
    defaultMood: "variety",
    defaultEffect: "glass-blur",
    defaultCorner: "rounded",
    activeRoles: ["chapter", "lower-third", "quote", "alert"],
    recommendedPlugins: ["debate"],
    defaultZones: DEFAULT_ZONES_VARIETY,
    sampleTitle: "금요 심야 토크 · 개발자 vs 디자이너 끝장 토론",
    sampleScript: `## 1라운드. "이거 5분이면 되잖아요"의 진실
진행자: 한유진 (프로덕트 디렉터)
"디자이너가 버튼 2px만 옮겨달라고 할 때, 개발자 머릿속에서는 CSS 전체가 흔들립니다."
포인트: 오늘의 시청자 실시간 투표 오픈!

## 2라운드. AI 시대, 누가 먼저 퇴근할까?
게스트: 정민호 (시니어 프론트엔드)
"AI가 초안을 10배 빨리 짜주지만, 마지막 5%의 디테일은 여전히 사람의 눈이 결정합니다."`,
    sampleResearch: `[시청자 설문] 가장 듣기 무서운 말 1위: "간단한 수정인데요" (64%) · 2위: "내일 오전까지 될까요?" (23%)`,
  },
  "gaming-sports": {
    id: "gaming-sports",
    name: "게임 · 스포츠 라이브 중계",
    tagline: "화면 가림 최소화 + 실시간 스코어보드 HTML 플러그인",
    description:
      "경기·게임 화면을 90% 이상 보존하는 컴팩트 자막과 실시간 조작 가능한 스포츠 스코어보드 플러그인을 함께 묶습니다.",
    defaultMood: "gaming",
    defaultEffect: "gradient",
    defaultCorner: "sharp",
    activeRoles: ["chapter", "alert", "lower-third", "fact-tip"],
    recommendedPlugins: [
      "match-scorebug",
      "baseball-scorebug",
      "basketball-scorebug",
      "table-tennis-scoreboard",
      "volleyball-scoreboard",
    ],
    defaultZones: DEFAULT_ZONES_GAMING,
    sampleTitle: "챔피언십 파이널 · 라이브 중계",
    sampleScript: `## 경기 전 프리뷰 — 양 팀 핵심 관전 포인트
해설: 최강민 (전문 해설위원)
오늘 결승전은 초반 압박과 후반 체력 안배가 승부를 가를 전망입니다.

## 하프타임 전술 체크
속보: 후반 시작과 동시에 핵심 공격수 교체 투입 예고
"측면 스피드 싸움에서 먼저 균열을 내는 팀이 우승 트로피를 들어 올립니다."`,
    sampleResearch: `[전적] 최근 5경기 맞대결 3승 1무 1패 · 평균 득점 2.4골 · 점유율 54% vs 46%`,
  },
};

// ---------------------------------------------------------------------------
// 2. Storyboard / Scene-by-Scene Cue Sheet Blueprint (Stage 2)
// ---------------------------------------------------------------------------

export const showCueDraftSchema = z.strictObject({
  id: z.string().min(1).max(120),
  role: showRoleKeySchema,
  badge: z.string().max(80),
  headline: z.string().min(1).max(200),
  body: z.string().max(500).default(""),
  source: z.string().max(120).default(""),
  sourceQuote: z.string().max(400).default(""),
});
export type ShowCueDraft = z.infer<typeof showCueDraftSchema>;

export const showSceneDraftSchema = z.strictObject({
  id: z.string().min(1).max(120),
  title: z.string().min(1).max(160),
  cues: z.array(showCueDraftSchema).max(40),
});
export type ShowSceneDraft = z.infer<typeof showSceneDraftSchema>;

function clampStr(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

function tokenizeKeywords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

/**
 * 2-Pass Deterministic Long Script + Research Material Splitter.
 * Pass A: Segments massive scripts into logical Scenes and matches relevant
 *         research lines via lexical overlap so context flows naturally.
 * Pass B: Extracts role-tagged caption drafts tailored to the chosen ShowFormatId
 *         (zero visual/pixel decisions yet — pure editorial editing stage).
 */
export function buildShowStoryboardFromMaterial(input: {
  formatId: ShowFormatId;
  showTitle?: string;
  script: string;
  research?: string;
  makeId?: () => string;
}): { title: string; scenes: ShowSceneDraft[] } {
  const profile = SHOW_FORMAT_PROFILES[input.formatId];
  let seq = 0;
  const nextId = input.makeId ?? (() => `sb-${++seq}`);

  // Pass A-1: Parse research notes into independent atomic fact entries
  const researchLines = (input.research ?? "")
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((raw) => {
      const tagMatch = /^\[([^\]]{1,24})\]\s*(.+)$/.exec(raw);
      const tag = tagMatch?.[1]?.trim() ?? "자료 요약";
      const rest = (tagMatch?.[2] ?? raw).trim();
      const splitMatch = /^([^:·—–]{2,42})\s*[:：]\s*(.+)$/.exec(rest);
      const headline = splitMatch?.[1]?.trim() ?? clampStr(rest, 42);
      const body = splitMatch?.[2]?.trim() ?? rest;
      return {
        raw,
        tag,
        headline,
        body,
        keywords: new Set(tokenizeKeywords(raw)),
        used: false,
      };
    });

  // Pass A-2: Split script into Scene buckets by Markdown headings / Scene markers / paragraphs
  const rawLines = input.script
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  type RawScene = { title: string; lines: string[] };
  const rawScenes: RawScene[] = [];
  const headingRe =
    /^(?:#{1,3}\s+|\[(?:장면|챕터|씬|scene|part|chapter)\s*\d*\]\s*|(?:장면|챕터|제?\d+[장부라운드])\s*[.:：-]\s*)(.+)$/i;

  for (const line of rawLines) {
    const hm = headingRe.exec(line);
    if (hm?.[1]) {
      rawScenes.push({ title: clampStr(hm[1], 120), lines: [] });
      continue;
    }
    if (rawScenes.length === 0) {
      rawScenes.push({
        title: clampStr(input.showTitle?.trim() || "1장 · 오프닝", 120),
        lines: [],
      });
    }
    rawScenes[rawScenes.length - 1]?.lines.push(line);
  }

  // Fallback for huge unstructured walls of text with zero headings: chunk every 4 lines
  if (rawScenes.length === 1 && (rawScenes[0]?.lines.length ?? 0) > 6) {
    const allLines = rawScenes[0]?.lines ?? [];
    rawScenes.length = 0;
    for (let i = 0; i < allLines.length; i += 4) {
      const slice = allLines.slice(i, i + 4);
      rawScenes.push({
        title: `장면 ${rawScenes.length + 1} · ${clampStr(slice[0] ?? "", 32)}`,
        lines: slice,
      });
    }
  }

  if (rawScenes.length === 0) {
    return {
      title: clampStr(input.showTitle?.trim() || profile.sampleTitle, 120),
      scenes: [
        {
          id: nextId(),
          title: "1장 · 오프닝",
          cues: [
            {
              id: nextId(),
              role: "chapter",
              badge: "CHAPTER",
              headline: clampStr(
                input.showTitle?.trim() || profile.sampleTitle,
                80,
              ),
              body: "",
              source: profile.name,
              sourceQuote: "",
            },
          ],
        },
      ],
    };
  }

  // Pass B: Extract semantic role cues per scene + attach best matching research facts
  const scenes: ShowSceneDraft[] = rawScenes
    .slice(0, 16)
    .map((rawScene, sceneIdx) => {
      const cues: ShowCueDraft[] = [];

      // 1) Scene chapter marker
      cues.push({
        id: nextId(),
        role: "chapter",
        badge: `SCENE ${String(sceneIdx + 1).padStart(2, "0")}`,
        headline: clampStr(rawScene.title, 72),
        body: "",
        source: clampStr(input.showTitle?.trim() || profile.name, 48),
        sourceQuote: clampStr(rawScene.title, 160),
      });

      const speakerRe =
        /^(?:진행자?|앵커|게스트|출연자?|해설|패널|MC|host|guest|speaker|anchor)[:：]\s*([^(\n/|-]{1,40})(?:\s*[/(|-]\s*([^)\n]+)\)?)?/i;
      const alertRe =
        /^(?:속보|긴급|포인트|알림|미션|breaking|alert|tip|note)[:：]\s*(.+)$/i;
      const quoteRe = /^[“"「『](.+?)[”"」』]$/;

      for (const line of rawScene.lines) {
        const sp = speakerRe.exec(line);
        if (sp?.[1]) {
          cues.push({
            id: nextId(),
            role: "lower-third",
            badge: input.formatId === "news" ? "INTERVIEW" : "SPEAKER",
            headline: clampStr(sp[1], 48),
            body: clampStr(sp[2] ?? "", 96),
            source: clampStr(input.showTitle?.trim() || profile.name, 48),
            sourceQuote: clampStr(line, 240),
          });
          continue;
        }

        const al = alertRe.exec(line);
        if (al?.[1]) {
          cues.push({
            id: nextId(),
            role: "alert",
            badge: input.formatId === "news" ? "BREAKING" : "HIGHLIGHT",
            headline: clampStr(al[1], 88),
            body: "",
            source: "",
            sourceQuote: clampStr(line, 240),
          });
          continue;
        }

        const qt = quoteRe.exec(line);
        if (qt?.[1]) {
          cues.push({
            id: nextId(),
            role: profile.activeRoles.includes("quote")
              ? "quote"
              : "lower-third",
            badge: "KEY QUOTE",
            headline: `“${clampStr(qt[1], 110)}”`,
            body: clampStr(rawScene.title, 72),
            source: clampStr(input.showTitle?.trim() || profile.name, 48),
            sourceQuote: clampStr(line, 240),
          });
          continue;
        }

        // Dense factual or explanatory sentence -> Fact Tip or News Lower-Third
        const hasNumbersOrFact =
          /\d+(?:\.\d+)?\s*(?:%|km|TWh|명|억|만|년|시간|배|골|원|m\/s)/i.test(
            line,
          );
        if (hasNumbersOrFact || input.formatId === "explainer") {
          const sentences = line
            .split(/(?<=[.!?다])\s+/)
            .map((s) => s.trim())
            .filter(Boolean);
          const first = sentences[0] ?? line;
          const rest = sentences.slice(1).join(" ");
          cues.push({
            id: nextId(),
            role:
              input.formatId === "news" && !hasNumbersOrFact
                ? "lower-third"
                : "fact-tip",
            badge:
              input.formatId === "explainer"
                ? `TIP ${String(sceneIdx + 1).padStart(2, "0")}`
                : "KEY FACT",
            headline: clampStr(first, 64),
            body: clampStr(rest || first, 160),
            source: clampStr(input.showTitle?.trim() || profile.name, 48),
            sourceQuote: clampStr(line, 240),
          });
        } else {
          cues.push({
            id: nextId(),
            role: "lower-third",
            badge: input.formatId === "news" ? "HEADLINE" : "SUMMARY",
            headline: clampStr(line, 74),
            body: "",
            source: clampStr(rawScene.title, 48),
            sourceQuote: clampStr(line, 240),
          });
        }
      }

      // Attach best-matching unused research note for this scene
      const sceneTokens = new Set(
        tokenizeKeywords(`${rawScene.title} ${rawScene.lines.join(" ")}`),
      );
      let bestMatch: (typeof researchLines)[number] | null = null;
      let bestScore = 0;
      for (const note of researchLines) {
        if (note.used) continue;
        let overlap = 0;
        for (const token of note.keywords) {
          if (sceneTokens.has(token)) overlap++;
        }
        if (overlap > bestScore) {
          bestScore = overlap;
          bestMatch = note;
        }
      }
      if (
        !bestMatch &&
        researchLines[sceneIdx] &&
        !researchLines[sceneIdx].used
      ) {
        bestMatch = researchLines[sceneIdx];
      }
      if (bestMatch) {
        bestMatch.used = true;
        cues.push({
          id: nextId(),
          role: "fact-tip",
          badge: clampStr(bestMatch.tag.toUpperCase(), 28),
          headline: clampStr(bestMatch.headline, 60),
          body: clampStr(bestMatch.body, 180),
          source: clampStr(input.showTitle?.trim() || "RESEARCH NOTE", 48),
          sourceQuote: clampStr(bestMatch.raw, 240),
        });
      }

      return {
        id: nextId(),
        title: rawScene.title,
        cues: cues.slice(0, 12),
      };
    });

  return {
    title: clampStr(
      input.showTitle?.trim() || rawScenes[0]?.title || profile.sampleTitle,
      120,
    ),
    scenes,
  };
}

// ---------------------------------------------------------------------------
// 3. Controlled Mood Theme & Seeded Effect Randomizer (Stage 3)
// ---------------------------------------------------------------------------

export const showThemeTokensSchema = z.strictObject({
  mood: showThemeMoodSchema,
  paletteSeed: z.number().int().min(0).max(999999),
  effect: showSurfaceEffectSchema,
  corner: showCornerStyleSchema,
  surfaceBg: z.string().regex(/^#[0-9a-f]{6}$/i),
  surfaceBgAlt: z.string().regex(/^#[0-9a-f]{6}$/i),
  surfaceOpacity: z.number().min(0.72).max(1),
  blurPx: z.number().int().min(0).max(24),
  accent: z.string().regex(/^#[0-9a-f]{6}$/i),
  accentSecondary: z.string().regex(/^#[0-9a-f]{6}$/i),
  inkPrimary: z.string().regex(/^#[0-9a-f]{6}$/i),
  inkSecondary: z.string().regex(/^#[0-9a-f]{6}$/i),
  accentInk: z.string().regex(/^#[0-9a-f]{6}$/i),
  borderColor: z.string().min(4).max(40),
  radiusPx: z.number().int().min(0).max(16),
  gradientAngle: z.number().int().min(0).max(360),
  contrastRatio: z.number().min(4.5),
});
export type ShowThemeTokens = z.infer<typeof showThemeTokensSchema>;

type PaletteSpec = {
  surfaceBg: string;
  surfaceBgAlt: string;
  accent: string;
  accentSecondary: string;
  inkPrimary: string;
  inkSecondary: string;
};

const MOOD_PALETTES: Record<ShowThemeMood, readonly PaletteSpec[]> = {
  news: [
    {
      surfaceBg: "#0b0f17",
      surfaceBgAlt: "#141d2e",
      accent: "#c8102e",
      accentSecondary: "#eab308",
      inkPrimary: "#f8fafc",
      inkSecondary: "#cbd5e1",
    },
    {
      surfaceBg: "#0c1322",
      surfaceBgAlt: "#172540",
      accent: "#1d4ed8",
      accentSecondary: "#38bdf8",
      inkPrimary: "#f8fafc",
      inkSecondary: "#cbd5e1",
    },
    {
      surfaceBg: "#0d1414",
      surfaceBgAlt: "#162626",
      accent: "#0f766e",
      accentSecondary: "#f59e0b",
      inkPrimary: "#f8fafc",
      inkSecondary: "#cbd5e1",
    },
    {
      surfaceBg: "#121318",
      surfaceBgAlt: "#1f222c",
      accent: "#b45309",
      accentSecondary: "#facc15",
      inkPrimary: "#f8fafc",
      inkSecondary: "#d1d5db",
    },
  ],
  pastel: [
    {
      surfaceBg: "#f6f3ee",
      surfaceBgAlt: "#ebe5dc",
      accent: "#be185d",
      accentSecondary: "#0f766e",
      inkPrimary: "#111827",
      inkSecondary: "#374151",
    },
    {
      surfaceBg: "#eff6ff",
      surfaceBgAlt: "#dbeafe",
      accent: "#1d4ed8",
      accentSecondary: "#7c3aed",
      inkPrimary: "#0f172a",
      inkSecondary: "#334155",
    },
    {
      surfaceBg: "#f0fdf4",
      surfaceBgAlt: "#dcfce7",
      accent: "#15803d",
      accentSecondary: "#0284c7",
      inkPrimary: "#0f172a",
      inkSecondary: "#334155",
    },
    {
      surfaceBg: "#fdf2f8",
      surfaceBgAlt: "#fce7f3",
      accent: "#9d174d",
      accentSecondary: "#4f46e5",
      inkPrimary: "#18181b",
      inkSecondary: "#3f3f46",
    },
    {
      surfaceBg: "#f5f3ff",
      surfaceBgAlt: "#ede9fe",
      accent: "#6d28d9",
      accentSecondary: "#0891b2",
      inkPrimary: "#111827",
      inkSecondary: "#374151",
    },
  ],
  gaming: [
    {
      surfaceBg: "#090d16",
      surfaceBgAlt: "#151d33",
      accent: "#06b6d4",
      accentSecondary: "#ec4899",
      inkPrimary: "#f8fafc",
      inkSecondary: "#cbd5e1",
    },
    {
      surfaceBg: "#0d0a1a",
      surfaceBgAlt: "#1d1438",
      accent: "#a855f7",
      accentSecondary: "#22d3ee",
      inkPrimary: "#f8fafc",
      inkSecondary: "#d8b4fe",
    },
    {
      surfaceBg: "#09130f",
      surfaceBgAlt: "#11281f",
      accent: "#22c55e",
      accentSecondary: "#facc15",
      inkPrimary: "#f8fafc",
      inkSecondary: "#bbf7d0",
    },
    {
      surfaceBg: "#140b12",
      surfaceBgAlt: "#291423",
      accent: "#f43f5e",
      accentSecondary: "#38bdf8",
      inkPrimary: "#f8fafc",
      inkSecondary: "#fecdd3",
    },
  ],
  variety: [
    {
      surfaceBg: "#fffbeb",
      surfaceBgAlt: "#fef3c7",
      accent: "#ea580c",
      accentSecondary: "#0d9488",
      inkPrimary: "#1c1917",
      inkSecondary: "#44403c",
    },
    {
      surfaceBg: "#13172b",
      surfaceBgAlt: "#22294a",
      accent: "#f97316",
      accentSecondary: "#38bdf8",
      inkPrimary: "#ffffff",
      inkSecondary: "#e2e8f0",
    },
    {
      surfaceBg: "#f0f9ff",
      surfaceBgAlt: "#e0f2fe",
      accent: "#0284c7",
      accentSecondary: "#e11d48",
      inkPrimary: "#0f172a",
      inkSecondary: "#334155",
    },
    {
      surfaceBg: "#1c1526",
      surfaceBgAlt: "#2e2240",
      accent: "#ec4899",
      accentSecondary: "#facc15",
      inkPrimary: "#ffffff",
      inkSecondary: "#e9d5ff",
    },
  ],
};

export const SHOW_MOOD_META: Record<
  ShowThemeMood,
  { label: string; subtitle: string }
> = {
  news: {
    label: "정통 뉴스 · 매트",
    subtitle: "Rec. 709 고대비 옵시디언 + 0px 각진 방송 플레이트",
  },
  pastel: {
    label: "파스텔 에디토리얼",
    subtitle: "부드러운 파스텔 바탕 + 짙은 잉크 고가독성 팁 카드",
  },
  gaming: {
    label: "비비드 게임 · 스트리밍",
    subtitle: "딥 다크 베이스 + 톡톡 튀는 사이언·마젠타·라임 포인트",
  },
  variety: {
    label: "팝 · 예능 · 토크",
    subtitle: "활기찬 듀오톤 블록과 부드러운 글래스/그라데이션 질감",
  },
};

export const SHOW_EFFECT_META: Record<
  ShowSurfaceEffect,
  { label: string; description: string; requiresHtml: boolean }
> = {
  solid: {
    label: "매트 솔리드",
    description: "군더더기 없는 깔끔한 단색 방송 플레이트 (네이티브 호환)",
    requiresHtml: false,
  },
  "accent-rail": {
    label: "시그널 레일 2단",
    description: "강조 컬러 레일 + 상하 2단 위계 구조 (네이티브 호환)",
    requiresHtml: false,
  },
  gradient: {
    label: "방향성 그라데이션",
    description: "대각선 컬러 그라데이션 바탕 (네이티브/HTML 모두 지원)",
    requiresHtml: false,
  },
  "glass-blur": {
    label: "프로스티드 글래스 (Blur)",
    description:
      "뒤 영상이 은은하게 비치는 반투명 블러 (HTML 그래픽 자동 컴파일)",
    requiresHtml: true,
  },
};

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
}

function pickHighContrastInk(bgHex: string): string {
  return contrastRatio("#ffffff", bgHex) >= contrastRatio("#0b0f17", bgHex)
    ? "#ffffff"
    : "#0b0f17";
}

/**
 * Deterministic controlled theme generator.
 * Guarantees >= 4.5:1 primary text contrast for EVERY mood, seed, and surface effect.
 */
export function generateSeededThemeTokens(input: {
  mood: ShowThemeMood;
  paletteSeed: number;
  effect: ShowSurfaceEffect;
  corner: ShowCornerStyle;
}): ShowThemeTokens {
  const palettes = MOOD_PALETTES[input.mood];
  const idx = Math.abs(Math.trunc(input.paletteSeed)) % palettes.length;
  const base = palettes[idx] ?? palettes[0];
  if (!base) throw new Error("Theme mood has no palettes");

  // Enforce broadcast legibility: News mood caps corner radius to crisp 0-2px
  const radiusPx =
    input.mood === "news"
      ? 2
      : input.corner === "sharp"
        ? 2
        : input.corner === "soft"
          ? 8
          : 14;

  const isLightSurface = relativeLuminance(base.surfaceBg) > 0.45;
  const inkPrimary =
    contrastRatio(base.inkPrimary, base.surfaceBg) >= 7
      ? base.inkPrimary
      : pickHighContrastInk(base.surfaceBg);
  const ratio = contrastRatio(inkPrimary, base.surfaceBg);
  const accentInk = pickHighContrastInk(base.accent);

  const surfaceOpacity =
    input.effect === "glass-blur" ? (isLightSurface ? 0.84 : 0.78) : 0.96;
  const blurPx = input.effect === "glass-blur" ? 16 : 0;
  const gradientAngle = 115 + ((Math.abs(input.paletteSeed) * 29) % 50);
  const borderColor = isLightSurface
    ? "rgba(15, 23, 42, 0.14)"
    : "rgba(255, 255, 255, 0.16)";

  return showThemeTokensSchema.parse({
    mood: input.mood,
    paletteSeed: Math.abs(Math.trunc(input.paletteSeed)) % 999999,
    effect: input.effect,
    corner: input.corner,
    surfaceBg: base.surfaceBg,
    surfaceBgAlt: base.surfaceBgAlt,
    surfaceOpacity,
    blurPx,
    accent: base.accent,
    accentSecondary: base.accentSecondary,
    inkPrimary,
    inkSecondary: base.inkSecondary,
    accentInk,
    borderColor,
    radiusPx,
    gradientAngle,
    contrastRatio: ratio,
  });
}

// ---------------------------------------------------------------------------
// 4. Intelligent Adaptive Slot Layout Engine (Stage 4)
// ---------------------------------------------------------------------------

export type AdaptiveLayoutFlow = "horizontal" | "vertical";

export type AdaptiveSlotLayout = {
  flow: AdaptiveLayoutFlow;
  box: { x: number; y: number; width: number; height: number };
  aspectRatio: number;
  railSize: number;
  paddingX: number;
  paddingY: number;
  gap: number;
  showDivider: boolean;
  showBody: boolean;
  showSource: boolean;
  typography: {
    badgeSize: number;
    titleSize: number;
    bodySize: number;
    sourceSize: number;
    maxTitleLines: number;
    maxBodyLines: number;
  };
  rects: {
    rail: { x: number; y: number; width: number; height: number };
    header: { x: number; y: number; width: number; height: number };
    badge: { x: number; y: number; width: number; height: number };
    title: { x: number; y: number; width: number; height: number };
    divider: { x: number; y: number; width: number; height: number };
    body: { x: number; y: number; width: number; height: number };
    footer: { x: number; y: number; width: number; height: number };
    source: { x: number; y: number; width: number; height: number };
  };
};

function clampNum(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Deterministic Intelligent Layout Solver.
 * Automatically adapts between Horizontal Strap (`row`) and Vertical Card (`column`)
 * and calculates proportional typographic hierarchy (`Title 1.0 : Body 0.62 : Meta 0.44`)
 * whenever the creator moves or resizes a grid region on a 1920x1080 broadcast frame.
 */
export function solveAdaptiveSlotLayout(input: {
  zone: ShowZoneRect;
  role: ShowRoleKey;
  maxHeadlineChars?: number;
  maxBodyChars?: number;
  hasBody?: boolean;
  hasSource?: boolean;
  canvasWidth?: number;
  canvasHeight?: number;
}): AdaptiveSlotLayout {
  const cw = input.canvasWidth ?? 1920;
  const ch = input.canvasHeight ?? 1080;
  const x = Math.round(input.zone.x * cw);
  const y = Math.round(input.zone.y * ch);
  const width = Math.max(240, Math.round(input.zone.width * cw));
  const height = Math.max(68, Math.round(input.zone.height * ch));
  const aspectRatio = Math.round((width / height) * 100) / 100;

  // Rule 1: Aspect-ratio orientation switch
  const flow: AdaptiveLayoutFlow =
    aspectRatio >= 2.75 ? "horizontal" : "vertical";
  const hasBody = input.hasBody ?? (input.maxBodyChars ?? 0) > 0;
  const hasSource = input.hasSource ?? height >= 135;

  // Rule 2: Typographic hierarchy scale from box size & longest text budget
  const headlineLen = Math.max(8, input.maxHeadlineChars ?? 24);
  const bodyLen = Math.max(0, input.maxBodyChars ?? 60);

  let titleSize: number;
  if (flow === "horizontal") {
    const heightBudget = hasBody ? height * 0.34 : height * 0.44;
    const widthBudget = (width * 0.72) / Math.max(10, headlineLen * 0.62);
    titleSize = Math.round(
      clampNum(Math.min(heightBudget, widthBudget * 1.45), 24, 48),
    );
  } else {
    const heightBudget = height * (hasBody ? 0.088 : 0.125);
    const widthBudget =
      (width * 0.88) / Math.max(8, Math.min(headlineLen, 20) * 0.65);
    titleSize = Math.round(
      clampNum(Math.min(heightBudget, widthBudget * 1.18), 24, 48),
    );
  }

  const bodySize = Math.round(
    clampNum(titleSize * (bodyLen > 90 ? 0.56 : 0.62), 18, 32),
  );
  const badgeSize = Math.round(clampNum(titleSize * 0.44, 14, 22));
  const sourceSize = Math.round(clampNum(titleSize * 0.42, 14, 21));

  const railSize = flow === "horizontal" ? 8 : 7;
  const paddingX = Math.round(clampNum(width * 0.045, 18, 34));
  const paddingY = Math.round(clampNum(height * 0.09, 10, 24));
  const gap = Math.round(clampNum(height * 0.04, 6, 16));

  if (flow === "horizontal") {
    const showBody = hasBody && height >= 108;
    const showSource = hasSource && height >= 152 && !showBody;
    const badgeColW = Math.round(clampNum(width * 0.2, 136, 230));
    const textX = x + railSize + badgeColW + paddingX;
    const textW = Math.max(120, x + width - textX - paddingX);
    const titleH = showBody ? Math.round(height * 0.48) : height - paddingY * 2;
    const titleY = showBody ? y + Math.round(height * 0.1) : y + paddingY;
    const bodyY = titleY + titleH + 4;
    const bodyH = Math.max(24, y + height - bodyY - paddingY);

    return {
      flow,
      box: { x, y, width, height },
      aspectRatio,
      railSize,
      paddingX,
      paddingY,
      gap,
      showDivider: false,
      showBody,
      showSource,
      typography: {
        badgeSize,
        titleSize,
        bodySize,
        sourceSize,
        maxTitleLines: 1,
        maxBodyLines: showBody ? 2 : 0,
      },
      rects: {
        rail: { x, y, width: railSize, height },
        header: { x: x + railSize, y, width: badgeColW, height },
        badge: {
          x: x + railSize + 12,
          y: y + Math.round((height - (badgeSize + 12)) / 2),
          width: Math.max(60, badgeColW - 24),
          height: badgeSize + 12,
        },
        title: { x: textX, y: titleY, width: textW, height: titleH },
        divider: { x: textX, y: bodyY - 2, width: textW, height: 0 },
        body: { x: textX, y: bodyY, width: textW, height: bodyH },
        footer: { x: textX, y: y + height - 34, width: textW, height: 0 },
        source: { x: textX, y: y + height - 34, width: textW, height: 28 },
      },
    };
  }

  // Vertical Stack (`column`)
  const headerH = Math.round(clampNum(badgeSize * 2.5, 42, 66));
  const footerH =
    hasSource && height >= 260
      ? Math.round(clampNum(sourceSize * 2.4, 40, 56))
      : 0;
  const showSource = footerH > 0;
  const contentTop = y + railSize + headerH + Math.round(paddingY * 0.75);
  const contentBottom = y + height - footerH - paddingY;
  const availH = Math.max(60, contentBottom - contentTop);
  const innerX = x + paddingX;
  const innerW = Math.max(120, width - paddingX * 2);

  const maxTitleLines = headlineLen > 16 && availH > 120 ? 2 : 1;
  const titleH = Math.round(
    clampNum(
      titleSize * 1.28 * maxTitleLines,
      38,
      availH * (hasBody ? 0.42 : 0.85),
    ),
  );
  const dividerY = contentTop + titleH + Math.round(gap * 0.7);
  const showDivider = hasBody && availH >= titleH + 64;
  const bodyY = dividerY + (showDivider ? gap : 6);
  const bodyH = Math.max(0, contentBottom - bodyY);
  const showBody = hasBody && bodyH >= bodySize * 1.3;
  const maxBodyLines = showBody
    ? Math.max(1, Math.min(5, Math.floor(bodyH / (bodySize * 1.42))))
    : 0;

  return {
    flow,
    box: { x, y, width, height },
    aspectRatio,
    railSize,
    paddingX,
    paddingY,
    gap,
    showDivider,
    showBody,
    showSource,
    typography: {
      badgeSize,
      titleSize,
      bodySize,
      sourceSize,
      maxTitleLines,
      maxBodyLines,
    },
    rects: {
      rail: { x, y, width, height: railSize },
      header: { x, y: y + railSize, width, height: headerH },
      badge: {
        x: innerX,
        y: y + railSize + Math.round((headerH - (badgeSize + 10)) / 2),
        width: innerW,
        height: badgeSize + 10,
      },
      title: { x: innerX, y: contentTop, width: innerW, height: titleH },
      divider: {
        x: innerX,
        y: dividerY,
        width: innerW,
        height: showDivider ? 2 : 0,
      },
      body: { x: innerX, y: bodyY, width: innerW, height: bodyH },
      footer: { x, y: y + height - footerH, width, height: footerH },
      source: {
        x: innerX,
        y: y + height - footerH + Math.round((footerH - (sourceSize + 10)) / 2),
        width: innerW,
        height: sourceSize + 10,
      },
    },
  };
}

// ---------------------------------------------------------------------------
// 5. Role Archetype Compiler -> Valid WebCG HtmlDocument (Sandbox-Safe)
// ---------------------------------------------------------------------------

function rgbaFromHex(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(2)})`;
}

/**
 * Compiles ONE reusable Role Archetype + Controlled Theme Tokens + Adaptive Slot Layout
 * into a validated, transparent 1920x1080 WebCG HtmlDocument (supports glass blur,
 * directional gradients, solid matte plates, horizontal/vertical responsive flow,
 * tabular-nums, and WAAPI clip-path wipes).
 */
export function compileRoleToHtmlDocument(input: {
  role: ShowRoleKey;
  zone: ShowZoneRect;
  theme: ShowThemeTokens;
  sampleValues: {
    badge: string;
    headline: string;
    body: string;
    source: string;
  };
  maxHeadlineChars?: number;
  maxBodyChars?: number;
  revisionId?: string;
}): ShowHtmlDocument {
  const solved = solveAdaptiveSlotLayout({
    zone: input.zone,
    role: input.role,
    maxHeadlineChars:
      input.maxHeadlineChars ?? input.sampleValues.headline.length,
    maxBodyChars: input.maxBodyChars ?? input.sampleValues.body.length,
    hasBody: Boolean(input.sampleValues.body.trim()),
    hasSource: Boolean(input.sampleValues.source.trim()),
  });

  const { theme } = input;
  const bgCss =
    theme.effect === "gradient"
      ? `linear-gradient(${theme.gradientAngle}deg, ${rgbaFromHex(theme.surfaceBg, theme.surfaceOpacity)} 0%, ${rgbaFromHex(theme.surfaceBgAlt, theme.surfaceOpacity)} 100%)`
      : rgbaFromHex(theme.surfaceBg, theme.surfaceOpacity);
  const blurRule =
    theme.effect === "glass-blur"
      ? `backdrop-filter: blur(${theme.blurPx}px); -webkit-backdrop-filter: blur(${theme.blurPx}px);`
      : "";

  const isHorizontal = solved.flow === "horizontal";

  const html = `<main class="stage" aria-label="${SHOW_ROLE_META[input.role].label}">
  <section class="plate ${isHorizontal ? "is-row" : "is-col"}" data-step="main">
    <span class="rail" aria-hidden="true"></span>
    <header class="head">
      <span class="badge" data-field="badge"></span>
    </header>
    <div class="content">
      <h1 class="headline" data-field="headline"></h1>
      ${solved.showDivider ? '<span class="divider" aria-hidden="true"></span>' : ""}
      <p class="body" data-field="body"></p>
    </div>
    <footer class="foot">
      <span class="source" data-field="source"></span>
    </footer>
  </section>
</main>`;

  const css = `:host {
  --bg: ${bgCss};
  --bg-alt: ${theme.surfaceBgAlt};
  --accent: ${theme.accent};
  --accent-2: ${theme.accentSecondary};
  --accent-ink: ${theme.accentInk};
  --ink: ${theme.inkPrimary};
  --ink-sub: ${theme.inkSecondary};
  --border: ${theme.borderColor};
  --radius: ${theme.radiusPx}px;
  font-family: 'WebCG Preview', sans-serif;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: 100%; height: 100%; background: transparent; overflow: hidden; }
.stage {
  position: relative;
  width: 100%;
  height: 100%;
  font-variant-numeric: tabular-nums;
  -webkit-font-smoothing: antialiased;
}
.plate {
  position: absolute;
  left: ${solved.box.x}px;
  top: ${solved.box.y}px;
  width: ${solved.box.width}px;
  height: ${solved.box.height}px;
  background: var(--bg);
  ${blurRule}
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: hidden;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.36);
  color: var(--ink);
}
.plate.is-row {
  display: grid;
  grid-template-columns: ${solved.railSize}px minmax(120px, auto) minmax(0, 1fr);
  align-items: stretch;
}
.plate.is-row .rail { background: var(--accent); }
.plate.is-row .head {
  display: flex;
  align-items: center;
  padding: 0 20px;
  background: var(--accent);
  color: var(--accent-ink);
}
.plate.is-row .badge {
  font-size: ${solved.typography.badgeSize}px;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  white-space: nowrap;
}
.plate.is-row .content {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
  padding: ${solved.paddingY}px ${solved.paddingX}px;
  min-width: 0;
}
.plate.is-row .headline {
  font-size: ${solved.typography.titleSize}px;
  font-weight: 800;
  line-height: 1.18;
  letter-spacing: -0.02em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.plate.is-row .body {
  font-size: ${solved.typography.bodySize}px;
  line-height: 1.32;
  color: var(--ink-sub);
  display: -webkit-box;
  -webkit-line-clamp: ${Math.max(1, solved.typography.maxBodyLines)};
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.plate.is-row .body:empty,
.plate.is-row .foot { display: none; }

.plate.is-col {
  display: flex;
  flex-direction: column;
}
.plate.is-col .rail {
  height: ${solved.railSize}px;
  background: linear-gradient(90deg, var(--accent) 0%, var(--accent-2) 100%);
  flex-shrink: 0;
}
.plate.is-col .head {
  display: flex;
  align-items: center;
  padding: 12px ${solved.paddingX}px;
  background: ${rgbaFromHex(theme.surfaceBgAlt, theme.effect === "glass-blur" ? 0.65 : 0.96)};
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}
.plate.is-col .badge {
  font-size: ${solved.typography.badgeSize}px;
  font-weight: 800;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  color: var(--accent);
}
.plate.is-col .content {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: ${solved.gap}px;
  padding: ${solved.paddingY}px ${solved.paddingX}px;
  min-height: 0;
  overflow: hidden;
}
.plate.is-col .headline {
  font-size: ${solved.typography.titleSize}px;
  font-weight: 800;
  line-height: 1.2;
  letter-spacing: -0.02em;
  word-break: keep-all;
  display: -webkit-box;
  -webkit-line-clamp: ${Math.max(1, solved.typography.maxTitleLines)};
  -webkit-box-orient: vertical;
  overflow: hidden;
  flex-shrink: 0;
}
.plate.is-col .divider {
  display: block;
  height: 2px;
  width: 100%;
  background: var(--border);
  flex-shrink: 0;
}
.plate.is-col .body {
  font-size: ${solved.typography.bodySize}px;
  line-height: 1.44;
  color: var(--ink-sub);
  word-break: keep-all;
  display: -webkit-box;
  -webkit-line-clamp: ${Math.max(1, solved.typography.maxBodyLines || 3)};
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.plate.is-col .body:empty { display: none; }
.plate.is-col .foot {
  padding: 10px ${solved.paddingX}px;
  background: var(--accent);
  color: var(--accent-ink);
  flex-shrink: 0;
}
.plate.is-col .foot:has(.source:empty) { display: none; }
.plate.is-col .source {
  font-size: ${solved.typography.sourceSize}px;
  font-weight: 800;
  letter-spacing: 0.06em;
}
@media (prefers-reduced-motion: reduce) {
  * { animation: none !important; transition: none !important; }
}`;

  const js = `export default (graphic) => {
  const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const wipe = async ({ signal }, leaving = false) => {
    if (reduced()) return;
    const jobs = [];
    for (const { root } of graphic.targets) {
      const el = root.querySelector('.plate');
      if (!el) continue;
      const anim = el.animate(
        leaving
          ? [{ opacity: 1, clipPath: 'inset(0 0% 0 0)' }, { opacity: 0, clipPath: 'inset(0 0 0 100%)' }]
          : [{ opacity: 0, clipPath: 'inset(0 100% 0 0)' }, { opacity: 1, clipPath: 'inset(0 0% 0 0)' }],
        { duration: leaving ? 200 : 320, easing: leaving ? 'cubic-bezier(0.4, 0, 1, 1)' : 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both' }
      );
      const abort = () => anim.cancel();
      signal?.addEventListener('abort', abort, { once: true });
      jobs.push(anim.finished.catch(() => {}).finally(() => signal?.removeEventListener('abort', abort)));
    }
    await Promise.all(jobs);
  };
  const cancelAll = () => {
    for (const { root } of graphic.targets) {
      const el = root.querySelector('.plate');
      if (el) for (const a of el.getAnimations()) a.cancel();
    }
  };
  return {
    prepare() {},
    settle() { cancelAll(); },
    show: (ctx) => wipe(ctx, false),
    goto: (ctx) => wipe(ctx, false),
    update() {},
    out: (ctx) => wipe(ctx, true),
    dispose: cancelAll,
  };
};`;

  const doc = htmlDocumentSchema.parse({
    revision: input.revisionId ?? `sb-${input.role}-1`,
    layout: {
      sourceId: null,
      sourceTitle: "Full Frame 16:9",
      sourceSignature: "1920x1080",
      sourceDraft: false,
      grid: {
        width: 1920,
        height: 1080,
        safe: 5,
        showSafe: true,
        guide: 0,
        reference: null,
        root: {
          kind: "layout",
          cells: [
            {
              id: "full",
              name: "Full Frame 16:9",
              kind: "area",
              x: 0,
              y: 0,
              width: 1,
              height: 1,
            },
          ],
        },
      },
      selectedIds: ["full"],
      mode: "combined",
    },
    html,
    css,
    js,
    playoutMotion: { in: true, out: true },
    fields: [
      { id: "badge", key: "badge", label: "배지", type: "text" },
      { id: "headline", key: "headline", label: "핵심 제목", type: "text" },
      { id: "body", key: "body", label: "보조 설명", type: "multiline" },
      { id: "source", key: "source", label: "출처 · 하단", type: "text" },
    ],
    values: {
      badge: input.sampleValues.badge,
      headline: input.sampleValues.headline,
      body: input.sampleValues.body,
      source: input.sampleValues.source,
    },
    steps: [{ id: "main", label: "기본 표시" }],
  });

  const securityIssue = findLiveHtmlSecurityIssue(doc);
  if (securityIssue) {
    throw new Error(`Show Builder HTML security violation: ${securityIssue}`);
  }
  return doc;
}
