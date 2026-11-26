import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  booleanSelectionError,
  combineGraphicElements,
  releaseGraphicCompound,
} from "../src/features/graphic-editor/graphic-boolean";
import {
  createGraphicDocument,
  duplicateGraphicElements,
  type GraphicDocument,
  removeGraphicElements,
} from "../src/features/graphic-editor/graphic-document";
import {
  cutMotionFrame,
  emptyMotion,
  initialMotionFrame,
  type MotionStep,
  newMotionTrack,
  sampleMotionOut,
  sampleMotionStep,
  setGraphicMotion,
  validateMotion,
} from "../src/features/graphic-editor/graphic-motion";
import {
  adjustUsage,
  resolveGraphic,
} from "../src/features/graphic-editor/graphic-usage";
import { people } from "../src/model";

const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
const element = (page: Page, id: string) =>
  page.locator(`.ga-board > svg [data-element-id="${id}"]`);
const pane = (page: Page) =>
  page.getByRole("region", { name: "애니메이션 타임라인", exact: true });
function fixture(): GraphicDocument {
  const doc = createGraphicDocument();
  const first: MotionStep = {
    id: "one",
    name: "소개",
    tracks: [{ ...newMotionTrack("name"), easing: "linear" }],
  };
  const second: MotionStep = {
    id: "two",
    name: "경력",
    tracks: [
      { ...newMotionTrack("job"), delayMs: 150, easing: "linear" },
      {
        ...newMotionTrack("name"),
        kind: "change",
        easing: "linear",
        to: { x: 200, y: 30, scale: 1.2, rotation: 15, opacity: 0.8 },
      },
    ],
  };
  return setGraphicMotion(doc, { ...emptyMotion(), steps: [first, second] });
}
test("단계별 상태는 지연·이동을 상속하고 다른 단계의 등장을 재실행하지 않는다", () => {
  const doc = fixture(),
    before = structuredClone(doc);
  expect(initialMotionFrame(doc).name?.visible).toBe(false);
  expect(initialMotionFrame(doc).job?.visible).toBe(false);
  expect(initialMotionFrame(doc).backdrop?.visible).toBe(true);
  expect(sampleMotionStep(doc, "one", 250).name?.opacity).toBeCloseTo(0.5);
  const end = sampleMotionStep(doc, "one", 500);
  expect(end.name?.visible).toBe(true);
  expect(end.job?.visible).toBe(false);
  const start = sampleMotionStep(doc, "two", 0);
  expect(start.name).toEqual(end.name);
  expect(sampleMotionStep(doc, "two", 149).job?.visible).toBe(false);
  expect(sampleMotionStep(doc, "two", 400).job?.opacity).toBeCloseTo(0.5);
  expect(sampleMotionStep(doc, "two", 250).name?.x).toBe(100);
  expect(sampleMotionStep(doc, "two", 99999).name?.x).toBe(200);
  expect(doc).toEqual(before);
  expect(sampleMotionStep(doc, "one", 250)).toEqual(
    sampleMotionStep(doc, "one", 250),
  );
});
test("재등장·퇴장·빈 단계·0초 동작은 가시성과 마지막 위치를 일관되게 유지한다", () => {
  const doc = fixture();
  const motion = doc.motion ?? emptyMotion();
  const enter = newMotionTrack("name");
  const next = setGraphicMotion(doc, {
    ...motion,
    steps: [
      ...motion.steps,
      { id: "three", name: "유지", tracks: [enter] },
      {
        id: "four",
        name: "내림",
        tracks: [{ ...enter, id: "exit", kind: "exit", durationMs: 0 }],
      },
      { id: "five", name: "대기", tracks: [] },
      { id: "six", name: "재등장", tracks: [{ ...enter, id: "reenter" }] },
    ],
  });
  expect(sampleMotionStep(next, "three", 0).name).toEqual(
    sampleMotionStep(next, "two", 650).name,
  );
  expect(sampleMotionStep(next, "four", 0).name?.visible).toBe(false);
  expect(sampleMotionStep(next, "five", 100).name?.visible).toBe(false);
  expect(sampleMotionStep(next, "six", 500).name?.x).toBe(200);
  const hidden = {
    ...next,
    elements: next.elements.map((n) =>
      n.id === "name" ? { ...n, hidden: true } : n,
    ),
  };
  expect(sampleMotionStep(hidden, "six", 500).name?.visible).toBe(false);
});
test("중간 화면에서 OUT을 시작하고 CUT/0초 OUT은 모든 요소를 즉시 끈다", () => {
  const doc = fixture(),
    frame = sampleMotionStep(doc, "two", 400);
  expect(
    sampleMotionOut(
      frame,
      { preset: "fade", durationMs: 400, easing: "linear" },
      0,
    ),
  ).toEqual(frame);
  expect(
    sampleMotionOut(
      frame,
      { preset: "fade", durationMs: 400, easing: "linear" },
      200,
    ).job?.opacity,
  ).toBeCloseTo(0.25);
  expect(
    Object.values(
      sampleMotionOut(
        frame,
        { preset: "left", durationMs: 0, easing: "linear" },
        0,
      ),
    ).every((p) => !p.visible),
  ).toBe(true);
  expect(Object.values(cutMotionFrame(frame)).every((p) => !p.visible)).toBe(
    true,
  );
  expect(frame.job?.opacity).toBeCloseTo(0.5);
});
test("잘못된 시간·중복 대상/ID·없는 요소와 비정상 목표값을 거부한다", () => {
  const doc = fixture();
  for (const patch of [
    { delayMs: -1 },
    { durationMs: 10001 },
    { durationMs: Number.NaN },
    { nodeId: "missing" },
    { to: { x: 0, y: 0, scale: 0, rotation: 0, opacity: 1 } },
  ]) {
    const motion = structuredClone(doc.motion ?? emptyMotion());
    const track = motion.steps[0]?.tracks[0];
    if (!track) throw Error("fixture");
    Object.assign(track, patch);
    expect(() => validateMotion(doc, motion)).toThrow();
  }
  const motion = structuredClone(doc.motion ?? emptyMotion());
  const step = motion.steps[0];
  if (!step?.tracks[0]) throw Error("fixture");
  step.tracks.push({ ...step.tracks[0], id: "duplicate-target" });
  expect(() => validateMotion(doc, motion)).toThrow(/하나씩/);
});
test("요소 삭제는 동작 참조도 지우고 복제는 단계 안에서 독립 ID를 만든다", () => {
  const doc = fixture();
  const copy = duplicateGraphicElements(doc, ["name"]);
  expect(copy.ids).toHaveLength(1);
  const tracks = copy.doc.motion?.steps.flatMap((s) => s.tracks) ?? [];
  expect(tracks.filter((t) => t.nodeId === copy.ids[0])).toHaveLength(2);
  expect(new Set(tracks.map((t) => t.id)).size).toBe(tracks.length);
  const removed = removeGraphicElements(copy.doc, ["name"]);
  expect(
    removed.motion?.steps
      .flatMap((s) => s.tracks)
      .some((t) => t.nodeId === "name"),
  ).toBe(false);
  expect(removed.motion?.steps[0]?.tracks[0]?.nodeId).toBe(copy.ids[0]);
  expect(doc.motion?.steps[0]?.tracks).toHaveLength(1);
});
test("이번만 편집의 모션 구조 위조와 애니메이션 대상의 도형 결합/해제를 막는다", () => {
  const doc = fixture(),
    person = people.find((p) => p.name === "이지안");
  if (!person) throw Error("person fixture");
  expect(() =>
    adjustUsage(
      doc,
      {
        id: "test",
        slotId: "primary",
        ref: { graphicId: "test", revision: 1 },
        headline: "",
        image: "",
      },
      { ...resolveGraphic(doc, {}), motion: emptyMotion() },
      person,
    ),
  ).toThrow();
  const rects = createGraphicDocument();
  const withTrack = setGraphicMotion(rects, {
    ...emptyMotion(),
    steps: [{ id: "step", name: "등장", tracks: [newMotionTrack("backdrop")] }],
  });
  expect(booleanSelectionError(withTrack, ["backdrop", "accent"])).toContain(
    "동작",
  );
  const combined = combineGraphicElements(
    rects,
    ["backdrop", "accent"],
    "union",
  );
  const animated = setGraphicMotion(combined.doc, {
    ...emptyMotion(),
    steps: [
      { id: "step", name: "등장", tracks: [newMotionTrack(combined.id)] },
    ],
  });
  expect(() => releaseGraphicCompound(animated, combined.id)).toThrow(/동작/);
});

