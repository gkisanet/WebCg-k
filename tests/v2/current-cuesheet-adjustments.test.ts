import { findElement } from "@webcg/contracts";
import { expect, it } from "vitest";
import {
  adjustmentValue,
  effectiveAdjustment,
} from "../../apps/studio/src/connected/cuesheet/cuesheet-adjustments";
import { authoringFixture } from "./fixtures/authoring";

it("rejects incomplete values and out-of-frame crop without coercing to zero", () => {
  expect(() => adjustmentValue("x", "")).toThrow();
  expect(() => adjustmentValue("opacity", "1.1")).toThrow();
  expect(() => adjustmentValue("fontSize", "0")).toThrow();
  expect(() => adjustmentValue("letterSpacing", "101")).toThrow();
  expect(() => adjustmentValue("color", "#12")).toThrow();
  expect(() =>
    adjustmentValue("crop", { x: "0.3", y: "0", width: "0.8", height: "1" }),
  ).toThrow();
  expect(adjustmentValue("color", "#12345680")).toBe("#12345680");
  expect(adjustmentValue("letterSpacing", "-2.5")).toBe(-2.5);
  expect(
    adjustmentValue("crop", {
      x: "0.2",
      y: "0.1",
      width: "0.8",
      height: "0.9",
    }),
  ).toEqual({ x: 0.2, y: 0.1, width: 0.8, height: 0.9 });
});
it("reset uses the pinned variant's effective value, never the base variant's value", () => {
  const { publication, usage } = authoringFixture();
  const variant = structuredClone(publication.definition.base);
  const title = findElement(variant.elements, "title");
  if (title?.type !== "text") throw new Error("text expected");
  title.fontSize = 52;
  publication.definition.variants.push({
    id: "alternate",
    label: "대체 구도",
    document: variant,
  });
  usage.instance.variantId = "alternate";
  usage.instance.overrides["title-size"] = 90;
  const exposed = publication.definition.exposedProperties.find(
    (p) => p.id === "title-size",
  );
  if (!exposed) throw new Error("property expected");
  expect(effectiveAdjustment(publication, usage, exposed)).toBe(90);
  delete usage.instance.overrides["title-size"];
  expect(effectiveAdjustment(publication, usage, exposed)).toBe(52);
});
