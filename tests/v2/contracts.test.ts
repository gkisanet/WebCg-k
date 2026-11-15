import { inputKey, parseRenderInput } from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import { fixture } from "./fixtures/scene";

describe("Scene input boundary", () => {
  it("round-trips JSON with an explicit static time and exact fractional units", () => {
    const input = fixture();
    expect(parseRenderInput(JSON.parse(JSON.stringify(input)))).toEqual(input);
    expect(input.document.elements[0]?.width).toBe(639.936);
  });
  it.each([
    (input: ReturnType<typeof fixture>) => {
      Object.assign(input.document, { schemaVersion: 99 });
    },
    (input: ReturnType<typeof fixture>) => {
      Object.assign(input.document.elements[0] ?? {}, { type: "html" });
    },
    (input: ReturnType<typeof fixture>) => {
      input.document.width = 0;
    },
    (input: ReturnType<typeof fixture>) => {
      input.document.height = Number.NaN;
    },
    (input: ReturnType<typeof fixture>) => {
      input.document.fonts = [];
    },
    (input: ReturnType<typeof fixture>) => {
      input.document.assets[0] = {
        id: "test-pattern",
        revision: 2,
        url: "/pattern-1.png",
      };
    },
    (input: ReturnType<typeof fixture>) => {
      Object.assign(input.document.elements[1] ?? {}, { overflow: "shrink" });
    },
    (input: ReturnType<typeof fixture>) => {
      Object.assign(input.document.elements[1] ?? {}, { rotate: 30 });
    },
    (input: ReturnType<typeof fixture>) => {
      const element = input.document.elements[0];
      if (element) input.document.elements.push(element);
    },
    (input: ReturnType<typeof fixture>) => {
      Object.assign(input, { timeMs: 200 });
    },
    (input: ReturnType<typeof fixture>) => {
      input.data.values = {};
    },
    (input: ReturnType<typeof fixture>) => {
      const asset = input.document.assets[0];
      if (asset) asset.url = "javascript:alert(1)";
    },
  ])("rejects unsupported or unsafe input %#", (mutate) => {
    const input = fixture();
    mutate(input);
    expect(() => parseRenderInput(input)).toThrow();
  });
  it("identifies document, data, asset, font and output changes, independent of key ordering", () => {
    const original = fixture();
    const key = inputKey(original);
    expect(
      inputKey({
        ...original,
        data: { values: original.data.values, revision: 1 },
      }),
    ).toBe(key);
    for (const mutate of [
      (input: typeof original) => {
        input.document.revision++;
      },
      (input: typeof original) => {
        input.data.revision++;
      },
      (input: typeof original) => {
        input.data.values.subtitle = "수정";
      },
      (input: typeof original) => {
        const asset = input.document.assets[0];
        if (asset) asset.url = "/pattern-2.png";
      },
      (input: typeof original) => {
        const font = input.document.fonts[0];
        if (font) font.url = "/SUIT-Regular.woff2?v=2";
      },
      (input: typeof original) => {
        input.output.width = 3840;
      },
    ]) {
      const input = fixture();
      mutate(input);
      expect(inputKey(input)).not.toBe(key);
    }
  });
});
