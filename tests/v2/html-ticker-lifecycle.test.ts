import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { htmlTickerExample } from "../../apps/studio/src/features/html-editor/html-operator-examples";

// Deterministic clock and layout: exercise the shipped module's lifecycle and
// timer controls without depending on wall-clock sleeps or font measurement.
function ticker(reducedMotion = false) {
  const doc = htmlTickerExample();
  let now = 10000;
  let sequence = 0;
  const frames = new Map<number, () => void>();
  const track = { style: { transform: "" } };
  const article = { style: {}, dataset: {} };
  const copies = [0, 1].map(() => ({
    style: {},
    offsetWidth: 1000,
    children: [] as { textContent: string }[],
    replaceChildren() {
      this.children = [];
    },
    append(child: { textContent: string }) {
      this.children.push(child);
    },
  }));
  const root = {
    querySelector: (selector: string) =>
      ({
        ".ticker": article,
        ".track": track,
        ".copy": copies[0],
        ".window": { clientWidth: 1000 },
      })[selector],
    querySelectorAll: () => copies,
  };
  const factory = runInNewContext(doc.js.replace("export default", ""), {
    document: { createElement: () => ({ style: {}, textContent: "" }) },
    matchMedia: () => ({ matches: reducedMotion }),
    requestAnimationFrame: (callback: () => void) => {
      frames.set(++sequence, callback);
      return sequence;
    },
    cancelAnimationFrame: (id: number) => frames.delete(id),
  });
  const hooks = factory({ targets: [{ root }], now: () => now });
  let data = { ...doc.values };
  const update = (patch: typeof data) => {
    data = { ...data, ...patch };
    hooks.update({ data });
  };
  return {
    hook: (name: string) => hooks[name]({ data }),
    update,
    tick(ms: number) {
      now += ms;
      const callbacks = [...frames.values()];
      frames.clear();
      for (const callback of callbacks) callback();
    },
    start: () => update({ running: true, startedAtMs: now }),
    pause: () =>
      update({
        running: false,
        startedAtMs: 0,
        elapsedMs: Number(data.elapsedMs) + now - Number(data.startedAtMs),
      }),
    x: () =>
      Number(track.style.transform.match(/translateX\(([-\d.]+)px\)/)?.[1]),
    queued: () => frames.size,
    text: () => copies[0]?.children.map((c) => c.textContent).join(""),
  };
}

describe("ticker editor and output lifecycle", () => {
  it.each([false, true])(
    "moves after settle, pauses and resets with reduced motion %s",
    (reducedMotion) => {
      const t = ticker(reducedMotion);
      t.hook("prepare");
      t.hook("settle");
      expect(t.queued()).toBe(0);
      t.start();
      t.tick(500);
      expect(t.x()).toBe(-50);
      t.pause();
      const paused = t.x();
      t.tick(1000);
      expect(t.x()).toBe(paused);
      expect(t.queued()).toBe(0);
      t.start();
      expect(t.x()).toBe(paused);
      t.tick(500);
      expect(t.x()).toBe(-100);
      t.update({ running: false, elapsedMs: 0, startedAtMs: 0 });
      expect(t.x()).toBe(0);
      expect(t.queued()).toBe(0);
    },
  );
  it("preserves position on speed edits and does not advance while OUT", () => {
    const t = ticker();
    t.hook("prepare");
    t.hook("show");
    t.start();
    t.tick(500);
    t.pause();
    t.update({ speed: 200 });
    expect(t.x()).toBe(-50);
    t.start();
    t.tick(100);
    expect(t.x()).toBe(-70);
    t.hook("out");
    t.tick(2000);
    expect(t.x()).toBe(-70);
    t.update({ badge: "LIVE" });
    expect(t.queued()).toBe(0);
    t.hook("show");
    expect(t.x()).toBe(-70);
    t.tick(100);
    expect(t.x()).toBe(-90);
    t.hook("dispose");
    expect(t.queued()).toBe(0);
  });
  it("replaces text at the next cycle and cancels reverted pending text", () => {
    const t = ticker();
    t.hook("prepare");
    t.hook("settle");
    const original = String(htmlTickerExample().values.messages);
    t.start();
    t.tick(9000);
    t.update({ messages: JSON.stringify([{ text: "replacement" }]) });
    expect(t.text()).not.toBe("replacement");
    t.tick(1100);
    expect(t.text()).toBe("replacement");
    t.update({ messages: original });
    t.update({ messages: JSON.stringify([{ text: "replacement" }]) });
    t.tick(10000);
    expect(t.text()).toBe("replacement");
  });
});
