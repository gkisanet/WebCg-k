import { htmlDocumentSchema } from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  disasterDemoInput,
  disasterDocument,
  disasterTimePlan,
} from "../../apps/mcp/src/disaster-demo";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";

describe("disaster demo", () => {
  it("rejects long or multiline content instead of clipping the lower third", () => {
    const message = disasterDemoInput.shape.messages.element;
    const valid = {
      category: "호우",
      region: "서울",
      headline: "안내",
      instruction: "예시",
    };
    expect(message.safeParse(valid).success).toBe(true);
    expect(
      message.safeParse({ ...valid, headline: "가".repeat(25) }).success,
    ).toBe(false);
    expect(
      message.safeParse({ ...valid, instruction: "첫째\n둘째" }).success,
    ).toBe(false);
  });
  it("shows all three graphics for five seconds, repeats the whole list five times and clears only at the end", () => {
    const events = disasterTimePlan(["rain", "wind", "heat"], 5, 5);
    expect(events).toHaveLength(30);
    const takes = events.filter((e) => e.action === "take");
    expect(takes.map((e) => e.blockId)).toEqual(
      Array.from({ length: 5 }, () => ["rain", "wind", "heat"]).flat(),
    );
    expect(events[0]?.delayMs).toBe(0);
    expect(takes.slice(1).every((e) => e.delayMs === 5000)).toBe(true);
    const active = new Set<string>();
    events.forEach((event, index) => {
      if (event.delayMs) expect(active.size).toBe(1);
      if (event.action === "take") active.add(event.blockId);
      else active.delete(event.blockId);
      if (index < events.length - 1) expect(active.size).toBeGreaterThan(0);
    });
    expect(active.size).toBe(0);
    expect(events.reduce((total, e) => total + e.delayMs, 0)).toBe(75000);
  });
  it("does not clear a single graphic immediately when repeating it", () => {
    const events = disasterTimePlan(["only"], 5, 5);
    expect(events.filter((e) => e.action === "take")).toHaveLength(5);
    expect(events.filter((e) => e.action === "out")).toEqual([events.at(-1)]);
    expect(events.reduce((total, e) => total + e.delayMs, 0)).toBe(25000);
  });
  it("rejects excessive plans and invalid timing before any writes", () => {
    expect(() => disasterTimePlan(Array(20).fill("a"), 10, 5)).toThrow();
    for (const seconds of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 3601])
      expect(() => disasterTimePlan(["a"], 1, seconds)).toThrow();
    expect(disasterTimePlan(["a"], 1, 1.25).at(-1)?.delayMs).toBe(1250);
  });
  it("keeps untrusted messages in text values and preserves the exact grid snapshot", () => {
    const layout = htmlDocumentSchema.parse(createHtmlDocument()).layout;
    const headline = '<img src=x onerror="alert(1)">';
    const doc = disasterDocument(
      layout,
      { category: "예시", region: "서울", headline, instruction: "시험" },
      "test",
    );
    expect(doc.layout).toEqual(layout);
    expect(doc.values.headline).toBe(headline);
    expect(doc.html).not.toContain(headline);
    expect(doc.js).toBe("");
    expect(doc.html).toContain("훈련 · 예시");
  });
});
