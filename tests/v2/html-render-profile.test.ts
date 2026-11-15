import { htmlDocumentSchema } from "@webcg/contracts";
import { expect, it } from "vitest";
import {
  applyHtmlCodeDraft,
  createHtmlDocument,
  htmlCodeDraft,
  validHtmlDocument,
} from "../../apps/studio/src/features/html-editor/html-graphic-document";
import { parseHtmlImport } from "../../apps/studio/src/features/html-editor/html-import";
import { htmlBuildSignature } from "../../packages/scene/src/html-runtime";

it("retains the managed profile through import, code edits and the public document schema", () => {
  const original = createHtmlDocument();
  const [imported] = parseHtmlImport(
    JSON.stringify({
      html: "<canvas></canvas>",
      css: "",
      js: "",
      renderProfile: "webgl-managed",
    }),
    original,
  );
  if (!imported) throw Error("missing import");
  expect(imported.document.renderProfile).toBe("webgl-managed");
  const edited = applyHtmlCodeDraft(
    imported.document,
    htmlCodeDraft(imported.document),
  );
  expect(htmlDocumentSchema.parse(edited).renderProfile).toBe("webgl-managed");
  expect(validHtmlDocument({ ...edited, renderProfile: "unknown" })).toBe(
    false,
  );
  expect(
    htmlDocumentSchema.safeParse({ ...edited, renderProfile: "unknown" })
      .success,
  ).toBe(false);
});

it("changes executable identity only when the optional profile is present", () => {
  const doc = htmlDocumentSchema.parse(createHtmlDocument());
  const legacy = htmlBuildSignature(doc);
  doc.renderProfile = "webgl-managed";
  expect(htmlBuildSignature(doc)).not.toBe(legacy);
  delete doc.renderProfile;
  expect(htmlBuildSignature(doc)).toBe(legacy);
  expect(htmlDocumentSchema.parse(doc).renderProfile).toBeUndefined();
});
