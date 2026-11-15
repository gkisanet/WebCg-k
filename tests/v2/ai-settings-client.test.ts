import type { AiCommand } from "@webcg/contracts";
import { expect, it, vi } from "vitest";
import { createAiSettingsEngine } from "../../apps/api/src/ai-settings-engine";
import { saveAiSettings } from "../../apps/studio/src/connected/ai/ai-settings-client";
import {
  type GraphicApi,
  RequestError,
} from "../../apps/studio/src/services/api";

const command = (
  secret = "sk-or-v1-fixture-placeholder",
): Extract<AiCommand, { type: "save-key" }> => ({
  type: "save-key",
  value: { id: "key", name: "제작용", provider: "openrouter", enabled: true },
  secret,
});
const connection = () => {
  const json = vi.fn();
  return { json, api: { json: json as GraphicApi["json"] } };
};
it.each([
  " sk-or-v1-fixture-placeholder",
  "sk-or-v1-fixture-placeholder ",
  "sk-or-v1- fixture",
  "short",
])(
  "explains invalid key input without a request or secret in the error: %s",
  async (secret) => {
    const { api, json } = connection();
    let message = "";
    try {
      await saveAiSettings(api, 0, command(secret));
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("API 키는 공백 없이 8~4096자");
    expect(message).not.toContain(secret);
    expect(message).not.toContain("서버에 연결하지 못했습니다");
    expect(json).not.toHaveBeenCalled();
  },
);
it("identifies a blank key name before transport", async () => {
  const { api, json } = connection();
  const input = command();
  input.value.name = "   ";
  await expect(saveAiSettings(api, 0, input)).rejects.toThrow(
    "키 이름을 입력하세요",
  );
  expect(json).not.toHaveBeenCalled();
});
it("sends valid input once and accepts an encrypted-key receipt even while AI execution is disabled", async () => {
  const { api, json } = connection();
  const engine = createAiSettingsEngine({ WEBCG_HTML_AI_DISABLED: "1" });
  const settings = engine.change("space", 0, command());
  const saved = settings.keys.find((k) => k.id === "key");
  if (!saved) throw Error("fixture key missing");
  saved.source = "encrypted";
  const response = { settings, executionEnabled: false };
  json.mockResolvedValue(response);
  expect(await saveAiSettings(api, 0, command())).toEqual(response);
  expect(json).toHaveBeenCalledExactlyOnceWith("/ai/settings", "POST", {
    revision: 0,
    command: command(),
  });
});
it.each([409, 400, 503])(
  "keeps server errors distinct from local validation (%s)",
  async (status) => {
    const { api, json } = connection();
    json.mockRejectedValue(new RequestError(status, "fixture_error"));
    await expect(saveAiSettings(api, 0, command())).rejects.toThrow(
      status === 409 ? "다른 화면" : status === 400 ? "설정 항목" : "서버 오류",
    );
    expect(json).toHaveBeenCalledTimes(1);
  },
);
it("distinguishes a network failure from an invalid successful receipt without repeating the write", async () => {
  const { api, json } = connection();
  json.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await expect(saveAiSettings(api, 0, command())).rejects.toThrow(
    "서버에 연결하지 못했습니다",
  );
  json.mockResolvedValueOnce({});
  await expect(saveAiSettings(api, 0, command())).rejects.toThrow(
    "서버의 저장 응답을 확인하지 못했습니다",
  );
  expect(json).toHaveBeenCalledTimes(2);
});
