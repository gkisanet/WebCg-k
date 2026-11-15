import { describe, expect, it } from "vitest";
import { createGrid } from "../../apps/studio/src/features/grid/grid-model";
import { htmlExternalAiPrompt } from "../../apps/studio/src/features/html-editor/html-external-prompt";
import {
  createHtmlDocument,
  htmlLayout,
} from "../../apps/studio/src/features/html-editor/html-graphic-document";
import {
  appendHtmlRequestTemplate,
  HTML_AI_REQUEST_MAX_LENGTH,
  htmlRequestTemplate,
  htmlRequestTemplates,
} from "../../apps/studio/src/features/html-editor/html-request-templates";

describe("HTML request writing templates", () => {
  it("uses the selected local geometry and keeps copied examples independent of private document content", () => {
    const doc = createHtmlDocument(
      htmlLayout(createGrid("four", 3840, 2160), ["a", "d"], null, "separate"),
    );
    doc.html = "private-source-marker";
    doc.values.headline = "private-broadcast-input";
    const before = structuredClone(doc);
    for (const { id } of htmlRequestTemplates) {
      const text = htmlRequestTemplate(doc, id);
      expect(text).toContain("1번 1920 × 1080px, 2번 1920 × 1080px");
      expect(text).not.toMatch(/private-source-marker|private-broadcast-input/);
      expect(text.length).toBeLessThan(HTML_AI_REQUEST_MAX_LENGTH);
    }
    expect(doc).toEqual(before);
    expect(htmlExternalAiPrompt(doc)).toContain(htmlRequestTemplate(doc));
  });
  it("preserves the full draft when appending and rejects an addition rather than cutting user content", () => {
    const prompt = "  기존 요청: 색상 #cba321 유지\n한글 문구도 유지  ";
    const text = htmlRequestTemplate(createHtmlDocument());
    expect(appendHtmlRequestTemplate(prompt, text)).toBe(
      `${prompt}\n\n${text}`,
    );
    expect(appendHtmlRequestTemplate("", text)).toBe(text);
    const atLimit = "가".repeat(HTML_AI_REQUEST_MAX_LENGTH - text.length - 2);
    expect(appendHtmlRequestTemplate(atLimit, text).length).toBe(
      HTML_AI_REQUEST_MAX_LENGTH,
    );
    expect(() => appendHtmlRequestTemplate(`${atLimit}가`, text)).toThrow(
      "8,000자",
    );
  });
});
