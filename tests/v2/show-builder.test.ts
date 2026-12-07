import {
  buildPromotedAssetId,
  buildShowPackageAssetId,
  buildShowStoryboardFromMaterial,
  compileRoleToHtmlDocument,
  contrastRatio,
  findLiveHtmlSecurityIssue,
  generateSeededThemeTokens,
  htmlDocumentSchema,
  isShowPackageAssetId,
  SHOW_CORNER_STYLES,
  SHOW_FORMAT_PROFILES,
  SHOW_PLUGIN_CATALOG,
  SHOW_SURFACE_EFFECTS,
  SHOW_THEME_MOODS,
  type ShowFormatId,
  solveAdaptiveSlotLayout,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  compileRoleToNativeEditorDocument,
  compileShowPackagePlan,
  resolveShowPluginDocument,
} from "../../apps/studio/src/features/show-builder/compile-show-package";

describe("AI Show Builder — 3-Tier Asset Hygiene", () => {
  it("prefixes show package assets with showpkg- and promotes to clean non-prefixed IDs", () => {
    const pkgId = buildShowPackageAssetId("Cosmos Lab EP01", "fact-tip");
    expect(pkgId).toBe("showpkg-cosmos-lab-ep01-fact-tip");
    expect(isShowPackageAssetId(pkgId)).toBe(true);
    expect(isShowPackageAssetId("manual-lower-third")).toBe(false);

    const promoted = buildPromotedAssetId(pkgId, "a1b2c3");
    expect(isShowPackageAssetId(promoted)).toBe(false);
    expect(promoted).toBe("cosmos-lab-ep01-fact-tip-a1b2c3");
  });
});

describe("AI Show Builder — 2-Pass Long Script + Research Splitting", () => {
  it("splits long scripts with headings and matches overlapping research notes across all 4 formats", () => {
    const formats: ShowFormatId[] = [
      "explainer",
      "news",
      "variety",
      "gaming-sports",
    ];
    for (const formatId of formats) {
      const profile = SHOW_FORMAT_PROFILES[formatId];
      const board = buildShowStoryboardFromMaterial({
        formatId,
        showTitle: profile.sampleTitle,
        script: profile.sampleScript,
        research: profile.sampleResearch,
      });

      expect(board.scenes.length).toBeGreaterThanOrEqual(2);
      const totalCues = board.scenes.reduce((n, s) => n + s.cues.length, 0);
      expect(totalCues).toBeGreaterThanOrEqual(3);
      for (const scene of board.scenes) {
        expect(scene.title.trim().length).toBeGreaterThan(0);
        for (const cue of scene.cues) {
          expect(cue.headline.trim().length).toBeGreaterThan(0);
        }
      }
    }
  });
});

describe("AI Show Builder — Controlled Mood Theme & Seeded Effect Randomizer", () => {
  it("enforces WCAG >= 4.5:1 primary contrast across every mood, effect, corner, and seed", () => {
    for (const mood of SHOW_THEME_MOODS) {
      for (const effect of SHOW_SURFACE_EFFECTS) {
        for (const corner of SHOW_CORNER_STYLES) {
          for (let seed = 0; seed < 5; seed++) {
            const tokens = generateSeededThemeTokens({
              mood,
              paletteSeed: seed,
              effect,
              corner,
            });
            expect(tokens.contrastRatio).toBeGreaterThanOrEqual(4.5);
            expect(
              contrastRatio(tokens.inkPrimary, tokens.surfaceBg),
            ).toBeGreaterThanOrEqual(4.5);

            if (mood === "news") {
              expect(tokens.radiusPx).toBeLessThanOrEqual(2);
            }
            if (effect === "glass-blur") {
              expect(tokens.blurPx).toBeGreaterThan(0);
              expect(tokens.surfaceOpacity).toBeLessThan(0.95);
            } else {
              expect(tokens.blurPx).toBe(0);
            }
          }
        }
      }
    }
  });
});

describe("AI Show Builder — Intelligent Adaptive Slot Layout Solver", () => {
  it("switches automatically between horizontal strap and vertical card across W/H 2.75 threshold", () => {
    const horizontal = solveAdaptiveSlotLayout({
      role: "lower-third",
      zone: { x: 0.05, y: 0.78, width: 0.62, height: 0.14 },
      maxHeadlineChars: 24,
      maxBodyChars: 48,
      hasBody: true,
      hasSource: true,
    });
    expect(horizontal.flow).toBe("horizontal");
    expect(horizontal.aspectRatio).toBeGreaterThanOrEqual(2.75);
    expect(horizontal.typography.titleSize).toBeGreaterThanOrEqual(24);
    expect(horizontal.typography.bodySize).toBeGreaterThanOrEqual(18);
    expect(horizontal.typography.badgeSize).toBeGreaterThanOrEqual(14);

    const vertical = solveAdaptiveSlotLayout({
      role: "fact-tip",
      zone: { x: 0.61, y: 0.14, width: 0.34, height: 0.62 },
      maxHeadlineChars: 24,
      maxBodyChars: 80,
      hasBody: true,
      hasSource: true,
    });
    expect(vertical.flow).toBe("vertical");
    expect(vertical.aspectRatio).toBeLessThan(2.75);
    expect(vertical.showBody).toBe(true);
    expect(vertical.showDivider).toBe(true);
    expect(vertical.showSource).toBe(true);
    expect(vertical.typography.titleSize).toBeGreaterThan(
      vertical.typography.bodySize,
    );
    expect(vertical.typography.bodySize).toBeGreaterThan(
      vertical.typography.badgeSize,
    );
  });
});

