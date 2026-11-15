import { randomBytes } from "node:crypto";
import {
  buildPlayoutMonitorSummary,
  canonicalJson,
  changeOutputBindingSchema,
  type OutputClient,
  outputClientAccessSchema,
  outputClientLaunchReceiptSchema,
  outputClientLaunchSchema,
  outputClientListQuerySchema,
  outputClientPageSchema,
  outputClientReceiptSchema,
  outputClientRevisionRequestSchema,
  outputClientSchema,
  outputClientStatusSchema,
  outputDiscoveryPageSchema,
  outputDiscoveryQuerySchema,
  playoutExecutionSessionSchema,
  registerOutputClientSchema,
  storedPlayoutProjectSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { sha256 } from "./asset-files";
import { transaction } from "./db";
import { resourceId } from "./drafts";
import { ApiError } from "./errors";
import {
  authenticateOutputClient,
  checkedOutputClient,
  type OutputClientRow,
  outputClientMember,
} from "./output-client-authority";
import { readPlayoutProjectObservation } from "./playout-monitor";
import { playoutProjectSummary } from "./playout-projects";
import type { PlayoutSessionStore } from "./playout-sessions";
import { authorize, type WorkspaceScope } from "./workspaces";

const grantTtl = 30 * 24 * 60 * 60 * 1000;
const digest = (value: string) => sha256(Buffer.from(value));
const credential = () => randomBytes(32).toString("base64url");
const checked = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error("output_projection_integrity");
  return result.data;
};