async function editor(page: Page) {
  await page.goto("/dashboard/");
  await button(page, "예시 사용자 전환").click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await page.goto("/graphics/graphics-0/edit/");
  await expect(pane(page)).toBeVisible();
}
async function createStep(page: Page, name: string, target?: string) {
  if (target) await button(page, `레이어 선택: ${target}`).click();
  else await button(page, "문서 선택").click();
  await button(pane(page), "단계 추가").click();
  const dialog = page.getByRole("dialog", { name: "단계 추가", exact: true });
  await dialog
    .getByRole("textbox", { name: "단계 이름", exact: true })
    .fill(name);
  await button(dialog, "단계 만들기").click();
  await expect(dialog).toHaveCount(0);
}
async function settings(page: Page, step: string, node: string) {
  await button(pane(page), `${step} ${node} 동작 메뉴`).click();
  await page.getByRole("menuitem", { name: "동작 설정", exact: true }).click();
  return page.getByRole("dialog", { name: "동작 설정", exact: true });
}
async function number(scope: Locator, name: string, value: number) {
  const input = scope.getByRole("spinbutton", { name, exact: true });
  await input.fill(String(value));
  await input.press("Enter");
}
async function stepMenu(page: Page, step: string, action: string) {
  await button(pane(page), `${step} 단계 메뉴`).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}
