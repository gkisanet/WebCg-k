import { expect, test } from "@playwright/test";
import {
  createPlayoutSequence,
  isCuesheetHtml,
  playoutLayoutSchema,
  prepareGraphicPublication,
} from "@webcg/contracts";
import { PNG } from "pngjs";
import {
  authoringRect,
  emptyAuthoringDraft,
} from "../../../tests/v2/fixtures/authoring";
import { htmlTransitionFixture } from "../../../tests/v2/fixtures/html-transitions";
import { newUsage } from "../src/services/usage";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw Error("Missing timeline fixture");
  return value;
}

function fixture() {
  const html = htmlTransitionFixture({
    in: { kind: "fade", durationMs: 600 },
    out: { kind: "fade", durationMs: 600 },
  });
  html.publication.document.css =
    "h1 { position:absolute; left:0; top:800px; width:1920px; height:200px; background:#00aa00; color:white; margin:0; }";
  const native = (id: string, color: string, x: number) => {
    const draft = emptyAuthoringDraft(html.project.workspaceId, id);
    draft.graphicId = id;
    const rect = authoringRect();
    if (rect.type !== "rect") throw Error("rectangle fixture required");
    draft.scene.elements = [
      {
        ...rect,
        id: `rect-${id}`,
        x,
        y: 100,
        width: 500,
        height: 300,
        fill: color,
      },
    ];
    return prepareGraphicPublication(draft, 1, 1);
  };
  const red = native("red", "#ff0000", 100),
    blue = native("blue", "#0000ff", 300);
  const items = [
    newUsage("cue", html.project.workspaceId, red, "red-item", "첫 번째 트랙"),
    newUsage(
      "cue",
      html.project.workspaceId,
      blue,
      "blue-item",
      "두 번째 트랙",
    ),
    html.block.usage,
  ];
  let id = 0;
  const sequence = createPlayoutSequence(
    items,
    playoutLayoutSchema.parse({}),
    () => `timeline-${++id}`,
    (item) => (isCuesheetHtml(item) ? html.block.steps : []),
  );
  sequence.tracks = [
    { id: "red-track", title: "트랙 1" },
    { id: "blue-track", title: "트랙 2" },
    { id: "html-track", title: "트랙 3" },
  ];
  for (const [index, block] of sequence.blocks.entries()) {
    block.trackId = required(sequence.tracks[index]).id;
    block.startGu = required([1, 4, 7][index]);
    block.widthGu = required([5, 4, 5][index]);
    block.transitions = {
      in: { kind: "fade", durationMs: 600 },
      out: { kind: "fade", durationMs: 600 },
    };
    if (isCuesheetHtml(block.usage)) block.stepBoundariesGu = [3];
  }
  return {
    sequence,
    publications: [red, blue],
    htmlPublication: html.publication,
  };
}
test("short clips keep full-width titles, large contrasting motion badges and continuous trim borders", async ({
  page,
}) => {
  const data = fixture();
  const projectTitle = "청주 뉴스 9";
  const titles = ["좌상단 v2", "좌상단", "속보"];
  for (const [i, block] of data.sequence.blocks.entries()) {
    block.usage.title = `${projectTitle} ${titles[i]}`;
    block.widthGu = 2;
    block.transitions = {
      in: { kind: "cut" },
      out: { kind: "fade", durationMs: 300 },
    };
    if (isCuesheetHtml(block.usage)) block.stepBoundariesGu = [1];
  }
  required(data.sequence.tracks[1]).locked = true;
  await page.addInitScript(
    (value) => {
      window.timelineFixture = value;
      window.timelineEvents = [];
      window.timelineEdits = [];
    },
    {
      ...data,
      projectTitle,
      editable: true,
      airedBlockIds: [required(data.sequence.blocks[2]).id],
    },
  );
  await page.route("**/timeline-clip-fixture/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><body><div id="root"></div><script type="module" src="/tests/fixtures/playout-timeline.tsx"></script></body></html>',
    }),
  );
  await page.goto("/timeline-clip-fixture/");
  const shells = page.locator(".playout-block-shell");
  await expect(shells).toHaveCount(3);
  for (let i = 0; i < 3; i++) {
    const shell = shells.nth(i);
    const block = shell.locator(":scope > .playout-block");
    await expect(block.locator("strong")).toHaveText(required(titles[i]));
    await expect(block).toHaveAttribute(
      "aria-label",
      `타임라인 ${projectTitle} ${titles[i]}`,
    );
    await expect(block.locator("small")).toHaveCount(0);
    await expect(block).not.toContainText(/\d+ · 폭 \d+/);
    const geometry = await shell.evaluate((node) => {
      const body = node.querySelector<HTMLElement>(":scope > .playout-block");
      const title = body?.querySelector("strong");
      if (!body || !title) throw Error("Missing clip");
      const r = body.getBoundingClientRect(),
        label = title.getBoundingClientRect(),
        style = getComputedStyle(body);
      return {
        titleHasFullWidth: label.width >= r.width - 18,
        radius: style.borderRadius,
        borders: [
          style.borderTopWidth,
          style.borderRightWidth,
          style.borderBottomWidth,
          style.borderLeftWidth,
        ],
        trimBorders: [
          ...node.querySelectorAll(".playout-resize-handle"),
        ].flatMap((handle) => {
          const s = getComputedStyle(handle);
          return [
            s.borderTopWidth,
            s.borderRightWidth,
            s.borderBottomWidth,
            s.borderLeftWidth,
          ];
        }),
        edges: [...node.querySelectorAll<HTMLElement>(".playout-edge")].map(
          (edge, index) => {
            const e = edge.getBoundingClientRect(),
              s = getComputedStyle(edge);
            return {
              gap: e.top - label.bottom,
              width: e.width,
              height: e.height,
              icon: edge.querySelector("svg")?.getBoundingClientRect().width,
              border: s.borderTopWidth,
              background: s.backgroundColor,
              endGap: index === 0 ? e.left - r.left : r.right - e.right,
            };
          },
        ),
      };
    });
    expect(geometry.titleHasFullWidth).toBe(true);
    expect(geometry.radius).toBe("4px");
    expect(geometry.borders).toEqual(["1px", "1px", "1px", "1px"]);
    expect(geometry.trimBorders.every((border) => border === "0px")).toBe(true);
    expect(geometry.edges).toHaveLength(2);
    for (const edge of geometry.edges) {
      expect(edge.gap).toBeGreaterThan(1);
      expect(edge.icon).toBe(15);
      expect(edge.width).toBe(24);
      expect(edge.height).toBe(22);
      expect(edge.border).toBe("1px");
      expect(edge.background).toBe("rgba(7, 17, 26, 0.95)");
      expect(Math.abs(edge.endGap - 3)).toBeLessThan(1);
    }
  }
  await expect(shells.nth(1).locator(".playout-edge-in")).toBeDisabled();
  const firstIn = shells.first().locator(".playout-edge-in");
  await firstIn.focus();
  await expect(shells.first().locator(".playout-motion-badge-in")).toHaveCSS(
    "outline-width",
    "2px",
  );
  await firstIn.press("Enter");
  expect(await page.evaluate(() => window.timelineEdits)).toEqual([
    {
      kind: "block.transitions",
      sequenceId: data.sequence.id,
      blockId: required(data.sequence.blocks[0]).id,
      transitions: {
        in: { kind: "fade", durationMs: 300 },
        out: { kind: "fade", durationMs: 300 },
      },
    },
  ]);
  await expect(shells.nth(2).locator(".playout-step-divider")).toHaveCount(1);
  const stepBounds = await shells
    .nth(2)
    .locator(".playout-step-cells")
    .boundingBox();
  const statusBounds = await shells
    .nth(2)
    .locator(".playout-block-pgm")
    .boundingBox();
  expect(
    stepBounds &&
      statusBounds &&
      stepBounds.y + stepBounds.height <= statusBounds.y,
  ).toBeTruthy();
  await page
    .locator(".playout-timeline")
    .screenshot({ path: "../../.local/v2/playout-clip-ui/short-clips.png" });
});

