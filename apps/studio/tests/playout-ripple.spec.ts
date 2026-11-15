import { expect, type Page, test } from "@playwright/test";
import { createPlayoutSequence, playoutLayoutSchema } from "@webcg/contracts";
import { nativeMotionSessionFixture } from "../../../tests/v2/fixtures/native-motion-session";

async function open(page: Page, locked = false, gapWidth = 0) {
  const { project, block } = nativeMotionSessionFixture();
  const items = ["A", "B", "C", "독립"].map((title, i) => ({
    ...structuredClone(block("parent").usage),
    id: `item-${i}`,
    parentId: null,
    title,
  }));
  let n = 0;
  const sequence = createPlayoutSequence(
    items,
    playoutLayoutSchema.parse({}),
    () => `ripple-${++n}`,
  );
  const track = sequence.tracks[0];
  if (!track) throw Error("Missing track");
  track.locked = locked;
  sequence.tracks.push({ id: "independent", title: "트랙 2" });
  for (const [i, b] of sequence.blocks.entries()) {
    b.startGu = i === 3 ? 12 : 1 + i * 2 + (i > 0 ? gapWidth : 0);
    b.widthGu = 2;
    b.transitions = {
      in: { kind: "fade", durationMs: 200 + i * 100 },
      out: { kind: "fade", durationMs: 600 + i * 100 },
    };
    if (i === 3) b.trackId = "independent";
  }
  sequence.markers = [
    { id: "marker", gu: 9, label: "정렬 기준", color: "#ff0000", note: "" },
  ];
  project.sequences = [sequence];
  project.source.items = items;
  await page.addInitScript((value) => {
    window.rippleProject = value;
    window.rippleEdits = [];
  }, project);
  await page.route("**/ripple-fixture/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><body><div id="root"></div><script type="module" src="/tests/fixtures/playout-ripple.tsx"></script></body></html>',
    }),
  );
  await page.goto("/ripple-fixture/");
  await expect(page.locator(".playout-block")).toHaveCount(4);
  return sequence;
}

async function positions(page: Page) {
  return page.evaluate(() =>
    window.rippleProject.sequences[0]?.blocks.map((b) => [
      b.usage.title,
      b.startGu,
      b.widthGu,
    ]),
  );
}

async function transitions(page: Page) {
  return page.evaluate(() =>
    window.rippleProject.sequences[0]?.blocks.map((b) => b.transitions),
  );
}

test("one-cell insertion moves later siblings, preserves independent tracks and supports undo/redo", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await open(page);
  await expect(
    page.getByRole("button", { name: "타임라인 스냅", exact: true }),
  ).toHaveCount(0);
  const gap = page.getByRole("button", {
    name: "현재 위치 한 칸 띄우기",
    exact: true,
  });
  await expect(gap).toBeDisabled();
  await page.getByLabel("미리보기 위치", { exact: true }).fill("3");
  await expect(gap).toBeEnabled();
  await gap.click();
  expect(await positions(page)).toEqual([
    ["A", 1, 2],
    ["B", 4, 2],
    ["C", 6, 2],
    ["독립", 12, 2],
  ]);
  await expect(page.getByLabel("플레이헤드 위치", { exact: true })).toHaveText(
    "3",
  );
  await expect(gap).toBeDisabled();
  await page
    .getByRole("button", { name: "배치 실행 취소", exact: true })
    .click();
  expect(await positions(page)).toEqual([
    ["A", 1, 2],
    ["B", 3, 2],
    ["C", 5, 2],
    ["독립", 12, 2],
  ]);
  await page
    .getByRole("button", { name: "배치 다시 실행", exact: true })
    .click();
  expect(await positions(page)).toEqual([
    ["A", 1, 2],
    ["B", 4, 2],
    ["C", 6, 2],
    ["독립", 12, 2],
  ]);
  await page
    .locator(".playout-timeline")
    .screenshot({ path: "../../.local/v2/playout-ripple/gap-inserted.png" });
  expect(errors).toEqual([]);
});

