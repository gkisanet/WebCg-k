import { AsyncLocalStorage } from "node:async_hooks";
import {
  operationPreparationActionSchema,
  operationPreparationIdSchema,
  sessionAccessSchema,
} from "@webcg/contracts";
import { z } from "zod";
import type { McpConfig } from "./config";
import { type Credential, readCredential } from "./credentials";
import { McpFailure } from "./errors";
import type { Toolset } from "./toolsets";

export async function readJson(
  response: Response,
  limit = 32 * 1024 * 1024,
): Promise<unknown> {
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw new McpFailure("response_too_large");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new McpFailure("invalid_response");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new McpFailure("response_too_large");
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export class WebCgApi {
  readonly config: McpConfig & { toolset: Toolset };
  private actorId?: string;
  private readonly requestSessions = new AsyncLocalStorage<
    Map<string, Promise<z.infer<typeof sessionAccessSchema>>>
  >();
  constructor(
    config: McpConfig,
    private readonly fetcher: typeof fetch = fetch,
    private readonly credentials: () => Promise<Credential> = () =>
      readCredential(this.config),
  ) {
    this.config = { ...config, toolset: config.toolset ?? "full" };
  }

  /** Share session pages only within one tool call, never across user requests. */
  withRequest<T>(run: () => Promise<T>): Promise<T> {
    return this.requestSessions.run(new Map(), run);
  }

  private async request(
    path: string,
    token: string,
    signal?: AbortSignal,
    write?: { method: "POST" | "PUT"; key: string; body: unknown },
  ) {
    try {
      const response = await this.fetcher(
        new URL(path, this.config.apiOrigin),
        {
          method: write?.method ?? "GET",
          ...(write ? { body: JSON.stringify(write.body) } : {}),
          redirect: "error",
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json",
            ...(write
              ? {
                  "content-type": "application/json",
                  "idempotency-key": write.key,
                }
              : {}),
          },
          signal: AbortSignal.any([
            AbortSignal.timeout(10000),
            ...(signal ? [signal] : []),
          ]),
        },
      );
      if (!response.ok) {
        const errorBody = await readJson(response, 8192).catch(() => null);
        const safeError = z
          .object({
            error: z.object({
              code: z.enum([
                "playout_session_busy",
                "playout_lease_fenced",
                "playout_lease_expired",
                "playout_lease_busy",
                "playout_renderer_fenced",
                "playout_renderer_not_ready",
                "playout_progress_conflict",
                "playout_command_expired",
                "playout_reconciliation_required",
                "playout_preparation_changed",
                "timeline_invalid",
                "assignee_unavailable",
                "automation_busy",
                "automation_alert_inactive",
                "automation_alert_update_required",
                "automation_fenced",
                "usage_invalid",
                "publication_missing",
                "invalid_request",
                "idempotency_conflict",
                "operation_result_changed",
                "operation_preparation_busy",
                "identity_conflict",
                "revision_conflict",
                "already_exists",
                "invalid_asset",
                "asset_unavailable",
                "payload_too_large",
                "html_validation_required",
                "html_validation_stale",
                "html_validation_failed",
                "html_validation_busy",
              ]),
              currentRevision: z
                .number()
                .int()
                .positive()
                .max(Number.MAX_SAFE_INTEGER)
                .optional(),
            }),
          })
          .safeParse(errorBody);
        if (
          safeError.success &&
          response.status >= 400 &&
          response.status < 500
        )
          throw new McpFailure(
            safeError.data.error.code,
            safeError.data.error.currentRevision,
          );
        if (write && response.status >= 500)
          throw new McpFailure("write_outcome_unknown");
        const code = (
          {
            400: "invalid_request",
            401: "login_required",
            403: "forbidden",
            404: "not_found",
            409: "revision_conflict",
            413: "payload_too_large",
            422: "invalid_request",
            429: "rate_limited",
          } as Record<number, string>
        )[response.status];
        throw new McpFailure(code ?? "api_unavailable");
      }
      return await readJson(response);
    } catch (error) {
      if (error instanceof McpFailure) {
        if (
          write &&
          (error.code === "response_too_large" ||
            error.code === "invalid_response")
        )
          throw new McpFailure("write_outcome_unknown");
        throw error;
      }
      throw new McpFailure(
        write
          ? "write_outcome_unknown"
          : signal?.aborted
            ? "cancelled"
            : "api_unavailable",
      );
    }
  }

  private async session(after?: string, signal?: AbortSignal) {
    const credential = await this.credentials();
    const sessions = this.requestSessions.getStore();
    const key = JSON.stringify([
      credential.actorId,
      credential.accessToken,
      after ?? null,
    ]);
    let pending = sessions?.get(key);
    if (!pending) {
      pending = this.loadSession(credential, after, signal);
      sessions?.set(key, pending);
    }
    return { credential, session: await pending };
  }

  private async loadSession(
    credential: Credential,
    after?: string,
    signal?: AbortSignal,
  ) {
    const suffix = after ? `?${new URLSearchParams({ after })}` : "";
    const session = sessionAccessSchema.parse(
      await this.request(
        `/api/v2/session${suffix}`,
        credential.accessToken,
        signal,
      ),
    );
    if (
      this.config.expectedActorId &&
      session.actorId !== this.config.expectedActorId
    )
      throw new McpFailure("account_mismatch");
    if (
      session.actorId !== credential.actorId ||
      (this.actorId && this.actorId !== session.actorId)
    )
      throw new McpFailure("account_changed_restart_required");
    this.actorId = session.actorId;
    return session;
  }

  async context(after?: string, signal?: AbortSignal) {
    const { session } = await this.session(after, signal);
    return {
      ...session,
      workspaces: session.workspaces.filter((workspace) =>
        this.config.workspaceIds.includes(workspace.id),
      ),
    };
  }

  /** Resolve from current membership, never from a cached grant or an arbitrary first page. */
  async resolveWorkspace(signal?: AbortSignal): Promise<string> {
    const preferred = this.config.defaultWorkspaceId;
    const found = new Set<string>();
    const cursors = new Set<string>();
    let after: string | undefined;
    for (let page = 0; page < 100; page++) {
      const context = await this.context(after, signal);
      for (const workspace of context.workspaces) {
        if (!workspace.capabilities.includes("draft.read")) continue;
        found.add(workspace.id);
        if (workspace.id === preferred) return preferred;
      }
      if (!preferred && found.size > 1)
        throw new McpFailure("workspace_selection_required");
      if (!context.nextCursor) {
        if (preferred) throw new McpFailure("default_workspace_unavailable");
        const only = [...found][0];
        if (!only) throw new McpFailure("workspace_unavailable");
        return only;
      }
      if (cursors.has(context.nextCursor))
        throw new McpFailure("invalid_response");
      cursors.add(context.nextCursor);
      after = context.nextCursor;
    }
    throw new McpFailure("workspace_selection_required");
  }

  async get(
    workspaceId: string,
    segments: string[],
    query: Record<string, string | number | undefined> = {},
    signal?: AbortSignal,
  ) {
    if (!this.config.workspaceIds.includes(workspaceId))
      throw new McpFailure("workspace_not_allowed");
    const { credential } = await this.session(undefined, signal);
    const params = new URLSearchParams(
      Object.entries(query).flatMap(([key, value]) =>
        value === undefined ? [] : [[key, String(value)]],
      ),
    );
    const path = ["api", "v2", "workspaces", workspaceId, ...segments]
      .map(encodeURIComponent)
      .join("/");
    return this.request(
      `/${path}${params.size ? `?${params}` : ""}`,
      credential.accessToken,
      signal,
    );
  }

  /** Preparation only: the demo cannot create a session or issue output commands. */
  async prepareDemo(
    workspaceId: string,
    action: "grid" | "publish" | "time-plan",
    id: string,
    key: string,
    body: unknown,
    signal?: AbortSignal,
  ) {
    if (!this.config.workspaceIds.includes(workspaceId))
      throw new McpFailure("workspace_not_allowed");
    const { credential } = await this.session(undefined, signal);
    const segments =
      action === "grid"
        ? ["catalog", "grid"]
        : action === "publish"
          ? ["catalog", "html", id, "publications"]
          : ["playout-projects", id, "commands"];
    const path = ["api", "v2", "workspaces", workspaceId, ...segments]
      .map(encodeURIComponent)
      .join("/");
    return this.request(`/${path}`, credential.accessToken, signal, {
      method: "POST",
      key,
      body,
    });
  }

  /** Fixed result-preparation endpoints. The UUID in the URL is the replay identity. */
  async prepareResult(
    workspaceId: string,
    action: string,
    key: string,
    id: string,
    cancel = false,
    signal?: AbortSignal,
  ) {
    if (!this.config.workspaceIds.includes(workspaceId))
      throw new McpFailure("workspace_not_allowed");
    operationPreparationActionSchema.parse(action);
    id = operationPreparationIdSchema.parse(id).toLowerCase();
    const { credential } = await this.session(undefined, signal);
    const path = [
      "api",
      "v2",
      "workspaces",
      workspaceId,
      "operations",
      action,
      key,
      "result",
      "preparations",
      id,
      ...(cancel ? ["cancel"] : []),
    ]
      .map(encodeURIComponent)
      .join("/");
    return this.request(`/${path}`, credential.accessToken, signal, {
      method: "POST",
      key: id,
      body: {},
    });
  }

  /** Fixed preparation endpoints; never accepts output commands or arbitrary paths. */
  async automation(
    workspaceId: string,
    action: "recipe" | "start" | "resume" | "alert",
    id: string,
    key: string,
    body: unknown,
    signal?: AbortSignal,
  ) {
    if (!this.config.workspaceIds.includes(workspaceId))
      throw new McpFailure("workspace_not_allowed");
    const { credential } = await this.session(undefined, signal);
    const segments =
      action === "alert"
        ? ["alerts"]
        : action === "recipe"
          ? ["recipes"]
          : action === "start"
            ? ["runs"]
            : ["runs", id, "resume"];
    const path = [
      "api",
      "v2",
      "workspaces",
      workspaceId,
      "automation",
      ...segments,
    ]
      .map(encodeURIComponent)
      .join("/");
    try {
      return await this.request(`/${path}`, credential.accessToken, signal, {
        method: "POST",
        key,
        body,
      });
    } catch (error) {
      if (error instanceof McpFailure && error.code === "write_outcome_unknown")
        throw new McpFailure(
          action === "alert"
            ? "alert_outcome_unknown"
            : action === "recipe"
              ? "recipe_outcome_unknown"
              : "automation_outcome_unknown",
        );
      throw error;
    }
  }

  /** Operator-configured rehearsal destinations only; credentials never reach the model. */
  workflowProject(workspaceId: string, workflowId: string) {
    if (!this.config.workflowRendererOrigin)
      throw new McpFailure("workflow_rehearsal_not_enabled");
    if (!this.config.workspaceIds.includes(workspaceId))
      throw new McpFailure("workspace_not_allowed");
    // The workflow can control only its newly created, deterministic project.
    if (!z.string().uuid().safeParse(workflowId).success)
      throw new McpFailure("invalid_request");
    return new WebCgApi(
      {
        ...this.config,
        rehearsalProjects: [
          { workspaceId, projectId: `${workflowId}-project` },
        ],
      },
      this.fetcher,
      this.credentials,
    );
  }

  async workflowBootstrap(
    workspaceId: string,
    projectId: string,
    sessionId: string,
    body: { controllerId: string; epoch: number },
    signal?: AbortSignal,
  ) {
    this.assertRehearsalProject(workspaceId, projectId);
    if (!this.config.workflowRendererOrigin)
      throw new McpFailure("workflow_rehearsal_not_enabled");
    const { credential } = await this.session(undefined, signal);
    const path = [
      "api",
      "v2",
      "workspaces",
      workspaceId,
      "playout-projects",
      projectId,
      "sessions",
      sessionId,
      "renderer-bootstrap",
    ]
      .map(encodeURIComponent)
      .join("/");
    return z
      .object({
        bootstrapToken: z.string(),
        expiresAtMs: z.number().int().positive().optional(),
      })
      .parse(
        await this.request(`/${path}`, credential.accessToken, signal, {
          method: "POST",
          key: body.controllerId,
          body,
        }),
      );
  }

  assertRehearsalProject(workspaceId: string, projectId: string) {
    if (!this.config.workspaceIds.includes(workspaceId))
      throw new McpFailure("workspace_not_allowed");
    if (
      !this.config.rehearsalProjects?.some(
        (p) => p.workspaceId === workspaceId && p.projectId === projectId,
      )
    )
      throw new McpFailure("rehearsal_project_not_allowed");
  }
  async rehearsal(
    workspaceId: string,
    projectId: string,
    action: "open" | "lease" | "arm" | "prepare" | "execute",
    sessionId: string | undefined,
    key: string,
    body: unknown,
    signal?: AbortSignal,
  ) {
    this.assertRehearsalProject(workspaceId, projectId);
    const { credential } = await this.session(undefined, signal);
    const endpoint = {
      lease: "lease",
      arm: "arm",
      prepare: "output-preparations",
      execute: "commands",
    };
    if (action !== "open" && !sessionId)
      throw new McpFailure("invalid_request");
    const suffix =
      action === "open" ? [] : [sessionId as string, endpoint[action]];
    const path = [
      "api",
      "v2",
      "workspaces",
      workspaceId,
      "playout-projects",
      projectId,
      "sessions",
      ...suffix,
    ]
      .map(encodeURIComponent)
      .join("/");
    try {
      return await this.request(`/${path}`, credential.accessToken, signal, {
        method: "POST",
        key,
        body,
      });
    } catch (error) {
      if (error instanceof McpFailure && error.code === "write_outcome_unknown")
        throw new McpFailure("rehearsal_outcome_unknown");
      throw error;
    }
  }

  async validateHtml(
    workspaceId: string,
    id: string,
    body: {
      requestId: string;
      expectedRevision: number;
      programId: string | null;
    },
    signal?: AbortSignal,
  ) {
    if (!this.config.workspaceIds.includes(workspaceId))
      throw new McpFailure("workspace_not_allowed");
    const { credential } = await this.session(undefined, signal);
    const path = [
      "api",
      "v2",
      "workspaces",
      workspaceId,
      "catalog",
      "html",
      id,
      "validations",
    ]
      .map(encodeURIComponent)
      .join("/");
    return this.request(`/${path}`, credential.accessToken, signal, {
      method: "POST",
      key: body.requestId,
      body,
    });
  }

  /** Fixed HTML draft routes only; the tool never accepts an arbitrary HTTP request. */
  async saveHtml(
    workspaceId: string,
    id: string,
    action: "create" | "update",
    key: string,
    body: unknown,
    signal?: AbortSignal,
  ) {
    if (!this.config.workspaceIds.includes(workspaceId))
      throw new McpFailure("workspace_not_allowed");
    const { credential } = await this.session(undefined, signal);
    const path = [
      "api",
      "v2",
      "workspaces",
      workspaceId,
      "catalog",
      "html",
      ...(action === "update" ? [id] : []),
    ]
      .map(encodeURIComponent)
      .join("/");
    return this.request(`/${path}`, credential.accessToken, signal, {
      method: action === "create" ? "POST" : "PUT",
      key,
      body,
    });
  }
}