async function seek(page: Page, time: number) {
  await page.getByRole("slider", { name: "단계 재생 위치" }).fill(String(time));
}

test("단계/동작 모달 취소는 원본을 보존하며 요소 선택과 단계 안의 지연을 연결한다", async ({
  page,
}) => {
  await editor(page);
  await button(pane(page), "단계 추가").click();
  await page
    .getByRole("textbox", { name: "단계 이름", exact: true })
    .fill("취소할 단계");
  await page.keyboard.press("Escape");
  await expect(button(pane(page), "단계 추가")).toBeFocused();
  await expect(button(page, "목업 저장")).toBeDisabled();
  await createStep(page, "인물 소개", "이름");
  await button(pane(page), "인물 소개 동작 추가").click();
  const add = page.getByRole("dialog", { name: "동작 추가", exact: true });
  await add.getByRole("checkbox", { name: "직함", exact: true }).check();
  await number(add, "시작 시간", 0.15);
  await button(add, "동작 넣기").click();
  await expect(pane(page).locator(".gm-step")).toHaveCount(1);
  await button(pane(page), "인물 소개 동작 대상: 직함").click();
  await expect(button(page, "레이어 선택: 직함")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const modal = await settings(page, "인물 소개", "직함");
  await expect(
    modal.getByRole("spinbutton", { name: "시작 시간", exact: true }),
  ).toHaveValue("0.15");
  await number(modal, "시작 시간", 2);
  await page
    .locator('[data-slot="dialog-overlay"]')
    .click({ position: { x: 10, y: 10 } });
  await expect(button(pane(page), "인물 소개 직함 동작 메뉴")).toBeFocused();
  await settings(page, "인물 소개", "직함");
  await expect(
    page.getByRole("spinbutton", { name: "시작 시간", exact: true }),
  ).toHaveValue("0.15");
  await page.keyboard.press("Escape");
  await button(page, "되돌리기").click();
  await expect(button(pane(page), "인물 소개 동작 대상: 직함")).toHaveCount(0);
});
test("단계 이동/탐색은 이전 완료 상태를 유지하고 미리보기는 저장값을 바꾸지 않는다", async ({
  page,
}, info) => {
  await editor(page);
  await createStep(page, "인물 소개", "이름");
  await createStep(page, "직함 추가", "직함");
  await button(page, "목업 저장").click();
  await button(pane(page), "인물 소개 완료 화면").click();
  await expect(element(page, "name")).toHaveAttribute("opacity", "1");
  await expect(element(page, "job")).toHaveAttribute("opacity", "0");
  await button(pane(page), "다음").click();
  await expect(page.locator(".gm-preview-status")).toContainText("직함 추가");
  await expect
    .poll(() => element(page, "job").getAttribute("opacity"))
    .toBe("1");
  await seek(page, 250);
  expect(
    Number(await element(page, "job").getAttribute("opacity")),
  ).toBeGreaterThan(0);
  expect(
    Number(await element(page, "job").getAttribute("opacity")),
  ).toBeLessThan(1);
  await expect(element(page, "name")).toHaveAttribute("opacity", "1");
  await expect(button(page, "목업 저장")).toBeDisabled();
  await page.screenshot({ path: info.outputPath("motion-steps-1440.png") });
  await button(page, "디자인으로 돌아가기").click();
  await button(page, "레이어 선택: 이름").click();
  await expect(
    page.getByRole("spinbutton", { name: "X", exact: true }),
  ).toHaveValue("164");
  await expect(element(page, "job")).toHaveAttribute("opacity", "1");
  await expect(button(page, "목업 저장")).toBeDisabled();
});
test("일시정지/재시작·재생 중 OUT과 CUT은 늦은 프레임을 남기지 않는다", async ({
  page,
}) => {
  await editor(page);
  await createStep(page, "등장", "이름");
  const modal = await settings(page, "등장", "이름");
  await number(modal, "동작 길이", 2);
  await button(modal, "설정 적용").click();
  await button(pane(page), "선택 단계 재생").click();
  await page.waitForTimeout(100);
  await button(pane(page), "애니메이션 일시정지").click();
  const paused = await element(page, "name").getAttribute("opacity");
  await page.waitForTimeout(120);
  await expect(element(page, "name")).toHaveAttribute("opacity", paused ?? "");
  await button(pane(page), "선택 단계 재생").click();
  await button(pane(page), "첫 단계부터 재생").click();
  await expect
    .poll(async () =>
      Number(await element(page, "name").getAttribute("opacity")),
    )
    .toBeGreaterThan(0);
  await expect(button(pane(page), "다음")).toBeDisabled();
  await button(pane(page), "퇴장").click();
  await expect(page.locator(".gm-preview-status")).toContainText("퇴장");
  await button(pane(page), "CUT").click();
  await page.waitForTimeout(500);
  await expect
    .poll(() =>
      page
        .locator(".ga-board > svg > g")
        .evaluateAll((nodes) =>
          nodes.every((n) => n.getAttribute("opacity") === "0"),
        ),
    )
    .toBe(true);
  await expect(page.locator(".gm-preview-status")).toContainText("CUT");
  await button(pane(page), "다음").click();
  await expect(button(pane(page), "애니메이션 일시정지")).toBeVisible();
});
test("시간 막대 드래그는 한 번에 undo되며 Escape와 방향키는 요소 좌표를 바꾸지 않는다", async ({
  page,
}) => {
  await editor(page);
  await createStep(page, "등장", "이름");
  const bar = button(pane(page), "등장 이름 시작 시간 조절");
  const box = await bar.boundingBox();
  if (!box) throw Error("bar");
  await page.mouse.move(box.x + 10, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + 110, box.y + 10, { steps: 6 });
  await page.mouse.up();
  const shifted = await settings(page, "등장", "이름");
  expect(
    Number(
      await shifted
        .getByRole("spinbutton", { name: "시작 시간", exact: true })
        .inputValue(),
    ),
  ).toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await button(page, "되돌리기").click();
  await expect(bar).toHaveAttribute("title", /^시작 0.00초/);
  await bar.press("ArrowRight");
  await expect(bar).toHaveAttribute("title", /^시작 0.01초/);
  const again = await bar.boundingBox();
  if (!again) throw Error("bar");
  await page.mouse.move(again.x + 10, again.y + 10);
  await page.mouse.down();
  await page.mouse.move(again.x + 90, again.y + 10);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(bar).toHaveAttribute("title", /^시작 0.01초/);
  const length = button(pane(page), "등장 이름 동작 길이 조절");
  const end = await length.boundingBox();
  if (!end) throw Error("length handle");
  await page.mouse.move(end.x + end.width / 2, end.y + 10);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2 + 80, end.y + 10, { steps: 6 });
  await page.mouse.up();
  await expect(bar).not.toHaveAttribute("title", /길이 0.50초/);
  await button(page, "되돌리기").click();
  await expect(bar).toHaveAttribute("title", /길이 0.50초/);
  await length.press("End");
  await expect(bar).toHaveAttribute("title", /길이 10.00초/);
  await button(page, "되돌리기").click();
  await expect(
    page.getByRole("spinbutton", { name: "X", exact: true }),
  ).toHaveValue("164");
  await expect(pane(page).locator(".gm-step")).toHaveCount(1);
});
test("이동 목표·시험 입력·저장/게시와 읽기 전용 재생을 분리한다", async ({
  page,
}) => {
  await editor(page);
  await createStep(page, "등장", "이름");
  await createStep(page, "자리 이동", "이름");
  const modal = await settings(page, "자리 이동", "이름");
  await modal
    .getByRole("combobox", { name: "동작 종류", exact: true })
    .selectOption("change");
  await number(modal, "가로 이동", 300);
  await button(modal, "설정 적용").click();
  await button(page, "목업 저장").click();
  await button(page, "게시").click();
  await button(page, "게시본 만들기").click();
  const version = page.getByRole("combobox", { name: "미리볼 그래픽 게시본" });
  const revision = await version.locator("option").last().getAttribute("value");
  if (!revision) throw Error("revision");
  await button(pane(page), "자리 이동 완료 화면").click();
  await expect(element(page, "name")).toHaveAttribute(
    "transform",
    /^translate\(464 367\)/,
  );
  await page
    .getByRole("navigation", { name: "오른쪽 패널" })
    .getByRole("button", { name: "시험 입력", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "시험 이름", exact: true })
    .fill("시험 문구");
  await expect(element(page, "name")).toContainText("시험 문구");
  await expect(element(page, "name")).toHaveAttribute(
    "transform",
    /^translate\(464 367\)/,
  );
  await version.selectOption(revision);
  await expect(page.locator(".gm-preview-status")).toHaveCount(0);
  await expect(button(pane(page), "단계 추가")).toBeDisabled();
  await expect(element(page, "name")).toContainText("김민서");
  await button(pane(page), "자리 이동 완료 화면").click();
  await expect(element(page, "name")).toHaveAttribute(
    "transform",
    /^translate\(464 367\)/,
  );
  await expect(
    button(pane(page), "자리 이동 이름 시작 시간 조절"),
  ).toBeDisabled();
  await expect(button(pane(page), "선택 단계 재생")).toBeEnabled();
});
test("단계 이름·순서·삭제/undo와 여러 화면 폭의 트리 타임라인을 유지한다", async ({
  page,
}, info) => {
  await editor(page);
  await createStep(page, "첫 화면", "이름");
  await createStep(page, "다음 화면", "직함");
  await stepMenu(page, "다음 화면", "이름 변경");
  await page
    .getByRole("textbox", { name: "단계 이름", exact: true })
    .fill("경력");
  await button(
    page.getByRole("dialog", { name: "단계 이름 변경", exact: true }),
    "설정 적용",
  ).click();
  await stepMenu(page, "경력", "위로 이동");
  await expect(pane(page).locator(".gm-step").first()).toHaveAttribute(
    "aria-label",
    "단계 1: 경력",
  );
  await stepMenu(page, "경력", "단계 삭제");
  await expect(pane(page).locator(".gm-step")).toHaveCount(1);
  await button(page, "되돌리기").click();
  await expect(pane(page).locator(".gm-step")).toHaveCount(2);
  for (const width of [2560, 1920, 1440, 1280, 1024, 820]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      )
      .toBe(true);
    await expect(button(pane(page), "단계 추가")).toBeVisible();
    if (width === 820)
      await page.screenshot({
        path: info.outputPath("motion-820.png"),
        fullPage: false,
      });
  }
  await page.evaluate(() =>
    document.documentElement.style.setProperty("--ui-font-scale", "1.6"),
  );
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    )
    .toBe(true);
  await page.screenshot({
    path: info.outputPath("motion-large-text.png"),
    fullPage: false,
  });
});

