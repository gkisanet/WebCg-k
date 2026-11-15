import {
  htmlImageValueSchema,
  htmlValuesSchema,
  isHtmlImageValue,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";

const image = {
  kind: "image-asset",
  asset: { id: "image", revision: 1, url: "/immutable/image.png" },
  sha256: "a".repeat(64),
  byteLength: 1024,
  width: 1920,
  height: 1080,
};

describe("HTML value validation", () => {
  it("preserves prototype-like field IDs and every supported value type", () => {
    const input = JSON.parse(
      '{"__proto__":"caption","constructor":3,"enabled":false}',
    );
    input.photo = image;
    const parsed = htmlValuesSchema.parse(input);
    expect(Object.hasOwn(parsed, "__proto__")).toBe(true);
    expect(parsed).toEqual(input);
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
  });

  it("enforces field-count and field-name boundaries", () => {
    const input = Object.fromEntries(
      Array.from({ length: 200 }, (_, i) => [`field${i}`, "caption"]),
    );
    expect(htmlValuesSchema.safeParse(input).success).toBe(true);
    expect(
      htmlValuesSchema.safeParse({ ...input, extra: "caption" }).success,
    ).toBe(false);
    expect(
      htmlValuesSchema.safeParse({ ["x".repeat(160)]: "caption" }).success,
    ).toBe(true);
    for (const key of ["", "x".repeat(161)])
      expect(htmlValuesSchema.safeParse({ [key]: "caption" }).success).toBe(
        false,
      );
  });

  it.each([null, [], Infinity, NaN, {}, { kind: "image-asset" }])(
    "rejects an unsupported field value: %j",
    (value) => {
      expect(htmlValuesSchema.safeParse({ field: value }).success).toBe(false);
    },
  );

  it.each([
    null,
    undefined,
    "caption",
    3,
    false,
    [],
    {},
    image,
    { ...image, width: 0 },
    { ...image, height: 16384, width: 16384 },
    { ...image, extra: true },
    { ...image, asset: { ...image.asset, revision: 0 } },
  ])(
    "keeps image detection equivalent to the strict image schema: %j",
    (value) => {
      expect(isHtmlImageValue(value)).toBe(
        htmlImageValueSchema.safeParse(value).success,
      );
    },
  );

  it("returns independent image values on successive parses", () => {
    const input = { photo: structuredClone(image) };
    const first = htmlValuesSchema.parse(input);
    if (!isHtmlImageValue(first.photo)) throw Error("image fixture");
    first.photo.asset.id = "changed";
    expect(htmlValuesSchema.parse(input)).toEqual(input);
    expect(input.photo.asset.id).toBe("image");
  });
});
