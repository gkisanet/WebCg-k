import { expect, type Page, test } from "@playwright/test";
import {
  canonicalJson,
  formatTextRange,
  inputKey,
  materializeGraphicTrial,
  materializeGraphicUsage,
  type RenderInput,
} from "@webcg/contracts";
import { authoringFixture } from "../fixtures/authoring";
import "../harness";
import { compare } from "./helpers";

async function show(page: Page, input: RenderInput) {
  await page.evaluate((input) => {
    window.sceneHarness.configure({
      viewport: { width: 640, height: 360 },
      guides: false,
      dpr: 1,
    });
    window.sceneHarness.setInput(input);
  }, input);
  await expect
    .poll(() =>
      page.evaluate(
        (key) =>
          Object.values(window.sceneHarness.states()).filter(
            (state) => state.status === "ready" && state.key === key,
          ).length,
        inputKey(input),
      ),
    )
    .toBe(5);
}

test("new data photos render identically on five surfaces without changing the publication", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.sceneHarness));
  const { render } = authoringFixture();
  const original = canonicalJson(render.publication);
  await show(page, materializeGraphicUsage(render).input);
  const before = await compare(page);
  render.usage.data.values["photo-field"] = {
    type: "asset",
    asset: { id: "new-upload", revision: 1 },
  };
  const request = {
    ...render,
    dataAssets: {
      ...render.dataAssets,
      assets: [{ id: "new-upload", revision: 1, url: "/alternate-hd.png" }],
    },
  };
  const resolved = materializeGraphicUsage(request);
  await show(page, resolved.input);
  const after = await compare(page);
  expect(Buffer.compare(before.data, after.data)).not.toBe(0);
  expect(canonicalJson(render.publication)).toBe(original);
  await page.evaluate(() => window.sceneHarness.configure({ cache: false }));
  await show(page, resolved.input);
  expect(Buffer.compare(after.data, (await compare(page)).data)).toBe(0);
});

test("trial formatting is rendered on the shared surfaces but never leaks into actual input", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.sceneHarness));
  const { render } = authoringFixture();
  const text = "출연자 시험 이름";
  const formatting = formatTextRange(text, null, 0, text.length, {
    color: "#ff0000",
    highlight: "#ffffff",
  });
  if (!formatting) throw new Error("missing formatting");
  const { usage: _, ...common } = render;
  const trial = {
    schemaVersion: 1,
    workspaceId: render.publication.workspaceId,
    graphicId: render.publication.definition.id,
    revision: 1,
    data: { revision: 1, values: { "title-field": text } },
    formatting: [{ nodeId: "title", formatting }],
  };
  await show(page, materializeGraphicTrial({ ...common, trial }).input);
  const styled = await compare(page);
  render.usage.data.values["title-field"] = text;
  await show(page, materializeGraphicUsage(render).input);
  const plain = await compare(page);
  expect(Buffer.compare(styled.data, plain.data)).not.toBe(0);
});

for (const [reason, url] of [
  ["missing", "/authoring-missing-photo.png"],
  ["insufficient resolution", "/alpha-mask.png"],
] as const)
  test(`a newly selected photo with ${reason} cannot present the preceding good frame as ready`, async ({
    page,
  }) => {
    await page.goto("/");
    await page.waitForFunction(() => Boolean(window.sceneHarness));
    const { render } = authoringFixture();
    await show(page, materializeGraphicUsage(render).input);
    render.usage.data.values["photo-field"] = {
      type: "asset",
      asset: { id: "missing-upload", revision: 1 },
    };
    const input = materializeGraphicUsage({
      ...render,
      dataAssets: {
        ...render.dataAssets,
        assets: [
          {
            id: "missing-upload",
            revision: 1,
            url,
          },
        ],
      },
    }).input;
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
    expect(
      await page.evaluate(() => {
        try {
          window.sceneHarness.capture("editor");
          return true;
        } catch {
          return false;
        }
      }),
    ).toBe(false);
  });