/** Output client grants never authenticate ordinary authoring/controller routes. */
export class OutputClientStore {
  constructor(private readonly pool: Pool) {}
  private async row(
    client: PoolClient,
    scope: WorkspaceScope,
    id: string,
    lock = "SHARE",
  ) {
    const row = (
      await client.query<OutputClientRow>(
        `SELECT * FROM v2_authoring.output_clients WHERE workspace_id=$1 AND id=$2 FOR ${lock}`,
        [scope.workspaceId, id],
      )
    ).rows[0];
    if (!row) throw new ApiError(404, "not_found");
    return { row, client: checkedOutputClient(row) };
  }
  private authenticated(
    client: PoolClient,
    token: string,
    lock: "SHARE" | "UPDATE" = "SHARE",
  ) {
    return authenticateOutputClient(client, token, lock);
  }
  private async save(client: PoolClient, value: OutputClient) {
    await client.query(
      "UPDATE v2_authoring.output_clients SET document=$3::jsonb,session_id=$4 WHERE workspace_id=$1 AND id=$2",
      [
        value.workspaceId,
        value.id,
        JSON.stringify(outputClientSchema.parse(value)),
        value.binding?.sessionId ?? null,
      ],
    );
  }
  private async fence(client: PoolClient, value: OutputClient) {
    await client.query(
      "UPDATE v2_authoring.playout_renderer_bootstraps SET consumed=true WHERE workspace_id=$1 AND output_client_id=$2",
      [value.workspaceId, value.id],
    );
    await client.query(
      "UPDATE v2_authoring.playout_renderer_credentials SET revoked=true WHERE workspace_id=$1 AND output_client_id=$2",
      [value.workspaceId, value.id],
    );
  }
  private async audit(
    client: PoolClient,
    scope: WorkspaceScope,
    before: number | null,
    value: OutputClient,
    action: string,
  ) {
    // Audit rows require an operation receipt. The receipt contains metadata
    // only: neither initial nor rotated access keys are persisted here.
    await client.query(
      "INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES($1,$2,$3,$4,$5,$6::jsonb)",
      [
        scope.workspaceId,
        scope.actorId,
        action,
        `${value.id}:${value.revision}`,
        digest(canonicalJson({ before, value })),
        JSON.stringify({ client: value, credential: null }),
      ],
    );
    await client.query(
      "INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
      [
        scope.workspaceId,
        scope.actorId,
        action,
        `${value.id}:${value.revision}`,
        value.id,
        before,
        value.revision,
        ["output-client"],
      ],
    );
  }
  register(scope: WorkspaceScope, value: unknown) {
    const request = registerOutputClientSchema.parse(value);
    return transaction(this.pool, async (client) => {
      const authority = await outputClientMember(
        client,
        scope.workspaceId,
        scope.actorId,
      );
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [canonicalJson([scope.workspaceId, "output-client", request.id])],
      );
      const prior = (
        await client.query<OutputClientRow>(
          "SELECT * FROM v2_authoring.output_clients WHERE workspace_id=$1 AND id=$2",
          [scope.workspaceId, request.id],
        )
      ).rows[0];
      const hash = digest(canonicalJson({ actorId: scope.actorId, request }));
      if (prior) {
        if (prior.creation_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        return outputClientReceiptSchema.parse({
          client: checkedOutputClient(prior),
          credential: null,
        });
      }
      const token = credential();
      const record = outputClientSchema.parse({
        ...request,
        workspaceId: scope.workspaceId,
        ownerActorId: scope.actorId,
        revision: 1,
        revoked: false,
        expiresAtMs: Date.now() + grantTtl,
        binding: null,
      });
      await client.query(
        "INSERT INTO v2_authoring.output_clients(workspace_id,id,owner_actor_id,authority_revision,token_hash,creation_hash,document) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)",
        [
          scope.workspaceId,
          request.id,
          scope.actorId,
          authority,
          digest(token),
          hash,
          JSON.stringify(record),
        ],
      );
      await this.audit(client, scope, null, record, "output-client.register");
      return outputClientReceiptSchema.parse({
        client: record,
        credential: token,
      });
    });
  }
  list(scope: WorkspaceScope, value: unknown) {
    const query = outputClientListQuerySchema.parse(value);
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const rows = await client.query<OutputClientRow>(
        'SELECT * FROM v2_authoring.output_clients WHERE workspace_id=$1 AND ($2::text IS NULL OR id COLLATE "C">$2) ORDER BY id COLLATE "C" LIMIT $3',
        [scope.workspaceId, query.after ?? null, query.limit + 1],
      );
      const items = rows.rows.slice(0, query.limit).map(checkedOutputClient);
      return outputClientPageSchema.parse({
        items,
        nextCursor:
          rows.rows.length > query.limit ? (items.at(-1)?.id ?? null) : null,
      });
    });
  }
  get(scope: WorkspaceScope, id: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      return (await this.row(client, scope, id)).client;
    });
  }
  change(scope: WorkspaceScope, id: string, value: unknown, revoke: boolean) {
    const request = outputClientRevisionRequestSchema.parse(value);
    return transaction(this.pool, async (client) => {
      const authority = await outputClientMember(
        client,
        scope.workspaceId,
        scope.actorId,
      );
      const before = (await this.row(client, scope, id, "UPDATE")).client;
      if (before.ownerActorId !== scope.actorId)
        throw new ApiError(403, "forbidden");
      if (before.revision !== request.expectedRevision)
        throw new ApiError(409, "revision_conflict", before.revision);
      if (!revoke && (before.revoked || before.binding))
        throw new ApiError(409, "output_client_busy");
      const token = revoke ? null : credential();
      const record = {
        ...before,
        revision: before.revision + 1,
        revoked: revoke,
        ...(revoke ? {} : { expiresAtMs: Date.now() + grantTtl }),
      };
      await this.fence(client, before);
      await this.save(client, record);
      if (token)
        await client.query(
          "UPDATE v2_authoring.output_clients SET token_hash=$3,authority_revision=$4 WHERE workspace_id=$1 AND id=$2",
          [scope.workspaceId, id, digest(token), authority],
        );
      await this.audit(
        client,
        scope,
        before.revision,
        record,
        revoke ? "output-client.revoke" : "output-client.rotate",
      );
      return outputClientReceiptSchema.parse({
        client: record,
        credential: token,
      });
    });
  }
  private async bind(
    client: PoolClient,
    scope: WorkspaceScope,
    before: OutputClient,
    value: unknown,
  ) {
    const request = changeOutputBindingSchema.parse(value);
    if (before.revoked || before.expiresAtMs <= Date.now())
      throw new ApiError(401, "unauthenticated");
    if (before.revision !== request.expectedRevision)
      throw new ApiError(409, "revision_conflict", before.revision);
    if (before.binding) {
      const old = (
        await client.query<{ document: unknown }>(
          "SELECT document FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND id=$2 FOR SHARE",
          [scope.workspaceId, before.binding.sessionId],
        )
      ).rows[0];
      if (!old) throw new Error("output_binding_integrity");
      const session = checked(playoutExecutionSessionSchema, old.document);
      if (
        session.pendingCommandId ||
        session.observed.snapshot.layers.length ||
        session.desired.snapshot.layers.length ||
        session.reconciliationRequired
      )
        throw new ApiError(409, "output_client_busy");
    }
    let binding: OutputClient["binding"] = null;
    if (request.binding) {
      if (!before.outlets.includes(request.binding.outlet))
        throw new ApiError(403, "forbidden");
      const row = (
        await client.query<{ document: unknown }>(
          "SELECT document FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2 FOR SHARE",
          [scope.workspaceId, request.binding.projectId],
        )
      ).rows[0];
      if (!row) throw new ApiError(404, "not_found");
      const project = checked(storedPlayoutProjectSchema, row.document);
      if (
        project.workspaceId !== scope.workspaceId ||
        project.id !== request.binding.projectId
      )
        throw new Error("output_project_integrity");
      if (
        project.outlet !== request.binding.outlet ||
        project.schemaVersion !== 2
      )
        throw new ApiError(422, "output_binding_mismatch");
      const rowSession = (
        await client.query<{ document: unknown }>(
          "SELECT document FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND id=$2 AND project_id=$3 AND profile=$4 AND NOT retired FOR SHARE",
          [
            scope.workspaceId,
            request.binding.sessionId,
            project.id,
            request.binding.profile,
          ],
        )
      ).rows[0];
      if (!rowSession) throw new ApiError(422, "output_binding_mismatch");
      const session = checked(
        playoutExecutionSessionSchema,
        rowSession.document,
      );
      if (
        session.identity.workspaceId !== scope.workspaceId ||
        session.identity.projectId !== project.id ||
        session.identity.sessionId !== request.binding.sessionId ||
        session.identity.profile !== request.binding.profile
      )
        throw new Error("output_binding_integrity");
      binding = { ...request.binding, projectRevision: project.revision };
    }
    const record = { ...before, revision: before.revision + 1, binding };
    await this.fence(client, before);
    await this.save(client, record);
    await this.audit(
      client,
      scope,
      before.revision,
      record,
      "output-client.bind",
    );
    return record;
  }
  bindUser(scope: WorkspaceScope, id: string, value: unknown) {
    return transaction(this.pool, async (client) => {
      await outputClientMember(client, scope.workspaceId, scope.actorId);
      const before = (await this.row(client, scope, id, "UPDATE")).client;
      if (before.ownerActorId !== scope.actorId)
        throw new ApiError(403, "forbidden");
      return this.bind(client, scope, before, value);
    });
  }
  bindExternal(token: string, value: unknown) {
    return transaction(this.pool, async (client) => {
      const auth = await this.authenticated(client, token, "UPDATE");
      return this.bind(client, auth.scope, auth.client, value);
    });
  }
  access(token: string) {
    return transaction(this.pool, async (client) => {
      const auth = await this.authenticated(client, token);
      const row = (
        await client.query<{ name: string | null }>(
          "SELECT name FROM v2_authoring.workspaces WHERE id=$1",
          [auth.scope.workspaceId],
        )
      ).rows[0];
      return outputClientAccessSchema.parse({
        client: auth.client,
        rendererGeneration: await this.rendererGeneration(client, auth.client),
        workspace: { id: auth.scope.workspaceId, name: row?.name ?? null },
      });
    });
  }
  private async rendererGeneration(client: PoolClient, record: OutputClient) {
    if (!record.binding) return 0;
    const row = (
      await client.query<{ document: unknown }>(
        "SELECT document FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND id=$2 AND project_id=$3 AND profile=$4",
        [
          record.workspaceId,
          record.binding.sessionId,
          record.binding.projectId,
          record.binding.profile,
        ],
      )
    ).rows[0];
    if (!row) throw new Error("output_binding_integrity");
    const session = checked(playoutExecutionSessionSchema, row.document);
    return session.renderer?.generation ?? 0;
  }
  status(scope: WorkspaceScope, id: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      const record = (await this.row(client, scope, id)).client;
      return outputClientStatusSchema.parse({
        client: record,
        rendererGeneration: await this.rendererGeneration(client, record),
      });
    });
  }
  private async discover(
    client: PoolClient,
    scope: WorkspaceScope,
    value: unknown,
    outlets?: OutputClient["outlets"],
  ) {
    const query = outputDiscoveryQuerySchema.parse(value);
    if (outlets && !outlets.includes(query.outlet))
      throw new ApiError(403, "forbidden");
    const rows = await client.query<{ document: unknown }>(
      `SELECT document FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND document->>'outlet'=$2
       AND ($3::text IS NULL OR id COLLATE "C">$3) AND ($4::text IS NULL OR strpos(lower(document->>'title'),lower($4))>0)
       ORDER BY id COLLATE "C" LIMIT $5`,
      [
        scope.workspaceId,
        query.outlet,
        query.after ?? null,
        query.q ?? null,
        query.limit + 1,
      ],
    );
    const projects = rows.rows.map((row) =>
      checked(storedPlayoutProjectSchema, row.document),
    );
    const observations = await Promise.all(
      projects.map((project) =>
        readPlayoutProjectObservation(client, scope.workspaceId, project.id),
      ),
    );
    const now = Number(
      (
        await client.query<{ ms: string }>(
          "SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS ms",
        )
      ).rows[0]?.ms,
    );
    const items = projects.slice(0, query.limit).map((project, index) => {
      if (
        project.workspaceId !== scope.workspaceId ||
        project.outlet !== query.outlet
      )
        throw new Error("output_discovery_integrity");
      const observed = observations[index];
      const execution = observed
        ? buildPlayoutMonitorSummary({
            ...observed,
            serverNowMs: now,
            rendererAuthorized: Number(observed.rendererValidUntilMs) > now,
          })
        : null;
      return {
        project: playoutProjectSummary(project),
        conversionRequired: project.schemaVersion === 1,
        execution,
      };
    });
    return checked(outputDiscoveryPageSchema, {
      workspaceId: scope.workspaceId,
      outlet: query.outlet,
      items,
      nextCursor:
        rows.rows.length > query.limit
          ? (items.at(-1)?.project.id ?? null)
          : null,
    });
  }
  discoverUser(scope: WorkspaceScope, value: unknown) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      return this.discover(client, scope, value);
    });
  }
  discoverExternal(token: string, value: unknown) {
    return transaction(this.pool, async (client) => {
      const auth = await this.authenticated(client, token);
      return this.discover(client, auth.scope, value, auth.client.outlets);
    });
  }
}

