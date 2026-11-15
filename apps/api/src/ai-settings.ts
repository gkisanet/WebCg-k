import { randomUUID } from "node:crypto";
import {
  type AiFeatureId,
  type AiSettings,
  aiCommandSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { createAiGateway, type Environment } from "./ai-gateway";
import { aiSecretCipher } from "./ai-secrets";
import { AiSettingsError, createAiSettingsEngine } from "./ai-settings-engine";
import { transaction } from "./db";
import { resourceId } from "./drafts";
import { ApiError } from "./errors";
import { onboardingOwner } from "./onboarding-integrity";
import type { WorkspaceScope } from "./workspaces";

type Row = { document: AiSettings; secrets: Record<string, string> };
export class AiSettingsService {
  private cipher;
  constructor(
    private pool: Pool,
    private env: Environment,
    master: Buffer,
    private fetcher: typeof fetch = fetch,
  ) {
    this.cipher = aiSecretCipher(master);
  }
  private async load(client: PoolClient, workspace: string, lock = false) {
    const row = (
      await client.query<Row>(
        `SELECT document,secrets FROM v2_authoring.ai_settings WHERE workspace_id=$1${lock ? " FOR UPDATE" : ""}`,
        [workspace],
      )
    ).rows[0];
    const settings = structuredClone(
      row?.document ?? createAiSettingsEngine(this.env).read(workspace),
    );
    if (settings.workspaceId !== workspace) throw Error("ai_settings_scope");
    for (const key of settings.keys)
      if (key.source === "environment") {
        key.configured = !!this.env.OPENROUTER_API_KEY?.trim();
        key.masked = key.configured ? "••••••••" : "미설정";
      }
    return { settings, encrypted: row?.secrets ?? {} };
  }
  async read(scope: WorkspaceScope) {
    return transaction(this.pool, async (client) => {
      await onboardingOwner(client, scope.actorId, scope.workspaceId);
      const { settings } = await this.load(client, scope.workspaceId);
      return {
        settings,
        executionEnabled: this.env.WEBCG_HTML_AI_DISABLED !== "1",
      };
    });
  }
  async change(scope: WorkspaceScope, revision: number, command: unknown) {
    return transaction(this.pool, async (client) => {
      await onboardingOwner(client, scope.actorId, scope.workspaceId);
      // Orders the first write as well as subsequent row updates across API processes.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [JSON.stringify(["ai-settings", scope.workspaceId])],
      );
      const { settings, encrypted } = await this.load(
        client,
        scope.workspaceId,
        true,
      );
      const secrets = new Map<string, string>();
      const engine = createAiSettingsEngine(this.env, { settings, secrets });
      const next = engine.change(scope.workspaceId, revision, command);
      if (next.models.length > 100 || next.keys.length > 100)
        throw new ApiError(400, "invalid_request");
      for (const [id, secret] of secrets)
        encrypted[id] = this.cipher.encrypt(secret, scope.workspaceId, id);
      for (const key of next.keys)
        if (key.source === "session") key.source = "encrypted";
      for (const id of Object.keys(encrypted))
        if (!next.keys.some((k) => k.id === id)) delete encrypted[id];
      await client.query(
        "INSERT INTO v2_authoring.ai_settings(workspace_id,document,secrets) VALUES($1,$2::jsonb,$3::jsonb) ON CONFLICT(workspace_id) DO UPDATE SET document=excluded.document,secrets=excluded.secrets,updated_at=now()",
        [scope.workspaceId, JSON.stringify(next), JSON.stringify(encrypted)],
      );
      const auditKey = randomUUID();
      await client.query(
        "INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES($1,$2,'ai.settings',$3,$4,$5::jsonb)",
        [
          scope.workspaceId,
          scope.actorId,
          auditKey,
          `revision:${settings.revision}`,
          JSON.stringify({
            workspaceId: scope.workspaceId,
            revision: next.revision,
          }),
        ],
      );
      await client.query(
        "INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections) VALUES($1,$2,'ai.settings',$3,$1,$4,$5,ARRAY['ai.settings'])",
        [
          scope.workspaceId,
          scope.actorId,
          auditKey,
          settings.revision,
          next.revision,
        ],
      );
      return {
        settings: next,
        executionEnabled: this.env.WEBCG_HTML_AI_DISABLED !== "1",
      };
    });
  }
  async config(
    workspace: string,
    feature: AiFeatureId,
    connection?: PoolClient,
  ) {
    const read = async (client: PoolClient) => {
      const { settings } = await this.load(client, workspace);
      // Config checks availability without decrypting any secrets.
      const engine = createAiSettingsEngine(this.env, {
        settings,
        secrets: new Map(
          settings.keys
            .filter((k) => k.configured && k.source === "encrypted")
            .map((k) => [k.id, "configured"]),
        ),
      });
      const result = engine.config(workspace, feature);
      const models = result.models.map(({ id, label, configured }) => ({
        id,
        label,
        configured,
      }));
      const enabled = models.some((m) => m.configured);
      const defaultModelId =
        enabled &&
        models.some((m) => m.id === result.defaultModelId && m.configured)
          ? result.defaultModelId
          : "";
      return { enabled, defaultModelId, models };
    };
    return connection ? read(connection) : transaction(this.pool, read);
  }
  async generate(
    workspace: string,
    feature: AiFeatureId,
    input: Parameters<ReturnType<typeof createAiGateway>["generate"]>[0],
    signal: AbortSignal,
    reportUsage?: Parameters<ReturnType<typeof createAiGateway>["generate"]>[3],
  ) {
    const selected = await transaction(this.pool, async (client) => {
      const { settings, encrypted } = await this.load(client, workspace);
      const model = settings.models.find((m) => m.id === input.modelId);
      const key = settings.keys.find((k) => k.id === model?.keyId);
      const secrets = new Map<string, string>();
      const encryptedSecret = key ? encrypted[key.id] : undefined;
      if (key?.source === "encrypted" && encryptedSecret)
        secrets.set(
          key.id,
          this.cipher.decrypt(encryptedSecret, workspace, key.id),
        );
      return createAiSettingsEngine(this.env, { settings, secrets }).resolve(
        workspace,
        feature,
        input.modelId,
      );
    });
    return createAiGateway(
      { ...this.env, [selected.envName]: selected.secret },
      this.fetcher,
    ).generate(
      { ...input, modelId: selected.runtime.id },
      signal,
      selected.maxOutputTokens,
      reportUsage,
    );
  }
}
export function registerAiSettings(
  app: FastifyInstance,
  service?: AiSettingsService,
) {
  const base = "/api/v2/workspaces/:workspaceId/ai/settings";
  const scope = (actorId: string, params: unknown) => ({
    actorId,
    workspaceId: z.object({ workspaceId: resourceId }).parse(params)
      .workspaceId,
  });
  app.get(base, async (request) => {
    if (!service) throw new ApiError(503, "temporarily_unavailable");
    return service.read(scope(request.actorId, request.params));
  });
  app.post(base, async (request) => {
    if (!service) throw new ApiError(503, "temporarily_unavailable");
    const body = z
      .strictObject({
        revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
        command: aiCommandSchema,
      })
      .parse(request.body);
    try {
      return await service.change(
        scope(request.actorId, request.params),
        body.revision,
        body.command,
      );
    } catch (error) {
      if (error instanceof AiSettingsError)
        throw new ApiError(
          error.status === 409 ? 409 : 400,
          error.status === 409 ? "revision_conflict" : "invalid_request",
        );
      throw error;
    }
  });
}
