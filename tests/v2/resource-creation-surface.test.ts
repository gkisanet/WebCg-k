import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import {
  type CreationDraft,
  ResourceCreationDraftStore,
} from "../../apps/studio/src/features/library/ResourceCreationDialogSurface";

const key = "workspace:actor:graphic:program:theme:slot";
const draft: CreationDraft = {
  name: "  새 헤드라인  ",
  program: "program",
  theme: "theme",
  slot: "slot",
  size: "1920x1080",
  preset: "columns",
};

it("retains all creation inputs across close/reopen with immutable cached copies", () => {
  const store = new ResourceCreationDraftStore();
  store.set(key, draft);
  const reopened = store.get(key);
  expect(reopened).toEqual(draft);
  if (!reopened) throw new Error("missing_draft");
  reopened.theme = "other-theme";
  reopened.name = "다른 입력";
  expect(store.get(key)).toEqual(draft);
});

it("clears cached input only after an asynchronous create succeeds, keeping the original submit snapshot", async () => {
  const store = new ResourceCreationDraftStore();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const create = vi.fn(async (next: Readonly<CreationDraft>) => {
    expect(Object.isFrozen(next)).toBe(true);
    await gate;
  });
  const input = { ...draft };
  const result = store.submit(key, input, create);
  input.program = "changed-after-submit";
  expect(store.busy(key)).toBe(true);
  expect(store.get(key)).toEqual(draft);
  await vi.waitFor(() => expect(create).toHaveBeenCalledExactlyOnceWith(draft));
  expect(store.get(key)).toEqual(draft);
  release();
  await result;
  expect(store.get(key)).toBeUndefined();
  expect(store.busy(key)).toBe(false);
});

it("shares one in-flight submit for the same draft key instead of issuing a second creation command", async () => {
  const store = new ResourceCreationDraftStore();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const create = vi.fn(() => gate),
    duplicate = vi.fn();
  const first = store.submit(key, draft, create);
  const second = store.submit(key, { ...draft, name: "중복 클릭" }, duplicate);
  expect(second).toBe(first);
  await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  expect(duplicate).not.toHaveBeenCalled();
  expect(store.get(key)).toEqual(draft);
  release();
  await first;
});

it("preserves the failed snapshot and releases the submit lock for an explicit retry", async () => {
  const store = new ResourceCreationDraftStore();
  const phases: boolean[] = [];
  const stop = store.subscribe(() => phases.push(store.busy(key)));
  const failed = vi.fn(async () => {
    throw new Error("lost_response");
  });
  await expect(store.submit(key, draft, failed)).rejects.toThrow(
    "lost_response",
  );
  expect(store.get(key)).toEqual(draft);
  expect(store.busy(key)).toBe(false);
  const retry = vi.fn();
  const restored = store.get(key);
  if (!restored) throw new Error("missing_draft");
  await store.submit(key, restored, retry);
  expect(retry).toHaveBeenCalledExactlyOnceWith(draft);
  expect(store.get(key)).toBeUndefined();
  expect(phases).toEqual([true, false, true, false]);
  stop();
});

it("does not discard input on a synchronous adapter failure and supports a void reference callback", async () => {
  const store = new ResourceCreationDraftStore();
  await expect(
    store.submit(key, draft, () => {
      throw new Error("invalid_context");
    }),
  ).rejects.toThrow("invalid_context");
  expect(store.get(key)).toEqual(draft);
  expect(store.busy(key)).toBe(false);
  await store.submit(key, draft, () => {});
  expect(store.get(key)).toBeUndefined();
});

it("isolates actor/workspace/kind/context keys and preserves newer input when an old command completes", async () => {
  const store = new ResourceCreationDraftStore();
  const other = "other-space:other-actor:grid:other-program::";
  const another: CreationDraft = {
    ...draft,
    theme: "",
    slot: "",
    size: "3840x2160",
    preset: "four",
  };
  store.set(other, another);
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const result = store.submit(key, draft, () => gate);
  const newer = { ...draft, name: "다음 작업 초안" };
  store.set(key, newer);
  expect(store.busy(other)).toBe(false);
  expect(store.get(other)).toEqual(another);
  release();
  await result;
  expect(store.get(key)).toEqual(newer);
  expect(store.get(other)).toEqual(another);
});

it("the creation surface imports no router, example provider, or retired editor", async () => {
  const seen = new Set<string>();
  async function walk(file: string): Promise<void> {
    if (seen.has(file)) return;
    seen.add(file);
    const source = ts.createSourceFile(
      file,
      await readFile(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    for (const node of source.statements) {
      if (
        !ts.isImportDeclaration(node) ||
        !ts.isStringLiteral(node.moduleSpecifier)
      )
        continue;
      const clause = node.importClause;
      if (
        clause?.isTypeOnly ||
        (!clause?.name &&
          clause?.namedBindings &&
          ts.isNamedImports(clause.namedBindings) &&
          clause.namedBindings.elements.every((entry) => entry.isTypeOnly))
      )
        continue;
      const spec = node.moduleSpecifier.text;
      expect(spec).not.toMatch(
        /archive|\/model$|\/state$|program-data$|ResourceCreationDialog$|react-router/,
      );
      if (!spec.startsWith(".") || spec.endsWith(".css")) continue;
      const base = fileURLToPath(new URL(spec, `file://${file}`));
      let next: string | undefined;
      for (const extension of [".tsx", ".ts"]) {
        try {
          await readFile(base + extension);
          next = base + extension;
          break;
        } catch {
          /* Try the next source extension. */
        }
      }
      if (next) await walk(next);
    }
  }
  await walk(
    fileURLToPath(
      new URL(
        "../../apps/studio/src/features/library/ResourceCreationDialogSurface.tsx",
        import.meta.url,
      ),
    ),
  );
  expect(seen.size).toBeGreaterThan(4);
});
