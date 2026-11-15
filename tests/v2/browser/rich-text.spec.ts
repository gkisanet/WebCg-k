import { expect, type Page, test } from "@playwright/test";
import {
  findElement,
  formatTextRange,
  type RenderInput,
} from "@webcg/contracts";
import { autoLayoutFixture } from "../fixtures/auto-layout";
import { graphicFonts } from "../fixtures/fonts";
import { fixture } from "../fixtures/scene";
import { compare, ready } from "./helpers";
import "../harness";

function richInput() {
  const input = fixture();
  const text = findElement(input.document.elements, "title");
  if (text?.type !== "text") throw new Error("Missing text");
  input.document.fonts = structuredClone(graphicFonts);
  input.document.elements = [text];
  Object.assign(text, {
    text: "방송 그래픽 ABC 123\n선택한 글자만 강조합니다",
    x: 100,
    y: 100,
    width: 700,
    height: 360,
    fontSize: 64,
    lineHeight: 84,
    align: "center",
    opacity: 0.9,
  });
  text.textFormatting = formatTextRange(text.text, null, 0, 2, {
    color: "#ff0000",
    font: { id: "suit-bold", revision: 1 },
  });
  text.textFormatting = formatTextRange(text.text, text.textFormatting, 3, 6, {
    color: "#142944",
    highlight: "#ffe066",
    underline: true,
    font: { id: "spoqa-bold", revision: 1 },
  });
  text.textFormatting = formatTextRange(text.text, text.textFormatting, 7, 10, {
    font: { id: "spoqa", revision: 1 },
  });
  return input;
}

async function show(page: Page, input: RenderInput) {
  await page.evaluate((input) => {
    window.sceneHarness.configure({
      viewport: { width: 960, height: 540 },
      guides: false,
    });
    window.sceneHarness.setInput(input);
  }, input);
  await ready(page, input.document.revision);
}

test("mixed-font wrapping, highlight and underline have identical pixels on all five surfaces", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.sceneHarness));
  const input = richInput();
  await show(page, input);
  const before = await compare(page);
  const state = await page.evaluate(() => window.sceneHarness.states().editor);
  expect(state?.status).toBe("ready");
  if (state?.status !== "ready") throw new Error("Missing frame");
  expect(
    state.text[0]?.lines
      .flatMap((line) => line.runs ?? [])
      .some((run) => run.style.font?.id === "spoqa-bold"),
  ).toBe(true);
  expect(state.text[0]?.lines.length).toBeGreaterThan(1);
  // Font metadata used only by a run must invalidate cached pixels.
  const font = input.document.fonts.find((font) => font.id === "suit-bold");
  if (!font) throw new Error("Missing font");
  font.url = "/SpoqaHanSansNeo-Bold.woff2";
  input.document.revision++;
  await show(page, input);
  const after = await compare(page);
  expect(Buffer.compare(before.data, after.data)).not.toBe(0);
  await page.evaluate(() =>
    window.sceneHarness.configure({
      viewport: { width: 960, height: 540 },
      guides: false,
      cache: false,
    }),
  );
  await ready(page, 2);
  const off = await compare(page);
  expect(Buffer.compare(after.data, off.data)).toBe(0);
});

test("mixed fonts drive automatic hug and line receipts on the shared renderer", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.sceneHarness));
  const { input, name, title } = autoLayoutFixture();
  input.document.fonts = structuredClone(graphicFonts);
  const value = String(input.data.values.name);
  name.textFormatting = formatTextRange(value, null, 1, value.length, {
    font: { id: "spoqa-bold", revision: 1 },
    color: "#ffe066",
  });
  title.textFormatting = formatTextRange(
    String(input.data.values.title),
    null,
    0,
    2,
    { font: { id: "suit-bold", revision: 1 }, underline: true },
  );
  await show(page, input);
  await compare(page);
  const result = await page.evaluate(() => {
    const state = window.sceneHarness.states().editor;
    if (state?.status !== "ready") throw new Error("Not ready");
    return { text: state.text, layout: state.layout };
  });
  expect(
    result.text.find((node) => node.id === name.id)?.lines[0]?.runs?.length,
  ).toBe(2);
  expect(JSON.stringify(result.layout)).toContain("name-text");
});

test("missing run-only bold font reports failure instead of ready fallback", async ({
  page,
}) => {
  await page.route("**/SUIT-Bold.woff2", (route) => route.abort());
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.sceneHarness));
  const input = richInput();
  await page.evaluate((input) => window.sceneHarness.setInput(input), input);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Object.values(window.sceneHarness.states()).filter(
            (state) => state.status === "error",
          ).length,
      ),
    )
    .toBe(5);
  const error = await page.evaluate(() => window.sceneHarness.states().editor);
  expect(error?.status === "error" && error.error).toContain("suit-bold");
});
