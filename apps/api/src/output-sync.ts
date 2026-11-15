import { randomBytes } from "node:crypto";
import {
  canonicalJson,
  type OutputClient,
  type OutputSyncManifest,
  type OutputSyncScope,
  outputSyncAssetQuerySchema,
  outputSyncDigestSchema,
  outputSyncEventsQuerySchema,
  outputSyncEventsSchema,
  outputSyncGrantRequestSchema,
  outputSyncGrantSchema,
  outputSyncManifestPayload,
  outputSyncManifestQuerySchema,
  outputSyncManifestSchema,
  outputSyncScopeSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { sendAssetDownload } from "./asset-download";
import { type AssetFiles, sha256 } from "./asset-files";
import { checkedAssetRecord, checkedAssetStream } from "./asset-integrity";
import { transaction } from "./db";
import { ApiError } from "./errors";
import { withHttpAbort } from "./http-abort";
import {
  authenticateOutputClient,
  authorizeOutputClientReference,
} from "./output-client-authority";
import {
  outputPreparationBudget,
  storedBytes,
} from "./output-preparation-budget";
import {
  captureOutputSyncManifest,
  outputSyncManifestBytes,
} from "./output-sync-manifest";
import { PlayoutEvents } from "./playout-events";
import { checkedStoredProject } from "./project-integrity";
import { findAccessibleAsset } from "./resource-access";
import { assertResourceActive } from "./resource-lifecycle-state";

const grantTtlMs = 15 * 60 * 1000;
const hash = (value: string) => sha256(Buffer.from(value));
type GrantRow = {
  workspace_id: string;
  client_id: string;
  actor_id: string;
  client_revision: string | number;
  expires_at_ms: string | number;
  token_hash: string;
  scope: unknown;
};
function bindingScope(record: OutputClient): OutputSyncScope {
  const binding = record.binding;
  if (!binding) throw new ApiError(409, "output_client_unbound");
  return outputSyncScopeSchema.parse({
    workspaceId: record.workspaceId,
    clientId: record.id,
    bindingRevision: record.revision,
    projectId: binding.projectId,
    sessionId: binding.sessionId,
    profile: binding.profile,
  });
}
async function activeBinding(client: PoolClient, scope: OutputSyncScope) {
  await assertResourceActive(
    client,
    scope.workspaceId,
    "project",
    scope.projectId,
  );
  const result = await client.query(
    "SELECT 1 FROM v2_authoring.playout_sessions WHERE workspace_id=$1 AND id=$2 AND project_id=$3 AND profile=$4 AND NOT retired",
    [scope.workspaceId, scope.sessionId, scope.projectId, scope.profile],
  );
  if (!result.rowCount) throw new ApiError(401, "unauthenticated");
}

export class OutputSyncStore {
  constructor(
    private readonly pool: Pool,
    private readonly files?: AssetFiles,
  ) {}

  eventScope(token: string) {
    return transaction(
      this.pool,
      async (client) => (await this.authorized(client, token)).scope,
    );
  }

  issue(token: string, value: unknown) {
    const request = outputSyncGrantRequestSchema.parse(value);
    return transaction(this.pool, async (client) => {
      const auth = await authenticateOutputClient(client, token, "UPDATE");
      if (request.expectedBindingRevision !== auth.client.revision)
        throw new ApiError(409, "revision_conflict", auth.client.revision);
      const scope = bindingScope(auth.client);
      await authorizeOutputClientReference(client, {
        workspaceId: scope.workspaceId,
        clientId: scope.clientId,
        revision: scope.bindingRevision,
        actorId: auth.scope.actorId,
        sessionId: scope.sessionId,
      });
      await activeBinding(client, scope);
      const next = randomBytes(32).toString("base64url");
      const expiresAtMs = Math.min(
        Date.now() + grantTtlMs,
        auth.client.expiresAtMs,
      );
      await client.query(
        `INSERT INTO v2_authoring.output_sync_grants(workspace_id,client_id,token_hash,actor_id,client_revision,expires_at_ms,scope)
         VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) ON CONFLICT(workspace_id,client_id) DO UPDATE
         SET token_hash=EXCLUDED.token_hash,actor_id=EXCLUDED.actor_id,client_revision=EXCLUDED.client_revision,
         expires_at_ms=EXCLUDED.expires_at_ms,scope=EXCLUDED.scope`,
        [
          scope.workspaceId,
          scope.clientId,
          hash(next),
          auth.scope.actorId,
          scope.bindingRevision,
          expiresAtMs,
          JSON.stringify(scope),
        ],
      );
      return outputSyncGrantSchema.parse({ token: next, expiresAtMs, scope });
    });
  }

  private async authorized(client: PoolClient, token: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token))
      throw new ApiError(401, "unauthenticated");
    const digest = hash(token);
    const probe = (
      await client.query<GrantRow>(
        "SELECT * FROM v2_authoring.output_sync_grants WHERE token_hash=$1",
        [digest],
      )
    ).rows[0];
    if (!probe) throw new ApiError(401, "unauthenticated");
    const current = await authorizeOutputClientReference(client, {
      workspaceId: probe.workspace_id,
      clientId: probe.client_id,
      actorId: probe.actor_id,
      revision: Number(probe.client_revision),
    });
    // Re-read after membership/client locks: rotation/revocation may have won the race.
    const row = (
      await client.query<GrantRow>(
        "SELECT * FROM v2_authoring.output_sync_grants WHERE workspace_id=$1 AND client_id=$2 FOR SHARE",
        [probe.workspace_id, probe.client_id],
      )
    ).rows[0];
    if (
      !row ||
      row.token_hash !== digest ||
      row.actor_id !== probe.actor_id ||
      !Number.isSafeInteger(Number(row.expires_at_ms)) ||
      Number(row.expires_at_ms) <= Date.now()
    )
      throw new ApiError(401, "unauthenticated");
    const scope = outputSyncScopeSchema.parse(row.scope);
    if (canonicalJson(scope) !== canonicalJson(bindingScope(current.client)))
      throw new ApiError(401, "unauthenticated");
    await activeBinding(client, scope);
    return {
      scope,
      authority: { workspaceId: scope.workspaceId, actorId: row.actor_id },
    };
  }

  private async stored(
    client: PoolClient,
    scope: OutputSyncScope,
    bundleId: string,
  ) {
    const row = (
      await client.query<{ document: unknown; bytes: number }>(
        `SELECT document,octet_length(document::text) AS bytes FROM v2_authoring.output_sync_bundles
       WHERE workspace_id=$1 AND client_id=$2 AND bundle_id=$3`,
        [scope.workspaceId, scope.clientId, bundleId],
      )
    ).rows[0];
    if (!row) throw new ApiError(404, "not_found");
    storedBytes(row.bytes, outputSyncManifestBytes * 2);
    const manifest = outputSyncManifestSchema.parse(row.document);
    if (canonicalJson(manifest.scope) !== canonicalJson(scope))
      throw new ApiError(404, "not_found");
    if (
      manifest.bundleId !== bundleId ||
      hash(outputSyncManifestPayload(manifest)) !== bundleId
    )
      throw Error("output_sync_bundle_integrity");
    return manifest;
  }

  private async assetAuthority(
    client: PoolClient,
    auth: Awaited<ReturnType<OutputSyncStore["authorized"]>>,
    asset: OutputSyncManifest["assets"][number],
  ) {
    const found = await findAccessibleAsset(
      client,
      auth.authority,
      asset.id,
      asset.revision,
      "workspace",
    );
    if (!found) throw new ApiError(403, "forbidden");
    const record = checkedAssetRecord(
      found,
      auth.scope.workspaceId,
      asset.id,
      asset.revision,
    );
    if (
      record.sha256 !== asset.sha256 ||
      record.byteLength !== asset.byteLength ||
      record.kind !== asset.kind ||
      canonicalJson(record.descriptor) !== canonicalJson(asset.descriptor)
    )
      throw Error("output_sync_asset_integrity");
    return record;
  }

  manifest(token: string, value: unknown, signal?: AbortSignal) {
    const query = outputSyncManifestQuerySchema.parse(value);
    const active = AbortSignal.any([
      AbortSignal.timeout(30_000),
      ...(signal ? [signal] : []),
    ]);
    return transaction(this.pool, async (client) => {
      const auth = await this.authorized(client, token);
      let manifest: OutputSyncManifest;
      if (query.bundleId) {
        manifest = await this.stored(client, auth.scope, query.bundleId);
      } else {
        const params = [auth.scope.workspaceId, auth.scope.projectId];
        const size = (
          await client.query<{ bytes: number }>(
            "SELECT octet_length(document::text) AS bytes FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2 FOR SHARE",
            params,
          )
        ).rows[0];
        if (!size) throw new ApiError(404, "not_found");
        storedBytes(size.bytes, outputPreparationBudget.projectBytes);
        const row = (
          await client.query<{ document: unknown; revision: number }>(
            "SELECT document,revision::float8 AS revision FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2",
            params,
          )
        ).rows[0];
        if (!row) throw new ApiError(404, "not_found");
        const project = checkedStoredProject(
          row.document,
          auth.scope.workspaceId,
          auth.scope.projectId,
          row.revision,
        );
        if (project.schemaVersion !== 2)
          throw new ApiError(409, "playout_conversion_required");
        if (
          query.expectedProjectRevision !== undefined &&
          project.revision !== query.expectedProjectRevision
        )
          throw new ApiError(409, "revision_conflict", project.revision);
        manifest = await captureOutputSyncManifest(
          client,
          auth.authority,
          auth.scope,
          project,
          active,
        );
        await client.query(
          `INSERT INTO v2_authoring.output_sync_bundles(workspace_id,client_id,bundle_id,document)
           VALUES($1,$2,$3,$4::jsonb) ON CONFLICT DO NOTHING`,
          [
            auth.scope.workspaceId,
            auth.scope.clientId,
            manifest.bundleId,
            JSON.stringify(manifest),
          ],
        );
        for (const asset of manifest.assets)
          await client.query(
            `INSERT INTO v2_authoring.output_sync_bundle_assets(workspace_id,client_id,bundle_id,asset_id,asset_revision)
           VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
            [
              auth.scope.workspaceId,
              auth.scope.clientId,
              manifest.bundleId,
              asset.id,
              asset.revision,
            ],
          );
      }
      if (
        query.expectedProjectRevision !== undefined &&
        manifest.project.revision !== query.expectedProjectRevision
      )
        throw new ApiError(409, "revision_conflict", manifest.project.revision);
      for (const asset of manifest.assets) {
        active.throwIfAborted();
        await this.assetAuthority(client, auth, asset);
      }
      active.throwIfAborted();
      // Expiry is checked again after potentially expensive materialization, including 304 reads.
      await this.authorized(client, token);
      return manifest;
    });
  }

  async asset(
    token: string,
    digest: string,
    bundleId: string,
    signal: AbortSignal,
  ) {
    const authorize = () =>
      transaction(this.pool, async (client) => {
        const auth = await this.authorized(client, token);
        const manifest = await this.stored(client, auth.scope, bundleId);
        const asset = manifest.assets.find((entry) => entry.sha256 === digest);
        if (!asset) throw new ApiError(404, "not_found");
        const record = await this.assetAuthority(client, auth, asset);
        return { asset, mimeType: record.mimeType };
      });
    const captured = await authorize();
    if (!this.files) throw new ApiError(503, "asset_unavailable");
    // No membership/client locks during file hashing; revoke/CUT can proceed.
    const stream = await checkedAssetStream(
      this.files,
      captured.asset,
      signal,
    ).catch(() => {
      signal.throwIfAborted();
      throw new ApiError(503, "asset_unavailable");
    });
    try {
      signal.throwIfAborted();
      const current = await authorize();
      if (canonicalJson(current) !== canonicalJson(captured))
        throw new ApiError(404, "not_found");
      signal.throwIfAborted();
      return {
        stream,
        byteLength: captured.asset.byteLength,
        mimeType: captured.mimeType,
      };
    } catch (error) {
      stream.destroy();
      throw error;
    }
  }
}

export function registerOutputSyncRoutes(
  app: FastifyInstance,
  pool: Pool,
  files?: AssetFiles,
) {
  const store = new OutputSyncStore(pool, files);
  const events = new PlayoutEvents(pool, "webcg_output_sync_change");
  app.addHook("onClose", () => events.close());
  // This bypass only selects the credential authenticator. Every handler verifies its own key type.
  const auth = { config: { outputClientAuth: true } };
  const tokenOf = (request: { headers: { authorization?: string } }) => {
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(
      request.headers.authorization ?? "",
    );
    if (!match?.[1]) throw new ApiError(401, "unauthenticated");
    return match[1];
  };
  const base = "/api/v2/output-client";
  app.post(`${base}/sync-grants`, auth, (request) =>
    store.issue(tokenOf(request), request.body),
  );
  app.get(`${base}/sync/events`, auth, (request, reply) => {
    const { after, waitMs } = outputSyncEventsQuerySchema.parse(request.query);
    const token = tokenOf(request);
    return withHttpAbort(reply, async (signal) => {
      const scope = await store.eventScope(token);
      const result = await events.wait(
        { workspaceId: scope.workspaceId, projectId: scope.projectId },
        after,
        signal,
        `${scope.workspaceId}:${scope.clientId}`,
        waitMs,
      );
      const current = await store.eventScope(token);
      return outputSyncEventsSchema.parse({
        cursor: result.cursor,
        changed: result.cursor !== after,
        scope: current,
      });
    });
  });
  app.get(`${base}/sync/manifest`, auth, (request, reply) =>
    withHttpAbort(reply, async (signal) => {
      const manifest = await store.manifest(
        tokenOf(request),
        request.query,
        signal,
      );
      const etag = `"${manifest.bundleId}"`;
      reply.header("ETag", etag);
      if (request.headers["if-none-match"] === etag)
        return reply.code(304).send();
      return manifest;
    }),
  );
  app.get(`${base}/sync/assets/:sha256`, auth, (request, reply) => {
    const { sha256: digest } = z
      .strictObject({ sha256: outputSyncDigestSchema })
      .parse(request.params);
    const { bundleId } = outputSyncAssetQuerySchema.parse(request.query);
    return sendAssetDownload(reply, (signal) =>
      store.asset(tokenOf(request), digest, bundleId, signal),
    );
  });
  return store;
}
