import { describe, expect, it } from "vitest";
import { htmlControlExample } from "../../apps/studio/src/features/html-editor/html-control-examples";
import {
  htmlControlLayout,
  htmlControlledFields,
} from "../../apps/studio/src/features/html-editor/html-control-layout";
import { formatHtmlSource } from "../../apps/studio/src/features/html-editor/html-format-core";
import { htmlLayout } from "../../apps/studio/src/features/html-editor/html-graphic-document";

describe("HTML authoring format and layout", () => {
  it.each([
    [
      "html",
      '<article><h1 data-field="title">hello</h1><p>world</p></article>',
    ],
    ["css", ".graphic{display:grid;grid-template-columns:1fr 1fr;color:red}"],
    [
      "js",
      "export default(g)=>({show({data}){const value=data.title;return value}})",
    ],
    [
      "schema",
      '{"fields":[],"defaults":{},"controls":[],"steps":[{"id":"intro","label":"소개"}]}',
    ],
  ] as const)(
    "formats %s locally and is idempotent",
    async (language, source) => {
      const result = await formatHtmlSource(language, source, 5);
      expect(result.formatted).toContain("\n");
      expect(
        (await formatHtmlSource(language, result.formatted)).formatted,
      ).toBe(result.formatted);
      expect(result.cursorOffset).toBeGreaterThanOrEqual(0);
      expect(result.cursorOffset).toBeLessThanOrEqual(result.formatted.length);
    },
  );
  it("rejects incomplete source and never executes JavaScript", async () => {
    await expect(
      formatHtmlSource("js", "export default () => ({"),
    ).rejects.toThrow();
    await formatHtmlSource("js", "globalThis.htmlFormatterExecuted = true;");
    expect(Object.hasOwn(globalThis, "htmlFormatterExecuted")).toBe(false);
  });
  it("pairs score buttons by stable field ID, places atomic actions last, and covers every control once", () => {
    const doc = htmlControlExample("scoreboard", htmlLayout());
    const groups = htmlControlLayout(doc);
    expect(
      groups
        .find((group) => group.fieldId === "home")
        ?.controls.map((control) => control.id),
    ).toEqual(["home-1", "home--1"]);
    expect(groups.at(-1)?.id).toBe("batch");
    expect(groups.flatMap((group) => group.controls).length).toBe(
      doc.controls?.length,
    );
    expect(htmlControlledFields(doc)).toEqual(
      new Set(["round", "home", "away", "finished"]),
    );
    const timer = htmlControlExample("timer", htmlLayout());
    expect(
      timer.fields
        .filter((field) => !htmlControlledFields(timer).has(field.id))
        .map((field) => field.id),
    ).toEqual(["duration"]);
  });
});
