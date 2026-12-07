import {
  type AdaptiveSlotLayout,
  buildShowPackageAssetId,
  compileRoleToHtmlDocument,
  SHOW_FORMAT_PROFILES,
  SHOW_PLUGIN_CATALOG,
  SHOW_ROLE_META,
  type ShowFormatId,
  type ShowPluginId,
  type ShowRoleKey,
  type ShowSceneDraft,
  type ShowThemeTokens,
  type ShowZoneRect,
  solveAdaptiveSlotLayout,
} from "@webcg/contracts";
import type {
  GraphicDocument,
  GraphicElement,
  GraphicField,
} from "../graphic-editor/graphic-document";
import type { HtmlDocument } from "../html-editor/html-graphic-document";
import { htmlTickerExample } from "../html-editor/html-operator-examples";
import { baseballScorebugShowcase } from "../html-editor/showcases/baseball-scorebug";
import { basketballScorebugShowcase } from "../html-editor/showcases/basketball-scorebug";
import { debateShowcase } from "../html-editor/showcases/debate";
import { matchScorebugShowcase } from "../html-editor/showcases/match-scorebug";
import { showcaseDocument } from "../html-editor/showcases/shared";
import { tableTennisScoreboardShowcase } from "../html-editor/showcases/table-tennis-scoreboard";
import { volleyballScoreboardShowcase } from "../html-editor/showcases/volleyball-scoreboard";

export type CompiledRoleMaster = {
  role: ShowRoleKey;
  assetId: string;
  title: string;
  targetKind: "native" | "html";
  cueCount: number;
  solvedLayout: AdaptiveSlotLayout;
  sampleValues: {
    badge: string;
    headline: string;
    body: string;
    source: string;
  };
  htmlDocument: HtmlDocument;
  nativeDocument: GraphicDocument;
};

export type CompiledPluginMaster = {
  pluginId: ShowPluginId;
  assetId: string;
  title: string;
  category: string;
  htmlDocument: HtmlDocument;
};

export type CompiledShowPackagePlan = {
  showTitle: string;
  packageSlug: string;
  formatId: ShowFormatId;
  theme: ShowThemeTokens;
  scenes: ShowSceneDraft[];
  roleMasters: CompiledRoleMaster[];
  pluginMasters: CompiledPluginMaster[];
  totalCueCount: number;
  totalMasterCount: number;
};

/**
 * 1단계: 선택한 실시간 HTML 플러그인 ID를 검증된 WebCG 방송용 HtmlDocument로 해석합니다.
 * 각 플러그인은 투명 1920x1080 오버레이 계약을 준수합니다.
 */
export function resolveShowPluginDocument(
  pluginId: ShowPluginId,
): HtmlDocument {
  switch (pluginId) {
    case "match-scorebug":
      return matchScorebugShowcase();
    case "table-tennis-scoreboard":
      return tableTennisScoreboardShowcase();
    case "baseball-scorebug":
      return baseballScorebugShowcase();
    case "basketball-scorebug":
      return basketballScorebugShowcase();
    case "volleyball-scoreboard":
      return volleyballScoreboardShowcase();
    case "debate":
      return debateShowcase();
    case "news-ticker":
      return showcaseDocument(htmlTickerExample());
  }
}

function makeBaseElement(
  partial: Partial<GraphicElement> &
    Pick<
      GraphicElement,
      "id" | "name" | "type" | "x" | "y" | "width" | "height"
    >,
): GraphicElement {
  return {
    rotation: 0,
    opacity: 100,
    hidden: false,
    locked: false,
    color: "#ffffff",
    fill: null,
    stroke: null,
    shadow: null,
    text: "",
    fontSize: 28,
    bold: false,
    fontFamily: "suit",
    fontWeight: 700,
    align: "left",
    radius: 0,
    source: "",
    fit: "cover",
    ...partial,
  };
}

/**
 * 2단계: 지능형 레이아웃 결과(AdaptiveSlotLayout) + 테마 토큰을
 * Figma형 네이티브 그래픽 에디터(GraphicDocument) 도형/텍스트 레이어로 컴파일합니다.
 * - `solid`, `accent-rail`, `gradient` 효과를 네이티브로 정확히 표현합니다.
 * - `default`가 있는 필드는 계약 규칙에 따라 `required: false`로 설정합니다.
 */
