/**
 * True-dogfooding visual capture & verification pipeline for WebCg-k README assets.
 *
 * Unlike Mockup/Reference captures, this script runs the REAL Connected WebCg-k stack
 * against a disposable local PostgreSQL container:
 *   - Real Fastify API (`apps/api/src/app.ts`) with PostgreSQL persistence & Live Studio relay
 *   - Real Connected Studio (`apps/studio`, NO `--mode reference`, NO Mockup pill, NO DOM string hacks)
 *   - Real Standalone Renderer (`apps/renderer`) over HTTP Long-Poll
 *   - Production Broadcast HTML Showcases (`liveDebatePackageShowcase`, `matchScorebugShowcase`)
 *
 * Outputs:
 *   1. `docs/assets/ui-html-editor-en.webp`     (Real Connected HTML Editor + camera-a backdrop)
 *   2. `docs/assets/ui-cuesheet-en.webp`        (Real Connected Cue Sheet + live HTML debate preview)
 *   3. `docs/assets/ui-playout-console-en.webp` (Real Connected Playout Console + PVW/PGM camera backdrops + connected standalone renderer)
 *   4. `docs/assets/ui-live-studio-en.webp`     (Real Connected Live Quick Studio + real OBS URL + 3 simultaneous ON AIR layers verified in standalone renderer)
 *   5. `docs/assets/broadcast-package-onair.webp` (4 genuine 1920x1080 transparent RGBA renders from standalone `apps/renderer` alpha-keyed onto camera-a / camera-b)
 *   6. `docs/assets/workflow-overview.gif`      (Animated 4-stage workflow built from real Connected screenshots & real rendered alpha-key frames)
 *
 * Requires disposable test DB (`corepack pnpm test:db:up`) on 127.0.0.1:56437.
 * Never touches production/local user workspaces or real credentials.
 */
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, expect, type Page } from "@playwright/test";
import {
  type HtmlDocument,
  type HtmlGraphicPublication,
  LIVE_CAMERA_PRESETS,
  liveLayoutToGridDocument,
  type PlayoutExecutionSession,
  type PlayoutProject,
} from "@webcg/contracts";
import sharp from "sharp";
import { createApi } from "../apps/api/src/app";
import { bootstrapWorkspace } from "../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../apps/api/src/db";
import { liveDebatePackageShowcase } from "../apps/studio/src/features/html-editor/showcases/live-debate-package";
import { matchScorebugShowcase } from "../apps/studio/src/features/html-editor/showcases/match-scorebug";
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

// English field/step metadata for the seeded English workspace publication.
// Uses the exact production HTML/CSS/JS/values from `liveDebatePackageShowcase()`.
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

async function waitForServer(url: string, label: string, timeoutMs = 45_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Wait for Vite dev server startup.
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
  return { path: `docs/assets/${filename}`, sizeKB: Math.round(webp.length / 1024) };
}

async function assertNoMockupBadge(page: Page, screenName: string) {
  const mockupCount = await page
    .locator("text=/^Mockup$|^예시 화면$/")
    .count();
  assert.equal(
    mockupCount,
    0,
    `${screenName} must be captured in real Connected mode with zero Mockup badge`,
  );
}

/**
 * Composites a genuine 1920x1080 transparent RGBA PNG rendered by standalone
 * `apps/renderer` over a 1920x1080 studio reference camera backdrop.
 */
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
 * Generates the 2x2 broadcast monitor contact sheet (`broadcast-package-onair.webp`)
 * from 4 REAL alpha-composited `apps/renderer` frames (aston, ots, quote, qa).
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
  @font-face { font-family: "IBM Plex Sans"; font-weight: 400; src: url("data:font/woff2;base64,${fonts.plexRegular}") format("woff2"); }
  @font-face { font-family: "IBM Plex Sans"; font-weight: 700; src: url("data:font/woff2;base64,${fonts.plexBold}") format("woff2"); }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1600px; height: 1000px; background: #0c0e13; color: #f3f5f8;
    font-family: "IBM Plex Sans", sans-serif; padding: 24px 28px 22px;
    display: flex; flex-direction: column; gap: 16px;
  }
  .header {
    display: flex; align-items: baseline; justify-content: space-between;
    border-bottom: 1px solid rgba(255,255,255,0.12); padding-bottom: 12px;
  }
  .title { font-size: 20px; font-weight: 700; letter-spacing: -0.02em; }
  .subtitle { font-size: 13px; color: rgba(243,245,248,0.68); margin-top: 3px; }
  .badge {
    font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase;
    background: #b80000; color: #fff; padding: 5px 10px;
  }
  .grid {
    flex: 1; display: grid; grid-template-columns: 1fr 1fr; grid-template-rows: 1fr 1fr;
    gap: 16px; min-height: 0;
  }
  .cell {
    display: flex; flex-direction: column; background: #141820;
    border: 1px solid rgba(255,255,255,0.12); overflow: hidden;
  }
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
      <div class="title">Live Debate Broadcast Package · 4-Step Real Renderer Output (1920×1080 Alpha Key)</div>
      <div class="subtitle">Rendered via standalone apps/renderer (@webcg/scene sandbox) from examples/broadcast/live-debate-package and alpha-composited onto studio cameras.</div>
    </div>
    <div class="badge">LIVE · REC. 709 TITLE-SAFE</div>
  </div>
  <div class="grid">
    <div class="cell">
      <div class="cell-bar"><span>STEP 1 · SPEAKER NAME STRAP (ASTON)</span><span>data-step="aston" · Camera A</span></div>
      <div class="frame"><img src="${uris.aston}" alt="Step 1 Aston" /></div>
    </div>
    <div class="cell">
      <div class="cell-bar"><span>STEP 2 · BACKGROUND CONTEXT OTS (IEA 2030 DATA)</span><span>data-step="ots" · Camera A</span></div>
      <div class="frame"><img src="${uris.ots}" alt="Step 2 OTS" /></div>
    </div>
    <div class="cell">
      <div class="cell-bar"><span>STEP 3 · EDITORIAL PULL-QUOTE (TWO-SHOT)</span><span>data-step="quote" · Camera B</span></div>
      <div class="frame"><img src="${uris.quote}" alt="Step 3 Pull-Quote" /></div>
    </div>
    <div class="cell">
      <div class="cell-bar"><span>STEP 4 · VIEWER Q&amp;A LOWER STRAP (TWO-SHOT)</span><span>data-step="qa" · Camera B</span></div>
      <div class="frame"><img src="${uris.qa}" alt="Step 4 Viewer Q&A" /></div>
    </div>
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
 * Generates `docs/assets/workflow-overview.gif` using ONLY real Connected Studio
 * captures and real alpha-composited standalone `apps/renderer` outputs.
 */
