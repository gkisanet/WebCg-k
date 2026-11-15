import { expect, type Page, test } from "@playwright/test";
import { htmlTransitionFixture } from "../../../tests/v2/fixtures/html-transitions";

async function open(page: Page, declaredMotion = false, showMs = 0) {
  const fixture = htmlTransitionFixture({
    in: { kind: "fade", durationMs: 300 },
    out: { kind: "fade", durationMs: 300 },
  });
  const doc = fixture.publication.document;
  doc.html =
    '<main class="card"><h1 data-field="headline"></h1><p data-step="first">첫 단계</p><p data-step="second">다음 단계</p></main>';
  doc.css =
    ".card{width:100%;height:100%;background:#112239;color:white;padding:20px;box-sizing:border-box;animation:hold 1ms both}@keyframes hold{to{transform:translateY(2px)}}h1{margin:0}p{color:#58e0c5}";
  // Legacy HTML can have an OUT hook without an IN hook or opt-in motion declaration.
  // A forwards-filled exit animation must not keep the next entry invisible.
  doc.js = `export default ({targets,instance}) => {
    const record=(operation,ctx)=>parent.postMessage({fixture:"reentry",operation,step:ctx.step,instance},"*");
    return {
      ${declaredMotion ? `settle(ctx){record("settle",ctx)}, async show(ctx){record("show",ctx); ${showMs ? `await Promise.all(targets.map(({root})=>root.querySelector('.card').animate([{opacity:0},{opacity:1}],{duration:${showMs},fill:'forwards'}).finished));` : ""}},` : ""}
      goto(ctx){record("goto",ctx)},
      async out(ctx){record("out",ctx); await Promise.all(targets.map(({root})=>root.querySelector('.card').animate([{opacity:1},{opacity:0}],{duration:220,fill:'forwards'}).finished));}
    };
  }`;
  if (!declaredMotion) delete doc.playoutMotion;
  else
    fixture.block.transitions = {
      in: { kind: "builtin" },
      out: { kind: "builtin" },
    };
  await page.addInitScript(
    (data) => {
      window.playoutPreviewData = data;
      (window as unknown as { reentryEvents: unknown[] }).reentryEvents = [];
      window.addEventListener("message", (event) => {
        if (event.data?.fixture === "reentry")
          (
            window as unknown as { reentryEvents: unknown[] }
          ).reentryEvents.push(event.data);
      });
    },
    { block: fixture.block, publication: fixture.publication },
  );
  await page.route("**/html-reentry-fixture/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><body><div id="root"></div><script type="module" src="/tests/fixtures/playout-preview.tsx"></script></body></html>',
    }),
  );
  await page.goto("/html-reentry-fixture/");
  const frame = page.locator(`[data-pvw-plane="${fixture.block.id}"] iframe`);
  await expect(frame).toBeVisible();
  await expect(frame).toHaveCSS("opacity", "1");
  return { fixture, frame };
}

test("legacy HTML re-entry clears a completed forwards-filled OUT animation without resetting rehearsal", async ({
  page,
}) => {
  const { frame } = await open(page);
  await frame.evaluate((node) => {
    node.dataset.identity = "reused";
  });
  const card = frame.contentFrame().locator(".card");
  await expect(card).toHaveCSS("opacity", "1");
  await page.getByRole("button", { name: "빈 위치", exact: true }).click();
  await expect
    .poll(() =>
      frame.evaluate((node) => Number(getComputedStyle(node).opacity)),
    )
    .toBeLessThan(0.95);
  await page.getByRole("button", { name: "처음", exact: true }).click();
  await expect(frame).toHaveAttribute("data-identity", "reused");
  await expect(card).toHaveCSS("opacity", "1");
  await expect(frame).toHaveCSS("visibility", "visible");
  await expect(frame).toHaveCSS("opacity", "1");
  await expect(card).toHaveCSS("opacity", "1");
  await expect(card).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 2)");
  await page
    .locator("[data-composite-preview]")
    .screenshot({ path: "../../.local/v2/html-reentry/reentered-legacy.png" });
});

test("returning to another HTML step during OUT resumes the latest step once", async ({
  page,
}) => {
  const { frame } = await open(page, true);
  await page
    .getByRole("button", { name: "다음 단계 확인", exact: true })
    .click();
  await expect(
    frame.contentFrame().getByText("다음 단계", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "빈 위치", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { reentryEvents: { operation: string }[] }
        ).reentryEvents.some((event) => event.operation === "out"),
      ),
    )
    .toBe(true);
  await page.getByRole("button", { name: "첫 단계 확인", exact: true }).click();
  await expect(
    frame.contentFrame().getByText("첫 단계", { exact: true }),
  ).toBeVisible();
  await expect(frame.contentFrame().locator(".card")).toHaveCSS("opacity", "1");
  await page.waitForTimeout(600);
  await expect(
    frame.contentFrame().getByText("첫 단계", { exact: true }),
  ).toBeVisible();
  await expect(
    frame.contentFrame().getByText("다음 단계", { exact: true }),
  ).toBeHidden();
});

test("a second exit during resumed IN completes and removes the old HTML plane", async ({
  page,
}) => {
  const { fixture, frame } = await open(page, true, 650);
  await expect(frame.contentFrame().locator(".card")).toHaveCSS("opacity", "1");
  const instance = await frame.getAttribute("data-instance");
  await page.getByRole("button", { name: "빈 위치", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          (
            window as unknown as {
              reentryEvents: { operation: string; instance: string }[];
            }
          ).reentryEvents.some(
            (e) => e.instance === id && e.operation === "out",
          ),
        instance,
      ),
    )
    .toBe(true);
  await page.getByRole("button", { name: "처음", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          (
            window as unknown as {
              reentryEvents: { operation: string; instance: string }[];
            }
          ).reentryEvents.filter(
            (e) => e.instance === id && e.operation === "show",
          ).length,
        instance,
      ),
    )
    .toBe(2);
  await page.getByRole("button", { name: "빈 위치", exact: true }).click();
  await expect(
    page.locator(`[data-pvw-plane="${fixture.block.id}"]`),
  ).toHaveCount(0);
  await expect(
    page.getByText("이 위치에 그래픽이 없습니다.", { exact: true }),
  ).toBeVisible();
});

test("temporarily inactive HTML at the same step becomes visible again without reloading its realm", async ({
  page,
}) => {
  await open(page);
  const frame = page.locator("[data-direct-preview] iframe");
  await expect(frame).toHaveCSS("visibility", "visible");
  await expect(frame).toHaveCSS("opacity", "1");
  await frame.evaluate((node) => {
    node.dataset.identity = "direct-reuse";
  });
  const toggle = page.getByRole("button", {
    name: "직접 미리보기 전환",
    exact: true,
  });
  await toggle.click();
  await expect(frame).toHaveCSS("visibility", "hidden");
  await toggle.click();
  await expect(frame).toHaveAttribute("data-identity", "direct-reuse");
  await expect(frame).toHaveCSS("visibility", "visible");
  await expect(frame.contentFrame().locator(".card")).toHaveCSS("opacity", "1");
});
