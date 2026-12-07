/**
 * True-dogfooding visual capture & verification pipeline for WebCg-k README assets.
 *
 * Runs the REAL Connected WebCg-k stack against a disposable local PostgreSQL container:
 *   - Real Fastify API (`apps/api/src/app.ts`) with PostgreSQL persistence, registered fonts & Live Studio relay
 *   - Real Connected Studio (`apps/studio`, NO Mockup pill, NO fake DOM text hacks)
 *   - Real Standalone Renderer (`apps/renderer`) rendering native & HTML graphics at 1920x1080 RGBA
 *
 * Creator Walkthrough Story ("COSMOS LAB · Inside a Black Hole"):
 *   1. `docs/assets/ui-grid-editor-en.webp`     — Safe-area Layout Grid Designer
 *   2. `docs/assets/ui-graphic-editor-en.webp`  — Figma-like Native Graphic Editor (design 1 Physics Tip template)
 *   3. `docs/assets/ui-cuesheet-en.webp`        — Cue Sheet reusing that SAME template 4x with 4 different Physics Tips
 *   4. `docs/assets/ui-playout-console-en.webp` — Adobe-like Timeline Playout Console (PVW=Tip 2, PGM=Tip 1 over camera)
 *   5. `docs/assets/ui-obs-renderer-en.webp`    — Final Standalone Renderer URL + Live OBS Studio Alpha Composite
 *   6. `docs/assets/ui-html-editor-en.webp`     — HTML Graphic Editor (live-debate-package + camera-a backdrop)
 *   7. `docs/assets/ui-live-studio-en.webp`     — AI Live Quick Studio (3 simultaneous ON AIR layers verified in renderer)
 *   8. `docs/assets/broadcast-package-onair.webp` — 4-step BBC/CNN Debate Package rendered by standalone apps/renderer
 *   9. `docs/assets/workflow-overview.gif`      — Creator-friendly 5-step animated overview GIF
 *
 * Requires disposable test DB (`corepack pnpm test:db:up`) on 127.0.0.1:56437.
 */
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, expect, type Page } from "@playwright/test";
import {
  compileStaticEditor,
  type GraphicDraft,
  type GraphicPublication,
  type HtmlDocument,
  type HtmlGraphicPublication,
  LIVE_CAMERA_PRESETS,
  liveLayoutToGridDocument,
  type PlayoutExecutionSession,
  type PlayoutProject,
  parseGraphicDraft,
  type StaticEditorSource,
  staticEditorSourceSchema,
} from "@webcg/contracts";
import sharp from "sharp";
import { createApi } from "../apps/api/src/app";
import { LocalAssetFiles } from "../apps/api/src/asset-files";
import { bootstrapWorkspace } from "../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../apps/api/src/db";
import {
  type GraphicDocument,
  type GraphicElement,
  newGraphicElement,
} from "../apps/studio/src/features/graphic-editor/graphic-document";
import { liveDebatePackageShowcase } from "../apps/studio/src/features/html-editor/showcases/live-debate-package";
import { newUsage } from "../apps/studio/src/services/usage";
import { approvedFonts } from "../tests/v2/api/asset-fixtures";
import {
  fixtureDatabaseUrl,
  fixtureHtmlValidator,
} from "../tests/v2/api/fixture-db";

const root = fileURLToPath(new URL("../", import.meta.url));
const assetsDir = join(root, "docs", "assets");
const camAPath = join(assetsDir, "studio-ref", "camera-a.webp");
const camBPath = join(assetsDir, "studio-ref", "camera-b.webp");

const API_PORT = Number(process.env.WEBCG_VISUAL_API_PORT ?? 4295);
const STUDIO_PORT = Number(process.env.WEBCG_VISUAL_STUDIO_PORT ?? 5295);
const RENDERER_PORT = Number(process.env.WEBCG_VISUAL_RENDERER_PORT ?? 5296);

const API_ORIGIN = `http://127.0.0.1:${API_PORT}`;
const STUDIO_ORIGIN = `http://127.0.0.1:${STUDIO_PORT}`;
const RENDERER_ORIGIN = `http://127.0.0.1:${RENDERER_PORT}`;

const GIF_WIDTH = 1040;
const GIF_HEIGHT = 585;

// 4 different Physics Fact Tips created from ONE single native template!
const PHYSICS_TIPS = [
  {
    id: "cue-tip-01",
    cueTitle: "Tip 01 · Event Horizon",
    badge: "PHYSICS TIP 01 · RELATIVITY",
    title: "Event Horizon",
    body: "Beyond the Schwarzschild radius,\nescape velocity exceeds light speed\n(c = 299,792 km/s).",
    source: "COSMOS LAB · BLACK HOLE BASICS",
  },
  {
    id: "cue-tip-02",
    cueTitle: "Tip 02 · Gravitational Time Dilation",
    badge: "PHYSICS TIP 02 · GRAVITY",
    title: "Time Dilation",
    body: "Stronger gravity slows clocks —\n1 hour near a supermassive horizon\ncan equal years far away.",
    source: "COSMOS LAB · EINSTEIN 1915",
  },
  {
    id: "cue-tip-03",
    cueTitle: "Tip 03 · Hawking Radiation",
    badge: "PHYSICS TIP 03 · QUANTUM",
    title: "Hawking Radiation",
    body: "Quantum fluctuations near the edge\nallow black holes to slowly lose\nmass over cosmic eons.",
    source: "COSMOS LAB · QUANTUM GRAVITY",
  },
  {
    id: "cue-tip-04",
    cueTitle: "Tip 04 · Gravitational Lensing",
    badge: "PHYSICS TIP 04 · OPTICS",
    title: "Gravitational Lensing",
    body: "Curved spacetime bends distant\nstarlight into a bright Einstein\nring around the shadow.",
    source: "COSMOS LAB · EHT OBSERVATION",
  },
] as const;

const DEBATE_FIELD_LABELS_EN: Record<string, string> = {
  liveTag: "Live Badge",
  location: "Location Locator",
  networkBug: "Network Bug",
  speakerName: "Speaker Name",
  speakerRole: "Speaker Role",
  topicKicker: "Topic Kicker",
  topicHeadline: "Topic Headline",
  clockText: "Broadcast Clock",
  otsKicker: "OTS Kicker",
  otsTag: "OTS Tag",
  otsTitle: "OTS Title",
  metricALabel: "Metric A Label",
  metricAValue: "Metric A Value",
  metricAPercent: "Metric A Bar (%)",
  metricBLabel: "Metric B Label",
  metricBValue: "Metric B Value",
  metricBPercent: "Metric B Bar (%)",
  otsNotes: "OTS Context Note",
  otsSource: "OTS Source",
  otsBarKicker: "OTS Bar Kicker",
  otsBarHeadline: "OTS Bar Headline",
  locatorLeft: "Left Panelist ID",
  locatorRight: "Right Panelist ID",
  quoteText: "Pull-Quote Text",
  quoteAttr: "Quote Attribution",
  qaBadge: "Q&A Badge",
  qaQuestion: "Viewer Question",
  qaFrom: "Viewer Attribution",
  palette: "Signal Palette",
  showLiveBug: "Top-Left LIVE Bug",
  showNetworkBug: "Top-Right Network Bug",
};

const DEBATE_STEP_LABELS_EN: Record<string, string> = {
  aston: "1. Speaker Strap (Aston)",
  ots: "2. IEA Data OTS",
  quote: "3. Pull-Quote (Two-Shot)",
  qa: "4. Viewer Q&A",
};

const DEBATE_CONTROL_LABELS_EN: Record<string, string> = {
  palette: "Signal Palette",
  showLiveBug: "LIVE Bug",
  showNetworkBug: "Channel Bug",
};

function englishDebateDocument(): HtmlDocument {
  const doc = structuredClone(liveDebatePackageShowcase());
  for (const cell of doc.layout.grid.root.cells) {
    if (cell.name === "전체 화면") cell.name = "Full Frame 16:9";
  }
  doc.fields = doc.fields.map((field) => ({
    ...field,
    label: DEBATE_FIELD_LABELS_EN[field.key] ?? field.label,
  }));
  doc.steps = doc.steps.map((step) => ({
    ...step,
    label: DEBATE_STEP_LABELS_EN[step.id] ?? step.label,
  }));
  if (doc.controls) {
    doc.controls = doc.controls.map((ctrl) => ({
      ...ctrl,
      label:
        DEBATE_CONTROL_LABELS_EN[ctrl.id] ??
        ("fieldId" in ctrl && typeof ctrl.fieldId === "string"
          ? DEBATE_CONTROL_LABELS_EN[ctrl.fieldId]
          : undefined) ??
        ctrl.label,
    }));
  }
  return doc;
}

