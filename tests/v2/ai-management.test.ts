import { describe, expect, it } from "vitest";
import { createAiSettingsStore } from "../../apps/studio/server/ai-settings";
import {
  type AiCommand,
  type AiModel,
  assignmentStatus,
  compatibleModel,
  modelUsage,
} from "../../apps/studio/src/features/ai/ai-management";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Missing fixture");
  return value;
}

function fixture() {
  const store = createAiSettingsStore({
    OPENROUTER_API_KEY: "environment-secret",
  });
  const read = () => store.read("news");
  const change = (command: AiCommand) =>
    store.change("news", "admin", read().revision, command);
  const html = () => required(read().assignments.find((a) => a.id === "html"));
  return { store, read, change, html };
}
describe("workspace AI assignments and credentials", () => {
  it("separates workspace settings, snapshots, secrets and planned feature status", () => {
    const { store, read, change, html } = fixture();
    expect(JSON.stringify(read())).not.toContain("environment-secret");
    expect(store.read("empty").models).toEqual([]);
    expect(store.read("empty").keys).toEqual([]);
    const snapshot = read();
    snapshot.models.length = 0;
    expect(read().models).toHaveLength(3);
    expect(read().keys.map((k) => k.provider)).toEqual(["openrouter"]);
    expect(html().modelId).toBe("glm-openrouter");
    expect(
      store.config("news").models.find((m) => m.id === "glm-openrouter")?.label,
    ).toContain("유료");
    expect(() => store.resolve("news", "html", "glm")).toThrow(/허용되지/);
    expect(
      compatibleModel(
        required(read().models.find((m) => m.id === "glm-openrouter")),
        "visual-review",
      ),
    ).toBe(false);
    change({ type: "save-assignment", value: { ...html(), enabled: false } });
    expect(store.config("news").enabled).toBe(false);
    expect(store.config("culture").enabled).toBe(true);
    expect(() => store.resolve("news", "html")).toThrow(/꺼져/);
    expect(() => store.read("unknown")).toThrow(/작업공간/);
    change({
      type: "save-assignment",
      value: { ...html(), id: "summary", enabled: true },
    });
    const planned = required(
      read().assignments.find((a) => a.id === "summary"),
    );
    expect(assignmentStatus(planned, read())).toBe("연결 예정");
    expect(() => store.resolve("news", "summary")).toThrow(/준비 중/);
    change({
      type: "save-assignment",
      value: { ...html(), id: "svg", enabled: true },
    });
    expect(store.config("news", "svg").enabled).toBe(true);
    expect(store.resolve("news", "svg").runtime.id).toBe("glm-openrouter");
  });
  it("enforces the default, allowed overrides, capability matching and output limits", () => {
    const { store, change, html, read } = fixture();
    change({
      type: "save-assignment",
      value: {
        ...html(),
        modelId: "glm-openrouter",
        allowOverride: false,
        maxOutputTokens: 2048,
      },
    });
    expect(store.resolve("news", "html")).toMatchObject({
      runtime: {
        id: "glm-openrouter",
        provider: "openrouter",
        model: "z-ai/glm-5.3",
      },
      secret: "environment-secret",
      maxOutputTokens: 2048,
    });
    expect(store.config("news").models.map((m) => m.id)).toEqual([
      "glm-openrouter",
    ]);
    expect(() => store.resolve("news", "html", "dots")).toThrow(/허용되지/);
    expect(() =>
      change({
        type: "save-assignment",
        value: { ...html(), maxOutputTokens: 0 },
      }),
    ).toThrow(/출력 한도/);
    expect(() =>
      change({
        type: "save-assignment",
        value: { ...html(), allowedModelIds: [] },
      }),
    ).toThrow(/허용 모델/);
    expect(() =>
      change({
        type: "save-assignment",
        value: { ...html(), id: "visual-review" },
      }),
    ).toThrow(/필요한 능력/);
    const model = required(read().models.find((m) => m.id === "dots"));
    expect(() =>
      change({
        type: "save-model",
        value: { ...model, capabilities: ["text"] },
      }),
    ).toThrow(/능력을 제거/);
  });
  it("rotates and disables a credential without leaking it or silently falling back", () => {
    const { store, change, read } = fixture();
    const key = {
      id: "session-key",
      name: "제작용",
      provider: "openrouter" as const,
      enabled: true,
    };
    change({ type: "save-key", value: key, secret: "first-key-secret" });
    const model = required(read().models.find((m) => m.id === "dots"));
    change({ type: "save-model", value: { ...model, keyId: key.id } });
    expect(store.resolve("news", "html", "dots").secret).toBe(
      "first-key-secret",
    );
    change({ type: "save-key", value: key, secret: "second-key-secret" });
    expect(store.resolve("news", "html", "dots").secret).toBe(
      "second-key-secret",
    );
    expect(JSON.stringify(read())).not.toContain("second-key-secret");
    expect(JSON.stringify(store.config("news"))).not.toContain(
      "second-key-secret",
    );
    change({ type: "save-key", value: { ...key, enabled: false } });
    expect(() => store.resolve("news", "html", "dots")).toThrow(/API 키/);
    expect(() => change({ type: "delete-key", id: key.id })).toThrow(
      /연결을 먼저/,
    );
    change({ type: "save-model", value: { ...model, keyId: "" } });
    change({ type: "delete-key", id: key.id });
    expect(read().keys.some((k) => k.id === key.id)).toBe(false);
  });
  it("rejects cross-provider credentials and protects model references even for disabled tasks", () => {
    const { change, read, html } = fixture();
    const model = required(read().models[0]);
    change({
      type: "save-key",
      value: {
        id: "gemini-key",
        name: "다른 제공사",
        provider: "gemini",
        enabled: true,
      },
      secret: "gemini-test-secret",
    });
    expect(() =>
      change({
        type: "save-model",
        value: { ...model, keyId: "gemini-key" },
      }),
    ).toThrow(/같은 제공사/);
    change({ type: "save-assignment", value: { ...html(), enabled: false } });
    expect(modelUsage(read(), "dots")).toContain("HTML 그래픽 제작");
    expect(() => change({ type: "delete-model", id: "dots" })).toThrow(
      /연결을 먼저/,
    );
    expect(() =>
      change({ type: "save-model", value: { ...model, model: "changed" } }),
    ).toThrow(/제공사·ID/);
    change({
      type: "save-assignment",
      value: { ...html(), modelId: "", allowedModelIds: [] },
    });
    const proofread = required(
      read().assignments.find((a) => a.id === "proofread"),
    );
    change({
      type: "save-assignment",
      value: {
        ...proofread,
        allowedModelIds: proofread.allowedModelIds.filter(
          (id) => id !== "dots",
        ),
      },
    });
    const cuesheet = required(
      read().assignments.find((a) => a.id === "cuesheet"),
    );
    change({
      type: "save-assignment",
      value: {
        ...cuesheet,
        allowedModelIds: cuesheet.allowedModelIds.filter((id) => id !== "dots"),
      },
    });
    change({ type: "delete-model", id: "dots" });
    expect(read().models.some((m) => m.id === "dots")).toBe(false);
  });
  it("supports registered profiles for known runtimes while keeping unknown models disconnected", () => {
    const { store, change, read, html } = fixture();
    const model: AiModel = {
      ...required(read().models[0]),
      id: "new-profile",
      name: "별도 제작 프로필",
    };
    change({ type: "save-model", value: model });
    change({
      type: "save-assignment",
      value: { ...html(), modelId: model.id, allowedModelIds: [model.id] },
    });
    expect(store.resolve("news", "html").runtime.id).toBe("dots");
    change({
      type: "save-model",
      value: {
        ...model,
        id: "custom",
        name: "후속 모델",
        model: "custom/model",
      },
    });
    change({
      type: "save-assignment",
      value: { ...html(), modelId: "custom", allowedModelIds: ["custom"] },
    });
    expect(() => store.resolve("news", "html")).toThrow(/준비 중/);
    expect(store.config("news").models[0]?.configured).toBe(false);
  });
  it("validates untrusted mutations, access, stale revisions and environment key ownership", () => {
    const { store, read, change } = fixture();
    expect(() => store.change("news", "designer", 0, null)).toThrow(/담당자만/);
    expect(() => store.change("news", "admin", -1, null)).toThrow(/다른 화면/);
    for (const command of [
      null,
      {},
      { type: "save-model", value: {} },
      { type: "save-assignment", value: {} },
      { type: "save-key", value: {} },
      { type: "unknown" },
    ]) {
      expect(() => store.change("news", "admin", 0, command)).toThrow();
      expect(read().revision).toBe(0);
    }
    const key = required(read().keys[0]);
    expect(() => change({ type: "delete-key", id: key.id })).toThrow(
      /환경변수/,
    );
    expect(() =>
      change({ type: "save-key", value: key, secret: "replacement-secret" }),
    ).toThrow(/환경변수/);
    expect(() =>
      change({
        type: "save-key",
        value: { ...key, id: "new-key", name: "새 키" },
        secret: "with whitespace",
      }),
    ).toThrow(/공백/);
    const disabled = createAiSettingsStore({
      OPENROUTER_API_KEY: "test-secret",
      WEBCG_HTML_AI_DISABLED: "1",
    });
    expect(() => disabled.resolve("news", "html")).toThrow(/서버에서/);
  });
});
