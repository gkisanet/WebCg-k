import {
  compileStaticEditor,
  materializeGraphicInstance,
  parseGraphicDraft,
  parseGraphicPublication,
  prepareGraphicPublication,
  staticEditorSourceSchema,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  colorOpacity,
  createGradient,
  validColor,
  validGradient,
  withColorOpacity,
  withColorRgb,
} from "../../apps/studio/src/features/graphic-editor/graphic-paint";
import { staticEditorFixture } from "./fixtures/static-editor";
import { staticEditorOverrideFixture } from "./fixtures/static-editor-overrides";

describe("graphic color alpha", () => {
  it("round trips every percent and preserves alpha when RGB changes", () => {
    for (let opacity = 0; opacity <= 100; opacity++) {
      const color = withColorOpacity("#123456", opacity);
      expect(colorOpacity(color)).toBe(opacity);
      expect(colorOpacity(withColorRgb(color, "#abcdef"))).toBe(opacity);
      expect(validColor(color, true)).toBe(true);
    }
    expect(withColorOpacity("#12345680", 100)).toBe("#123456");
    expect(withColorOpacity("#123456", 0)).toBe("#12345600");
    expect(validColor("#12345680")).toBe(false);
    for (const invalid of ["#12345", "#1234567", "#123456789", "red", "url(x)"])
      expect(validColor(invalid, true)).toBe(false);
  });

  it("preserves solid alpha when switching to a gradient without double alpha", () => {
    const gradient = createGradient("#12345680", "linear");
    expect(validGradient(gradient)).toBe(true);
    expect(gradient.stops[0]).toMatchObject({ color: "#123456", opacity: 50 });
  });

  it("saves and publishes independent background, text, fill and image alpha", () => {
    const { draft, source } = staticEditorFixture();
    source.document.background = "#10203040";
    for (const node of source.document.elements) {
      node.color = node.type === "text" ? "#ffffff00" : "#12345680";
      node.fill = null;
      node.opacity = 50;
    }
    draft.editorSource = source;
    draft.scene = compileStaticEditor(source, draft.scene);
    const saved = parseGraphicDraft(JSON.parse(JSON.stringify(draft)));
    const publication = parseGraphicPublication(
      prepareGraphicPublication(saved, 1, 1),
    );
    expect(publication.definition.editorSource).toEqual(source);
    expect(publication.definition.base.background).toBe("#10203040");
    const elements = publication.definition.base.elements;
    expect(elements.find((n) => n.id === "backdrop")).toMatchObject({
      fill: "#12345680",
      opacity: 0.5,
    });
    expect(elements.find((n) => n.id === "name")).toMatchObject({
      color: "#ffffff00",
      opacity: 0.5,
    });
    expect(elements.find((n) => n.id === "photo")).toMatchObject({
      opacity: 0.5,
    });
    const invalid = structuredClone(source);
    const first = invalid.document.elements[0];
    if (!first) throw Error("fixture");
    first.color = "#1234567";
    expect(staticEditorSourceSchema.safeParse(invalid).success).toBe(false);
  });

  it("keeps RGBA in permitted cue corrections without mutating the publication", () => {
    const { request } = staticEditorOverrideFixture();
    const before = JSON.stringify(request.definition);
    request.instance.editorOverrides = { "name.color": "#abcdef80" };
    const result = materializeGraphicInstance(request);
    expect(
      result.input.document.elements.find((n) => n.id === "name"),
    ).toMatchObject({ color: "#abcdef80" });
    expect(JSON.stringify(request.definition)).toBe(before);
  });
});
