import { describe, expect, it } from "vitest";
import { classifyControlGroup } from "../../apps/studio/src/features/html-editor/HtmlControls";
import {
  applyHtmlAiResponse,
  htmlAiInstruction,
} from "../../apps/studio/src/features/html-editor/html-ai";
import { htmlControlExample } from "../../apps/studio/src/features/html-editor/html-control-examples";
import { htmlControlLayout } from "../../apps/studio/src/features/html-editor/html-control-layout";
import {
  applyHtmlCodeDraft,
  createHtmlStarterDocument,
  htmlCodeDraft,
  htmlLayout,
  personExample,
  validHtmlDocument,
} from "../../apps/studio/src/features/html-editor/html-graphic-document";
import { aiHtmlResponseSchema } from "../../packages/contracts/src/ai-api";
import { htmlDocumentSchema } from "../../packages/contracts/src/catalog-resources";
import {
  applyHtmlControl,
  validHtmlControls,
} from "../../packages/contracts/src/html-controls";

describe("closed HTML operator controls", () => {
  it("starts with readable bound content and round-trips example controls", () => {
    const starter = createHtmlStarterDocument();
    expect(starter.html).toContain('data-field="homeName"');
    expect(starter.values).toMatchObject({
      homeName: "HOME",
      awayName: "AWAY",
      home: 0,
      away: 0,
    });
    expect(validHtmlDocument(starter)).toBe(true);
    expect(htmlDocumentSchema.parse(starter).controls).toEqual(
      starter.controls,
    );
    expect(applyHtmlCodeDraft(starter, htmlCodeDraft(starter))).toEqual(
      starter,
    );
    // Replacing the starter must also replace its field-bound controls.
    expect(validHtmlDocument(personExample(starter))).toBe(true);
    for (const kind of ["scoreboard", "timer"] as const) {
      const doc = htmlControlExample(kind, htmlLayout());
      expect(validHtmlDocument(doc)).toBe(true);
      expect(htmlDocumentSchema.parse(doc).controls).toEqual(doc.controls);
      expect(applyHtmlCodeDraft(doc, htmlCodeDraft(doc))).toEqual(doc);
    }
  });
  it("toggles, selects, bounds scores and resets multiple fields atomically", () => {
    const doc = htmlControlExample("scoreboard", htmlLayout());
    const control = (id: string) => {
      const found = doc.controls?.find((c) => c.id === id);
      if (!found) throw new Error(id);
      return found;
    };
    expect(applyHtmlControl(control("home-1"), doc.fields, doc.values)).toEqual(
      { home: 1 },
    );
    expect(
      applyHtmlControl(control("home--1"), doc.fields, doc.values),
    ).toEqual({ home: 0 });
    expect(
      applyHtmlControl(control("home-1"), doc.fields, {
        ...doc.values,
        home: 999,
      }),
    ).toEqual({ home: 999 });
    expect(
      applyHtmlControl(control("finished-toggle"), doc.fields, doc.values),
    ).toEqual({ finished: true });
    expect(
      applyHtmlControl(control("round-choice"), doc.fields, doc.values, "후반"),
    ).toEqual({ round: "후반" });
    expect(() =>
      applyHtmlControl(
        control("round-choice"),
        doc.fields,
        doc.values,
        "없는 구간",
      ),
    ).toThrow();
    expect(
      applyHtmlControl(control("reset"), doc.fields, {
        ...doc.values,
        home: 10,
        away: 5,
      }),
    ).toEqual({ home: 0, away: 0, finished: false });
    expect(doc.values.home).toBe(0);
  });
  it.each([
    [{ id: "x", label: "x", kind: "toggle", fieldId: "home" }],
    [{ id: "x", label: "x", kind: "choice", fieldId: "missing" }],
    [
      {
        id: "x",
        label: "x",
        kind: "action",
        effects: [{ op: "call", function: "eval" }],
      },
    ],
    [
      {
        id: "x",
        label: "x",
        kind: "action",
        effects: [{ op: "set", fieldId: "home", value: "wrong" }],
      },
    ],
    [
      {
        id: "x",
        label: "x",
        kind: "action",
        effects: [
          { op: "increment", fieldId: "home", amount: 1, min: 10, max: 0 },
        ],
      },
    ],
  ])(
    "rejects invalid references, arbitrary operations and incompatible values: %j",
    (control) => {
      const doc = htmlControlExample("scoreboard", htmlLayout());
      const controls = [control];
      expect(validHtmlControls(controls, doc.fields)).toBe(false);
      expect(validHtmlDocument({ ...doc, controls })).toBe(false);
      expect(htmlDocumentSchema.safeParse({ ...doc, controls }).success).toBe(
        false,
      );
    },
  );
  it("preserves AI controls on unrelated edits and rejects dangling field changes", () => {
    const doc = htmlControlExample("scoreboard", htmlLayout());
    const response = {
      requestId: "job",
      baseRevision: doc.revision,
      reply: "수정",
      patch: {
        html: null,
        css: "h1 { color: red; }",
        js: null,
        fields: null,
        defaults: null,
        steps: null,
        controls: null,
      },
    };
    expect(applyHtmlAiResponse(doc, response, "job").doc.controls).toEqual(
      doc.controls,
    );
    expect(() =>
      applyHtmlAiResponse(
        doc,
        {
          ...response,
          patch: {
            ...response.patch,
            fields: doc.fields.filter((f) => f.id !== "home"),
          },
        },
        "job",
      ),
    ).toThrow();
    const patchSchema = aiHtmlResponseSchema.shape.proposal.shape.patch;
    expect(
      patchSchema.parse({ ...response.patch, controls: doc.controls }).controls,
    ).toEqual(doc.controls);
    expect(
      patchSchema.safeParse({ ...response.patch, controls: [{ kind: "call" }] })
        .success,
    ).toBe(false);
    expect(htmlAiInstruction).toContain("No expressions");
  });

  it("classifies scoreboard and timer control groups into semantic broadcast widget kinds", () => {
    const scoreboard = htmlControlExample("scoreboard", htmlLayout());
    const sbKinds = new Map(
      htmlControlLayout(scoreboard).map((group) => [
        group.id,
        classifyControlGroup(
          group,
          scoreboard.fields.find((field) => field.id === group.fieldId),
        ),
      ]),
    );
    expect(sbKinds.get("field:home")).toBe("stepper");
    expect(sbKinds.get("field:away")).toBe("stepper");
    expect(sbKinds.get("field:round")).toBe("segmented");
    expect(sbKinds.get("field:finished")).toBe("toggle");
    expect(sbKinds.get("batch")).toBe("batch");

    const timer = htmlControlExample("timer", htmlLayout());
    const timerKinds = new Map(
      htmlControlLayout(timer).map((group) => [
        group.id,
        classifyControlGroup(
          group,
          timer.fields.find((field) => field.id === group.fieldId),
        ),
      ]),
    );
    expect(timerKinds.get("batch")).toBe("timer");
  });
});
