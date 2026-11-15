import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import {
  formatLocale,
  getLocale,
  setLocale,
  tr,
} from "../../apps/studio/src/i18n";
import english from "../../apps/studio/src/i18n/en.json";

beforeAll(() =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(english)),
  ),
);
afterAll(() => vi.unstubAllGlobals());

afterEach(async () => {
  await setLocale("ko", false);
});

test("switching locale translates UI and preserves interpolated user content", async () => {
  expect(tr("로그인")).toBe("로그인");
  await setLocale("en", false);
  expect(getLocale()).toBe("en");
  expect(formatLocale()).toBe("en-US");
  expect(tr("로그인")).toBe("Sign in");
  expect(tr("{{value0}} 정렬", { value0: "로그인" })).toBe("Sort by 로그인");
  expect(tr("{{value0}} 정렬", { value0: "$t(로그인)" })).toBe(
    "Sort by $t(로그인)",
  );
  expect(tr("저장 r12")).toBe("Saved r12");
  expect(tr("my-custom-document-문구")).toBe("my-custom-document-문구");
  await setLocale("ko", false);
  expect(formatLocale()).toBe("ko-KR");
  expect(tr("로그인")).toBe("로그인");
});

test("the latest language request wins while English is loading", async () => {
  const pending = setLocale("en", false);
  await setLocale("ko", false);
  await pending;
  expect(getLocale()).toBe("ko");
});

test("English messages preserve every interpolation and contain no untranslated Korean", () => {
  for (const [source, translation] of Object.entries(english)) {
    const variables = (value: string) =>
      [...value.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
    expect(translation.trim(), source).not.toBe("");
    expect(translation, source).not.toMatch(/[가-힣]/);
    expect(variables(translation), source).toEqual(variables(source));
  }
});

test("all static UI translation calls have English messages and output code has no UI dependency", async () => {
  const missing: string[] = [];
  const unlocalized: string[] = [];
  const unstableOptions: string[] = [];
  let calls = 0;
  const root = fileURLToPath(
    new URL("../../apps/studio/src/", import.meta.url),
  );
  async function scan(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = `${dir}/${entry.name}`;
      if (entry.isDirectory()) await scan(file);
      else if (/\.tsx?$/.test(file)) {
        const source = ts.createSourceFile(
          file,
          await readFile(file, "utf8"),
          ts.ScriptTarget.Latest,
          true,
        );
        function visit(node: ts.Node) {
          if (
            ts.isJsxElement(node) &&
            node.openingElement.tagName.getText(source) === "option" &&
            node.children.some((child) =>
              child.getText(source).includes("tr("),
            ) &&
            !node.openingElement.attributes.properties.some(
              (attribute) =>
                ts.isJsxAttribute(attribute) &&
                attribute.name.getText(source) === "value",
            )
          )
            unstableOptions.push(file.slice(root.length));
          const contentElement = (value: ts.Node) => {
            for (let parent = value.parent; parent; parent = parent.parent) {
              if (
                ts.isJsxElement(parent) &&
                (["code", "pre", "script", "style", "textarea", "svg"].includes(
                  parent.openingElement.tagName.getText(source),
                ) ||
                  (parent.openingElement.tagName.getText(source) === "option" &&
                    parent.openingElement.attributes.properties.some(
                      (attribute) =>
                        ts.isJsxAttribute(attribute) &&
                        attribute.name.getText(source) === "lang",
                    )))
              )
                return true;
            }
            return false;
          };
          if (
            ts.isJsxText(node) &&
            /[가-힣]/.test(node.text) &&
            !contentElement(node)
          )
            unlocalized.push(`${file.slice(root.length)}: ${node.text.trim()}`);
          if (
            ts.isJsxAttribute(node) &&
            node.initializer &&
            ts.isStringLiteral(node.initializer) &&
            /^(?:aria-label|title|placeholder|alt|label|description|tooltip|.*Label|notice|programChangedNotice|limit|unit|resizeLabel|trigger|caption|ariaPrefix)$/.test(
              node.name.getText(source),
            ) &&
            /[가-힣]/.test(node.initializer.text) &&
            !contentElement(node)
          )
            unlocalized.push(
              `${file.slice(root.length)}: ${node.initializer.text}`,
            );
          if (
            ts.isCallExpression(node) &&
            ts.isIdentifier(node.expression) &&
            node.expression.text === "tr"
          ) {
            const key = node.arguments[0];
            if (key && ts.isStringLiteral(key) && /[가-힣]/.test(key.text)) {
              calls++;
              if (!(key.text in english))
                missing.push(`${file.slice(root.length)}: ${key.text}`);
            }
          }
          ts.forEachChild(node, visit);
        }
        visit(source);
      }
    }
  }
  await scan(root);
  expect(calls).toBeGreaterThan(3500);
  expect(missing).toEqual([]);
  expect(unlocalized).toEqual([]);
  expect(unstableOptions).toEqual([]);
  const renderer = await readFile(
    new URL("../../apps/renderer/package.json", import.meta.url),
    "utf8",
  );
  expect(renderer).not.toContain("i18next");
});
