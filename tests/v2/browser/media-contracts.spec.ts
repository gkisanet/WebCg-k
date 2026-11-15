import { expect, type Page, test } from "@playwright/test";
import { findElement, inputKey, type RenderInput } from "@webcg/contracts";
import { fixture } from "../fixtures/scene";
import { compare } from "./helpers";
import "../harness";

function boundInput() {
  const input = fixture();
  input.document.fields.push(
    {
      id: "name",
      label: "이름",
      type: "string",
      required: false,
      default: "기본 이름",
    },
    { id: "photo", label: "사진", type: "image", required: true },
  );
  const title = findElement(input.document.elements, "title");
  const photo = findElement(input.document.elements, "pattern");
  if (title?.type !== "text" || photo?.type !== "image")
    throw new Error("fixture missing");
  title.fieldId = "name";
  photo.fieldId = "photo";
  input.document.assets.push({
    id: "second-photo",
    revision: 1,
    url: "/pattern-2.png",
  });
  input.data.values.name = "첫 기사";
  input.data.values.photo = {
    type: "asset",
    asset: { id: "second-photo", revision: 1 },
  };
  return input;
}
async function configure(page: Page) {
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.sceneHarness));
  await page.evaluate(() =>
    window.sceneHarness.configure({
      viewport: { width: 960, height: 540 },
      dpr: 1,
      guides: false,
    }),
  );
}
async function show(page: Page, input: RenderInput) {
  const key = inputKey(input);
  await page.evaluate((input) => window.sceneHarness.setInput(input), input);
  await expect
    .poll(() =>
      page.evaluate((key) => {
        const states = Object.values(window.sceneHarness.states());
        return (
          states.length === 5 &&
          states.every((state) => state.status === "ready" && state.key === key)
        );
      }, key),
    )
    .toBe(true);
}

test("bound text/image and defaults reach all surfaces while the authored document stays intact", async ({
  page,
}) => {
  await configure(page);
  const input = boundInput();
  const original = input.document.assets[0];
  if (!original) throw new Error("fixture missing");
  original.url = "/authored-but-not-selected.png";
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/authored-but-not-selected.png"))
      requests.push(request.url());
  });
  await show(page, input);
  const first = await compare(page);
  const states = await page.evaluate(() => window.sceneHarness.states());
  for (const state of Object.values(states)) {
    expect(state.status).toBe("ready");
    if (state.status === "ready") {
      expect(
        state.text
          .find((layout) => layout.id === "title")
          ?.lines.map((line) => line.text),
      ).toEqual(["첫 기사"]);
      expect(state.fields.find((field) => field.id === "photo")?.value).toEqual(
        input.data.values.photo,
      );
    }
  }
  expect(requests).toEqual([]);
  const next = structuredClone(input);
  next.data.revision++;
  delete next.data.values.name;
  await show(page, next);
  const second = await compare(page);
  expect(Buffer.compare(first.data, second.data)).not.toBe(0);
  expect(
    await page.evaluate(() => window.sceneHarness.input().document),
  ).toEqual(input.document);
  const updated = await page.evaluate(
    () => window.sceneHarness.states().editor,
  );
  expect(updated?.status).toBe("ready");
  if (updated?.status === "ready") {
    expect(updated.fields.find((field) => field.id === "name")).toMatchObject({
      value: "기본 이름",
      source: "default",
    });
    expect(
      updated.text
        .find((layout) => layout.id === "title")
        ?.lines.map((line) => line.text),
    ).toEqual(["기본 이름"]);
  }
});

test("two uses of one document keep their data and captured frames independent", async ({
  context,
}) => {
  const a = await context.newPage(),
    b = await context.newPage();
  await Promise.all([configure(a), configure(b)]);
  const first = boundInput(),
    second = structuredClone(first);
  second.data.revision++;
  second.data.values.name = "둘째 기사";
  second.data.values.photo = {
    type: "asset",
    asset: { id: "test-pattern", revision: 1 },
  };
  await Promise.all([show(a, first), show(b, second)]);
  const [imageA, imageB] = await Promise.all([compare(a), compare(b)]);
  expect(Buffer.compare(imageA.data, imageB.data)).not.toBe(0);
  expect(await a.evaluate(() => window.sceneHarness.input())).toEqual(first);
  expect(await b.evaluate(() => window.sceneHarness.input())).toEqual(second);
  expect(first.document).toEqual(second.document);
  await Promise.all([a.close(), b.close()]);
});

test("disabled known effects and zero blur preserve pixels on every surface", async ({
  page,
}) => {
  await configure(page);
  const baseline = fixture();
  await show(page, baseline);
  const original = await compare(page);
  const disabled = structuredClone(baseline);
  const node = disabled.document.elements[0];
  if (node)
    node.effects = [{ id: "inactive", type: "blur", enabled: false, sigma: 4 }];
  await show(page, disabled);
  expect(Buffer.compare((await compare(page)).data, original.data)).toBe(0);
  if (node)
    node.effects = [{ id: "zero", type: "blur", enabled: true, sigma: 0 }];
  await show(page, disabled);
  expect(Buffer.compare((await compare(page)).data, original.data)).toBe(0);
});