test("aired blocks are gray but remain selectable, and current PGM takes precedence", async ({
  page,
}) => {
  const data = fixture();
  const first = required(data.sequence.blocks[0]);
  const second = required(data.sequence.blocks[1]);
  await page.addInitScript(
    (value) => {
      window.timelineFixture = value;
      window.timelineEvents = [];
    },
    {
      ...data,
      airedBlockIds: [first.id, second.id],
      activeBlockIds: [second.id],
    },
  );
  await page.route("**/timeline-aired-fixture/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div><script type="module" src="/tests/fixtures/playout-timeline.tsx"></script></body></html>',
    }),
  );
  await page.goto("/timeline-aired-fixture/");
  const completed = page.getByRole("button", {
    name: `타임라인 ${first.usage.title}`,
    exact: true,
  });
  const current = page.getByRole("button", {
    name: `타임라인 ${second.usage.title}`,
    exact: true,
  });
  await expect(completed).toHaveAttribute("data-aired", "true");
  await expect(completed).toContainText("송출 완료");
  await expect(current).toHaveAttribute("data-active", "true");
  await expect(current).toHaveAttribute("data-aired", "false");
  await expect(current).toContainText("PGM");
  expect(
    await completed.evaluate((node) => getComputedStyle(node).backgroundColor),
  ).toBe("rgb(52, 58, 67)");
  await completed.click();
  await expect(completed).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("플레이헤드 위치", { exact: true })).toHaveText(
    String(first.startGu),
  );
});