export function compileRoleToNativeEditorDocument(input: {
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
}): { document: GraphicDocument; solved: AdaptiveSlotLayout } {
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
  const r = solved.rects;
  const isHorizontal = solved.flow === "horizontal";

  // 2-1. 배경 플레이트: 그라데이션 효과일 경우 선형 그라데이션 채우기를 생성합니다.
  const plateFill =
    theme.effect === "gradient"
      ? {
          type: "linear" as const,
          start: { x: 0, y: 0 },
          end: { x: 1, y: 1 },
          stops: [
            {
              id: "stop-start",
              offset: 0,
              color: theme.surfaceBg,
              opacity: Math.round(theme.surfaceOpacity * 100),
            },
            {
              id: "stop-end",
              offset: 100,
              color: theme.surfaceBgAlt,
              opacity: Math.round(theme.surfaceOpacity * 100),
            },
          ],
        }
      : null;

  const elements: GraphicElement[] = [
    // 바탕 플레이트
    makeBaseElement({
      id: "plate-bg",
      name: "바탕 플레이트",
      type: "rect",
      x: solved.box.x,
      y: solved.box.y,
      width: solved.box.width,
      height: solved.box.height,
      color: theme.surfaceBg,
      opacity: Math.round(theme.surfaceOpacity * 100),
      fill: plateFill,
      radius: theme.radiusPx,
      stroke: {
        enabled: true,
        color: theme.accent,
        width: 1,
        opacity: 28,
      },
      shadow: {
        enabled: true,
        color: "#000000",
        opacity: 36,
        x: 0,
        y: 10,
        blur: 24,
      },
      exposed: ["color", "fill"],
    }),
    // 강조 컬러 레일
    makeBaseElement({
      id: "accent-rail",
      name: "강조 레일",
      type: "rect",
      x: r.rail.x,
      y: r.rail.y,
      width: r.rail.width,
      height: r.rail.height,
      color: theme.accent,
      radius: 0,
      exposed: ["color"],
    }),
    // 배지 헤더 바
    makeBaseElement({
      id: "header-bar",
      name: "헤더 배경",
      type: "rect",
      x: r.header.x,
      y: r.header.y,
      width: r.header.width,
      height: r.header.height,
      color: isHorizontal ? theme.accent : theme.surfaceBgAlt,
      opacity: 96,
      radius: 0,
    }),
    // 배지 텍스트 (필드 바인딩)
    makeBaseElement({
      id: "field-badge",
      name: "배지",
      type: "text",
      fieldId: "badge",
      contentDefault: "field",
      x: r.badge.x,
      y: r.badge.y,
      width: r.badge.width,
      height: r.badge.height,
      color: isHorizontal ? theme.accentInk : theme.accent,
      text: input.sampleValues.badge,
      fontSize: solved.typography.badgeSize,
      bold: true,
      fontFamily: "suit",
      fontWeight: 700,
      align: isHorizontal ? "center" : "left",
      verticalAlign: "middle",
      textFit: "shrink",
      minFontSize: 12,
      maxLines: 1,
    }),
    // 핵심 제목 텍스트 (필드 바인딩)
    makeBaseElement({
      id: "field-headline",
      name: "핵심 제목",
      type: "text",
      fieldId: "headline",
      contentDefault: "field",
      x: r.title.x,
      y: r.title.y,
      width: r.title.width,
      height: r.title.height,
      color: theme.inkPrimary,
      text: input.sampleValues.headline,
      fontSize: solved.typography.titleSize,
      bold: true,
      fontFamily: "suit",
      fontWeight: 700,
      align: "left",
      verticalAlign: isHorizontal ? "middle" : "top",
      textFit: solved.typography.maxTitleLines > 1 ? "wrap" : "shrink",
      minFontSize: 18,
      maxLines: solved.typography.maxTitleLines,
      lineHeight: 122,
    }),
  ];

  // 2-2. 세로형 카드에서 본문과 제목 사이 구분선을 조건부 추가합니다.
  if (solved.showDivider && r.divider.height > 0) {
    elements.push(
      makeBaseElement({
        id: "divider-line",
        name: "구분선",
        type: "rect",
        x: r.divider.x,
        y: r.divider.y,
        width: r.divider.width,
        height: r.divider.height,
        color: theme.accent,
        opacity: 36,
      }),
    );
  }

  // 2-3. 본문 텍스트 (박스 높이가 충분할 때 배치)
  if (solved.showBody && r.body.height > 0) {
    elements.push(
      makeBaseElement({
        id: "field-body",
        name: "보조 설명",
        type: "text",
        fieldId: "body",
        contentDefault: "field",
        x: r.body.x,
        y: r.body.y,
        width: r.body.width,
        height: r.body.height,
        color: theme.inkSecondary,
        text: input.sampleValues.body,
        fontSize: solved.typography.bodySize,
        bold: false,
        fontFamily: "suit",
        fontWeight: 500,
        align: "left",
        verticalAlign: "top",
        textFit: "wrap",
        minFontSize: 15,
        maxLines: Math.max(1, solved.typography.maxBodyLines),
        lineHeight: 142,
      }),
    );
  }

  // 2-4. 하단 출처 바 (세로형 카드에 충분한 여유가 있을 때 배치)
  if (solved.showSource && r.footer.height > 0) {
    elements.push(
      makeBaseElement({
        id: "footer-bar",
        name: "하단 출처 바",
        type: "rect",
        x: r.footer.x,
        y: r.footer.y,
        width: r.footer.width,
        height: r.footer.height,
        color: theme.accent,
      }),
      makeBaseElement({
        id: "field-source",
        name: "출처 · 하단",
        type: "text",
        fieldId: "source",
        contentDefault: "field",
        x: r.source.x,
        y: r.source.y,
        width: r.source.width,
        height: r.source.height,
        color: theme.accentInk,
        text: input.sampleValues.source,
        fontSize: solved.typography.sourceSize,
        bold: true,
        fontFamily: "suit",
        fontWeight: 700,
        align: "left",
        verticalAlign: "middle",
        textFit: "shrink",
        minFontSize: 12,
        maxLines: 1,
      }),
    );
  }

  const fields: GraphicField[] = [
    {
      id: "badge",
      label: "배지",
      type: "text",
      required: false,
      default: input.sampleValues.badge,
    },
    {
      id: "headline",
      label: "핵심 제목",
      type: "text",
      required: false,
      default: input.sampleValues.headline,
    },
  ];
  if (solved.showBody && r.body.height > 0) {
    fields.push({
      id: "body",
      label: "보조 설명",
      type: "text",
      required: false,
      default: input.sampleValues.body,
    });
  }
  if (solved.showSource && r.footer.height > 0) {
    fields.push({
      id: "source",
      label: "출처 · 하단",
      type: "text",
      required: false,
      default: input.sampleValues.source,
    });
  }

  return {
    solved,
    document: {
      width: 1920,
      height: 1080,
      elements,
      groups: [],
      fields,
    },
  };
}