test("파워포인트형 빠른 애니메이션 바·인라인 편집기·캔버스 단계 배지·도착 위치 드래그가 동작한다", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await editor(page);
  const quick = pane(page).getByRole("region", {
    name: "빠른 애니메이션 추가",
    exact: true,
  });
  await button(page, "레이어 선택: 이름").click();
  await button(quick, "새 단계로").click();
  await button(quick, "등장").click();
  await expect(pane(page).locator(".gm-step")).toHaveCount(1);
  await expect(button(page, "이름 1단계 동작")).toBeVisible();
  await button(quick, "현재 단계에 함께").click();
  await button(page, "레이어 선택: 직함").click();
  await button(quick, "이동·변경").click();
  await expect(pane(page).locator(".gm-step")).toHaveCount(1);
  const inspector = pane(page).getByRole("region", {
    name: "선택 동작 빠른 편집",
    exact: true,
  });
  await expect(inspector).toBeVisible();
  const handle = page.locator(".ga-motion-pose-handle");
  await expect(handle).toBeVisible();
  const box = await handle.boundingBox();
  if (!box) throw new Error("Missing motion pose handle");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    box.x + box.width / 2 + 70,
    box.y + box.height / 2 + 25,
    {
      steps: 6,
    },
  );
  await page.screenshot({
    path: info.outputPath("motion-pose-drag.png"),
    fullPage: false,
  });
  await page.mouse.up();
  await expect
    .poll(async () =>
      Number(
        await inspector
          .getByRole("spinbutton", { name: "빠른 가로 이동", exact: true })
          .inputValue(),
      ),
    )
    .toBeGreaterThan(0);
  await button(inspector, "위치 편집 완료").click();
  await expect(handle).toHaveCount(0);
  await expect(button(page, "직함 1단계 동작")).toBeVisible();
  await button(page, "되돌리기").click();
  await expect
    .poll(async () =>
      Number(
        await inspector
          .getByRole("spinbutton", { name: "빠른 가로 이동", exact: true })
          .inputValue(),
      ),
    )
    .toBe(0);
});
