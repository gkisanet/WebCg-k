import {
  AiSettingsError,
  createAiSettingsEngine,
} from "../../api/src/ai-settings-engine.ts";

export type { AiCommand } from "@webcg/contracts";
export { AiSettingsError };
export function createAiSettingsStore(env: Record<string, string | undefined>) {
  const engine = createAiSettingsEngine(env);
  const check = (workspace: string) => {
    if (!["news", "culture", "empty"].includes(workspace))
      throw new AiSettingsError("작업공간을 확인하세요.");
  };
  return {
    read(workspace: string) {
      check(workspace);
      return engine.read(workspace);
    },
    change(
      workspace: string,
      actor: string,
      revision: unknown,
      command: unknown,
    ) {
      check(workspace);
      if (!["admin", "engineer"].includes(actor))
        throw new AiSettingsError(
          "AI 설정은 관리자·기술 운영 담당자만 변경할 수 있습니다.",
          403,
        );
      return engine.change(workspace, revision, command);
    },
    resolve(workspace: string, feature: string, chosen?: string) {
      check(workspace);
      return engine.resolve(workspace, feature, chosen);
    },
    config(workspace: string, feature?: string) {
      check(workspace);
      return engine.config(workspace, feature);
    },
  };
}
export type AiSettingsStore = ReturnType<typeof createAiSettingsStore>;
