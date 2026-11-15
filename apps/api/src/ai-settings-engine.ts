import {
  type AiAssignment,
  type AiCapability,
  type AiCommand,
  type AiModel,
  type AiProvider,
  type AiSettings,
  aiCapabilities,
  aiFeatures,
  aiProviders,
  compatibleModel,
  liveAiModel,
  paidAiModel,
} from "../../../packages/contracts/src/ai-management.ts";
import { broadcastAiModels as htmlAiModels } from "../../../packages/contracts/src/ai-models.ts";

const envNames = {
  openrouter: "OPENROUTER_API_KEY",
} as const;
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max = 120): v is string =>
  typeof v === "string" && v.trim().length > 0 && v.length <= max;
const provider = (v: unknown): v is AiProvider =>
  typeof v === "string" && Object.hasOwn(aiProviders, v);
export class AiSettingsError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}
function reject(message: string): never {
  throw new AiSettingsError(message);
}

/** Shared configuration validation. Persistence and authentication belong to the caller. */
export function createAiSettingsEngine(
  env: Record<string, string | undefined>,
  initial?: { settings: AiSettings; secrets: Map<string, string> },
) {
  const spaces = new Map<
    string,
    { settings: AiSettings; secrets: Map<string, string> }
  >();
  if (initial) spaces.set(initial.settings.workspaceId, initial);
  function space(workspaceId: string) {
    let found = spaces.get(workspaceId);
    if (!found) {
      const keys =
        workspaceId === "empty"
          ? []
          : (["openrouter"] as const).map((p) => ({
              id: `env-${p}`,
              name: `${aiProviders[p]} · 서버 환경변수`,
              provider: p,
              source: "environment" as const,
              masked: env[envNames[p]]?.trim() ? "••••••••" : "미설정",
              configured: !!env[envNames[p]]?.trim(),
              enabled: true,
              updatedAt: "",
            }));
      const models: AiModel[] =
        workspaceId === "empty"
          ? []
          : htmlAiModels.map((m) => ({
              id: m.id,
              name: m.label.split(" · ")[0] ?? m.label,
              provider: m.provider,
              model: m.model,
              capabilities: ["text", "code", "json"],
              keyId: `env-${m.provider}`,
              enabled: true,
            }));
      found = {
        settings: {
          workspaceId,
          revision: 0,
          keys,
          models,
          assignments: aiFeatures.map((f) => ({
            id: f.id,
            enabled:
              workspaceId !== "empty" &&
              ["html", "proofread", "cuesheet"].includes(f.id),
            modelId:
              workspaceId !== "empty" &&
              ["html", "proofread", "cuesheet"].includes(f.id)
                ? "glm-openrouter"
                : "",
            allowedModelIds:
              workspaceId !== "empty" &&
              ["html", "proofread", "cuesheet"].includes(f.id)
                ? models.map((m) => m.id)
                : [],
            allowOverride: true,
            maxOutputTokens:
              f.id === "proofread" ? 4096 : f.id === "cuesheet" ? 8192 : 16000,
          })),
        },
        secrets: new Map(),
      };
      spaces.set(workspaceId, found);
    }
    return found;
  }
  function read(workspaceId: string) {
    return structuredClone(space(workspaceId).settings);
  }
  function change(workspaceId: string, revision: unknown, command: unknown) {
    const current = space(workspaceId);
    if (revision !== current.settings.revision)
      throw new AiSettingsError(
        "다른 화면에서 설정이 변경되었습니다. 최신 설정을 불러온 뒤 다시 저장하세요.",
        409,
      );
    if (!record(command) || typeof command.type !== "string")
      reject("변경 요청을 확인하세요.");
    const settings = structuredClone(current.settings);
    const value = command.value;
    switch (command.type) {
      case "save-model": {
        if (
          !record(value) ||
          !text(value.id) ||
          !text(value.name) ||
          !provider(value.provider) ||
          !text(value.model, 200) ||
          !/^[a-zA-Z0-9._:/-]+$/.test(value.model) ||
          typeof value.enabled !== "boolean" ||
          typeof value.keyId !== "string" ||
          !Array.isArray(value.capabilities) ||
          !value.capabilities.length ||
          !value.capabilities.every(
            (c) => typeof c === "string" && Object.hasOwn(aiCapabilities, c),
          )
        )
          reject("모델 이름·ID·제공사·지원 능력을 확인하세요.");
        if (
          value.keyId &&
          !settings.keys.some(
            (k) => k.id === value.keyId && k.provider === value.provider,
          )
        )
          reject("같은 제공사의 API 키를 선택하세요.");
        const model: AiModel = {
          id: value.id,
          name: value.name.trim(),
          model: value.model.trim(),
          provider: value.provider,
          keyId: value.keyId,
          enabled: value.enabled,
          capabilities: [...new Set(value.capabilities)] as AiCapability[],
        };
        if (
          settings.models.some(
            (m) => m.id !== model.id && m.name === model.name,
          )
        )
          reject("같은 이름의 모델이 있습니다.");
        for (const a of settings.assignments)
          if (
            (a.modelId === model.id || a.allowedModelIds.includes(model.id)) &&
            !compatibleModel(model, a.id)
          )
            reject(
              "이 모델을 사용하는 작업에 필요한 능력을 제거할 수 없습니다.",
            );
        const previous = settings.models.find((m) => m.id === model.id);
        if (
          previous &&
          (previous.provider !== model.provider ||
            previous.model !== model.model) &&
          settings.assignments.some(
            (a) =>
              a.modelId === model.id || a.allowedModelIds.includes(model.id),
          )
        )
          reject(
            "사용 중인 모델의 제공사·ID를 바꾸려면 작업 연결을 먼저 해제하세요.",
          );
        settings.models = [
          ...settings.models.filter((m) => m.id !== model.id),
          model,
        ];
        break;
      }
      case "delete-model":
        if (!settings.models.some((m) => m.id === command.id))
          reject("모델을 찾을 수 없습니다.");
        if (
          settings.assignments.some(
            (a) =>
              a.modelId === command.id ||
              a.allowedModelIds.includes(String(command.id)),
          )
        )
          reject("작업별 적용에서 이 모델의 연결을 먼저 해제하세요.");
        settings.models = settings.models.filter((m) => m.id !== command.id);
        break;
      case "save-key": {
        if (
          !record(value) ||
          !text(value.id) ||
          !text(value.name) ||
          !provider(value.provider) ||
          typeof value.enabled !== "boolean"
        )
          reject("키 이름·제공사를 확인하세요.");
        const existing = settings.keys.find((k) => k.id === value.id);
        if (existing && existing.provider !== value.provider)
          reject("등록한 키의 제공사는 변경할 수 없습니다.");
        const name = value.name.trim();
        if (settings.keys.some((k) => k.id !== value.id && k.name === name))
          reject("같은 이름의 API 키가 있습니다.");
        if (existing?.source === "environment" && command.secret)
          reject(
            "환경변수 키는 서버 환경에서 교체하세요. 별도 세션 키를 추가할 수 있습니다.",
          );
        const secret = command.secret;
        if (
          secret !== undefined &&
          (typeof secret !== "string" ||
            secret.length < 8 ||
            secret.length > 4096 ||
            /\s/.test(secret))
        )
          reject("API 키는 공백 없이 8~4096자로 입력하세요.");
        if (!existing && !secret) reject("API 키를 입력하세요.");
        const key = {
          id: value.id,
          name: value.name.trim(),
          provider: value.provider,
          enabled: value.enabled,
          source: existing?.source ?? ("session" as const),
          configured: !!secret || !!existing?.configured,
          masked: secret
            ? `••••••••${String(secret).slice(-4)}`
            : (existing?.masked ?? "미설정"),
          updatedAt: new Date().toISOString(),
        };
        settings.keys = [
          ...settings.keys.filter((k) => k.id !== value.id),
          key,
        ];
        if (typeof secret === "string") current.secrets.set(value.id, secret);
        break;
      }
      case "delete-key": {
        const key = settings.keys.find((k) => k.id === command.id);
        if (!key) reject("API 키를 찾을 수 없습니다.");
        if (key.source === "environment")
          reject("환경변수 연결은 삭제 대신 사용 중지할 수 있습니다.");
        if (settings.models.some((m) => m.keyId === command.id))
          reject("이 키를 사용하는 모델의 연결을 먼저 해제하세요.");
        settings.keys = settings.keys.filter((k) => k.id !== command.id);
        current.secrets.delete(String(command.id));
        break;
      }
      case "save-assignment": {
        if (
          !record(value) ||
          !aiFeatures.some((f) => f.id === value.id) ||
          typeof value.enabled !== "boolean" ||
          typeof value.modelId !== "string" ||
          !Array.isArray(value.allowedModelIds) ||
          !value.allowedModelIds.every((id) => typeof id === "string") ||
          typeof value.allowOverride !== "boolean" ||
          !Number.isInteger(value.maxOutputTokens) ||
          Number(value.maxOutputTokens) < 512 ||
          Number(value.maxOutputTokens) > 16000
        )
          reject("작업 설정과 출력 한도(512~16000)를 확인하세요.");
        const assignment: AiAssignment = {
          id: value.id as AiAssignment["id"],
          enabled: value.enabled,
          modelId: value.modelId,
          allowedModelIds: [...new Set(value.allowedModelIds)] as string[],
          allowOverride: value.allowOverride,
          maxOutputTokens: Number(value.maxOutputTokens),
        };
        if (assignment.enabled && !assignment.modelId)
          reject("사용할 기본 모델을 선택하세요.");
        if (
          assignment.modelId &&
          !assignment.allowedModelIds.includes(assignment.modelId)
        )
          reject("기본 모델은 허용 모델에 포함되어야 합니다.");
        for (const id of assignment.allowedModelIds) {
          const model = settings.models.find((m) => m.id === id);
          if (!model || !compatibleModel(model, assignment.id))
            reject("작업에 필요한 능력을 지원하는 모델을 선택하세요.");
        }
        settings.assignments = settings.assignments.map((a) =>
          a.id === assignment.id ? assignment : a,
        );
        break;
      }
      default:
        reject("지원하지 않는 설정 변경입니다.");
    }
    if (!Number.isSafeInteger(settings.revision + 1))
      reject("설정 버전 한도에 도달했습니다.");
    settings.revision++;
    current.settings = settings;
    return read(workspaceId);
  }
  function resolve(workspaceId: string, featureId: string, chosenId?: string) {
    const { settings, secrets } = space(workspaceId);
    const assignment = settings.assignments.find((a) => a.id === featureId);
    if (!assignment?.enabled) reject("이 작업의 AI 사용이 꺼져 있습니다.");
    const id = chosenId || assignment.modelId;
    if (
      (!assignment.allowOverride && id !== assignment.modelId) ||
      !assignment.allowedModelIds.includes(id)
    )
      reject(
        "이 작업에서 허용되지 않은 모델입니다. 작업별 적용 설정을 확인하세요.",
      );
    const model = settings.models.find((m) => m.id === id);
    if (!model?.enabled || !compatibleModel(model, assignment.id))
      reject("사용 가능한 모델을 선택하세요.");
    const runtime = liveAiModel(model);
    if (!runtime || !aiFeatures.find((f) => f.id === featureId)?.live)
      reject("이 모델·작업의 실제 호출 연결은 준비 중입니다.");
    if (env.WEBCG_HTML_AI_DISABLED === "1")
      reject("서버에서 AI 호출을 중지했습니다.");
    const key = settings.keys.find(
      (k) => k.id === model.keyId && k.provider === model.provider,
    );
    if (!key?.enabled || !key.configured)
      reject("사용 가능한 API 키가 연결되지 않았습니다.");
    const secret =
      key.source === "environment"
        ? env[envNames[runtime.provider]]?.trim()
        : secrets.get(key.id);
    if (!secret) reject("API 키를 다시 등록하세요.");
    return {
      runtime,
      secret,
      envName: envNames[runtime.provider],
      maxOutputTokens: assignment.maxOutputTokens,
    };
  }
  function config(workspaceId: string, featureId = "html") {
    const settings = read(workspaceId);
    const assignment = settings.assignments.find((a) => a.id === featureId);
    return {
      workspaceId,
      enabled: !!assignment?.enabled,
      defaultModelId: assignment?.modelId ?? "",
      models: settings.models
        .filter(
          (m) =>
            assignment?.allowedModelIds.includes(m.id) &&
            (assignment.allowOverride || m.id === assignment.modelId),
        )
        .map((m) => {
          let reason = "";
          try {
            resolve(workspaceId, featureId, m.id);
          } catch (error) {
            reason = error instanceof Error ? error.message : "연결 필요";
          }
          return {
            id: m.id,
            label: `${m.name} · ${aiProviders[m.provider]}${paidAiModel(m) ? " · 유료" : ""}`,
            configured: !reason,
            reason,
          };
        }),
    };
  }
  return { read, change, resolve, config };
}
export type AiSettingsEngine = ReturnType<typeof createAiSettingsEngine>;
export type { AiCommand };
