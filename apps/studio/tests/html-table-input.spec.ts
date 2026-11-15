import { expect, test } from "@playwright/test";
import { createGrid } from "../src/features/grid/grid-model";
import {
  createHtmlDocument,
  type HtmlGraphic,
  htmlLayout,
  newHtmlSession,
} from "../src/features/html-editor/html-graphic-document";

test("HTML 표 시험값 초기화는 줄어든 행의 첫 페이지로 돌아와 편집을 이어간다", async ({
  page,
}) => {
  await page.route("**/api/html-ai/config", (route) =>
    route.fulfill({ json: { token: "fixture", models: [], enabled: false } }),
  );
  await page.route("**/api/html-ai/generate", (route) => route.abort());
  await page.goto("/dashboard/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  const document = createHtmlDocument(
    htmlLayout(createGrid("lower"), ["caption"]),
  );
  document.html = '<div data-field="rows"></div>';
  document.css = "";
  document.js = "";
  document.controls = [];
  document.fields = [
    {
      id: "rows",
      key: "rows",
      label: "명단",
      type: "multiline",
      table: {
        columns: [{ key: "name", label: "이름", type: "text" }],
        minRows: 1,
        maxRows: 20,
      },
    },
  ];
  document.values = { rows: JSON.stringify([{ name: "기본 이름" }]) };
  const graphic: HtmlGraphic = {
    id: "html-0",
    title: "표 입력 검사",
    program: "뉴스",
    owner: "디자인",
    date: "오늘",
    detail: "",
    status: "작성 중",
    variant: 0,
    version: 1,
    document,
  };
  const session = newHtmlSession(graphic);
  session.inputMode = "test";
  session.testValues = {
    rows: JSON.stringify(
      Array.from({ length: 6 }, (_, index) => ({ name: `시험 ${index + 1}` })),
    ),
  };
  await page.evaluate(
    (value) =>
      sessionStorage.setItem(
        "webcg-html-session-v1:news:designer:html-0",
        JSON.stringify(value),
      ),
    session,
  );
  await page.goto("/html-graphics/html-0/edit/");
  const table = page.getByRole("group", { name: "명단", exact: true });
  await expect(table.getByRole("textbox", { name: "1행 이름" })).toHaveValue(
    "시험 1",
  );
  await table.getByRole("button", { name: "다음", exact: true }).click();
  await expect(table.getByRole("textbox", { name: "6행 이름" })).toHaveValue(
    "시험 6",
  );
  await page
    .getByRole("button", { name: "시험값 초기화", exact: true })
    .click();
  const first = table.getByRole("textbox", { name: "1행 이름" });
  await expect(first).toHaveValue("기본 이름");
  await expect(table).toContainText("1 / 1 · 1행");
  await expect(
    table.getByRole("button", { name: "이전", exact: true }),
  ).toBeDisabled();
  await first.fill("수정한 이름");
  await table
    .getByRole("button", { name: "표 입력 적용", exact: true })
    .click();
  await expect(table.getByRole("status")).toHaveText("표 입력 적용됨");
  await expect(first).toHaveValue("수정한 이름");
  await expect(
    page.getByRole("button", { name: "되돌리기", exact: true }),
  ).toBeDisabled();
});