/**
 * 3단계: 4단계 쇼 빌더의 전체 설정(장면별 큐 + 테마 + 조정된 그리드 영역 + 플러그인)을
 * 재사용 가능한 최소 역할 마스터(4~6개) 패키지로 컴파일합니다.
 * - 30개 자막 큐가 있어도 역할별로 중복을 제거해 단 4~5개의 마스터만 생성합니다.
 * - `glass-blur` 효과는 CSS backdrop-filter가 필요하므로 HTML 그래픽으로 자동 컴파일하고,
 *   그 외 효과는 `preferNative` 설정에 따라 Figma 편집 가능한 네이티브 그래픽으로 컴파일합니다.
 */
export function compileShowPackagePlan(input: {
  showTitle: string;
  packageSlug?: string;
  formatId: ShowFormatId;
  scenes: ShowSceneDraft[];
  theme: ShowThemeTokens;
  zones: Record<ShowRoleKey, ShowZoneRect>;
  selectedPlugins: ShowPluginId[];
  preferNative?: boolean;
}): CompiledShowPackagePlan {
  const showTitle = input.showTitle.trim() || "새 방송 쇼 패키지";
  const slugBase =
    (input.packageSlug || showTitle)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || `${input.formatId}-show`;
  const profile = SHOW_FORMAT_PROFILES[input.formatId];
  const preferNative = input.preferNative ?? true;

  // 3-1. 장면별 모든 큐를 역할(Role)별로 그룹화해 최장 글자 수와 대표 문구를 집계합니다.
  const cuesByRole = new Map<
    ShowRoleKey,
    Array<{
      badge: string;
      headline: string;
      body: string;
      source: string;
    }>
  >();

  let totalCueCount = 0;
  for (const scene of input.scenes) {
    for (const cue of scene.cues) {
      totalCueCount += 1;
      const list = cuesByRole.get(cue.role) ?? [];
      list.push({
        badge: cue.badge || SHOW_ROLE_META[cue.role].defaultBadge,
        headline: cue.headline,
        body: cue.body,
        source: cue.source,
      });
      cuesByRole.set(cue.role, list);
    }
  }

  // 3-2. 실제 사용된 역할(없으면 포맷 기본 활성 역할)만 마스터 그래픽으로 컴파일합니다.
  const activeRoles: ShowRoleKey[] =
    cuesByRole.size > 0
      ? ([...cuesByRole.keys()] as ShowRoleKey[])
      : [...profile.activeRoles];

  const roleMasters: CompiledRoleMaster[] = activeRoles.map((role) => {
    const roleCues = cuesByRole.get(role) ?? [];
    const first = roleCues[0] ?? {
      badge: SHOW_ROLE_META[role].defaultBadge,
      headline: `${showTitle} · ${SHOW_ROLE_META[role].label}`,
      body: SHOW_ROLE_META[role].description,
      source: showTitle,
    };
    const maxHeadlineChars = Math.max(
      first.headline.length,
      ...roleCues.map((c) => c.headline.length),
    );
    const maxBodyChars = Math.max(
      first.body.length,
      ...roleCues.map((c) => c.body.length),
    );
    const zone = input.zones[role] ?? profile.defaultZones[role];
    const targetKind: "native" | "html" =
      input.theme.effect === "glass-blur" || !preferNative ? "html" : "native";

    const htmlDocument = compileRoleToHtmlDocument({
      role,
      zone,
      theme: input.theme,
      sampleValues: first,
      maxHeadlineChars,
      maxBodyChars,
      revisionId: `${slugBase}-${role}-${input.theme.paletteSeed}`,
    });

    const nativeCompiled = compileRoleToNativeEditorDocument({
      role,
      zone,
      theme: input.theme,
      sampleValues: first,
      maxHeadlineChars,
      maxBodyChars,
    });

    return {
      role,
      assetId: buildShowPackageAssetId(slugBase, role),
      title: `[${showTitle}] ${SHOW_ROLE_META[role].label}`,
      targetKind,
      cueCount: roleCues.length,
      solvedLayout: nativeCompiled.solved,
      sampleValues: first,
      htmlDocument,
      nativeDocument: nativeCompiled.document,
    };
  });

  // 3-3. 선택된 실시간 데이터 HTML 플러그인도 동일한 showpkg- 격리 접두사로 묶습니다.
  const pluginMasters: CompiledPluginMaster[] = input.selectedPlugins.map(
    (pluginId) => {
      const desc = SHOW_PLUGIN_CATALOG.find((p) => p.id === pluginId);
      return {
        pluginId,
        assetId: buildShowPackageAssetId(slugBase, pluginId),
        title: `[${showTitle}] ${desc?.title ?? pluginId}`,
        category: desc?.category ?? "PLUGIN",
        htmlDocument: resolveShowPluginDocument(pluginId),
      };
    },
  );

  return {
    showTitle,
    packageSlug: slugBase,
    formatId: input.formatId,
    theme: input.theme,
    scenes: input.scenes,
    roleMasters,
    pluginMasters,
    totalCueCount,
    totalMasterCount: roleMasters.length + pluginMasters.length,
  };
}