test("all tracks obey half-open ranges, hidden preload never paints, native fades and HTML steps retain their realm", async ({
  page,
}) => {
  const data = fixture();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript((value) => {
    window.timelineFixture = value;
    window.timelineEvents = [];
    window.addEventListener("message", (event) => {
      if (event.data?.fixture === "html-transition")
        window.timelineEvents.push(event.data);
    });
  }, data);
  await page.route("**/timeline-logic-fixture/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><body><div id="root"></div><script type="module" src="/tests/fixtures/playout-timeline.tsx"></script></body></html>',
    }),
  );
  await page.goto("/timeline-logic-fixture/");
  const position = page.getByLabel("플레이헤드 위치", { exact: true });
  const next = page.getByRole("button", {
    name: "미리보기 다음 위치",
    exact: true,
  });
  const previous = page.getByRole("button", {
    name: "미리보기 이전 위치",
    exact: true,
  });
  const monitor = page.locator("[data-timeline-preview]");
  const pixel = async (x: number, y: number) => {
    const png = PNG.sync.read(await monitor.screenshot());
    const i =
      (Math.round((y / 1080) * png.height) * png.width +
        Math.round((x / 1920) * png.width)) *
      4;
    return [...png.data.subarray(i, i + 3)];
  };
  await expect(position).toHaveText("0");
  await next.click();
  await expect(position).toHaveText("1");
  const red = page.locator(
    `[data-pvw-plane="${required(data.sequence.blocks[0]).id}"]`,
  );
  const blue = page.locator(
    `[data-pvw-plane="${required(data.sequence.blocks[1]).id}"]`,
  );
  await expect
    .poll(
      () =>
        red.evaluate((node) => {
          const opacity = Number(getComputedStyle(node).opacity);
          return opacity > 0 && opacity < 0.95;
        }),
      { intervals: [16] },
    )
    .toBe(true);
  await expect(blue).toHaveCSS("opacity", "0");
  await page.waitForTimeout(650);
  expect((await pixel(400, 200))[0]).toBeGreaterThan(220);
  expect((await pixel(400, 200))[2]).toBeLessThan(40);
  expect((await pixel(700, 200))[2]).toBeLessThan(80);
  await next.click();
  await expect(position).toHaveText("4");
  await expect
    .poll(
      () =>
        blue.evaluate((node) => {
          const opacity = Number(getComputedStyle(node).opacity);
          return opacity > 0 && opacity < 0.95;
        }),
      { intervals: [16] },
    )
    .toBe(true);
  await page.waitForTimeout(650);
  expect((await pixel(400, 200))[2]).toBeGreaterThan(220);
  await next.click();
  await expect(position).toHaveText("6");
  await expect(red).toHaveCount(0);
  await next.click();
  await expect(position).toHaveText("7");
  const html = page.locator(
    `[data-pvw-plane="${required(data.sequence.blocks[2]).id}"] iframe`,
  );
  await expect(html).toBeVisible();
  await html.evaluate((frame) => {
    frame.dataset.identity = "same-html-realm";
  });
  await next.click();
  await expect(position).toHaveText("8");
  await expect(blue).toHaveCount(0);
  await next.click();
  await expect(position).toHaveText("10");
  await expect(html).toHaveAttribute("data-identity", "same-html-realm");
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.timelineEvents.some(
          (event) => event.operation === "goto" && event.step === "second",
        ),
      ),
    )
    .toBe(true);
  await previous.click();
  await expect(position).toHaveText("8");
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.timelineEvents.some(
          (event) => event.operation === "goto" && event.step === "first",
        ),
      ),
    )
    .toBe(true);
  await expect(html).toHaveAttribute("data-identity", "same-html-realm");
  const handle = page
    .getByRole("slider", { name: /플레이헤드|미리보기/ })
    .first();
  if (await handle.count()) {
    await handle.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(position).toHaveText("7");
  }
  await page.screenshot({
    path: "../../.local/v2/playout-workflow/timeline-tracks.png",
  });
  expect(errors).toEqual([]);
});

