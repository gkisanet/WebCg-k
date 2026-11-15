import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createWorkPreferenceStore,
  defaultWorkPreference,
  parseWorkPreference,
  preferredAiModel,
  workPreferenceKey,
} from "../../apps/studio/src/connected/shell/work-preferences";
import {
  createHtmlDocument,
  htmlCodeDraft,
  newHtmlSession,
  readHtmlSession,
  writeHtmlSession,
} from "../../apps/studio/src/features/html-editor/html-graphic-document";
import { productPreset } from "../../apps/studio/src/features/playout/workspace/product-layout";
import { playoutLayoutSchema } from "../../packages/contracts/src/playout";

class MemoryStorage {
  data = new Map<string, string>();
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
}
const scope = { owner: "editor-a", workspace: "workspace-a" };
afterEach(() => vi.unstubAllGlobals());

describe("personal work preferences", () => {
  it("separates accounts and workspace defaults while display preferences follow the account", () => {
    const other = { ...scope, workspace: "workspace-b" };
    expect(workPreferenceKey("timeline", scope)).not.toBe(
      workPreferenceKey("timeline", other),
    );
    expect(workPreferenceKey("ai", scope)).not.toBe(
      workPreferenceKey("ai", other),
    );
    expect(workPreferenceKey("graphic", scope)).toBe(
      workPreferenceKey("graphic", other),
    );
    expect(workPreferenceKey("list", scope)).not.toBe(
      workPreferenceKey("list", { ...scope, owner: "editor-b" }),
    );
  });
  it("snapshots defaults into creation requests without modifying existing sequence layouts or retries", () => {
    const store = createWorkPreferenceStore(
      "timeline",
      scope,
      new MemoryStorage(),
    );
    const existing = playoutLayoutSchema.parse(store.snapshot().value);
    store.patch({ gapGu: 7, paddingGu: 4 });
    const pendingCreation = playoutLayoutSchema.parse(store.snapshot().value);
    store.patch({ gapGu: 2 });
    expect(existing).toEqual({
      unit: "gu",
      blockGu: 2,
      gapGu: 1,
      paddingGu: 1,
    });
    expect(pendingCreation.gapGu).toBe(7);
    expect(pendingCreation.paddingGu).toBe(4);
    expect(playoutLayoutSchema.parse(store.snapshot().value).gapGu).toBe(2);
  });
  it("validates ranges and drops unrelated document fields", () => {
    expect(
      parseWorkPreference("timeline", {
        gapGu: 0,
        paddingGu: 2.5,
        blockGu: 90,
        draft: "private",
      }),
    ).toEqual({ gapGu: 1, paddingGu: 1 });
    expect(parseWorkPreference("list", { pageSize: 10000 })).toEqual({
      pageSize: 10,
    });
    expect(
      parseWorkPreference("whiteboard", { color: "red", width: Infinity }),
    ).toEqual({ color: "#facc15", width: 9 });
    expect(
      parseWorkPreference("graphic", { fraction: -1, gridOpacity: 101 }),
    ).toEqual(defaultWorkPreference("graphic"));
  });
  it("preserves named layouts and the existing playout storage contract", () => {
    const storage = new MemoryStorage(),
      key = workPreferenceKey("playout", scope);
    const legacy = {
      current: { ...productPreset("HTML 제어"), pgm: false },
      saved: [{ name: "내 배치", layout: productPreset("작업 수정") }],
    };
    storage.setItem(key, JSON.stringify(legacy));
    const store = createWorkPreferenceStore("playout", scope, storage);
    expect(store.snapshot().value.current.pgm).toBe(false);
    store.set((old) => ({ ...old, current: { ...old.current, pvw: false } }));
    const stored = JSON.parse(storage.getItem(key) ?? "null");
    expect(stored.saved).toEqual(legacy.saved);
    expect(stored.current.pvw).toBe(false);
    expect(stored.version).toBeUndefined();
  });
  it("retains migrated playout layouts when an untouched section is remounted", () => {
    const legacy = {
      current: productPreset("작업 수정"),
      saved: [{ name: "이전 배치", layout: productPreset("HTML 제어") }],
    };
    const store = createWorkPreferenceStore(
      "playout",
      scope,
      new MemoryStorage(),
      () => legacy,
    );
    const initial = store.snapshot();
    store.refresh();
    expect(store.snapshot()).toBe(initial);
    expect(store.snapshot().value.current.panels.inspector).toBe("right");
    expect(store.snapshot().value.saved[0]?.name).toBe("이전 배치");
    expect(store.snapshot().value.saved[0]?.layout.panels.html).toBe("main");
    store.reset();
    store.refresh();
    expect(store.snapshot().value).toEqual(defaultWorkPreference("playout"));
  });
  it("adopts legacy panel geometry once and reset cannot resurrect it", () => {
    const storage = new MemoryStorage(),
      store = createWorkPreferenceStore("html", scope, storage);
    store.adopt({
      panelWidth: 49,
      toolsHeight: 520,
      history: ["draft"],
      brief: "private",
    });
    expect(store.snapshot().value.panelWidth).toBe(49);
    expect(storage.getItem(store.key)).not.toContain("private");
    store.reset();
    store.adopt({ panelWidth: 49 });
    expect(store.snapshot().value.panelWidth).toBe(35);
    expect(
      createWorkPreferenceStore("html", scope, storage).snapshot().value
        .panelWidth,
    ).toBe(35);
  });
  it("resetting a section preserves other preferences and arbitrary draft recovery", () => {
    const storage = new MemoryStorage();
    storage.setItem("html-draft", "keep me");
    const a = createWorkPreferenceStore("timeline", scope, storage),
      b = createWorkPreferenceStore("whiteboard", scope, storage);
    a.patch({ gapGu: 4 });
    b.patch({ color: "#ff0000" });
    a.reset();
    expect(b.snapshot().value.color).toBe("#ff0000");
    expect(storage.getItem("html-draft")).toBe("keep me");
  });
  it("refreshes another tab without extra writes and keeps stable snapshots for unchanged values", () => {
    const storage = new MemoryStorage(),
      a = createWorkPreferenceStore("list", scope, storage),
      b = createWorkPreferenceStore("list", scope, storage);
    const callback = vi.fn(),
      stop = b.subscribe(callback),
      before = b.snapshot();
    b.refresh();
    expect(b.snapshot()).toBe(before);
    a.patch({ pageSize: 50 });
    b.refresh();
    expect(b.snapshot().value.pageSize).toBe(50);
    expect(callback).toHaveBeenCalledTimes(1);
    const current = b.snapshot();
    b.refresh();
    expect(b.snapshot()).toBe(current);
    stop();
  });
  it("retains the current value when browser persistence is blocked", () => {
    const storage = {
      getItem: () => null,
      setItem: () => {
        throw Error("quota");
      },
    };
    const store = createWorkPreferenceStore("cuesheet", scope, storage);
    store.patch({ hideLibrary: true });
    expect(store.snapshot().value.hideLibrary).toBe(true);
    expect(store.snapshot().unavailable).toBe(true);
  });
  it("reports denied reads and retains in-memory settings during a failed refresh", () => {
    const store = createWorkPreferenceStore("list", scope, {
      getItem: () => {
        throw Error("denied");
      },
      setItem: () => {
        throw Error("denied");
      },
    });
    expect(store.snapshot().unavailable).toBe(true);
    store.patch({ pageSize: 20 });
    store.refresh();
    expect(store.snapshot().value.pageSize).toBe(20);
    expect(store.snapshot().unavailable).toBe(true);
  });
  it("recovers from malformed and unknown-version preferences", () => {
    const storage = new MemoryStorage(),
      key = workPreferenceKey("list", scope);
    for (const raw of [
      "{broken",
      JSON.stringify({ version: 999, value: { pageSize: 50 } }),
    ]) {
      storage.setItem(key, raw);
      expect(
        createWorkPreferenceStore("list", scope, storage).snapshot().value
          .pageSize,
      ).toBe(10);
    }
  });
  it("grid view overrides preserve document settings and reset restores document semantics", () => {
    const doc = { showSafe: false, guide: 4, safe: 8 };
    const store = createWorkPreferenceStore("grid", scope, new MemoryStorage());
    store.patch({ showSafe: true, guide: 2 });
    expect(doc).toEqual({ showSafe: false, guide: 4, safe: 8 });
    store.reset();
    expect(store.snapshot().value).toEqual({ showSafe: null, guide: null });
  });
  it("uses only a configured personal AI model and falls back to workspace defaults", () => {
    const config = {
      defaultModelId: "default",
      models: [
        { id: "chosen", configured: true },
        { id: "disabled", configured: false },
      ],
    };
    expect(preferredAiModel(config, "chosen")).toBe("chosen");
    expect(preferredAiModel(config, "disabled")).toBe("default");
    expect(preferredAiModel(config, "foreign-workspace")).toBe("default");
  });
  it("reloads a real HTML recovery draft after separating panel preferences", () => {
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("sessionStorage", new MemoryStorage());
    const graphic = {
      id: "synthetic-html",
      title: "예시",
      program: "",
      status: "초안",
      owner: "editor-a",
      date: "",
      detail: "",
      variant: 0,
      version: 1,
      document: createHtmlDocument(),
    };
    const session = {
      ...newHtmlSession(graphic),
      prompt: "보존할 작성 중 요청",
      brief: "개인 지시",
      aiModel: "chosen",
      panelWidth: 49,
      toolsHeight: 520,
      codeDraft: {
        ...htmlCodeDraft(graphic.document),
        html: "<p>아직 적용하지 않은 코드</p>",
      },
    };
    // The real document and pending text must still pass the recovery reader.
    writeHtmlSession("recovery", session, { separatePreferences: true });
    const reloaded = readHtmlSession("recovery", graphic);
    expect(reloaded.history).toEqual(session.history);
    expect(reloaded.prompt).toBe(session.prompt);
    expect(reloaded.brief).toBe(session.brief);
    expect(reloaded.aiModel).toBe("chosen");
    expect(reloaded.codeDraft).toEqual(session.codeDraft);
    expect(reloaded.panelWidth).toBe(35);
  });
  it("separates HTML session geometry without removing nested draft fields or conversations", () => {
    const local = new MemoryStorage(),
      session = new MemoryStorage();
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("sessionStorage", session);
    const draft = {
      history: [{ doc: { fields: [{ panelWidth: 42, toolsHeight: 99 }] } }],
      turns: [{ reply: "keep" }],
      panelWidth: 50,
      toolsHeight: 360,
    };
    expect(
      writeHtmlSession("draft", draft, { separatePreferences: true }),
    ).toBe(true);
    const stored = JSON.parse(local.getItem("draft") ?? "null");
    expect(stored.panelWidth).toBeUndefined();
    expect(stored.history).toEqual(draft.history);
    expect(stored.turns).toEqual(draft.turns);
    writeHtmlSession("catalog", [{ panelWidth: 22 }]);
    expect(JSON.parse(local.getItem("catalog") ?? "null")).toEqual([
      { panelWidth: 22 },
    ]);
  });
});