export function registerOutputClientRoutes(
  app: FastifyInstance,
  pool: Pool,
  sessions: PlayoutSessionStore,
  rendererAddress?: string,
) {
  const store = new OutputClientStore(pool);
  const base = "/api/v2/workspaces/:workspaceId/output-clients";
  const params = z.strictObject({
    workspaceId: resourceId,
    clientId: resourceId,
  });
  const scopeOf = (request: { actorId: string; params: unknown }) => {
    const p = params.parse(request.params);
    return {
      scope: { workspaceId: p.workspaceId, actorId: request.actorId },
      id: p.clientId,
    };
  };
  app.get(base, (request) =>
    store.list(
      {
        workspaceId: z
          .strictObject({ workspaceId: resourceId })
          .parse(request.params).workspaceId,
        actorId: request.actorId,
      },
      request.query,
    ),
  );
  app.post(base, (request) =>
    store.register(
      {
        workspaceId: z
          .strictObject({ workspaceId: resourceId })
          .parse(request.params).workspaceId,
        actorId: request.actorId,
      },
      request.body,
    ),
  );
  app.get(`${base}/:clientId`, (request) => {
    const { scope, id } = scopeOf(request);
    return store.get(scope, id);
  });
  app.get(`${base}/:clientId/status`, (request) => {
    const { scope, id } = scopeOf(request);
    return store.status(scope, id);
  });
  app.put(`${base}/:clientId/binding`, (request) => {
    const { scope, id } = scopeOf(request);
    return store.bindUser(scope, id, request.body);
  });
  for (const action of ["rotate", "revoke"] as const)
    app.post(`${base}/:clientId/${action}`, (request) => {
      const { scope, id } = scopeOf(request);
      return store.change(scope, id, request.body, action === "revoke");
    });
  const launch = async (record: OutputClient, value: unknown) => {
    if (!rendererAddress)
      throw new ApiError(503, "output_renderer_address_missing");
    let url: URL;
    try {
      url = new URL(rendererAddress);
    } catch {
      throw new ApiError(503, "output_renderer_address_missing");
    }
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new ApiError(503, "output_renderer_address_missing");
    const request = outputClientLaunchSchema.parse(value);
    const result = await sessions.bootstrapOutputClient(record, request);
    url.searchParams.set("output", "program");
    url.hash = new URLSearchParams({
      bootstrap: result.bootstrapToken,
    }).toString();
    return outputClientLaunchReceiptSchema.parse({
      clientId: record.id,
      bindingRevision: record.revision,
      rendererUrl: url.href,
      expiresAtMs: result.expiresAtMs,
    });
  };
  app.post(`${base}/:clientId/renderer-bootstrap`, async (request) => {
    const { scope, id } = scopeOf(request);
    const record = await store.get(scope, id);
    if (record.ownerActorId !== scope.actorId)
      throw new ApiError(403, "forbidden");
    return launch(record, request.body);
  });
  const external = "/api/v2/output-client";
  const auth = { config: { outputClientAuth: true } };
  const tokenOf = (request: { headers: { authorization?: string } }) => {
    const value = request.headers.authorization;
    if (!value || !/^Bearer [A-Za-z0-9_-]{43}$/.test(value))
      throw new ApiError(401, "unauthenticated");
    return value.slice(7);
  };
  app.get(`${external}/access`, auth, (request) =>
    store.access(tokenOf(request)),
  );
  app.get(`${external}/projects`, auth, (request) =>
    store.discoverExternal(tokenOf(request), request.query),
  );
  app.get(
    `${external}/binding`,
    auth,
    async (request) => (await store.access(tokenOf(request))).client,
  );
  app.put(`${external}/binding`, auth, (request) =>
    store.bindExternal(tokenOf(request), request.body),
  );
  app.post(`${external}/renderer-bootstrap`, auth, async (request) =>
    launch((await store.access(tokenOf(request))).client, request.body),
  );
  app.get("/api/v2/workspaces/:workspaceId/output-projects", (request) =>
    store.discoverUser(
      {
        workspaceId: z
          .strictObject({ workspaceId: resourceId })
          .parse(request.params).workspaceId,
        actorId: request.actorId,
      },
      request.query,
    ),
  );
  return store;
}