test("native OUT stays transparent through animation completion and removal", async ({
  page,
}) => {
  const data = fixture();
  await page.addInitScript((value) => {
    window.timelineFixture = value;
    window.timelineEvents = [];
  }, data);
  await page.route("**/timeline-out-fixture/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><body><div id="root"></div><script type="module" src="/tests/fixtures/playout-timeline.tsx"></script></body></html>',
    }),
  );
  await page.goto("/timeline-out-fixture/");
  const next = page.getByRole("button", {
    name: "미리보기 다음 위치",
    exact: true,
  });
  await next.click();
  const red = page.locator(
    `[data-pvw-plane="${required(data.sequence.blocks[0]).id}"]`,
  );
  await expect(red).toHaveCSS("opacity", "1");
  // Observe the actual completion/cancel boundary, including the interval before
  // React removes the layer. End-state-only checks miss a restored opaque frame.
  await red.evaluate((node) => {
    const samples: number[] = [];
    node.setAttribute("data-out-opacity", "[]");
    const animate = node.animate.bind(node);
    node.animate = (...args) => {
      const animation = animate(...args);
      const frames =
        animation.effect instanceof KeyframeEffect
          ? animation.effect.getKeyframes()
          : [];
      if (frames?.at(-1)?.opacity === "0") {
        void animation.finished.then(() => {
          samples.push(Number(getComputedStyle(node).opacity));
          node.setAttribute("data-out-opacity", JSON.stringify(samples));
        });
        const cancel = animation.cancel.bind(animation);
        animation.cancel = () => {
          cancel();
          samples.push(Number(getComputedStyle(node).opacity));
          node.setAttribute("data-out-opacity", JSON.stringify(samples));
        };
      }
      return animation;
    };
  });
  const retained = await red.elementHandle();
  if (!retained) throw Error("Missing native plane");
  await next.click();
  await next.click();
  await expect(red).toHaveCount(0);
  const samples = await retained.evaluate(
    (node) =>
      JSON.parse(node.getAttribute("data-out-opacity") || "[]") as number[],
  );
  expect(samples.length).toBeGreaterThanOrEqual(2);
  expect(samples.every((opacity) => opacity <= 0.001)).toBe(true);
});