function rotateStepFirst(doc: HtmlDocument, stepId: string): HtmlDocument {
  const copy = structuredClone(doc);
  const idx = copy.steps.findIndex((s) => s.id === stepId);
  if (idx > 0) {
    const [picked] = copy.steps.splice(idx, 1);
    if (picked) copy.steps.unshift(picked);
  }
  return copy;
}

type FontDescriptor = {
  id: string;
  revision: number;
  url: string;
  weight: number;
  style: "normal" | "italic";
};

/**
 * Builds ONE reusable native broadcast GraphicDraft ("Physics Fact Tip Card")
 * designed in the right-third OTS safe area (1120..1820 x 170..590) with 4 editable text fields
 * so creators draw it ONCE in the Figma-like Graphic Editor and reuse it endlessly in Cue Sheets.
 */
function buildPhysicsTipDraft(
  workspaceId: string,
  programId: string,
  regularFont: FontDescriptor,
  boldFont: FontDescriptor,
): GraphicDraft {
  const make = (
    id: string,
    type: GraphicElement["type"],
    patch: Partial<GraphicElement>,
  ): GraphicElement => ({ ...newGraphicElement(type), id, ...patch });

  const tip01 = PHYSICS_TIPS[0];
  const groupId = "physics-tip-group";

  const editorDoc: GraphicDocument = {
    width: 1920,
    height: 1080,
    background: "#00000000",
    groups: [{ id: groupId, name: "Physics Tip Card" }],
    fields: [
      {
        id: "tip-badge",
        label: "Tip Category Badge",
        type: "text",
        required: false,
        default: tip01.badge,
      },
      {
        id: "tip-title",
        label: "Concept Title",
        type: "text",
        required: false,
        default: tip01.title,
      },
      {
        id: "tip-body",
        label: "Explanation Copy",
        type: "text",
        required: false,
        default: tip01.body,
      },
      {
        id: "tip-source",
        label: "Channel / Source Footer",
        type: "text",
        required: false,
        default: tip01.source,
      },
    ],
    elements: [
      make("card-bg", "rect", {
        name: "Card Base (Obsidian)",
        groupId,
        x: 1120,
        y: 170,
        width: 700,
        height: 430,
        color: "#0b0f17",
        opacity: 95,
        shadow: {
          enabled: true,
          color: "#000000",
          opacity: 45,
          x: 0,
          y: 14,
          blur: 32,
        },
      }),
      make("accent-top", "rect", {
        name: "Top Cyan Rail",
        groupId,
        x: 1120,
        y: 170,
        width: 700,
        height: 8,
        color: "#0284c7",
      }),
      make("header-band", "rect", {
        name: "Header Band",
        groupId,
        x: 1120,
        y: 178,
        width: 700,
        height: 66,
        color: "#141e30",
      }),
      make("badge-notch", "rect", {
        name: "Signal Notch",
        groupId,
        x: 1152,
        y: 196,
        width: 8,
        height: 30,
        color: "#f59e0b",
      }),
      make("tip-badge", "text", {
        name: "Tip Category Badge",
        groupId,
        fieldId: "tip-badge",
        contentDefault: "field",
        x: 1176,
        y: 192,
        width: 616,
        height: 38,
        text: tip01.badge,
        fontFamily: "suit",
        fontWeight: 700,
        bold: true,
        fontSize: 22,
        lineHeight: 130,
        letterSpacing: 6,
        color: "#facc15",
        align: "left",
        verticalAlign: "middle",
        wrap: "none",
      }),
      make("tip-title", "text", {
        name: "Concept Title",
        groupId,
        fieldId: "tip-title",
        contentDefault: "field",
        x: 1152,
        y: 266,
        width: 636,
        height: 70,
        text: tip01.title,
        fontFamily: "suit",
        fontWeight: 700,
        bold: true,
        fontSize: 48,
        lineHeight: 120,
        letterSpacing: -1,
        color: "#f8fafc",
        align: "left",
        verticalAlign: "middle",
        wrap: "grapheme",
      }),
      make("divider-rule", "rect", {
        name: "Divider Hairline",
        groupId,
        x: 1152,
        y: 348,
        width: 636,
        height: 2,
        color: "#334155",
      }),
      make("tip-body", "text", {
        name: "Explanation Copy",
        groupId,
        fieldId: "tip-body",
        contentDefault: "field",
        x: 1152,
        y: 368,
        width: 636,
        height: 158,
        text: tip01.body,
        fontFamily: "suit",
        fontWeight: 400,
        bold: false,
        fontSize: 28,
        lineHeight: 146,
        letterSpacing: 0,
        color: "#e2e8f0",
        align: "left",
        verticalAlign: "top",
        wrap: "grapheme",
        textFit: "wrap",
        maxLines: 3,
      }),
      make("footer-band", "rect", {
        name: "Footer Paper Bar",
        groupId,
        x: 1120,
        y: 542,
        width: 700,
        height: 58,
        color: "#f4f3ee",
      }),
      make("tip-source", "text", {
        name: "Channel / Source Footer",
        groupId,
        fieldId: "tip-source",
        contentDefault: "field",
        x: 1152,
        y: 552,
        width: 636,
        height: 38,
        text: tip01.source,
        fontFamily: "suit",
        fontWeight: 700,
        bold: true,
        fontSize: 20,
        lineHeight: 130,
        letterSpacing: 5,
        color: "#0f172a",
        align: "left",
        verticalAlign: "middle",
        wrap: "none",
      }),
    ],
  };

  const baseScene = {
    schemaVersion: 5 as const,
    id: "physics-tip-scene",
    revision: 1,
    width: 1920,
    height: 1080,
    background: "#00000000",
    fonts: [regularFont, boldFont],
    assets: [],
    fields: [],
    assetFamilies: [],
    elements: [],
  };

  const source: StaticEditorSource = staticEditorSourceSchema.parse({
    schemaVersion: 1,
    document: editorDoc,
    fonts: [
      {
        family: "suit",
        weight: 400,
        font: { id: regularFont.id, revision: regularFont.revision },
      },
      {
        family: "suit",
        weight: 700,
        font: { id: boldFont.id, revision: boldFont.revision },
      },
    ],
  });

  const compiledScene = compileStaticEditor(source, baseScene);

  return parseGraphicDraft({
    schemaVersion: 1,
    workspaceId,
    id: "physics-tip-card",
    revision: 1,
    graphicId: "physics-tip-card",
    basePublication: null,
    metadata: {
      title: "Physics Fact Tip Card",
      programIds: [programId],
      purposeRef: null,
    },
    editorSource: source,
    scene: compiledScene,
    form: compiledScene.fields.map((f) => ({
      fieldId: f.id,
      help: "",
      semanticId: null,
    })),
    elementMetadata: editorDoc.elements.map((n) => ({
      nodeId: n.id,
      label: n.name,
      locked: n.locked,
    })),
    exposedProperties: [],
  });
}

