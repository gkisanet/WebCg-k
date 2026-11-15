import {
  type CuesheetItem,
  isCuesheetGraphic,
  isCuesheetHtml,
} from "@webcg/contracts";
import { expect, it } from "vitest";
import {
  bundleBranch,
  duplicateBundleBranch,
  moveBundleBranch,
} from "../../apps/studio/src/connected/bundles/bundle-edit";
import { authoringFixture } from "./fixtures/authoring";

function required<T>(value: T | null | undefined): T {
  if (value == null) throw Error("Expected a valid fixture result");
  return value;
}

function fixture() {
  const { usage } = authoringFixture();
  const section: CuesheetItem = {
    schemaVersion: 1,
    kind: "section",
    workspaceId: usage.workspaceId,
    cuesheetId: usage.cuesheetId,
    id: "section",
    title: "현장",
    revision: 1,
    parentId: null,
  };
  const html: CuesheetItem = {
    schemaVersion: 1,
    kind: "html",
    workspaceId: usage.workspaceId,
    cuesheetId: usage.cuesheetId,
    id: "html",
    title: "단계",
    revision: 4,
    parentId: usage.id,
    ref: { id: "fixed-html", revision: 3 },
    htmlInputs: {
      text: "입력",
      number: 7,
      photo: "data:image/png;base64,AA==",
    },
    htmlStep: "detail",
  };
  const other = { ...structuredClone(usage), id: "other", parentId: null };
  return {
    items: [section, usage, html, other] as [
      CuesheetItem,
      typeof usage,
      CuesheetItem,
      typeof other,
    ],
    slotKeys: { [usage.id]: "parent-role", html: "child-role" },
  };
}
it("moves the whole mixed branch past its sibling, preserving all references/inputs/roles and the section", () => {
  const content = fixture(),
    before = structuredClone(content);
  const next = required(
    moveBundleBranch(content, {
      type: "move-entry",
      id: content.items[1].id,
      offset: 1,
    }),
  );
  expect(next?.items).toEqual([
    content.items[0],
    content.items[3],
    content.items[1],
    content.items[2],
  ]);
  expect(next?.slotKeys).toEqual(content.slotKeys);
  expect(content).toEqual(before);
  expect(
    moveBundleBranch(content, {
      type: "move-entry",
      id: content.items[1].id,
      offset: -1,
    }),
  ).toBeNull();
});
it("copies a mixed branch with fresh instance/data revisions and internal parents, preserving pinned sources and role keys", () => {
  const content = fixture(),
    before = structuredClone(content);
  let count = 0;
  const next = required(
    duplicateBundleBranch(
      content,
      content.items[1].id,
      () => `copy-${++count}`,
    ),
  );
  const native = required(next.items[3]),
    html = required(next.items[4]);
  expect(native.id).toBe("copy-1");
  expect(isCuesheetGraphic(native)).toBe(true);
  if (isCuesheetGraphic(native) && isCuesheetGraphic(content.items[1])) {
    expect(native.instance.id).toBe(native.id);
    expect(native.instance.definitionRef).toEqual(
      content.items[1].instance.definitionRef,
    );
    expect(native.instance.overrides).toEqual(
      content.items[1].instance.overrides,
    );
    expect(native.instance.revision).toBe(1);
    expect(native.data.revision).toBe(1);
    native.data.values = {};
  }
  expect(isCuesheetHtml(html)).toBe(true);
  if (isCuesheetHtml(html) && isCuesheetHtml(content.items[2])) {
    expect(html.parentId).toBe(native.id);
    expect(html.ref).toEqual(content.items[2].ref);
    expect(html.htmlStep).toBe("detail");
    expect(html.htmlInputs).toEqual(content.items[2].htmlInputs);
    html.htmlInputs.text = "복사만 변경";
  }
  expect(next.slotKeys).toMatchObject({
    "copy-1": "parent-role",
    "copy-2": "child-role",
  });
  expect(content).toEqual(before);
});
it("a nested branch copy stays under its existing parent and cannot reuse an unrelated sibling identity", () => {
  const content = fixture();
  const next = required(
    duplicateBundleBranch(content, "html", () => "new-child"),
  );
  expect(next.items[3]?.parentId).toBe(content.items[1]?.id);
  expect(() => duplicateBundleBranch(content, "html", () => "other")).toThrow(
    "겹칩니다",
  );
  expect(duplicateBundleBranch(content, "section", () => "no")).toBeNull();
});
it("deletes a complete branch and its role keys, refusing to remove the last graphic or the whole section", () => {
  const content = fixture();
  const next = required(
    moveBundleBranch(content, {
      type: "remove-entry",
      id: content.items[1].id,
    }),
  );
  expect(next.items).toEqual([content.items[0], content.items[3]]);
  expect(next.slotKeys).toEqual({});
  expect(
    moveBundleBranch(next, { type: "remove-entry", id: "other" }),
  ).toBeNull();
  expect(
    moveBundleBranch(content, { type: "remove-section", id: "section" }),
  ).toBeNull();
});
it("nesting and outdenting keep contiguous descendants and reject a fourth graphic level", () => {
  const content = fixture();
  const out = required(
    moveBundleBranch(content, { type: "outdent-entry", id: "html" }),
  );
  expect(out.items[2]?.parentId).toBeNull();
  expect(
    moveBundleBranch(out, { type: "indent-entry", id: "html" })?.items[2]
      ?.parentId,
  ).toBe(content.items[1]?.id);
  const deep = {
    ...content,
    items: [
      content.items[0],
      content.items[1],
      content.items[2],
      { ...content.items[3], parentId: "html" },
      { ...content.items[3], id: "last", parentId: "html" },
    ],
  };
  expect(
    moveBundleBranch(deep, { type: "indent-entry", id: "last" }),
  ).toBeNull();
});
it("the hundred-item limit and split legacy branches cannot be copied into an invalid recipe", () => {
  const content = fixture();
  const full = {
    items: Array.from({ length: 100 }, (_, i) => ({
      ...content.items[3],
      id: `g-${i}`,
    })),
    slotKeys: {},
  };
  expect(duplicateBundleBranch(full, "g-0", () => "new")).toBeNull();
  const split = [
    content.items[0],
    content.items[1],
    content.items[3],
    content.items[2],
  ];
  expect(bundleBranch(split, content.items[1].id)).toBeNull();
});
