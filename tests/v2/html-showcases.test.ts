import { describe, expect, it } from "vitest";
import {
  htmlAiMessages,
  htmlAiRequest,
} from "../../apps/studio/src/features/html-editor/html-ai";
import { formatHtmlSource } from "../../apps/studio/src/features/html-editor/html-format-core";
import {
  applyHtmlCodeDraft,
  createHtmlDocument,
  htmlCodeDraft,
  htmlTargets,
  newHtmlSession,
  validHtmlDocument,
} from "../../apps/studio/src/features/html-editor/html-graphic-document";
import {
  HTML_IMPORT_MAX_BYTES,
  parseHtmlImport,
} from "../../apps/studio/src/features/html-editor/html-import";
import { htmlShowcases } from "../../apps/studio/src/features/html-editor/showcases/catalog";
import { htmlDocumentSchema } from "../../packages/contracts/src/catalog-resources";
import { applyHtmlControl } from "../../packages/contracts/src/html-controls";

function keyed(
  doc: ReturnType<(typeof htmlShowcases)[0]["create"]>,
  patch: Record<string, unknown>,
) {
  return Object.fromEntries(
    Object.entries(patch).map(([id, value]) => [
      doc.fields.find((field) => field.id === id)?.key,
      value,
    ]),
  );
}

describe("standalone premium broadcast showcases", () => {
  it.each(htmlShowcases)(
    "$id fits both AI chat and code-edit contexts without dropping assets",
    (item) => {
      const doc = item.create();
      const session = newHtmlSession({
        id: "showcase",
        title: item.title,
        program: "예제",
        owner: "디자인",
        date: "오늘",
        detail: "",
        status: "작성 중",
        variant: 0,
        version: 1,
        document: doc,
      });
      const runtime = {
        step: doc.steps[0]?.id ?? "intro",
        error: "",
        outdated: false,
      };
      for (const codeEdit of [
        undefined,
        {
          language: "css" as const,
          draft: htmlCodeDraft(doc),
          diagnostics: [],
        },
      ]) {
        const request = htmlAiRequest(
          session,
          "showcase-request",
          item.prompt,
          runtime,
          codeEdit,
        );
        const content = htmlAiMessages(request)[1]?.content ?? "";
        expect(content.length).toBeLessThan(170_000);
        expect(JSON.parse(content).document).toEqual(doc);
      }
    },
  );
  it.each(htmlShowcases)(
    "$id is a complete, bounded, exportable full-canvas graphic",
    async (item) => {
      const doc = item.create();
      expect(validHtmlDocument(doc)).toBe(true);
      expect(htmlDocumentSchema.parse(doc)).toEqual(doc);
      expect(htmlTargets(doc.layout)).toMatchObject([
        { x: 0, y: 0, width: 1920, height: 1080 },
      ]);
      expect(doc.layout.sourceId).toBeNull();

      const keys = new Set(doc.fields.map((field) => field.key));
      for (const binding of Array.from(
        doc.html.matchAll(/data-field="([^"]+)"/g),
        (match) => match[1] ?? "",
      ))
        expect(keys.has(binding), binding).toBe(true);
      for (const step of Array.from(
        doc.html.matchAll(/data-step="([^"]+)"/g),
        (match) => match[1] ?? "",
      ))
        expect(
          doc.steps.some((item) => item.id === step),
          step,
        ).toBe(true);
      for (const field of doc.fields)
        expect(Object.hasOwn(doc.values, field.key), field.key).toBe(true);
      expect(doc.playoutMotion).toEqual({ in: true, out: true });
      expect(doc.js).not.toMatch(
        /\b(?:fetch|localStorage|sessionStorage|parent|top)\s*[.(]/,
      );
      expect(doc.css).toContain("prefers-reduced-motion");
      for (const language of ["html", "css", "js"] as const) {
        expect(
          (await formatHtmlSource(language, doc[language])).formatted.length,
        ).toBeGreaterThan(0);
      }
      expect(applyHtmlCodeDraft(doc, htmlCodeDraft(doc))).toEqual(doc);
      const json = JSON.stringify(doc);
      expect(new TextEncoder().encode(json).byteLength).toBeLessThan(
        HTML_IMPORT_MAX_BYTES,
      );
      const imported = parseHtmlImport(json, createHtmlDocument())[0];
      expect(imported?.classic).toBe(false);
      expect(imported?.document.controls).toEqual(doc.controls);
      expect(imported?.document.values).toEqual(doc.values);
      expect(imported?.document.js).toBe(doc.js);
      const next = item.create();
      expect(next.revision).not.toBe(doc.revision);
      expect(next.fields).not.toBe(doc.fields);
      expect(
        next.fields.some((field) =>
          doc.fields.some((previous) => previous.id === field.id),
        ),
      ).toBe(false);
    },
  );

  it("embeds the original athlete as a portable transparent WebP image", () => {
    const doc = htmlShowcases[0].create();
    expect(doc.values.portrait).toMatch(/^data:image\/webp;base64,/);
    expect(doc.html).toContain('data-field="portrait"');
  });

  it("provides eleven editable lineup lines and an offline prompt for every example", () => {
    const tactics = htmlShowcases[1].create();
    expect(String(tactics.values.lineup).split("\n")).toHaveLength(11);
    for (const item of htmlShowcases) {
      expect(item.prompt).toContain("1920×1080");
      expect(item.prompt).toContain("CUT");
      expect(item.prompt).toContain("settle");
      expect(item.prompt.length).toBeLessThan(2000);
    }
  });

  it("keeps scoreboard point resets atomic without erasing match history", () => {
    const doc = htmlShowcases[2].create();
    const reset = doc.controls?.find(
      (control) => control.id === "reset-points",
    );
    if (!reset) throw new Error("Point reset missing");
    const updated = {
      ...doc.values,
      ...keyed(doc, applyHtmlControl(reset, doc.fields, doc.values)),
    };
    expect(updated).toMatchObject({
      pointA: "0",
      pointB: "0",
      tieA: 0,
      tieB: 0,
      situation: "일반",
      emphasis: "없음",
      gamesA: 5,
      gamesB: 4,
      set1A: 6,
      set1B: 4,
    });
    const minus = doc.controls?.find((control) => control.id === "tieA--1");
    if (!minus) throw new Error("Tie-break decrement missing");
    expect(
      keyed(doc, applyHtmlControl(minus, doc.fields, { ...updated, tieA: 0 })),
    ).toEqual({ tieA: 0 });
  });

  it("resets both saved debate clocks and pauses in one transaction", () => {
    const doc = htmlShowcases[3].create();
    const reset = doc.controls?.find(
      (control) => control.id === "reset-clocks",
    );
    if (!reset) throw new Error("Clock reset missing");
    expect(
      keyed(
        doc,
        applyHtmlControl(reset, doc.fields, {
          ...doc.values,
          running: true,
          elapsedA: 1200,
          elapsedB: 3200,
          startedAtMs: 1000,
        }),
      ),
    ).toEqual({ running: false, elapsedA: 0, elapsedB: 0, startedAtMs: 0 });
    expect(doc.values).toMatchObject({
      durationA: 120,
      durationB: 120,
      running: false,
    });
  });
});