async function waitForServer(url: string, label: string, timeoutMs = 45_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Wait for Vite startup.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${label} did not respond at ${url}`);
}

function spawnVite(
  filterPkg: string,
  port: number,
  extraEnv: Record<string, string>,
): ChildProcess {
  const child = spawn(
    "corepack",
    [
      "pnpm",
      "--filter",
      filterPkg,
      "exec",
      "vite",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--strictPort",
    ],
    {
      cwd: root,
      env: { ...process.env, ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stderr?.on("data", (chunk: Buffer) => {
    const line = chunk.toString().trim();
    if (line && /error|EADDRINUSE/i.test(line)) {
      console.error(`[${filterPkg}] ${line}`);
    }
  });
  return child;
}

async function saveWebp(pngBuffer: Buffer, filename: string, quality = 90) {
  const webp = await sharp(pngBuffer).webp({ quality }).toBuffer();
  const target = join(assetsDir, filename);
  await writeFile(target, webp);
  return {
    path: `docs/assets/${filename}`,
    sizeKB: Math.round(webp.length / 1024),
  };
}

async function assertNoMockupBadge(page: Page, screenName: string) {
  const mockupCount = await page.locator("text=/^Mockup$|^예시 화면$/").count();
  assert.equal(
    mockupCount,
    0,
    `${screenName} must be captured in real Connected mode with zero Mockup badge`,
  );
}

async function compositeAlphaOverBackdrop(
  backdropPath: string,
  overlayRgbaPng: Buffer,
  outWidth = 960,
  outHeight = 540,
): Promise<Buffer> {
  const backdrop = await sharp(backdropPath)
    .resize(outWidth, outHeight, { fit: "cover" })
    .png()
    .toBuffer();

  const overlay = await sharp(overlayRgbaPng)
    .resize(outWidth, outHeight, {
      fit: "contain",
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png()
    .toBuffer();

  return sharp(backdrop)
    .composite([{ input: overlay, blend: "over" }])
    .png()
    .toBuffer();
}

/**
 * Generates `docs/assets/ui-obs-renderer-en.webp`:
 * Shows BOTH the final standalone Renderer URL (`apps/renderer`) transparent alpha canvas
 * AND how that EXACT transparent output keys straight over your live camera in OBS Studio!
 */
async function generateObsRendererShowcase(
  browser: Browser,
  fonts: Record<string, string>,
  tip01RgbaPng: Buffer,
  tip01CompositePng: Buffer,
  tip02CompositePng: Buffer,
) {
  const toPngUri = async (buf: Buffer, width: number) => {
    const resized = await sharp(buf).resize({ width }).png().toBuffer();
    return `data:image/png;base64,${resized.toString("base64")}`;
  };
  const toWebpUri = async (buf: Buffer, width: number) => {
    const resized = await sharp(buf)
      .resize({ width })
      .webp({ quality: 92 })
      .toBuffer();
    return `data:image/webp;base64,${resized.toString("base64")}`;
  };

  const alphaUri = await toPngUri(tip01RgbaPng, 760);
  const obs1Uri = await toWebpUri(tip01CompositePng, 760);
  const obs2Uri = await toWebpUri(tip02CompositePng, 760);

  const page = await browser.newPage({
    viewport: { width: 1520, height: 860 },
    deviceScaleFactor: 1,
  });

  await page.setContent(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  @font-face { font-family: "Plex"; font-weight: 400; src: url("data:font/woff2;base64,${fonts.plexRegular}") format("woff2"); }
  @font-face { font-family: "Plex"; font-weight: 700; src: url("data:font/woff2;base64,${fonts.plexBold}") format("woff2"); }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1520px; height: 860px; background: #0c0f15; color: #f3f5f8;
    font-family: "Plex", sans-serif; padding: 24px 28px;
    display: flex; flex-direction: column; gap: 16px;
  }
  .top {
    display: flex; align-items: baseline; justify-content: space-between;
    border-bottom: 1px solid rgba(255,255,255,0.12); padding-bottom: 12px;
  }
  .top h1 { font-size: 21px; font-weight: 700; letter-spacing: -0.02em; }
  .top p { font-size: 13px; color: #94a3b8; margin-top: 3px; }
  .pill { background: #0284c7; color: #fff; font-size: 11px; font-weight: 700; padding: 5px 11px; letter-spacing: 0.08em; }
  .grid { flex: 1; display: grid; grid-template-columns: 1fr 1fr; gap: 18px; min-height: 0; }
  .left-col { display: flex; flex-direction: column; gap: 14px; min-height: 0; }
  .card {
    background: #131823; border: 1px solid rgba(255,255,255,0.13);
    display: flex; flex-direction: column; overflow: hidden;
  }
  .card.grow { flex: 1; min-height: 0; }
  .bar {
    height: 34px; padding: 0 14px; background: #0f141e;
    border-bottom: 1px solid rgba(255,255,255,0.09);
    display: flex; align-items: center; justify-content: space-between;
    font-size: 12px; font-weight: 700; color: #e2e8f0;
  }
  .bar span:last-child { font-weight: 400; color: #94a3b8; }
  .url-bar {
    padding: 9px 14px; background: #0b0f17; border-bottom: 1px solid rgba(255,255,255,0.08);
    display: flex; align-items: center; gap: 10px; font-size: 12px;
  }
  .url-tag { background: #1e293b; color: #38bdf8; padding: 3px 8px; font-weight: 700; font-size: 10.5px; letter-spacing: 0.06em; }
  .url-text { font-family: monospace; color: #cbd5e1; font-size: 12px; }
  .checker {
    flex: 1; position: relative; display: flex; align-items: center; justify-content: center;
    background-color: #1a202c;
    background-image:
      linear-gradient(45deg, #242c3b 25%, transparent 25%),
      linear-gradient(-45deg, #242c3b 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, #242c3b 75%),
      linear-gradient(-45deg, transparent 75%, #242c3b 75%);
    background-size: 24px 24px;
    background-position: 0 0, 0 12px, 12px -12px, -12px 0;
  }
  .checker img, .obs-stage img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .checker img { object-fit: contain; }
  .obs-steps {
    padding: 13px 16px; display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px;
    background: #101520; border-top: 1px solid rgba(255,255,255,0.08);
  }
  .step-box { background: #161d2c; border-left: 3px solid #0284c7; padding: 9px 11px; }
  .step-box b { display: block; font-size: 12px; color: #f8fafc; margin-bottom: 2px; }
  .step-box span { font-size: 11px; color: #94a3b8; line-height: 1.4; }
  .right-col { display: flex; flex-direction: column; gap: 14px; min-height: 0; }
  .obs-stage { flex: 1; position: relative; background: #000; overflow: hidden; }
  .live-chip {
    position: absolute; top: 12px; left: 12px;
    background: #c8102e; color: #fff; font-size: 11px; font-weight: 700;
    padding: 4px 9px; letter-spacing: 0.08em;
  }
</style>
</head>
<body>
  <div class="top">
    <div>
      <h1>Final Rendered Output URL → Live in OBS Studio (Zero Chroma Key Needed)</h1>
      <p>The exact same Physics Tip template rendered natively by standalone apps/renderer at 1920×1080 Transparent Alpha and layered above your camera in OBS.</p>
    </div>
    <div class="pill">OBS BROWSER SOURCE · TRANSPARENT ALPHA</div>
  </div>
  <div class="grid">
    <div class="left-col">
      <div class="card grow">
        <div class="bar"><span>1. Standalone Transparent Renderer Window</span><span>1920 × 1080 · True RGBA Alpha</span></div>
        <div class="url-bar">
          <span class="url-tag">BROWSER SOURCE URL</span>
          <span class="url-text">http://127.0.0.1:5277/?output=playout&amp;project=physics-playout</span>
        </div>
        <div class="checker"><img src="${alphaUri}" alt="Transparent Renderer Output" /></div>
      </div>
      <div class="card">
        <div class="obs-steps">
          <div class="step-box"><b>1. Copy Output URL</b><span>Click “Copy HD URL” inside the Playout Console.</span></div>
          <div class="step-box"><b>2. Add OBS Browser Source</b><span>Paste URL · Set 1920 × 1080 · Put above your Camera.</span></div>
          <div class="step-box"><b>3. Press Space to TAKE</b><span>Tip 01 → Tip 02 switches live on your stream instantly!</span></div>
        </div>
      </div>
    </div>
    <div class="right-col">
      <div class="card grow">
        <div class="bar"><span>2. Live in OBS — Cue 01 ON AIR (Event Horizon)</span><span>Same Template · Row 01 Text</span></div>
        <div class="obs-stage">
          <img src="${obs1Uri}" alt="OBS Composite Tip 01" />
          <span class="live-chip">ON AIR · CUE 01</span>
        </div>
      </div>
      <div class="card grow">
        <div class="bar"><span>3. Press TAKE Again — Cue 02 ON AIR (Time Dilation)</span><span>Same Template · Row 02 Text</span></div>
        <div class="obs-stage">
          <img src="${obs2Uri}" alt="OBS Composite Tip 02" />
          <span class="live-chip">ON AIR · CUE 02</span>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`,
    { waitUntil: "load" },
  );
  await page.evaluate(() => document.fonts.ready);
  const png = await page.screenshot({ type: "png" });
  await page.close();
  return saveWebp(png, "ui-obs-renderer-en.webp", 91);
}

/**
 * Generates `docs/assets/broadcast-package-onair.webp` from 4 genuine RGBA renders
 * of `liveDebatePackageShowcase()` via standalone `apps/renderer`.
 */