test("ripple button and Delete/Shift+Delete cut newly touching faces and undo/redo restores geometry and transitions", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await open(page, false, 3);
  const beforeTransitions = await transitions(page);
  const afterTransitions = structuredClone(beforeTransitions);
  const [first, second] = afterTransitions ?? [];
  if (!first || !second) throw Error("Missing transitions");
  first.out = { kind: "cut" };
  second.in = { kind: "cut" };
  const b = page.getByRole("button", { name: "타임라인 B", exact: true });
  const ripple = page.getByRole("button", { name: "리플 삭제", exact: true });
  await b.click();
  await expect(ripple).toBeDisabled();
  await b.press("Shift+Delete");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const gap = page.getByRole("button", {
    name: "트랙 1 빈 공간 3–6 · 3칸",
    exact: true,
  });
  await gap.click();
  await expect(gap).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.locator('.playout-block[data-selected="true"]'),
  ).toHaveCount(0);
  await expect(page.locator(".playout-edit-readout")).toHaveText(
    "빈 공간 3칸 선택",
  );
  await expect(page.getByLabel("플레이헤드 위치", { exact: true })).toHaveText(
    "6",
  );
  expect(await page.evaluate(() => window.rippleEdits)).toEqual([]);
  await expect(ripple).toBeEnabled();
  await page
    .locator(".playout-timeline")
    .screenshot({ path: "../../.local/v2/playout-empty-gap/selected-gap.png" });
  await ripple.click();
  expect(await positions(page)).toEqual([
    ["A", 1, 2],
    ["B", 3, 2],
    ["C", 5, 2],
    ["독립", 12, 2],
  ]);
  await expect(page.locator(".playout-block")).toHaveCount(4);
  await expect(gap).toHaveCount(0);
  expect(await page.evaluate(() => window.rippleEdits[0])).toMatchObject({
    kind: "blocks.place",
    cutAdjacent: true,
  });
  expect(await transitions(page)).toEqual(afterTransitions);
  for (const [title, side, kind] of [
    ["A", "IN", "fade"],
    ["A", "OUT", "cut"],
    ["B", "IN", "cut"],
    ["B", "OUT", "fade"],
    ["C", "IN", "fade"],
    ["C", "OUT", "fade"],
    ["독립", "IN", "fade"],
    ["독립", "OUT", "fade"],
  ] as const)
    await expect(
      page.getByRole("button", { name: `${title} ${side} 전환`, exact: true }),
    ).toHaveAttribute("data-transition", kind);
  await page
    .getByRole("button", { name: "배치 실행 취소", exact: true })
    .click();
  expect(await positions(page)).toEqual([
    ["A", 1, 2],
    ["B", 6, 2],
    ["C", 8, 2],
    ["독립", 12, 2],
  ]);
  expect(await transitions(page)).toEqual(beforeTransitions);
  await page
    .getByRole("button", { name: "배치 다시 실행", exact: true })
    .click();
  expect(await positions(page)).toEqual([
    ["A", 1, 2],
    ["B", 3, 2],
    ["C", 5, 2],
    ["독립", 12, 2],
  ]);
  expect(await transitions(page)).toEqual(afterTransitions);
  await page
    .getByRole("button", { name: "배치 실행 취소", exact: true })
    .click();
  await gap.focus();
  await gap.press("Enter");
  await expect(gap).toHaveAttribute("aria-pressed", "true");
  await gap.press("Delete");
  expect(await positions(page)).toEqual([
    ["A", 1, 2],
    ["B", 3, 2],
    ["C", 5, 2],
    ["독립", 12, 2],
  ]);
  expect(await transitions(page)).toEqual(afterTransitions);
  await page.keyboard.press("Control+z");
  await expect
    .poll(() => positions(page))
    .toEqual([
      ["A", 1, 2],
      ["B", 6, 2],
      ["C", 8, 2],
      ["독립", 12, 2],
    ]);
  expect(await transitions(page)).toEqual(beforeTransitions);
  await gap.focus();
  await gap.press("Enter");
  await gap.press("Shift+Delete");
  expect(await positions(page)).toEqual([
    ["A", 1, 2],
    ["B", 3, 2],
    ["C", 5, 2],
    ["독립", 12, 2],
  ]);
  expect(await transitions(page)).toEqual(afterTransitions);
  expect(
    (await page.evaluate(() => window.rippleEdits)).every(
      (edit) => edit.kind === "blocks.place" || edit.kind === "blocks.revert",
    ),
  ).toBe(true);
  expect(errors).toEqual([]);
});

test("ordinary graphic deletion retains empty space, and dragging from a gap still selects graphics", async ({
  page,
}) => {
  await open(page, false, 3);
  const gap = page.getByRole("button", {
    name: "트랙 1 빈 공간 3–6 · 3칸",
    exact: true,
  });
  const b = page.getByRole("button", { name: "타임라인 B", exact: true });
  const from = await gap.boundingBox(),
    to = await b.boundingBox();
  if (!from || !to) throw Error("Missing grid bounds");
  await page.mouse.move(from.x + from.width / 2, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
    steps: 5,
  });
  await page.mouse.up();
  await expect(b).toHaveAttribute("aria-pressed", "true");
  await expect(gap).toHaveAttribute("aria-pressed", "false");
  expect(await page.evaluate(() => window.rippleEdits)).toEqual([]);
  await b.click();
  await b.press("Delete");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("빈 공간은 유지됩니다.");
  await dialog.getByRole("button", { name: "1개 삭제", exact: true }).click();
  expect(await positions(page)).toEqual([
    ["A", 1, 2],
    ["C", 8, 2],
    ["독립", 12, 2],
  ]);
});

test("locked tracks retain selectable gaps but block their removal without changing graphics", async ({
  page,
}) => {
  await open(page, true, 2);
  const gap = page.getByRole("button", {
    name: "트랙 1 빈 공간 3–5 · 2칸",
    exact: true,
  });
  await gap.click();
  await expect(gap).toHaveAttribute("aria-pressed", "true");
  const ripple = page.getByRole("button", { name: "리플 삭제", exact: true });
  await expect(ripple).toBeDisabled();
  await expect(ripple).toHaveAttribute("title", /잠긴 트랙/);
  await gap.press("Delete");
  expect(await page.evaluate(() => window.rippleEdits)).toEqual([]);
});

test("magnetic alignment is automatic; Alt bypasses it while retaining integer-grid placement", async ({
  page,
}) => {
  await open(page);
  await page.getByLabel("타임라인 확대", { exact: true }).fill("0.2");
  const c = page.getByRole("button", { name: "타임라인 C", exact: true });
  const drag = async (alt: boolean) => {
    const box = await c.boundingBox();
    if (!box) throw Error("Missing C block");
    if (alt) await page.keyboard.down("Alt");
    await page.mouse.move(box.x + box.width / 2, box.y + 9);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 14, box.y + 9, { steps: 5 });
    await page.mouse.up();
    if (alt) await page.keyboard.up("Alt");
  };
  await drag(false);
  await expect
    .poll(() => positions(page))
    .toEqual([
      ["A", 1, 2],
      ["B", 3, 2],
      ["C", 7, 2],
      ["독립", 12, 2],
    ]);
  await page
    .getByRole("button", { name: "배치 실행 취소", exact: true })
    .click();
  await drag(true);
  await expect
    .poll(() => positions(page))
    .toEqual([
      ["A", 1, 2],
      ["B", 3, 2],
      ["C", 6, 2],
      ["독립", 12, 2],
    ]);
});