test("native fades continue from the current opacity when IN or OUT is interrupted", async ({
  page,
}) => {
  const data = fixture();
  required(data.sequence.blocks[0]).transitions = {
    in: { kind: "fade", durationMs: 1200 },
    out: { kind: "fade", durationMs: 1200 },
  };
  await page.addInitScript((value) => {
    window.timelineFixture = value;
    window.timelineEvents = [];
  }, data);
  await page.route("**/timeline-interrupt-fixture/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><body><div id="root"></div><script type="module" src="/tests/fixtures/playout-timeline.tsx"></script></body></html>',
    }),
  );
  await page.goto("/timeline-interrupt-fixture/");
  const next = page.getByRole("button", {
    name: "미리보기 다음 위치",
    exact: true,
  });
  const previous = page.getByRole("button", {
    name: "미리보기 이전 위치",
    exact: true,
  });
  const red = page.locator(
    `[data-pvw-plane="${required(data.sequence.blocks[0]).id}"]`,
  );
  await next.click();
  await expect
    .poll(
      () => red.evaluate((node) => Number(getComputedStyle(node).opacity)),
      {
        intervals: [16],
      },
    )
    .toBeGreaterThan(0.15);
  await red.evaluate((node) => {
    node.setAttribute("data-identity", "original-plane");
    const starts: { before: number; from: number; to: number }[] = [];
    const animate = node.animate.bind(node);
    node.animate = (...args) => {
      const before = Number(getComputedStyle(node).opacity);
      const animation = animate(...args);
      const effect = animation.effect;
      if (effect instanceof KeyframeEffect) {
        const frames = effect.getKeyframes();
        starts.push({
          before,
          from: Number(frames[0]?.opacity),
          to: Number(frames.at(-1)?.opacity),
        });
        node.setAttribute("data-fade-starts", JSON.stringify(starts));
      }
      return animation;
    };
  });
  await next.click();
  await next.click();
  await expect(red).toHaveAttribute("data-pvw-exiting", "true");
  await expect(red).toHaveAttribute("data-fade-starts", /"to":0/);
  await previous.click();
  await expect(red).toHaveAttribute("data-pvw-exiting", "false");
  await expect(red).toHaveAttribute("data-identity", "original-plane");
  await expect(red).toHaveCSS("opacity", "1");
  const starts = await red.evaluate(
    (node) =>
      JSON.parse(node.getAttribute("data-fade-starts") || "[]") as {
        before: number;
        from: number;
        to: number;
      }[],
  );
  expect(starts.map((start) => start.to)).toEqual([0, 1]);
  for (const start of starts) {
    expect(start.from).toBeGreaterThan(0);
    expect(start.from).toBeLessThan(0.95);
    expect(Math.abs(start.before - start.from)).toBeLessThan(0.001);
  }
  await next.click();
  await expect(red).toHaveCount(0);
});

test("ruler labels and ticks align with every track grid through fractional zoom and horizontal scroll", async ({
  page,
}) => {
  await page.addInitScript((value) => {
    window.timelineFixture = value;
    window.timelineEvents = [];
  }, fixture());
  await page.route("**/timeline-grid-fixture/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><body><div id="root"></div><script type="module" src="/tests/fixtures/playout-timeline.tsx"></script></body></html>',
    }),
  );
  await page.goto("/timeline-grid-fixture/");
  const zoom = page.getByRole("slider", { name: "타임라인 확대", exact: true });
  const scroll = page.locator(".playout-timeline-scroll");
  for (const scale of [1, 0.73, 1.49, 3]) {
    await zoom.evaluate((node, value) => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      setter?.call(node, String(value));
      node.dispatchEvent(new Event("input", { bubbles: true }));
    }, scale);
    await expect(zoom).toHaveValue(String(scale));
    for (const left of [0, 237]) {
      await scroll.evaluate((node, x) => {
        node.scrollLeft = x;
      }, left);
      await expect
        .poll(async () =>
          page.locator(".playout-ruler").evaluate((ruler) => {
            const tracks = [
              ...document.querySelectorAll(".playout-track-body"),
            ];
            const ticks = [
              ...ruler.querySelectorAll<HTMLElement>("i[data-gu]"),
            ];
            if (tracks.length !== 3 || !ticks.length) return false;
            return (
              getComputedStyle(ruler).backgroundImage === "none" &&
              ticks.every((tick) => {
                const x = tick.getBoundingClientRect().left;
                const label = tick
                  .querySelector("span")
                  ?.getBoundingClientRect();
                const mark = getComputedStyle(tick, "::after");
                return (
                  !!label &&
                  Math.abs(label.left + label.width / 2 - x) < 0.1 &&
                  mark.height === "6px" &&
                  mark.left === "0px" &&
                  tracks.every((track) => {
                    const cell = Number.parseFloat(
                      getComputedStyle(track).backgroundSize,
                    );
                    return (
                      Math.abs(
                        track.getBoundingClientRect().left +
                          Number(tick.dataset.gu) * cell -
                          x,
                      ) < 0.1
                    );
                  })
                );
              })
            );
          }),
        )
        .toBe(true);
    }
  }
});