async function generateContactSheet(
  browser: Browser,
  fonts: Record<string, string>,
  compositedPanels: Record<"aston" | "ots" | "quote" | "qa", Buffer>,
) {
  const toUri = async (buf: Buffer) => {
    const webp = await sharp(buf).webp({ quality: 92 }).toBuffer();
    return `data:image/webp;base64,${webp.toString("base64")}`;
  };
  const uris = {
    aston: await toUri(compositedPanels.aston),
    ots: await toUri(compositedPanels.ots),
    quote: await toUri(compositedPanels.quote),
    qa: await toUri(compositedPanels.qa),
  };

  const page = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor: 1,
  });

  await page.setContent(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  @font-face { font-family: "Plex"; font-weight: 400; src: url("data:font/woff2;base64,${fonts.plexRegular}") format("woff2"); }
  @font-face { font-family: "Plex"; font-weight: 700; src: url("data:font/woff2;base64,${fonts.plexBold}") format("woff2"); }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1600px; height: 1000px; background: #0c0e13; color: #f3f5f8;
    font-family: "Plex", sans-serif; padding: 24px 28px 22px;
    display: flex; flex-direction: column; gap: 16px;
  }
  .header {
    display: flex; align-items: baseline; justify-content: space-between;
    border-bottom: 1px solid rgba(255,255,255,0.12); padding-bottom: 12px;
  }
  .title { font-size: 20px; font-weight: 700; letter-spacing: -0.02em; }
  .subtitle { font-size: 13px; color: rgba(243,245,248,0.68); margin-top: 3px; }
  .badge { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; background: #b80000; color: #fff; padding: 5px 10px; }
  .grid { flex: 1; display: grid; grid-template-columns: 1fr 1fr; grid-template-rows: 1fr 1fr; gap: 16px; min-height: 0; }
  .cell { display: flex; flex-direction: column; background: #141820; border: 1px solid rgba(255,255,255,0.12); overflow: hidden; }
  .cell-bar {
    height: 30px; padding: 0 12px; background: #10141c;
    border-bottom: 1px solid rgba(255,255,255,0.09);
    display: flex; align-items: center; justify-content: space-between;
    font-size: 11.5px; font-weight: 700; letter-spacing: 0.04em; color: #e2e8f0;
  }
  .cell-bar span:last-child { font-weight: 400; color: rgba(226,232,240,0.64); }
  .frame { flex: 1; position: relative; background: #000; overflow: hidden; }
  .frame img { width: 100%; height: 100%; object-fit: cover; display: block; }
</style>
</head>
<body>
  <div class="header">
    <div>
      <div class="title">Live Debate Broadcast Package · 4-Step Transparent Alpha Output</div>
      <div class="subtitle">Rendered by standalone apps/renderer and keyed over studio cameras — Speaker Aston, Context OTS, Pull-Quote, and Viewer Q&amp;A.</div>
    </div>
    <div class="badge">LIVE · 1920×1080 ALPHA</div>
  </div>
  <div class="grid">
    <div class="cell"><div class="cell-bar"><span>STEP 1 · SPEAKER NAME STRAP (ASTON)</span><span>Camera A</span></div><div class="frame"><img src="${uris.aston}" alt="Aston" /></div></div>
    <div class="cell"><div class="cell-bar"><span>STEP 2 · BACKGROUND CONTEXT OTS (DATA)</span><span>Camera A</span></div><div class="frame"><img src="${uris.ots}" alt="OTS" /></div></div>
    <div class="cell"><div class="cell-bar"><span>STEP 3 · EDITORIAL PULL-QUOTE</span><span>Camera B</span></div><div class="frame"><img src="${uris.quote}" alt="Quote" /></div></div>
    <div class="cell"><div class="cell-bar"><span>STEP 4 · VIEWER Q&amp;A STRAP</span><span>Camera B</span></div><div class="frame"><img src="${uris.qa}" alt="QA" /></div></div>
  </div>
</body>
</html>`,
    { waitUntil: "load" },
  );
  await page.evaluate(() => document.fonts.ready);
  const png = await page.screenshot({ type: "png" });
  await page.close();
  return saveWebp(png, "broadcast-package-onair.webp", 91);
}

/**
 * Generates `docs/assets/workflow-overview.gif`:
 * A super clear, jargon-free 5-step creator tour built from REAL Connected captures:
 *   1. Draw Safe-Area Grid -> 2. Design 1 Graphic like Figma -> 3. Reuse it 4x in Cue Sheet
 *   -> 4. Run Adobe-like Playout Timeline -> 5. Live in OBS Studio (Tip 01 -> Tip 02!)
 */
async function generateWorkflowGif(
  browser: Browser,
  fonts: Record<string, string>,
  shots: {
    grid: Buffer;
    graphic: Buffer;
    cuesheet: Buffer;
    playout: Buffer;
  },
  obsFrames: {
    camA: Buffer;
    tip01Overlay: Buffer;
    tip02Overlay: Buffer;
  },
) {
  const toWebpUri = async (buf: Buffer, width: number) => {
    const out = await sharp(buf).resize({ width }).webp({ quality: 90 }).toBuffer();
    return `data:image/webp;base64,${out.toString("base64")}`;
  };
  const toPngUri = async (buf: Buffer, width: number) => {
    const out = await sharp(buf).resize({ width }).png().toBuffer();
    return `data:image/png;base64,${out.toString("base64")}`;
  };

  const assets = {
    grid: await toWebpUri(shots.grid, 760),
    graphic: await toWebpUri(shots.graphic, 760),
    cuesheet: await toWebpUri(shots.cuesheet, 760),
    playout: await toWebpUri(shots.playout, 760),
    camA: await toWebpUri(obsFrames.camA, GIF_WIDTH),
    tip01: await toPngUri(obsFrames.tip01Overlay, GIF_WIDTH),
    tip02: await toPngUri(obsFrames.tip02Overlay, GIF_WIDTH),
  };

  const stageHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  @font-face { font-family: "Plex"; font-weight: 400; src: url("data:font/woff2;base64,${fonts.plexRegular}") format("woff2"); }
  @font-face { font-family: "Plex"; font-weight: 700; src: url("data:font/woff2;base64,${fonts.plexBold}") format("woff2"); }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: ${GIF_WIDTH}px; height: ${GIF_HEIGHT}px; overflow: hidden; background: #0c0f16; color: #f3f5f8; font-family: "Plex", sans-serif; }
  #root { width: 100%; height: 100%; display: flex; flex-direction: column; }
  .strip {
    height: 44px; padding: 0 16px; background: #10141c;
    border-bottom: 1px solid rgba(255,255,255,0.12);
    display: flex; align-items: center; justify-content: space-between;
  }
  .brand { display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 14px; }
  .bars { display: inline-flex; gap: 3px; }
  .bars span { width: 4px; height: 14px; background: #0284c7; display: block; }
  .bars span:nth-child(2) { background: #f59e0b; }
  .bars span:nth-child(3) { background: #f3f5f8; }
  .tabs { display: flex; gap: 5px; }
  .tab {
    font-size: 10.5px; font-weight: 700; padding: 5px 9px;
    background: rgba(255,255,255,0.05); color: rgba(243,245,248,0.56);
    border: 1px solid rgba(255,255,255,0.08);
  }
  .tab.done { color: #cbd5e1; border-color: rgba(255,255,255,0.2); }
  .tab.active { background: #0284c7; color: #fff; border-color: #0284c7; }
  .stage { flex: 1; position: relative; overflow: hidden; min-height: 0; }

  .split { height: 100%; display: grid; grid-template-columns: 1.92fr 1fr; background: #0c0f16; }
  .shot-col { padding: 14px 12px 14px 16px; display: flex; flex-direction: column; gap: 8px; min-height: 0; }
  .chrome { display: flex; justify-content: space-between; font-size: 11.5px; font-weight: 700; color: #cbd5e1; }
  .chrome span:last-child { color: #38bdf8; }
  .shot-box { flex: 1; border: 1px solid rgba(255,255,255,0.16); background: #000; overflow: hidden; }
  .shot-box img { width: 100%; height: 100%; object-fit: cover; object-position: top left; display: block; }
  .aside {
    border-left: 1px solid rgba(255,255,255,0.12); background: #121722;
    padding: 18px 16px; display: flex; flex-direction: column; justify-content: space-between;
  }
  .tag { font-size: 10.5px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #38bdf8; }
  .headline { font-size: 20px; font-weight: 700; line-height: 1.24; margin: 6px 0 14px; }
  .items { display: flex; flex-direction: column; gap: 9px; }
  .item { background: #0d121b; border-left: 3px solid #334155; padding: 9px 11px; font-size: 11.5px; line-height: 1.45; color: #cbd5e1; }
  .item.hi { border-left-color: #0284c7; }
  .item b { display: block; color: #f8fafc; margin-bottom: 2px; font-size: 12px; }
  .foot { border-top: 1px solid rgba(255,255,255,0.1); padding-top: 10px; font-size: 11px; color: #94a3b8; line-height: 1.45; }
  .foot strong { color: #facc15; display: block; margin-bottom: 2px; }

  .onair { position: relative; width: 100%; height: 100%; background: #000; overflow: hidden; }
  .onair img.bg, .onair img.ov { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
  .onair-badge {
    position: absolute; top: 14px; left: 16px; z-index: 5;
    background: #c8102e; color: #fff; padding: 5px 10px; font-size: 11.5px; font-weight: 700; letter-spacing: 0.06em;
  }
  .onair-note {
    position: absolute; left: 16px; bottom: 14px; z-index: 5;
    background: rgba(11,15,23,0.9); border-left: 4px solid #0284c7;
    padding: 8px 13px; font-size: 12px; color: #e2e8f0;
  }
  .onair-note b { color: #facc15; }
</style>
</head>
<body>
  <div id="root"></div>
  <script>
    const A = ${JSON.stringify(assets)};
    window.renderFrame = function(state) {
      const { step, wipePct, tip } = state;
      const tabCls = (n) => step === n ? "tab active" : step > n ? "tab done" : "tab";
      let body = "";

      if (step === 1) {
        body = \`
          <div class="split">
            <div class="shot-col">
              <div class="chrome"><span>1. Broadcast Layout Grid</span><span>Safe-Area Zones</span></div>
              <div class="shot-box"><img src="\${A.grid}" alt="Grid" /></div>
            </div>
            <div class="aside">
              <div>
                <div class="tag">Step 1 · Plan Your Frame</div>
                <div class="headline">Set Up Safe<br/>Screen Zones</div>
                <div class="items">
                  <div class="item hi"><b>Never Cover Faces</b>Mark open screen pockets so tip cards sit cleanly beside the presenter.</div>
                  <div class="item"><b>Reuse Every Episode</b>Save your 16:9 layout once and reuse it across your whole channel.</div>
                </div>
              </div>
              <div class="foot"><strong>Or ask AI / MCP</strong>Let your AI assistant create the layout and graphics automatically.</div>
            </div>
          </div>\`;
      } else if (step === 2) {
        body = \`
          <div class="split">
            <div class="shot-col">
              <div class="chrome"><span>2. Figma-Like Graphic Editor</span><span>Design Once</span></div>
              <div class="shot-box"><img src="\${A.graphic}" alt="Graphic Editor" /></div>
            </div>
            <div class="aside">
              <div>
                <div class="tag">Step 2 · Visual Design</div>
                <div class="headline">Draw 1 Reusable<br/>Tip Graphic</div>
                <div class="items">
                  <div class="item hi"><b>Familiar Canvas Tools</b>Arrange shapes, rails, shadows, and text just like Figma.</div>
                  <div class="item"><b>Make Text Editable</b>Turn Title, Explanation &amp; Badge into live fields — publish once!</div>
                </div>
              </div>
              <div class="foot"><strong>Zero Duplicate PNGs</strong>No more exporting 40 static graphics for one video.</div>
            </div>
          </div>\`;
      } else if (step === 3) {
        body = \`
          <div class="split">
            <div class="shot-col">
              <div class="chrome"><span>3. Cue Sheet Rundown</span><span>1 Template → 4 Tips</span></div>
              <div class="shot-box"><img src="\${A.cuesheet}" alt="Cue Sheet" /></div>
            </div>
            <div class="aside">
              <div>
                <div class="tag">Step 3 · Stack &amp; Edit Copy</div>
                <div class="headline">Reuse 1 Graphic<br/>With New Text</div>
                <div class="items">
                  <div class="item hi"><b>Stack 4 Physics Tips</b>Event Horizon · Time Dilation · Hawking Radiation · Lensing.</div>
                  <div class="item"><b>Type &amp; Preview Live</b>Change only the text on each cue — layout and styling stay spotless.</div>
                </div>
              </div>
              <div class="foot"><strong>MCP Automation Ready</strong>Feed notes or scripts to AI to fill the entire Cue Sheet for you.</div>
            </div>
          </div>\`;
      } else if (step === 4) {
        body = \`
          <div class="split">
            <div class="shot-col">
              <div class="chrome"><span>4. Timeline Playout Console</span><span>PVW → PGM</span></div>
              <div class="shot-box"><img src="\${A.playout}" alt="Playout Console" /></div>
            </div>
            <div class="aside">
              <div>
                <div class="tag">Step 4 · Live Control Room</div>
                <div class="headline">Adobe-Style<br/>Live Timeline</div>
                <div class="items">
                  <div class="item hi"><b>Preview Before Air</b>Verify Tip 02 on PVW over your camera while Tip 01 stays live on PGM.</div>
                  <div class="item"><b>One-Key Switching</b>Hit Space to TAKE each tip cleanly during your live stream.</div>
                </div>
              </div>
              <div class="foot"><strong>Connect Directly to OBS</strong>Copy the transparent Renderer URL once into OBS Browser Source.</div>
            </div>
          </div>\`;
      } else {
        const imgSrc = tip === 2 ? A.tip02 : A.tip01;
        const clip = wipePct ? \`clip-path: inset(0 0 0 \${wipePct}%);\` : "";
        const label = tip === 2
          ? "<b>CUE 02 ON AIR:</b> Same template, new text (Time Dilation) — keyed cleanly in OBS!"
          : "<b>CUE 01 ON AIR:</b> Transparent Renderer URL layered over your camera in OBS (no green screen!)";
        body = \`
          <div class="onair">
            <img class="bg" src="\${A.camA}" alt="Live Studio Camera" />
            <img class="ov" src="\${imgSrc}" style="\${clip}" alt="Live Tip Overlay" />
            <div class="onair-badge">LIVE IN OBS · TRANSPARENT OVERLAY</div>
            <div class="onair-note">\${label}</div>
          </div>\`;
      }

      document.getElementById("root").innerHTML = \`
        <div class="strip">
          <div class="brand"><div class="bars"><span></span><span></span><span></span></div><span>WebCg-k</span></div>
          <div class="tabs">
            <div class="\${tabCls(1)}">1. Grid</div>
            <div class="\${tabCls(2)}">2. Draw Graphic</div>
            <div class="\${tabCls(3)}">3. Cue Sheet (×4)</div>
            <div class="\${tabCls(4)}">4. Playout</div>
            <div class="\${tabCls(5)}">5. Live in OBS</div>
          </div>
        </div>
        <div class="stage">\${body}</div>\`;
    };
  </script>
</body>
</html>`;

  const storyboard = [
    { step: 1, delay: 2500 },
    { step: 2, delay: 2800 },
    { step: 3, delay: 3000 },
    { step: 4, delay: 2900 },
    { step: 5, tip: 1, wipePct: 65, delay: 130 },
    { step: 5, tip: 1, wipePct: 22, delay: 130 },
    { step: 5, tip: 1, wipePct: 0, delay: 2600 },
    { step: 5, tip: 2, wipePct: 65, delay: 130 },
    { step: 5, tip: 2, wipePct: 22, delay: 130 },
    { step: 5, tip: 2, wipePct: 0, delay: 2800 },
  ];

  const page = await browser.newPage({
    viewport: { width: GIF_WIDTH, height: GIF_HEIGHT },
    deviceScaleFactor: 1,
  });
  await page.setContent(stageHtml, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);

  const rawFrames: Buffer[] = [];
  const delays: number[] = [];
  for (const frame of storyboard) {
    await page.evaluate(
      (payload) =>
        (
          window as unknown as { renderFrame: (p: unknown) => void }
        ).renderFrame(payload),
      frame,
    );
    const png = await page.screenshot({ type: "png" });
    rawFrames.push(await sharp(png).ensureAlpha().raw().toBuffer());
    delays.push(frame.delay);
  }
  await page.close();

  const gifBuffer = await sharp(Buffer.concat(rawFrames), {
    raw: {
      width: GIF_WIDTH,
      height: GIF_HEIGHT * rawFrames.length,
      channels: 4,
      pageHeight: GIF_HEIGHT,
    },
  })
    .gif({
      delay: delays,
      loop: 0,
      colours: 256,
      dither: 0.35,
      effort: 9,
      interFrameMaxError: 4,
    })
    .toBuffer();

  await writeFile(join(assetsDir, "workflow-overview.gif"), gifBuffer);
  return {
    path: "docs/assets/workflow-overview.gif",
    frames: rawFrames.length,
    totalDurationMs: delays.reduce((a, b) => a + b, 0),
    sizeKB: Math.round(gifBuffer.length / 1024),
  };
}

async function main() {
  await mkdir(assetsDir, { recursive: true });
  process.env.WEBCG_V2_WORKLOAD_DOMAIN = `connected-visuals-${randomUUID().slice(0, 8)}`;

  const [plexRegular, plexBold, camABuf] = await Promise.all([
    readFile(join(root, "apps/studio/public/fonts/IBMPlexSansKR-Regular.woff2")),
    readFile(join(root, "apps/studio/public/fonts/IBMPlexSansKR-Bold.woff2")),
    readFile(camAPath),
  ]);
  const fonts = {
    plexRegular: plexRegular.toString("base64"),
    plexBold: plexBold.toString("base64"),
  };

  // Temporary local asset directory for registered fonts (cleaned up on exit)
  const tempAssetRoot = await mkdtemp(join(tmpdir(), "webcg-visual-assets-"));
  const pool = createPool(fixtureDatabaseUrl());
  await migrate(pool);

  const actorId = randomUUID();
  const workspaceId = `cosmos-lab-${randomUUID().slice(0, 6)}`;
  const encode = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString("base64url");
  const token = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
    sub: actorId,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.synthetic`;

  await bootstrapWorkspace(pool, {
    workspaceId,
    actorId,
    jobRole: "designer",
    capabilities: [
      "draft.read",
      "draft.edit",
      "graphic.publish",
      "graphic.share",
      "graphic.fork",
      "cuesheet.edit",
      "playout.edit",
      "playout.rehearse",
      "asset.use",
      "asset.upload",
      "font.register",
    ],
  });

  const app = createApi({
    pool,
    authenticate: async (bearer) => (bearer === token ? { id: actorId } : null),
    assetFiles: new LocalAssetFiles(tempAssetRoot),
    registeredFonts: approvedFonts,
    htmlValidator: fixtureHtmlValidator,
  });
  await app.listen({ host: "127.0.0.1", port: API_PORT });

  const base = `/api/v2/workspaces/${workspaceId}`;
  async function api<T>(
    path: string,
    method: "GET" | "POST" | "PUT" = "GET",
    body?: unknown,
  ): Promise<T> {
    const res = await fetch(`${API_ORIGIN}${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { "content-type": "application/json" } : {}),
        ...(method === "GET" ? {} : { "idempotency-key": randomUUID() }),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    assert(res.ok, `API ${method} ${path} failed (${res.status}): ${text}`);
    return text ? (JSON.parse(text) as T) : (undefined as T);
  }

  // 1. Register bundled SUIT Regular & Bold fonts for crisp native canvas typography
  const regFontRes = await api<{
    descriptor?: FontDescriptor;
    asset?: { descriptor: FontDescriptor };
  }>("/assets/fonts", "POST", { registeredKey: "suit-regular-v1" });
  const boldFontRes = await api<{
    descriptor?: FontDescriptor;
    asset?: { descriptor: FontDescriptor };
  }>("/assets/fonts", "POST", { registeredKey: "suit-bold-v1" });
  const regularFont = regFontRes.descriptor ?? regFontRes.asset?.descriptor;
  const boldFont = boldFontRes.descriptor ?? boldFontRes.asset?.descriptor;
  assert(
    regularFont && boldFont,
    `Font registration missing descriptor: ${JSON.stringify(regFontRes)}`,
  );

  // 2. Seed Programs, Layout Grid, Reusable Native Graphic, 4-Tip Cue Sheet, Playout Project, and HTML Showcase
  await api("/programs", "POST", {
    id: "cosmos-lab",
    title: "Cosmos Lab · Physics Explained",
  });

  const safeGrid = liveLayoutToGridDocument(LIVE_CAMERA_PRESETS["solo-talk"]);
  for (const cell of safeGrid.root.cells) {
    if (cell.id === "top") cell.name = "Top Chapter Bug";
    if (cell.id === "side") cell.name = "Right OTS Tip Card";
    if (cell.id === "lower") cell.name = "Lower Third Strap";
  }
  await api("/catalog/grid", "POST", {
    id: "broadcast-safe-grid",
    scope: "workspace",
    value: {
      kind: "grid",
      title: "1920x1080 Studio Safe Grid",
      description: "Reusable 16:9 safe zones for Cosmos Lab explainers",
      width: 1920,
      height: 1080,
      columns: 3,
      rows: 2,
      safePercent: 5,
      document: safeGrid,
    },
  });

  // Create & Publish ONE reusable Figma-like Native Graphic ("Physics Fact Tip Card")
  const tipDraft = buildPhysicsTipDraft(
    workspaceId,
    "cosmos-lab",
    regularFont,
    boldFont,
  );
  await api("/drafts", "POST", { draft: tipDraft });
  const inspectResult = await api<unknown>(
    `/drafts/${tipDraft.id}/assets/inspect`,
    "POST",
    { revision: 1 },
  );
  console.info("Draft asset inspect:", JSON.stringify(inspectResult));
  const tipPub = (
    await api<{ publication: GraphicPublication }>(
      `/drafts/${tipDraft.id}/publish`,
      "POST",
      { expectedRevision: 1 },
    )
  ).publication;

  // Stack THAT EXACT SAME template 4 times in the Cue Sheet with 4 different Physics Tips!
  const cuesheetId = "physics-rundown";
  await api("/cuesheets", "POST", {
    id: cuesheetId,
    title: "Ep. 14 · Inside a Black Hole (Physics Tips)",
    airDate: "2026-09-26",
    programId: "cosmos-lab",
  });

  const physicsUsages = PHYSICS_TIPS.map((tip) => {
    const usage = newUsage(
      cuesheetId,
      workspaceId,
      tipPub,
      tip.id,
      tip.cueTitle,
    );
    usage.data = {
      revision: 1,
      values: {
        "tip-badge": tip.badge,
        "tip-title": tip.title,
        "tip-body": tip.body,
        "tip-source": tip.source,
      },
    };
    return usage;
  });

  await api(`/cuesheets/${cuesheetId}`, "PUT", {
    expectedRevision: 1,
    title: "Ep. 14 · Inside a Black Hole (Physics Tips)",
    airDate: "2026-09-26",
    programId: "cosmos-lab",
    items: physicsUsages,
  });

  // Compile the 4-Tip Cue Sheet into a live Playout Project
  const project = (
    await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
      id: "physics-playout",
      title: "Cosmos Lab · Live Playout",
      outlet: "1TV",
      cuesheet: { id: cuesheetId, expectedRevision: 2 },
      layout: {},
    })
  ).project;

  // Also publish our BBC/CNN HTML debate showcase for HTML Editor & broadcast contact sheet
  const debateDoc = englishDebateDocument();
  await api("/catalog/html", "POST", {
    id: "live-debate-package",
    scope: "workspace",
    value: {
      kind: "html",
      title: "Live Debate Package · 4-Step",
      description: "BBC/CNN-grade 4-step live debate graphic package.",
      width: 1920,
      height: 1080,
      html: debateDoc.html,
      document: debateDoc,
    },
  });
  await api<HtmlGraphicPublication>(
    "/catalog/html/live-debate-package/publications",
    "POST",
    { expectedRevision: 1, programId: "cosmos-lab" },
  );

  // 3. Boot REAL Connected Studio + REAL Standalone Renderer
  const studioProc = spawnVite("@webcg/studio", STUDIO_PORT, {
    WEBCG_V2_API_PROXY: API_ORIGIN,
    VITE_WEBCG_V2_AUTH_URL: "https://auth.example.test",
    VITE_WEBCG_V2_AUTH_PUBLIC_KEY: "sb_publishable_synthetic_demo_key",
    VITE_WEBCG_V2_RENDERER_URL: `${RENDERER_ORIGIN}/`,
  });
  const rendererProc = spawnVite("@webcg/renderer", RENDERER_PORT, {
    WEBCG_V2_API_PROXY: API_ORIGIN,
  });

  const results: Record<string, unknown> = {
    workspaceId,
    mode: "connected-real-db-api-renderer-physics-walkthrough",
    checks: [] as string[],
  };
  const checks = results.checks as string[];

  try {
    await Promise.all([
      waitForServer(`${STUDIO_ORIGIN}/`, "Connected Studio"),
      waitForServer(`${RENDERER_ORIGIN}/`, "Standalone Renderer"),
    ]);

    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
      });
      await context.addInitScript(() => {
        try {
          window.localStorage.setItem("webcg:locale:v1", "en");
        } catch {
          // Opaque-origin sandboxed HTML iframes intentionally disallow localStorage.
        }
      });

      const syntheticUser = {
        id: actorId,
        aud: "authenticated",
        role: "authenticated",
        email: "alex.park@cosmoslab.test",
        app_metadata: {},
        user_metadata: { full_name: "Alex Park" },
        created_at: new Date().toISOString(),
      };
      await context.route("https://auth.example.test/**", async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname.endsWith("/logout"))
          return route.fulfill({ status: 204 });
        if (url.pathname.endsWith("/user"))
          return route.fulfill({ json: syntheticUser });
        return route.fulfill({
          json: {
            access_token: token,
            refresh_token: "synthetic-refresh",
            token_type: "bearer",
            expires_in: 3600,
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user: syntheticUser,
          },
        });
      });

      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));
      page.setDefaultTimeout(25_000);

      // Sign in
      await page.goto(`${STUDIO_ORIGIN}/login/`, { waitUntil: "networkidle" });
      await page
        .getByLabel("Email", { exact: true })
        .fill("alex.park@cosmoslab.test");
      await page
        .getByLabel("Password", { exact: true })
        .fill("disposable-demo-pass");
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.waitForURL(/\/(dashboard|workspaces)/, { timeout: 20_000 });
      checks.push("Signed into Connected Studio");

      // ------------------------------------------------------------------
      // STEP 1: Connected Grid Designer (`ui-grid-editor-en.webp`)
      // ------------------------------------------------------------------
      await page.goto(
        `${STUDIO_ORIGIN}/grids/broadcast-safe-grid/edit/?workspace=${workspaceId}`,
        { waitUntil: "domcontentloaded" },
      );
      await expect(page.getByText("Right OTS Tip Card").first()).toBeVisible({
        timeout: 20_000,
      });
      // Select Right OTS Tip Card zone so its coordinates & controls appear cleanly
      await page.getByText("Right OTS Tip Card").first().click();
      await page.waitForTimeout(700);
      await assertNoMockupBadge(page, "Grid Designer");
      const gridPng = await page.screenshot({ type: "png" });
      results.gridEditor = await saveWebp(gridPng, "ui-grid-editor-en.webp");
      checks.push("Captured Connected Grid Designer");

      // ------------------------------------------------------------------
      // STEP 2: Connected Figma-like Native Graphic Editor (`ui-graphic-editor-en.webp`)
      // ------------------------------------------------------------------
      await page.goto(
        `${STUDIO_ORIGIN}/graphics/${tipDraft.id}/edit/?workspace=${workspaceId}`,
        { waitUntil: "domcontentloaded" },
      );
      await expect(page.getByText("Concept Title").first()).toBeVisible({
        timeout: 20_000,
      });
      // Click "Concept Title" layer in left panel so selection handles + inspector properties show!
      await page.getByText("Concept Title").first().click();
      await page.waitForTimeout(1000);
      await assertNoMockupBadge(page, "Figma-like Graphic Editor");
      const graphicPng = await page.screenshot({ type: "png" });
      results.graphicEditor = await saveWebp(
        graphicPng,
        "ui-graphic-editor-en.webp",
      );
      checks.push(
        "Captured Connected Figma-like Native Graphic Editor (Physics Fact Tip Card)",
      );

      // ------------------------------------------------------------------
      // STEP 3: Connected Cue Sheet (`ui-cuesheet-en.webp`)
      //         1 published template reused 4x with 4 different Physics Tips!
      // ------------------------------------------------------------------
      await page.goto(
        `${STUDIO_ORIGIN}/cuesheets/${cuesheetId}/?workspace=${workspaceId}`,
        { waitUntil: "domcontentloaded" },
      );
      await expect(
        page.getByText("Tip 02 · Gravitational Time Dilation").first(),
      ).toBeVisible({ timeout: 20_000 });
      // Select Cue 02 so the right inspector shows BOTH the customized live preview ("Time Dilation") AND editable text fields!
      await page
        .getByText("Tip 02 · Gravitational Time Dilation")
        .first()
        .click();
      await page.waitForTimeout(1100);
      await assertNoMockupBadge(page, "Cue Sheet");
      const cuesheetPng = await page.screenshot({ type: "png" });
      results.cuesheet = await saveWebp(cuesheetPng, "ui-cuesheet-en.webp");
      checks.push(
        "Captured Connected Cue Sheet reusing 1 native Physics Tip template across 4 different tips",
      );

      // ------------------------------------------------------------------
      // STEP 4 & 5: Connected Adobe-like Timeline Playout Console (`ui-playout-console-en.webp`)
      //             + Real Standalone Renderer 1920x1080 RGBA Captures for OBS (`ui-obs-renderer-en.webp`)
      // ------------------------------------------------------------------
      await page.goto(
        `${STUDIO_ORIGIN}/playout/${project.id}/?workspace=${workspaceId}`,
        { waitUntil: "domcontentloaded" },
      );
      const takeCtrl = page.getByRole("button", {
        name: "Take control",
        exact: true,
      });
      await expect(takeCtrl).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(400);
      await takeCtrl.click();
      await expect(
        page.getByRole("button", { name: "In control", exact: true }),
      ).toBeVisible({ timeout: 15_000 });

      const rehearsalPagePromise = context.waitForEvent("page");
      await page
        .getByRole("button", { name: "Output window menu", exact: true })
        .click();
      await page
        .getByRole("menuitem", { name: "Open output window", exact: true })
        .click();
      const rehearsalOutput = await rehearsalPagePromise;
      rehearsalOutput.on("pageerror", (err) =>
        pageErrors.push(`[renderer] ${err.message}`),
      );
      await rehearsalOutput.setViewportSize({ width: 1920, height: 1080 });

      await expect
        .poll(
          async () => {
            const { sessions } = await api<{
              sessions: PlayoutExecutionSession[];
            }>(`/playout-projects/${project.id}/sessions`);
            return sessions.find((s) => s.identity.kind === "rehearsal")
              ?.renderer?.restored;
          },
          { timeout: 20_000 },
        )
        .toBe(true);

      await page.bringToFront();

      // Load studio camera backdrop into BOTH PVW and PGM monitors
      const pvwInput = page
        .locator('input[type="file"][accept*="image/webp"]')
        .first();
      const pgmInput = page
        .locator('input[type="file"][accept*="image/webp"]')
        .nth(1);
      await pvwInput.setInputFiles(camAPath);
      if ((await pgmInput.count()) > 0) {
        await pgmInput.setInputFiles(camAPath);
      }

      const firstBlock = project.sequences[0]?.blocks[0];
      const secondBlock = project.sequences[0]?.blocks[1];
      assert(firstBlock && secondBlock, "Playout project must have >= 2 blocks");

      const previewSpin = page.getByRole("spinbutton", {
        name: "Preview location",
        exact: true,
      });

      // TAKE Block 1 (Tip 01: Event Horizon) ON AIR!
      await previewSpin.fill(String(firstBlock.startGu));
      await previewSpin.press("Enter");
      await page.locator(".playout-playhead-handle").focus();
      await page.keyboard.press("Space");
      await expect
        .poll(
          async () => {
            const { sessions } = await api<{
              sessions: PlayoutExecutionSession[];
            }>(`/playout-projects/${project.id}/sessions`);
            return (
              sessions.find((item) => item.identity.kind === "rehearsal")
                ?.observed.snapshot.layers.length ?? 0
            );
          },
          { timeout: 20_000 },
        )
        .toBeGreaterThan(0);

      // Extract genuine 1920x1080 transparent RGBA PNG directly from standalone apps/renderer's rendered <canvas>
      const readRendererCanvasPng = async (targetPage: Page) => {
        const dataUrl = await targetPage.evaluate(() => {
          const canvases = Array.from(
            document.querySelectorAll<HTMLCanvasElement>("#output-composite canvas"),
          );
          const active =
            canvases.find((c) => c.width >= 1920 && c.height >= 1080) ??
            canvases[0];
          if (!active) throw new Error("Renderer canvas not found");
          return active.toDataURL("image/png");
        });
        const base64 = dataUrl.replace(/^data:image\/png;base64,/, "");
        return Buffer.from(base64, "base64");
      };

      await rehearsalOutput.waitForTimeout(700);
      const tip01RgbaPng = await readRendererCanvasPng(rehearsalOutput);

      // Move PVW to Block 2 (Tip 02: Time Dilation) while PGM holds Tip 01 (Event Horizon) ON AIR!
      await page.bringToFront();
      await previewSpin.fill(String(secondBlock.startGu));
      await previewSpin.press("Enter");
      await page.waitForTimeout(900);
      await assertNoMockupBadge(page, "Playout Console");
      const playoutPng = await page.screenshot({ type: "png" });
      results.playout = await saveWebp(
        playoutPng,
        "ui-playout-console-en.webp",
      );
      checks.push(
        "Captured Connected Playout Console (PVW=Tip 02 Time Dilation, PGM=Tip 01 Event Horizon over camera-a)",
      );

      // Now TAKE Block 2 (Tip 02: Time Dilation) ON AIR and capture its genuine RGBA canvas from standalone apps/renderer!
      await page.locator(".playout-playhead-handle").focus();
      await page.keyboard.press("Space");
      await expect
        .poll(
          async () => {
            const { sessions } = await api<{
              sessions: PlayoutExecutionSession[];
            }>(`/playout-projects/${project.id}/sessions`);
            const layer = sessions.find(
              (item) => item.identity.kind === "rehearsal",
            )?.observed.snapshot.layers[0];
            return layer?.blockId;
          },
          { timeout: 20_000 },
        )
        .toBe(secondBlock.id);
      await rehearsalOutput.waitForTimeout(700);
      const tip02RgbaPng = await readRendererCanvasPng(rehearsalOutput);
      await rehearsalOutput.close();

      const tip01ObsComp = await compositeAlphaOverBackdrop(
        camAPath,
        tip01RgbaPng,
      );
      const tip02ObsComp = await compositeAlphaOverBackdrop(
        camAPath,
        tip02RgbaPng,
      );
      results.obsRenderer = await generateObsRendererShowcase(
        browser,
        fonts,
        tip01RgbaPng,
        tip01ObsComp,
        tip02ObsComp,
      );
      checks.push(
        "Captured genuine standalone apps/renderer 1920x1080 RGBA Tip 01 & Tip 02 + OBS Browser Source showcase",
      );

      // ------------------------------------------------------------------
      // STEP 6: Connected HTML Editor (`ui-html-editor-en.webp`)
      // ------------------------------------------------------------------
      await page.goto(
        `${STUDIO_ORIGIN}/html-graphics/live-debate-package/edit/?workspace=${workspaceId}`,
        { waitUntil: "domcontentloaded" },
      );
      await expect(
        page.locator("iframe[sandbox='allow-scripts']").first(),
      ).toBeVisible({ timeout: 20_000 });
      await page
        .locator('input[type="file"][accept*="image/webp"]')
        .first()
        .setInputFiles(camAPath);
      await page.waitForTimeout(900);
      await assertNoMockupBadge(page, "HTML Editor");
      const htmlEditorPng = await page.screenshot({ type: "png" });
      results.htmlEditor = await saveWebp(
        htmlEditorPng,
        "ui-html-editor-en.webp",
      );

      // ------------------------------------------------------------------
      // STEP 7: Connected Live Quick Studio (`ui-live-studio-en.webp`)
      //         + Live 3-layer HTTP Long-Poll verification + Debate Contact Sheet
      // ------------------------------------------------------------------
      await page.goto(
        `${STUDIO_ORIGIN}/live-studio/?workspace=${workspaceId}`,
        { waitUntil: "domcontentloaded" },
      );
      await expect(
        page.getByRole("heading", { name: "Feed Input & AI Inbox" }),
      ).toBeVisible({ timeout: 20_000 });

      await page.getByRole("button", { name: "Camera Framing" }).click();
      const cameraDialog = page.getByRole("dialog");
      await expect(cameraDialog).toBeVisible();
      await cameraDialog
        .locator('input[type="file"][accept*="image/webp"]')
        .first()
        .setInputFiles(camBPath);
      await cameraDialog.getByRole("button", { name: "Close" }).first().click();
      await expect(cameraDialog).toBeHidden();

      await page.getByRole("button", { name: "Issue OBS URL" }).click();
      const obsDialog = page.getByRole("dialog");
      await expect(obsDialog).toBeVisible();
      await obsDialog.getByRole("button", { name: "Issue URL" }).click();
      const obsUrlInput = obsDialog.getByLabel("OBS Browser source URL");
      await expect
        .poll(async () => obsUrlInput.inputValue(), { timeout: 15_000 })
        .toContain("output=live-studio");
      const issuedObsUrl = await obsUrlInput.inputValue();
      await obsDialog.getByRole("button", { name: "Close" }).first().click();
      await expect(obsDialog).toBeHidden();

      const liveOutputPage = await context.newPage();
      liveOutputPage.on("pageerror", (err) =>
        pageErrors.push(`[live-renderer] ${err.message}`),
      );
      await liveOutputPage.setViewportSize({ width: 1920, height: 1080 });
      await liveOutputPage.goto(issuedObsUrl, {
        waitUntil: "domcontentloaded",
      });
      await page.bringToFront();

      await page
        .getByLabel("Feed data input")
        .fill(
          [
            "# COSMOS LAB · INSIDE A BLACK HOLE",
            "Schwarzschild Radius: R = 2GM / c² — Escape velocity reaches 299,792 km/s",
            "Guest: Dr. Elena Vance (Astrophysicist, Oxford Institute)",
          ].join("\n\n"),
        );
      await page.getByRole("button", { name: "Generate Proposals" }).click();
      await expect(page.locator(".ls-proposal-card").first()).toBeVisible();
      await page.getByRole("button", { name: "Confirm All" }).click();

      const queueCards = page.locator(".ls-queue-card");
      for (let i = 0; i < 3; i++) {
        await queueCards
          .nth(i)
          .getByRole("button", { name: "TAKE", exact: true })
          .click();
        await page.waitForTimeout(200);
      }
      await expect(page.locator(".ls-active-layer-pill")).toHaveCount(3, {
        timeout: 10_000,
      });
      await expect
        .poll(
          async () =>
            liveOutputPage.locator(".lso-slot, .lso-html-layer").count(),
          { timeout: 15_000 },
        )
        .toBe(3);

      await page.waitForTimeout(600);
      await assertNoMockupBadge(page, "Live Quick Studio");
      const liveStudioPng = await page.screenshot({ type: "png" });
      results.liveStudio = await saveWebp(
        liveStudioPng,
        "ui-live-studio-en.webp",
      );
      checks.push(
        "Captured Connected Live Quick Studio (3 simultaneous ON AIR layers verified in standalone renderer)",
      );

      // Refresh broadcast-package-onair.webp using real standalone renderer too
      const channelId = new URL(issuedObsUrl).searchParams.get("channel");
      assert(channelId, "Issued OBS URL missing channel");
      const rawDebateOverlays = {} as Record<
        "aston" | "ots" | "quote" | "qa",
        Buffer
      >;
      for (const stepId of ["aston", "ots", "quote", "qa"] as const) {
        const stepDoc = rotateStepFirst(debateDoc, stepId);
        await api(`/live-studio/channels/${channelId}/state`, "POST", {
          action: "take",
          cameraPreset: "solo-talk",
          styleTheme: "broadcast-clean",
          card: {
            id: `debate-${stepId}`,
            kind: "lower-third",
            zone: "lower",
            headline: `Live Debate · ${stepId}`,
            subtext: "",
            htmlGraphic: stepDoc,
          },
        });
        await expect
          .poll(
            async () =>
              liveOutputPage.evaluate(
                () =>
                  document.body.dataset.renderEngine === "html-sandbox" &&
                  document.querySelectorAll(".lso-html-layer iframe").length ===
                    1,
              ),
            { timeout: 15_000 },
          )
          .toBe(true);
        await liveOutputPage.waitForTimeout(750);
        rawDebateOverlays[stepId] = await liveOutputPage.screenshot({
          type: "png",
          omitBackground: true,
        });
      }
      await liveOutputPage.close();

      results.debateSheet = await generateContactSheet(browser, fonts, {
        aston: await compositeAlphaOverBackdrop(
          camAPath,
          rawDebateOverlays.aston,
        ),
        ots: await compositeAlphaOverBackdrop(camAPath, rawDebateOverlays.ots),
        quote: await compositeAlphaOverBackdrop(
          camBPath,
          rawDebateOverlays.quote,
        ),
        qa: await compositeAlphaOverBackdrop(camBPath, rawDebateOverlays.qa),
      });

      // Build creator-friendly 5-step animated overview GIF
      results.workflowGif = await generateWorkflowGif(
        browser,
        fonts,
        {
          grid: gridPng,
          graphic: graphicPng,
          cuesheet: cuesheetPng,
          playout: playoutPng,
        },
        {
          camA: camABuf,
          tip01Overlay: tip01RgbaPng,
          tip02Overlay: tip02RgbaPng,
        },
      );

      assert.deepEqual(
        pageErrors,
        [],
        `Unexpected page errors: ${pageErrors.join("; ")}`,
      );
      console.info(JSON.stringify(results, null, 2));
    } finally {
      await browser.close();
    }
  } finally {
    studioProc.kill("SIGTERM");
    rendererProc.kill("SIGTERM");
    await app.close();
    await pool.end();
    await rm(tempAssetRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
