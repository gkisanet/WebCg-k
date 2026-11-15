import {
  checkImageSize,
  imageGeometry,
  selectImageVariant,
} from "@webcg/scene";
import { expect, it } from "vitest";
import { mediaFixture } from "./fixtures/media";

it("keeps fractional crop pixels and computes all fits from cropped aspect", () => {
  const { node } = mediaFixture();
  Object.assign(node, {
    width: 500,
    height: 400,
    crop: { x: 0.25, y: 0.1, width: 0.5, height: 0.6 },
  });
  const contain = imageGeometry({ width: 4000, height: 2000 }, node, 1);
  expect(contain.sourceRect).toEqual({
    x: 1000,
    y: 200,
    width: 2000,
    height: 1200,
  });
  expect(contain.destinationRect).toEqual({
    x: 0,
    y: 50,
    width: 500,
    height: 300,
  });
  node.fit = "cover";
  const cover = imageGeometry({ width: 4000, height: 2000 }, node, 2);
  expect(cover.destinationRect.x).toBeCloseTo(-250 / 3, 10);
  expect(cover.requiredPixels.width).toBeCloseTo(4000 / 3, 10);
  expect(cover.requiredPixels.height).toBe(800);
  node.fit = "stretch";
  expect(
    imageGeometry({ width: 4000, height: 2000 }, node, 1).destinationRect,
  ).toEqual({ x: 0, y: 0, width: 500, height: 400 });
  node.crop = { x: 0.12345, y: 0.2, width: 0.000001, height: 0.7 };
  expect(
    imageGeometry({ width: 1920, height: 1080 }, node, 1).sourceRect.width,
  ).toBeCloseTo(0.00192, 12);
});

it("selects HD/UHD by cropped demand, including cover overflow and output letterbox", () => {
  const { input, node, family } = mediaFixture();
  expect(selectImageVariant(family, node, input, "image").id).toBe("hd");
  input.output = { width: 3840, height: 2160, imageQuality: "strict" };
  expect(selectImageVariant(family, node, input, "image").id).toBe("uhd");
  node.crop = { x: 0, y: 0, width: 1, height: 1 };
  expect(selectImageVariant(family, node, input, "image").id).toBe("hd");
  node.width = 960;
  node.height = 1000;
  node.fit = "cover";
  expect(selectImageVariant(family, node, input, "image").id).toBe("uhd");
  input.output.height = 1080;
  expect(selectImageVariant(family, node, input, "image").id).toBe("hd");
  node.rotationDeg = 45;
  expect(selectImageVariant(family, node, input, "image").id).toBe("hd");
});

it("uses code-unit ties for both smallest sufficient and largest fallback; rejects strict shortage", () => {
  const { input, node, family } = mediaFixture();
  const hd = family.variants[0];
  if (!hd) throw new Error("missing variant");
  family.variants = [
    { ...hd, id: "a" },
    { ...hd, id: "Z" },
  ];
  expect(selectImageVariant(family, node, input, "image").id).toBe("Z");
  input.output.width = 3840;
  input.output.height = 2160;
  expect(() => selectImageVariant(family, node, input, "image")).toThrow(
    "image_resolution_insufficient",
  );
  input.output.imageQuality = "allow-upscale";
  expect(selectImageVariant(family, node, input, "image").id).toBe("Z");
  family.variants = [];
  expect(() => selectImageVariant(family, node, input, "image")).toThrow(
    "image_variant_missing",
  );
});

it("guards decoded dimensions and individual pixel budget at their boundaries", () => {
  expect(() =>
    checkImageSize({ width: 4096, height: 4096 }, "asset"),
  ).not.toThrow();
  for (const size of [
    { width: 4097, height: 4096 },
    { width: 16385, height: 1 },
    { width: 0, height: 10 },
  ])
    expect(() => checkImageSize(size, "asset")).toThrow(
      "image_budget_exceeded",
    );
});

it("keeps extreme positive crop geometry finite or rejects unrepresentable cover", () => {
  const { node } = mediaFixture();
  node.crop = { x: 0, y: 0, width: Number.MIN_VALUE, height: Number.MIN_VALUE };
  const tiny = imageGeometry({ width: 1920, height: 1080 }, node, 1);
  expect(tiny.destinationRect).toEqual({ x: 0, y: 0, width: 960, height: 540 });
  node.crop.height = 1;
  node.fit = "cover";
  expect(() => imageGeometry({ width: 1, height: 16384 }, node, 1)).toThrow(
    "image_geometry_invalid",
  );
});