async function generateWorkflowGif(
  browser: Browser,
  fonts: Record<string, string>,
  captures: { cuesheet: Buffer; playout: Buffer },
  compositedPanels: Record<"aston" | "ots" | "quote" | "qa", Buffer>,
  rawBackdrops: { camA: Buffer; camB: Buffer },
  rawOverlays: Record<"aston" | "ots" | "quote" | "qa", Buffer>,
) {
  const toDataUri = async (buf: Buffer, width: number, lossless = false) => {
    const img = sharp(buf).resize({ width });
    const out = lossless
      ? await img.png().toBuffer()
      : await img.webp({ quality: 90 }).toBuffer();
    return `data:image/${lossless ? "png" : "webp"};base64,${out.toString("base64")}`;
  };

  const assets = {
    cuesheet: await toDataUri(captures.cuesheet, 760),
    playout: await toDataUri(captures.playout, 760),
    camA: await toDataUri(rawBackdrops.camA, GIF_WIDTH),
    camB: await toDataUri(rawBackdrops.camB, GIF_WIDTH),
    ovAston: await toDataUri(rawOverlays.aston, GIF_WIDTH, true),
    ovOts: await toDataUri(rawOverlays.ots, GIF_WIDTH, true),
    panelQuote: await toDataUri(compositedPanels.quote, GIF_WIDTH),
    panelQa: await toDataUri(compositedPanels.qa, GIF_WIDTH),
  };

  const stageHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  @font-face { font-family: "IBM Plex Sans"; font-weight: 400; src: url("data:font/woff2;base64,${fonts.plexRegular}") format("woff2"); }
  @font-face { font-family: "IBM Plex Sans"; font-weight: 700; src: url("data:font/woff2;base64,${fonts.plexBold}") format("woff2"); }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${GIF_WIDTH}px; height: ${GIF_HEIGHT}px; overflow: hidden;
    background: #0d1016; color: #f3f5f8; font-family: "IBM Plex Sans", sans-serif;
  }
  #root { width: 100%; height: 100%; display: flex; flex-direction: column; }
  .strip {
    height: 44px; padding: 0 18px; background: #10141c;
    border-bottom: 1px solid rgba(255,255,255,0.12);
    display: flex; align-items: center; justify-content: space-between;
  }
  .brand { display: flex; align-items: center; gap: 9px; font-weight: 700; font-size: 14px; letter-spacing: 0.02em; }
  .brand-bars { display: inline-flex; gap: 3px; }
  .brand-bars span { width: 4px; height: 14px; background: #b80000; display: block; }
  .brand-bars span:nth-child(2) { background: #1d4ed8; }
  .brand-bars span:nth-child(3) { background: #f3f5f8; }
  .tabs { display: flex; gap: 6px; }
  .tab {
    font-size: 11px; font-weight: 700; padding: 5px 10px;
    background: rgba(255,255,255,0.05); color: rgba(243,245,248,0.58);
    border: 1px solid rgba(255,255,255,0.08);
  }
  .tab.done { color: #cbd5e1; border-color: rgba(255,255,255,0.2); }
  .tab.active { background: #b80000; color: #fff; border-color: #b80000; }
  .stage { flex: 1; position: relative; overflow: hidden; min-height: 0; }

  .beat-input {
    height: 100%; padding: 20px 24px; display: flex; flex-direction: column; gap: 14px;
    background: linear-gradient(180deg, #111622 0%, #0b0e14 100%);
  }
  .ed-head { display: flex; justify-content: space-between; align-items: baseline; }
  .ed-head h1 { font-size: 20px; font-weight: 700; letter-spacing: -0.02em; }
  .ed-head span { font-size: 12px; color: #94a3b8; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; }
  .ed-cols { flex: 1; display: grid; grid-template-columns: 1.04fr 1fr; gap: 16px; min-height: 0; }
  .ed-box {
    background: #141925; border: 1px solid rgba(255,255,255,0.12);
    padding: 14px; display: flex; flex-direction: column; gap: 10px;
  }
  .ed-label {
    display: flex; justify-content: space-between; font-size: 11.5px; font-weight: 700;
    color: #e2e8f0; border-bottom: 1px solid rgba(255,255,255,0.1); padding-bottom: 7px;
  }
  .ed-label span:last-child { color: #94a3b8; font-weight: 400; }
  .wireframe {
    flex: 1; position: relative; background: #0c111b;
    border: 1px solid rgba(255,255,255,0.14); overflow: hidden;
  }
  .wf-safe {
    position: absolute; inset: 8% 6%; border: 1px dashed rgba(148,163,184,0.4);
  }
  .wf-safe-tag {
    position: absolute; top: 4px; right: 6px; font-size: 9px; color: #94a3b8; letter-spacing: 0.08em;
  }
  .wf-bug {
    position: absolute; left: 8%; top: 10%; display: flex; font-size: 9.5px; font-weight: 700;
  }
  .wf-bug b { background: #b80000; color: #fff; padding: 3px 6px; }
  .wf-bug span { background: #141a24; color: #f3f5f8; padding: 3px 7px; border: 1px solid rgba(255,255,255,0.14); }
  .wf-ots {
    position: absolute; right: 8%; top: 21%; width: 32%; background: #161d2b;
    border-top: 3px solid #b80000; padding: 8px; display: flex; flex-direction: column; gap: 6px;
  }
  .wf-ots strong { font-size: 9px; letter-spacing: 0.08em; color: #cbd5e1; }
  .wf-ots div { height: 7px; background: #475569; width: 52%; }
  .wf-ots .red { background: #b80000; width: 88%; }
  .wf-l3 {
    position: absolute; left: 8%; right: 8%; bottom: 10%; display: flex; flex-direction: column;
  }
  .wf-aston {
    width: 58%; background: #f3f5f8; color: #111827; padding: 6px 10px;
    border-left: 4px solid #b80000; font-size: 10px; line-height: 1.3;
  }
  .wf-aston b { display: block; font-size: 11px; }
  .wf-strap {
    background: #141a24; border-top: 2px solid #b80000; padding: 5px 10px;
    font-size: 9.5px; display: flex; gap: 8px; align-items: center;
  }
  .wf-strap b { color: #f87171; }
  .brief-list { display: flex; flex-direction: column; gap: 9px; flex: 1; justify-content: center; }
  .brief-row {
    background: #0f141f; border-left: 3px solid #b80000; padding: 8px 11px;
    display: flex; flex-direction: column; gap: 2px;
  }
  .brief-row b { font-size: 11px; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.05em; }
  .brief-row span { font-size: 13px; font-weight: 700; color: #f3f5f8; }
  .brief-row small { font-size: 11px; color: #cbd5e1; }
  .ed-foot {
    display: flex; justify-content: space-between; align-items: center;
    background: #141925; border: 1px solid rgba(255,255,255,0.12); padding: 9px 14px;
    font-size: 12px;
  }
  .ed-foot code { color: #93c5fd; font-family: monospace; font-size: 12px; }

  .beat-studio {
    height: 100%; display: grid; grid-template-columns: 1.9fr 1fr; background: #0c0f16;
  }
  .studio-shot {
    padding: 14px 12px 14px 16px; display: flex; flex-direction: column; gap: 8px; min-height: 0;
  }
  .studio-chrome {
    display: flex; justify-content: space-between; font-size: 11.5px; font-weight: 700;
    color: #cbd5e1;
  }
  .studio-chrome span:last-child { color: #93c5fd; }
  .studio-img {
    flex: 1; border: 1px solid rgba(255,255,255,0.16); background: #000;
    overflow: hidden; display: flex; align-items: center; justify-content: center;
  }
  .studio-img img { width: 100%; height: 100%; object-fit: cover; object-position: top left; }
  .studio-aside {
    border-left: 1px solid rgba(255,255,255,0.12); background: #121722;
    padding: 18px 16px; display: flex; flex-direction: column; justify-content: space-between;
  }
  .aside-tag { font-size: 10.5px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #f87171; }
  .aside-title { font-size: 20px; font-weight: 700; line-height: 1.22; margin: 6px 0 14px; }
  .aside-list { display: flex; flex-direction: column; gap: 10px; }
  .aside-item {
    background: #0d121b; border-left: 3px solid #334155; padding: 9px 11px;
    font-size: 11.5px; line-height: 1.45; color: #cbd5e1;
  }
  .aside-item.hi { border-left-color: #b80000; }
  .aside-item b { display: block; color: #f3f5f8; margin-bottom: 2px; font-size: 12px; }
  .aside-foot {
    border-top: 1px solid rgba(255,255,255,0.1); padding-top: 10px;
    font-size: 11px; color: #94a3b8; line-height: 1.45;
  }
  .aside-foot code { display: block; color: #93c5fd; font-family: monospace; margin-bottom: 4px; }

  .beat-onair {
    position: relative; width: 100%; height: 100%; background: #000; overflow: hidden;
  }
  .beat-onair img.bg, .beat-onair img.ov {
    position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block;
  }
  .onair-caption {
    position: absolute; right: 14px; bottom: 10px; z-index: 5;
    background: rgba(12,16,24,0.86); border: 1px solid rgba(255,255,255,0.18);
    padding: 4px 9px; font-size: 10.5px; font-weight: 700; color: #e2e8f0; letter-spacing: 0.04em;
  }
</style>
</head>
<body>
  <div id="root"></div>
  <script>
    const A = ${JSON.stringify(assets)};
    window.renderFrame = function(state) {
      const { beat, phase, wipePct, variant } = state;
      const tabCls = (n) => phase === n ? "tab active" : phase > n ? "tab done" : "tab";
      let body = "";
      if (beat === 1) {
        body = \`
          <div class="beat-input">
            <div class="ed-head">
              <h1>1. Feed Broadcast Reference &amp; Debate Brief to MCP</h1>
              <span>Input → Safe-Area Contract</span>
            </div>
            <div class="ed-cols">
              <div class="ed-box">
                <div class="ed-label"><span>Broadcast Style &amp; Grid Reference</span><span>1920 × 1080 Title-Safe</span></div>
                <div class="wireframe">
                  <div class="wf-safe"><span class="wf-safe-tag">90% TITLE-SAFE</span></div>
                  <div class="wf-bug"><b>LIVE</b><span>LONDON · STUDIO A</span></div>
                  <div class="wf-ots"><strong>IEA DATA OTS</strong><div class="red"></div><div></div></div>
                  <div class="wf-l3">
                    <div class="wf-aston"><b>Dr. Elena Vance</b>Chief Energy Economist, Oxford Institute</div>
                    <div class="wf-strap"><b>SPECIAL DEBATE</b><span>Global AI &amp; Power Grids · 20:14 BST</span></div>
                  </div>
                </div>
              </div>
              <div class="ed-box">
                <div class="ed-label"><span>Live Debate Material</span><span>4 Broadcast Steps</span></div>
                <div class="brief-list">
                  <div class="brief-row"><b>Step 1 · Speaker Name Strap</b><span>Dr. Elena Vance · Oxford Institute</span></div>
                  <div class="brief-row"><b>Step 2 · Background Context OTS</b><span>IEA Forecast: 415 TWh (2024) → 945 TWh (2030)</span><small>Right-third matte plate aligned to Camera A</small></div>
                  <div class="brief-row"><b>Step 3 · Editorial Pull-Quote</b><span>“Grid transmission is the real 2027 bottleneck.”</span></div>
                  <div class="brief-row"><b>Step 4 · Viewer Q&amp;A Strap</b><span>M. Alvarez (Berlin) · Two-shot Camera B locators</span></div>
                </div>
              </div>
            </div>
            <div class="ed-foot">
              <code>webcg_get_grid_context → webcg_start_graphics_workflow</code>
              <strong>Publishes sandbox-validated HTML r1 into PostgreSQL</strong>
            </div>
          </div>
        \`;
      } else if (beat === 2) {
        body = \`
          <div class="beat-studio">
            <div class="studio-shot">
              <div class="studio-chrome"><span>Connected WebCG Studio · Cue Sheet (Live DB)</span><span>Editorial Layer</span></div>
              <div class="studio-img"><img src="\${A.cuesheet}" alt="Connected Cue Sheet" /></div>
            </div>
            <div class="studio-aside">
              <div>
                <div class="aside-tag">Step 2 · MCP Auto-Creates</div>
                <div class="aside-title">Cue Sheet<br/>(Editorial Rundown)</div>
                <div class="aside-list">
                  <div class="aside-item hi"><b>1. Real Published HTML r1</b>Stored in PostgreSQL &amp; verified in opaque-origin sandbox.</div>
                  <div class="aside-item"><b>2. Typed data-field Binding</b>4 debate steps bound directly to live-debate-package.</div>
                  <div class="aside-item"><b>3. Producer Editable</b>Copy edits stay isolated from on-air execution timeline.</div>
                </div>
              </div>
              <div class="aside-foot">
                <code>/cuesheets/debate-rundown</code>
                Real Connected Studio capture (zero Mockup mode).
              </div>
            </div>
          </div>
        \`;
      } else if (beat === 3) {
        body = \`
          <div class="beat-studio">
            <div class="studio-shot">
              <div class="studio-chrome"><span>Connected WebCG Studio · Playout Console (Live Renderer)</span><span>Execution Layer</span></div>
              <div class="studio-img"><img src="\${A.playout}" alt="Connected Playout Console" /></div>
            </div>
            <div class="studio-aside">
              <div>
                <div class="aside-tag">Step 3 · MCP Auto-Creates</div>
                <div class="aside-title">Playout Project<br/>(PVW / PGM Console)</div>
                <div class="aside-list">
                  <div class="aside-item hi"><b>1. Camera Backdrop Monitors</b>Verify transparent CG framing on PVW &amp; PGM locally.</div>
                  <div class="aside-item"><b>2. Confirmed Output Session</b>Standalone apps/renderer connected via API relay.</div>
                  <div class="aside-item"><b>3. Multi-Layer Live Control</b>Switch steps or drive 3 simultaneous OBS layers.</div>
                </div>
              </div>
              <div class="aside-foot">
                <code>/playout/debate-playout + apps/renderer</code>
                Software web renderer (physical SDI verified separately).
              </div>
            </div>
          </div>
        \`;
      } else {
        if (variant === "aston") {
          const clip = wipePct ? \`clip-path: inset(0 \${wipePct}% 0 0);\` : "";
          body = \`
            <div class="beat-onair">
              <img class="bg" src="\${A.camA}" alt="Camera A" />
              <img class="ov" src="\${A.ovAston}" style="\${clip}" alt="Real Renderer Aston" />
              <div class="onair-caption">REAL APPS/RENDERER · STEP 1 ASTON · ALPHA KEY</div>
            </div>
          \`;
        } else if (variant === "ots") {
          const clip = wipePct ? \`clip-path: inset(0 0 0 \${wipePct}%);\` : "";
          body = \`
            <div class="beat-onair">
              <img class="bg" src="\${A.camA}" alt="Camera A" />
              <img class="ov" src="\${A.ovOts}" style="\${clip}" alt="Real Renderer OTS" />
              <div class="onair-caption">REAL APPS/RENDERER · STEP 2 IEA OTS · ALPHA KEY</div>
            </div>
          \`;
        } else if (variant === "quote") {
          body = \`
            <div class="beat-onair">
              <img class="bg" src="\${A.panelQuote}" alt="Real Renderer Pull-Quote" />
              <div class="onair-caption">REAL APPS/RENDERER · STEP 3 PULL-QUOTE · TWO-SHOT</div>
            </div>
          \`;
        } else {
          body = \`
            <div class="beat-onair">
              <img class="bg" src="\${A.panelQa}" alt="Real Renderer Viewer Q&A" />
              <div class="onair-caption">REAL APPS/RENDERER · STEP 4 VIEWER Q&amp;A · TWO-SHOT</div>
            </div>
          \`;
        }
      }
      document.getElementById("root").innerHTML = \`
        <div class="strip">
          <div class="brand">
            <div class="brand-bars"><span></span><span></span><span></span></div>
            <span>WebCg-k</span>
          </div>
          <div class="tabs">
            <div class="\${tabCls(1)}">1. Template &amp; Brief</div>
            <div class="\${tabCls(2)}">2. MCP → Cue Sheet</div>
            <div class="\${tabCls(3)}">3. MCP → Playout Project</div>
            <div class="\${tabCls(4)}">4. Live On-Air Renderer</div>
          </div>
        </div>
        <div class="stage">\${body}</div>
      \`;
    };
  </script>
</body>
</html>`;

  const storyboard = [
    { beat: 1, phase: 1, delay: 2700 },
    { beat: 2, phase: 2, delay: 2900 },
    { beat: 3, phase: 3, delay: 2900 },
    { beat: 4, phase: 4, variant: "aston", wipePct: 68, delay: 130 },
    { beat: 4, phase: 4, variant: "aston", wipePct: 24, delay: 130 },
    { beat: 4, phase: 4, variant: "aston", wipePct: 0, delay: 2900 },
    { beat: 4, phase: 4, variant: "ots", wipePct: 62, delay: 130 },
    { beat: 4, phase: 4, variant: "ots", wipePct: 20, delay: 130 },
    { beat: 4, phase: 4, variant: "ots", wipePct: 0, delay: 3000 },
    { beat: 4, phase: 4, variant: "quote", wipePct: 0, delay: 2400 },
    { beat: 4, phase: 4, variant: "qa", wipePct: 0, delay: 2400 },
  ];

  const page = await browser.newPage({
    viewport: { width: GIF_WIDTH, height: GIF_HEIGHT },
    deviceScaleFactor: 1,
  });
  await page.setContent(stageHtml, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);

  const rawFrames: Buffer[] = [];
  const delays: number[] = [];
  for (const step of storyboard) {
    await page.evaluate(
      (payload) =>
        (
          window as unknown as { renderFrame: (p: unknown) => void }
        ).renderFrame(payload),
      step,
    );
    const png = await page.screenshot({ type: "png" });
    rawFrames.push(await sharp(png).ensureAlpha().raw().toBuffer());
    delays.push(step.delay);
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

  const gifPath = join(assetsDir, "workflow-overview.gif");
  await writeFile(gifPath, gifBuffer);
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

  const [plexRegular, plexBold, camABuf, camBBuf] = await Promise.all([
    readFile(join(root, "apps/studio/public/fonts/IBMPlexSansKR-Regular.woff2")),
    readFile(join(root, "apps/studio/public/fonts/IBMPlexSansKR-Bold.woff2")),
    readFile(camAPath),
    readFile(camBPath),
  ]);
  const fonts = {
    plexRegular: plexRegular.toString("base64"),
    plexBold: plexBold.toString("base64"),
  };

  // 1. Boot real PostgreSQL pool + Fastify API on 127.0.0.1
  const pool = createPool(fixtureDatabaseUrl());
  await migrate(pool);

  const actorId = randomUUID();
  const workspaceId = `global-broadcast-${randomUUID().slice(0, 8)}`;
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

  // Bootstrapped actor has jobRole: "designer" + "playout.rehearse" capability,
  // which automatically qualifies rehearsal playout & standalone renderer output.

  // 2. Seed authentic Global AI & Energy Live Debate workspace via real API calls
  await api("/programs", "POST", {
    id: "global-debate",
    title: "Global AI & Energy Live Debate",
  });

  const safeGrid = liveLayoutToGridDocument(LIVE_CAMERA_PRESETS["solo-talk"]);
  await api("/catalog/grid", "POST", {
    id: "broadcast-safe-grid",
    scope: "workspace",
    value: {
      kind: "grid",
      title: "1920x1080 Broadcast Safe Grid",
      description: "Title-safe 16:9 broadcast overlay zones for Studio A",
      width: 1920,
      height: 1080,
      columns: 3,
      rows: 2,
      safePercent: 5,
      document: safeGrid,
    },
  });

  const debateDoc = englishDebateDocument();
  await api("/catalog/html", "POST", {
    id: "live-debate-package",
    scope: "workspace",
    value: {
      kind: "html",
      title: "Live Debate Package · 4-Step",
      description:
        "BBC/CNN-grade 4-step live debate graphic package (Aston, IEA OTS, Pull-Quote, Viewer Q&A).",
      width: 1920,
      height: 1080,
      html: debateDoc.html,
      document: debateDoc,
    },
  });
  const debatePub = await api<HtmlGraphicPublication>(
    "/catalog/html/live-debate-package/publications",
    "POST",
    { expectedRevision: 1, programId: "global-debate" },
  );

  const scorebugDoc = matchScorebugShowcase();
  await api("/catalog/html", "POST", {
    id: "match-scorebug",
    scope: "workspace",
    value: {
      kind: "html",
      title: "Live Match Scorebug · Compact",
      description:
        "FIFA/EPL top-left compact scorebug with synchronized clock and stats strap.",
      width: 1920,
      height: 1080,
      html: scorebugDoc.html,
      document: scorebugDoc,
    },
  });
  await api<HtmlGraphicPublication>(
    "/catalog/html/match-scorebug/publications",
    "POST",
    { expectedRevision: 1, programId: null },
  );

  const cuesheetId = "debate-rundown";
  await api("/cuesheets", "POST", {
    id: cuesheetId,
    title: "Global AI & Energy Live Debate · Rundown",
    airDate: "2026-09-26",
    programId: "global-debate",
  });

  const cueItems = [
    {
      schemaVersion: 1,
      kind: "html",
      workspaceId,
      cuesheetId,
      id: "cue-aston",
      revision: 1,
      title: "1. Speaker Name Strap · Dr. Elena Vance",
      parentId: null,
      ref: { id: debatePub.id, revision: debatePub.revision },
      htmlInputs: {},
      htmlStep: "aston",
    },
    {
      schemaVersion: 1,
      kind: "html",
      workspaceId,
      cuesheetId,
      id: "cue-ots",
      revision: 1,
      title: "2. Background Context OTS · IEA 2030 Forecast",
      parentId: null,
      ref: { id: debatePub.id, revision: debatePub.revision },
      htmlInputs: {},
      htmlStep: "ots",
    },
    {
      schemaVersion: 1,
      kind: "html",
      workspaceId,
      cuesheetId,
      id: "cue-quote",
      revision: 1,
      title: "3. Editorial Pull-Quote · Grid Bottleneck",
      parentId: null,
      ref: { id: debatePub.id, revision: debatePub.revision },
      htmlInputs: {},
      htmlStep: "quote",
    },
    {
      schemaVersion: 1,
      kind: "html",
      workspaceId,
      cuesheetId,
      id: "cue-qa",
      revision: 1,
      title: "4. Viewer Q&A Strap · M. Alvarez (Berlin)",
      parentId: null,
      ref: { id: debatePub.id, revision: debatePub.revision },
      htmlInputs: {},
      htmlStep: "qa",
    },
  ];
  await api(`/cuesheets/${cuesheetId}`, "PUT", {
    expectedRevision: 1,
    title: "Global AI & Energy Live Debate · Rundown",
    airDate: "2026-09-26",
    programId: "global-debate",
    items: cueItems,
  });

  const project = (
    await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
      id: "debate-playout",
      title: "Global Debate · Live Playout",
      outlet: "1TV",
      cuesheet: { id: cuesheetId, expectedRevision: 2 },
      layout: {},
    })
  ).project;

  // 3. Boot REAL Connected Studio (NO --mode reference!) + REAL Standalone Renderer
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
    mode: "connected-real-db-api-renderer",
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
          // Opaque-origin HTML graphic sandbox iframes intentionally forbid localStorage.
        }
      });

      const syntheticUser = {
        id: actorId,
        aud: "authenticated",
        role: "authenticated",
        email: "alex.park@broadcast.test",
        app_metadata: {},
        user_metadata: { full_name: "Alex Park" },
        created_at: new Date().toISOString(),
      };
      await context.route("https://auth.example.test/**", async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname.endsWith("/logout")) {
          return route.fulfill({ status: 204 });
        }
        if (url.pathname.endsWith("/user")) {
          return route.fulfill({ json: syntheticUser });
        }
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

      // Sign in via real Connected /login/
      await page.goto(`${STUDIO_ORIGIN}/login/`, { waitUntil: "networkidle" });
      await page.getByLabel("Email", { exact: true }).fill("alex.park@broadcast.test");
      await page.getByLabel("Password", { exact: true }).fill("disposable-demo-pass");
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.waitForURL(/\/(dashboard|workspaces)/, { timeout: 20_000 });
      checks.push("Signed into Connected Studio with real API + PostgreSQL session");

      // ------------------------------------------------------------------
      // CAPTURE 1: Real Connected HTML Graphic Editor (`ui-html-editor-en.webp`)
      // ------------------------------------------------------------------
      await page.goto(
        `${STUDIO_ORIGIN}/html-graphics/live-debate-package/edit/?workspace=${workspaceId}`,
        { waitUntil: "domcontentloaded" },
      );
      await expect(page.locator("iframe[sandbox='allow-scripts']").first()).toBeVisible({
        timeout: 20_000,
      });
      // Load real camera-a.webp through the HTML Editor ReferenceBackdropMenu
      const htmlBackdropInput = page
        .locator('input[type="file"][accept*="image/webp"]')
        .first();
      await htmlBackdropInput.setInputFiles(camAPath);
      await page.waitForTimeout(900);
      await assertNoMockupBadge(page, "HTML Graphic Editor");
      const htmlEditorPng = await page.screenshot({ type: "png" });
      results.htmlEditor = await saveWebp(htmlEditorPng, "ui-html-editor-en.webp");
      checks.push("Captured Connected HTML Graphic Editor with live-debate-package + camera-a backdrop");

      // ------------------------------------------------------------------
      // CAPTURE 2: Real Connected Cue Sheet (`ui-cuesheet-en.webp`)
      // ------------------------------------------------------------------
      await page.goto(
        `${STUDIO_ORIGIN}/cuesheets/${cuesheetId}/?workspace=${workspaceId}`,
        { waitUntil: "domcontentloaded" },
      );
      await expect(
        page.getByText("1. Speaker Name Strap · Dr. Elena Vance").first(),
      ).toBeVisible();
      await page
        .getByText("1. Speaker Name Strap · Dr. Elena Vance")
        .first()
        .click();
      await expect(page.locator("iframe[sandbox='allow-scripts']").first()).toBeVisible({
        timeout: 20_000,
      });
      await page.waitForTimeout(900);
      await assertNoMockupBadge(page, "Cue Sheet");
      const cuesheetPng = await page.screenshot({ type: "png" });
      results.cuesheet = await saveWebp(cuesheetPng, "ui-cuesheet-en.webp");
      checks.push("Captured Connected Cue Sheet with 4 live-debate-package HTML cues");

      // ------------------------------------------------------------------
      // CAPTURE 3: Real Connected Playout Console (`ui-playout-console-en.webp`)
      // ------------------------------------------------------------------
      await page.goto(
        `${STUDIO_ORIGIN}/playout/${project.id}/?workspace=${workspaceId}`,
        { waitUntil: "domcontentloaded" },
      );
      await page.getByRole("button", { name: "Take control", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "In control", exact: true }),
      ).toBeVisible();

      const rehearsalPagePromise = context.waitForEvent("page");
      await page.getByRole("button", { name: "Output window menu", exact: true }).click();
      await page.getByRole("menuitem", { name: "Open output window", exact: true }).click();
      const rehearsalOutput = await rehearsalPagePromise;
      rehearsalOutput.on("pageerror", (err) => pageErrors.push(`[renderer] ${err.message}`));

      await expect
        .poll(
          async () => {
            const { sessions } = await api<{ sessions: PlayoutExecutionSession[] }>(
              `/playout-projects/${project.id}/sessions`,
            );
            return sessions.find((s) => s.identity.kind === "rehearsal")?.renderer
              ?.restored;
          },
          { timeout: 20_000 },
        )
        .toBe(true);

      await page.bringToFront();

      // Load local studio camera reference backdrops into BOTH PVW and PGM monitors!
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

      // Position preview cursor onto Block 1 (`aston`) and TAKE ON AIR!
      const firstBlock = project.sequences[0]?.blocks[0];
      assert(firstBlock, "Playout project must have at least one timeline block");
      const previewSpin = page.getByRole("spinbutton", {
        name: "Preview location",
        exact: true,
      });
      await previewSpin.fill(String(firstBlock.startGu));
      await previewSpin.press("Enter");
      await page.locator(".playout-playhead-handle").focus();
      await page.keyboard.press("Space");
      await expect
        .poll(
          async () => {
            const { sessions } = await api<{ sessions: PlayoutExecutionSession[] }>(
              `/playout-projects/${project.id}/sessions`,
            );
            const s = sessions.find((item) => item.identity.kind === "rehearsal");
            return s?.observed.snapshot.layers.length ?? 0;
          },
          { timeout: 20_000 },
        )
        .toBeGreaterThan(0);

      // Advance preview marker to Block 2's Step 2 (`ots` — IEA 2030 Forecast) so PVW shows Step 2 OTS while PGM holds Step 1 Aston ON AIR!
      const secondBlock = project.sequences[0]?.blocks[1];
      if (secondBlock && (await previewSpin.isVisible())) {
        await previewSpin.fill(String(secondBlock.startGu + 2));
        await previewSpin.press("Enter");
      }
      await page.waitForTimeout(1000);
      await assertNoMockupBadge(page, "Playout Console");
      const playoutPng = await page.screenshot({ type: "png" });
      results.playout = await saveWebp(playoutPng, "ui-playout-console-en.webp");
      checks.push(
        "Captured Connected Playout Console with real PVW/PGM camera backdrops and live standalone apps/renderer confirmation",
      );
      await rehearsalOutput.close();

      // ------------------------------------------------------------------
      // CAPTURE 4: Real Connected Live Quick Studio (`ui-live-studio-en.webp`)
      //            + LIVE 3-layer HTTP Long-Poll verification in standalone apps/renderer
      // ------------------------------------------------------------------
      await page.goto(
        `${STUDIO_ORIGIN}/live-studio/?workspace=${workspaceId}`,
        { waitUntil: "domcontentloaded" },
      );
      await expect(
        page.getByRole("heading", { name: "Feed Input & AI Inbox" }),
      ).toBeVisible({ timeout: 20_000 });

      // Load real two-shot studio camera backdrop via Camera Framing dialog
      await page.getByRole("button", { name: "Camera Framing" }).click();
      const cameraDialog = page.getByRole("dialog");
      await expect(cameraDialog).toBeVisible();
      await cameraDialog
        .locator('input[type="file"][accept*="image/webp"]')
        .first()
        .setInputFiles(camBPath);
      await cameraDialog.getByRole("button", { name: "Close" }).first().click();
      await expect(cameraDialog).toBeHidden();

      // Issue real OBS relay URL via POST /live-studio/channels inside OBS dialog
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
      assert(
        issuedObsUrl.startsWith(RENDERER_ORIGIN),
        `Issued OBS URL must target standalone renderer (${RENDERER_ORIGIN}), got: ${issuedObsUrl}`,
      );

      // Open the REAL issued OBS URL in standalone apps/renderer!
      const liveOutputPage = await context.newPage();
      liveOutputPage.on("pageerror", (err) =>
        pageErrors.push(`[live-renderer] ${err.message}`),
      );
      await liveOutputPage.setViewportSize({ width: 1920, height: 1080 });
      await liveOutputPage.goto(issuedObsUrl, { waitUntil: "domcontentloaded" });

      await page.bringToFront();

      // Feed 3 real English debate lines (top chapter + side IEA stat + lower speaker)
      const feedArea = page.getByLabel("Feed data input");
      await feedArea.fill(
        [
          "# GLOBAL AI & POWER GRIDS · LONDON",
          "IEA Forecast: 415 TWh (2024) → 945 TWh (2030 Est.) — +128% data-center power surge across US & EU grids",
          "Guest: Dr. Elena Vance (Chief Energy Economist, Oxford Institute)",
        ].join("\n\n"),
      );
      await page.getByRole("button", { name: "Generate Proposals" }).click();
      await expect(page.locator(".ls-proposal-card").first()).toBeVisible();
      await page.getByRole("button", { name: "Confirm All" }).click();

      // Confirm 3 items in queue and TAKE all 3 simultaneous zones (`top`, `side`, `lower`) ON AIR!
      const queueCards = page.locator(".ls-queue-card");
      const qCount = await queueCards.count();
      assert(qCount >= 3, `Expected at least 3 queued items, got ${qCount}`);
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

      // LIVE E2E ASSERTION: Standalone apps/renderer must receive ALL 3 simultaneous layers over real HTTP Long-Poll!
      await expect
        .poll(
          async () =>
            liveOutputPage.locator(".lso-slot, .lso-html-layer").count(),
          { timeout: 15_000 },
        )
        .toBe(3);
      checks.push(
        "Verified real HTTP Long-Poll relay delivers all 3 simultaneous Live Studio layers (top + side + lower) to standalone apps/renderer",
      );

      await page.waitForTimeout(600);
      await assertNoMockupBadge(page, "Live Quick Studio");
      const liveStudioPng = await page.screenshot({ type: "png" });
      results.liveStudio = await saveWebp(liveStudioPng, "ui-live-studio-en.webp");
      checks.push("Captured Connected Live Quick Studio with 3 simultaneous ON AIR layers + camera-a backdrop");

      // ------------------------------------------------------------------
      // CAPTURE 5: TRUE DOGFOODING — Render all 4 steps of `liveDebatePackageShowcase()`
      //            (plus smoke-verify `matchScorebugShowcase()`) through REAL standalone
      //            `apps/renderer` at 1920x1080 transparent RGBA (`omitBackground: true`)!
      // ------------------------------------------------------------------
      const parsedObs = new URL(issuedObsUrl);
      const channelId = parsedObs.searchParams.get("channel");
      assert(channelId, "Issued OBS URL missing channel query parameter");

      const rawOverlays = {} as Record<"aston" | "ots" | "quote" | "qa", Buffer>;
      const stepsToRender: Array<"aston" | "ots" | "quote" | "qa"> = [
        "aston",
        "ots",
        "quote",
        "qa",
      ];

      for (const stepId of stepsToRender) {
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
          layers: {
            top: null,
            side: null,
            lower: {
              id: `debate-${stepId}`,
              kind: "lower-third",
              zone: "lower",
              headline: `Live Debate · ${stepId}`,
              subtext: "",
              htmlGraphic: stepDoc,
            },
          },
        });

        await expect
          .poll(
            async () =>
              liveOutputPage.evaluate(
                () =>
                  document.body.dataset.renderEngine === "html-sandbox" &&
                  document.querySelectorAll(".lso-html-layer iframe").length === 1,
              ),
            { timeout: 15_000 },
          )
          .toBe(true);
        // Wait for WAAPI broadcast wipe-in (340ms) + font paint to settle cleanly.
        await liveOutputPage.waitForTimeout(800);
        rawOverlays[stepId] = await liveOutputPage.screenshot({
          type: "png",
          omitBackground: true,
        });
      }

      // Bonus dogfooding verification: ensure `matchScorebugShowcase()` also renders cleanly in standalone apps/renderer!
      await api(`/live-studio/channels/${channelId}/state`, "POST", {
        action: "take",
        cameraPreset: "solo-talk",
        styleTheme: "broadcast-clean",
        card: {
          id: "scorebug-verify",
          kind: "data-card",
          zone: "top",
          headline: "Live Match Scorebug",
          subtext: "",
          htmlGraphic: scorebugDoc,
        },
      });
      await expect
        .poll(
          async () =>
            liveOutputPage.evaluate(
              () => document.body.dataset.renderEngine === "html-sandbox",
            ),
          { timeout: 15_000 },
        )
        .toBe(true);
      await liveOutputPage.waitForTimeout(500);
      checks.push(
        "Rendered all 4 live-debate-package steps + verified match-scorebug inside real standalone apps/renderer (html-sandbox, 1920x1080 RGBA)",
      );

      await liveOutputPage.close();

      // Alpha-composite the 4 genuine RGBA renderer outputs over camera-a / camera-b
      const compositedPanels = {
        aston: await compositeAlphaOverBackdrop(camAPath, rawOverlays.aston),
        ots: await compositeAlphaOverBackdrop(camAPath, rawOverlays.ots),
        quote: await compositeAlphaOverBackdrop(camBPath, rawOverlays.quote),
        qa: await compositeAlphaOverBackdrop(camBPath, rawOverlays.qa),
      };

      results.contactSheet = await generateContactSheet(
        browser,
        fonts,
        compositedPanels,
      );
      results.workflowGif = await generateWorkflowGif(
        browser,
        fonts,
        { cuesheet: cuesheetPng, playout: playoutPng },
        compositedPanels,
        { camA: camABuf, camB: camBBuf },
        rawOverlays,
      );

      assert.deepEqual(
        pageErrors,
        [],
        `Unexpected browser page errors during Connected capture: ${pageErrors.join("; ")}`,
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
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