describe("AI Show Builder — Role Master & Hybrid Package Compilation", () => {
  it("compiles glass-blur roles into sandbox-safe HtmlDocument with backdrop-filter", () => {
    const theme = generateSeededThemeTokens({
      mood: "variety",
      paletteSeed: 1,
      effect: "glass-blur",
      corner: "rounded",
    });
    const doc = compileRoleToHtmlDocument({
      role: "fact-tip",
      zone: { x: 0.6, y: 0.16, width: 0.35, height: 0.44 },
      theme,
      sampleValues: {
        badge: "KEY FACT",
        headline: "사건의 지평선과 시간 지연",
        body: "중력이 강할수록 외부 관찰자 기준 시간이 느리게 흐릅니다.",
        source: "코스모스 랩",
      },
    });
    expect(() => htmlDocumentSchema.parse(doc)).not.toThrow();
    expect(findLiveHtmlSecurityIssue(doc)).toBeNull();
    expect(doc.css).toContain("backdrop-filter: blur(");
  });

  it("deduplicates many cues into minimal Role Masters and routes glass-blur to HTML while keeping solid/gradient native-editable", () => {
    const profile = SHOW_FORMAT_PROFILES.explainer;
    const board = buildShowStoryboardFromMaterial({
      formatId: "explainer",
      showTitle: profile.sampleTitle,
      script: profile.sampleScript,
      research: profile.sampleResearch,
    });

    const nativeTheme = generateSeededThemeTokens({
      mood: "pastel",
      paletteSeed: 0,
      effect: "gradient",
      corner: "soft",
    });
    const nativePlan = compileShowPackagePlan({
      showTitle: profile.sampleTitle,
      formatId: "explainer",
      scenes: board.scenes,
      theme: nativeTheme,
      zones: profile.defaultZones,
      selectedPlugins: ["news-ticker"],
      preferNative: true,
    });

    expect(nativePlan.totalCueCount).toBeGreaterThan(
      nativePlan.roleMasters.length,
    );
    expect(nativePlan.roleMasters.length).toBeLessThanOrEqual(5);
    expect(
      nativePlan.roleMasters.every((m) => isShowPackageAssetId(m.assetId)),
    ).toBe(true);
    expect(nativePlan.roleMasters.every((m) => m.targetKind === "native")).toBe(
      true,
    );
    // Verify Native graphic document respects required: false when default is set
    for (const master of nativePlan.roleMasters) {
      for (const field of master.nativeDocument.fields ?? []) {
        if (field.default !== undefined) {
          expect(field.required).toBe(false);
        }
      }
      const { document } = compileRoleToNativeEditorDocument({
        role: master.role,
        zone: profile.defaultZones[master.role],
        theme: nativeTheme,
        sampleValues: master.sampleValues,
      });
      expect(document.elements.length).toBeGreaterThanOrEqual(5);
    }

    // Switching to glass-blur automatically routes role masters to HTML
    const blurTheme = generateSeededThemeTokens({
      mood: "gaming",
      paletteSeed: 2,
      effect: "glass-blur",
      corner: "soft",
    });
    const blurPlan = compileShowPackagePlan({
      showTitle: profile.sampleTitle,
      formatId: "explainer",
      scenes: board.scenes,
      theme: blurTheme,
      zones: profile.defaultZones,
      selectedPlugins: ["match-scorebug", "table-tennis-scoreboard"],
      preferNative: true,
    });
    expect(blurPlan.roleMasters.every((m) => m.targetKind === "html")).toBe(
      true,
    );
    expect(blurPlan.pluginMasters).toHaveLength(2);
  });

  it("resolves all 7 real-time HTML plugins to valid documents", () => {
    for (const plugin of SHOW_PLUGIN_CATALOG) {
      const doc = resolveShowPluginDocument(plugin.id);
      expect(doc.html.length).toBeGreaterThan(20);
      expect(doc.fields.length).toBeGreaterThan(0);
    }
  });
});
