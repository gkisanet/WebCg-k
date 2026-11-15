import { createHash } from "node:crypto";
import {
  aiSvgRequestSchema,
  compileStaticEditor,
  normalizeSvg,
  parseGraphicDraft,
  parseGraphicPublication,
  prepareGraphicPublication,
  type SvgVector,
  svgAiMessages,
  svgTarget,
  svgVectorSchema,
} from "@webcg/contracts";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { normalizeImage } from "../../apps/api/src/image-upload";
import { staticEditorVectorIssues } from "../../apps/api/src/static-editor-assets";
import {
  svgElement,
  svgLayout,
} from "../../apps/studio/src/features/graphic-editor/graphic-svg";
import { createGrid } from "../../apps/studio/src/features/grid/grid-model";
import { staticEditorFixture } from "./fixtures/static-editor";

const raw =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 238"><defs><linearGradient id="paint"><stop offset="0" stop-color="#102b39"/><stop offset="1" stop-color="#82dfca"/></linearGradient></defs><rect width="1920" height="238" fill="url(#paint)"/></svg>';
function vector(): SvgVector {
  const grid = createGrid("lower");
  return {
    kind: "svg",
    version: 1,
    ...normalizeSvg(raw),
    layout: svgLayout(grid, grid, { id: "grid", title: "하단 자막" }, [
      "caption",
    ]),
    prompt: "하단 자막 배경",
    model: "fixture",
  };
}
describe("selected-region SVG authoring", () => {
  it("uses shared edges in document pixels, including a grid with a different resolution", () => {
    const value = vector();
    expect(svgTarget(value.layout)).toMatchObject({
      x: 0,
      y: 842,
      width: 1920,
      height: 238,
    });
    expect(
      svgTarget({ ...value.layout, output: { width: 3840, height: 2160 } }),
    ).toMatchObject({ x: 0, y: 1685, width: 3840, height: 475 });
    const grid = createGrid("four", 3840, 2160),
      layout = svgLayout(grid, { width: 1920, height: 1080 }, undefined, [
        "a",
        "b",
      ]);
    expect(svgTarget(layout)).toMatchObject({ width: 1920, height: 540 });
    expect(() => svgTarget({ ...layout, selectedIds: ["a", "d"] })).toThrow(
      /직사각형/,
    );
    expect(() => svgTarget({ ...layout, selectedIds: ["a", "a"] })).toThrow(
      /다시 선택/,
    );
    expect(() => svgTarget({ ...layout, selectedIds: [] })).toThrow();
  });
  it("normalizes into an idempotent source and checks the exact local viewBox", () => {
    const result = normalizeSvg(raw, { width: 1920, height: 238 });
    expect(normalizeSvg(result.svg)).toEqual(result);
    expect(result.svg).toContain('preserveAspectRatio="xMidYMid meet"');
    expect(svgVectorSchema.parse(vector()).svg).toBe(result.svg);
    expect(() => normalizeSvg(raw, { width: 1920, height: 240 })).toThrow(
      /選|선택/,
    );
  });
  it.each([
    "<script>alert(1)</script>",
    "<foreignObject/>",
    '<image href="https://example.com/a.png"/>',
    '<rect width="10" height="10" onclick="alert(1)"/>',
    '<rect fill="url(https://example.com/a)"/>',
    '<g style="background:url(https://example.com/a)"/>',
    "<animate/>",
    '<use href="#a"/>',
    "<text>문자</text>",
    '<rect width="10" width="20"/>',
    "<g><rect/></path>",
    '<rect width="&#49;"/>',
    '<rect width="NaN"/>',
    '<rect width="1e100"/>',
    '<path d="M0 0" fill="url(#missing)"/>',
    '<defs><clipPath id="a"><g clip-path="url(#a)"><rect width="10" height="10"/></g></clipPath></defs><g clip-path="url(#a)"/>',
  ])("rejects unsupported or active content before rendering: %s", (body) => {
    expect(() =>
      normalizeSvg(`<svg viewBox="0 0 100 100">${body}</svg>`),
    ).toThrow();
  });
  it("rejects entities, multiple roots and resource-exhaustion trees", () => {
    expect(() => normalizeSvg('<svg viewBox="0 0 100.5 100"/>')).toThrow();
    expect(() =>
      normalizeSvg(
        '<!DOCTYPE svg [<!ENTITY a "x">]><svg viewBox="0 0 100 100"/>',
      ),
    ).toThrow();
    expect(() =>
      normalizeSvg('<svg viewBox="0 0 100 100"/><svg viewBox="0 0 100 100"/>'),
    ).toThrow();
    expect(() =>
      normalizeSvg(
        `<svg viewBox="0 0 100 100">${"<g>".repeat(33)}${"</g>".repeat(33)}</svg>`,
      ),
    ).toThrow(/한도/);
    expect(() =>
      normalizeSvg(
        `<svg viewBox="0 0 100 100">${"<rect/>".repeat(2000)}</svg>`,
      ),
    ).toThrow(/한도/);
  });
  it("preserves editable vector source through save/publication and compiles a normal output image", () => {
    const { draft, source } = staticEditorFixture(),
      content = vector();
    const node = svgElement(content, "/svg-output.png");
    source.document.elements.push(node);
    draft.scene.assets.push({
      id: "svg-output",
      revision: 1,
      url: node.source,
    });
    const scene = compileStaticEditor(source, draft.scene);
    const stored = parseGraphicDraft({
      ...draft,
      editorSource: source,
      scene,
      elementMetadata: source.document.elements.map((n) => ({
        nodeId: n.id,
        label: n.name,
        locked: n.locked,
      })),
    });
    const publication = parseGraphicPublication(
      prepareGraphicPublication(stored, 1, 1),
    );
    expect(
      publication.definition.editorSource?.document.elements.at(-1)?.vector,
    ).toEqual(content);
    expect(publication.definition.base.elements.at(-1)).toMatchObject({
      id: node.id,
      type: "image",
      x: 0,
      y: 842,
      width: 1920,
      height: 238,
      fit: "contain",
    });
    expect(node).not.toHaveProperty("label");
    const issues = staticEditorVectorIssues(source, [
      {
        workspaceId: draft.workspaceId,
        id: "svg-output",
        revision: 1,
        name: "SVG",
        kind: "image",
        mimeType: "image/png",
        width: 3840,
        height: 476,
        sha256: "0".repeat(64),
        byteLength: 10,
        descriptor: { id: "svg-output", revision: 1, url: node.source },
        original: {
          fileName: "graphic.svg",
          mimeType: "image/svg+xml",
          width: 1920,
          height: 238,
          byteLength: content.svg.length,
          sha256: createHash("sha256").update(content.svg).digest("hex"),
          url: "/original",
        },
      },
    ]);
    expect(issues).toEqual([]);
    expect(staticEditorVectorIssues(source, [])).toHaveLength(1);
  });
  it("rasterizes the original at requested resolution with alpha and repeatable output", async () => {
    const checked = normalizeSvg(
      '<svg viewBox="0 0 100 50"><rect x="25" y="10" width="50" height="30" fill="#82dfca"/></svg>',
    );
    const initial = await normalizeImage(
      Buffer.from(checked.svg),
      "image/svg+xml",
    );
    expect(initial).toMatchObject({
      width: 200,
      height: 100,
      originalWidth: 100,
      originalHeight: 50,
    });
    const larger = await normalizeImage(
      Buffer.from(checked.svg),
      "image/svg+xml",
      {
        sourceRegion: { x: 0, y: 0, width: 1, height: 1 },
        pixels: { width: 400, height: 200 },
      },
    );
    expect(larger).toMatchObject({
      width: 400,
      height: 200,
      originalWidth: 100,
      originalHeight: 50,
    });
    const { data } = await sharp(larger.bytes)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(data[3]).toBe(0);
    const center = (100 * 400 + 200) * 4;
    expect([...data.subarray(center, center + 4)]).toEqual([
      130, 223, 202, 255,
    ]);
    const imported = await normalizeImage(Buffer.from(raw), "image/svg+xml");
    expect(imported.vector?.width).toBe(1920);
    expect(imported.vector?.height).toBe(238);
  });
  it("sends only explicit creative context and keeps output placement host-owned", () => {
    const content = vector();
    const input = aiSvgRequestSchema.parse({
      requestId: "request",
      graphicId: "graphic",
      modelId: "fixture",
      baseRevision: "revision",
      request: "강조선 추가",
      layout: content.layout,
      background: "transparent",
      color: "#102b39",
      padding: 4,
      currentSvg: content.svg,
    });
    const messages = svgAiMessages(input),
      data = JSON.parse(messages[1]?.content ?? "{}");
    expect(data.target).toMatchObject({ width: 1920, height: 238 });
    expect(data).not.toHaveProperty("layout");
    expect(data).not.toHaveProperty("graphicId");
    expect(data.currentSvg).toBe(content.svg);
    expect(() =>
      aiSvgRequestSchema.parse({
        ...input,
        layout: {
          ...input.layout,
          grid: {
            ...input.layout.grid,
            reference: {
              name: "private",
              url: "data:image/png;base64,AA==",
              opacity: 50,
              visible: true,
            },
          },
        },
      }),
    ).toThrow();
  });
});
