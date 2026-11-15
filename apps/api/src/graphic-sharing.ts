import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  type GraphicPublication,
  nativeCopyRequestSchema,
  nativeShareRequestSchema,
  nativeShareSettingsSchema,
  parseGraphicDraft,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import type { AssetFiles } from "./asset-files";
import { checkedNativePublication } from "./authoring-integrity";
import { transaction } from "./db";
import { type DraftRecord, operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import {
  assertAssetReshare,
  graphicOrigin,
  readExternalPermission,
} from "./external-permissions";
import { releaseSource, retainGlobalRelease } from "./global-share-snapshots";
import { validateProgramLinks } from "./program-references";
import { publicationAssets } from "./publication-assets";
import {
  assertWorkspaceAssetCatalog,
  readAccessibleDraft,
} from "./resource-access";
import {
  recordResourceCreation,
  snapshotResourceSource,
} from "./resource-provenance";
import { authorize, type WorkspaceScope } from "./workspaces";

export const sharingActionSchema = z.enum([
  "graphic.share.update",
  "publication.copy",
]);
type Action = z.infer<typeof sharingActionSchema>;
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const shareSettings = nativeShareSettingsSchema;
const shareRequest = nativeShareRequestSchema;
const copyRequest = nativeCopyRequestSchema;
interface Share {
  id: string | null;
  graphicId: string;
  graphicRevision: number;
  revision: number;
  active: boolean;
  allowFork: boolean;
  allowReshare: boolean;
}
type Result = Share | DraftRecord;
const digest = (value: unknown) =>
  createHash("sha256").update(canonicalJson(value)).digest("hex");

export class GraphicSharingStore {
  constructor(
    private readonly pool: Pool,
    private readonly files?: AssetFiles,
  ) {}

  private async publication(
    client: PoolClient,
    workspaceId: string,
    graphicId: string,
    graphicRevision: number,
  ) {
    const result = await client.query<{ document: unknown }>(
      `SELECT document FROM v2_authoring.publications
       WHERE workspace_id = $1 AND graphic_id = $2 AND revision = $3`,
      [workspaceId, graphicId, graphicRevision],
    );
    if (!result.rows[0]) throw new ApiError(404, "not_found");
    return checkedNativePublication(
      result.rows[0].document,
      workspaceId,
      graphicId,
      graphicRevision,
    );
  }

  private async current(
    client: PoolClient,
    workspaceId: string,
    graphicId: string,
    graphicRevision: number,
  ): Promise<Share> {
    const result = await client.query<Share>(
      `SELECT id, graphic_id AS "graphicId", graphic_revision::float8 AS "graphicRevision",
       revision::float8, active, allow_fork AS "allowFork", allow_reshare AS "allowReshare"
       FROM v2_authoring.graphic_shares WHERE workspace_id = $1 AND graphic_id = $2 AND graphic_revision = $3
       FOR UPDATE`,
      [workspaceId, graphicId, graphicRevision],
    );
    return (
      result.rows[0] ?? {
        id: null,
        graphicId,
        graphicRevision,
        revision: 0,
        active: false,
        allowFork: false,
        allowReshare: false,
      }
    );
  }

  private validate(settings: z.infer<typeof shareSettings>, current: Share) {
    if (settings.allowReshare && !settings.allowFork)
      throw new ApiError(400, "invalid_request");
    if (settings.expectedShareRevision !== current.revision)
      throw new ApiError(409, "revision_conflict", current.revision);
  }

  private async candidate(
    client: PoolClient,
    scope: WorkspaceScope,
    publication: GraphicPublication,
    settings: z.infer<typeof shareSettings>,
  ) {
    const origin = await graphicOrigin(
      client,
      scope.workspaceId,
      publication.definition.id,
    );
    if (origin?.allow_reshare === false)
      throw new ApiError(422, "share_blocked");
    // Stable lock order for catalogs shared by different graphics.
    const checked = structuredClone(publication);
    checked.definition.base.assets.sort((a, b) => a.id.localeCompare(b.id));
    checked.definition.base.fonts.sort((a, b) => a.id.localeCompare(b.id));
    let dependencies: Awaited<ReturnType<typeof publicationAssets>>;
    try {
      dependencies = await publicationAssets(
        client,
        scope,
        checked,
        this.files,
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 422)
        throw new ApiError(422, "share_blocked");
      throw error;
    }
    const assets = [];
    for (const asset of dependencies) {
      if (!asset.workspaceUsable) throw new ApiError(422, "share_blocked");
      await assertAssetReshare(
        client,
        scope.workspaceId,
        asset.id,
        asset.revision,
      );
      const permission = await readExternalPermission(
        client,
        scope.workspaceId,
        asset.id,
        asset.revision,
      );
      if (
        !permission ||
        permission.sha256 !== asset.sha256 ||
        !permission.allowPreview ||
        (settings.allowFork && !permission.allowTransfer) ||
        (settings.allowReshare && !permission.allowReshare)
      )
        throw new ApiError(422, "share_blocked");
      assets.push({ ...asset, permission });
    }
    // Source administrators review content/default values retained in an external release.
    // This response is NOT the external projection or external asset transport (ES-2).
    const disclosure = {
      title: publication.metadata.title,
      definition: publication.definition,
      form: publication.form.map((row) => ({ ...row, semanticId: null })),
      elementMetadata: publication.elementMetadata,
    };
    return {
      disclosure,
      assets,
      candidateDigest: digest({ publication, settings, assets, origin }),
    };
  }

  get(scope: WorkspaceScope, graphicId: string, graphicRevision: number) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read", "graphic.share"]);
      await this.publication(
        client,
        scope.workspaceId,
        graphicId,
        graphicRevision,
      );
      return this.current(
        client,
        scope.workspaceId,
        graphicId,
        graphicRevision,
      );
    });
  }

  prepare(
    scope: WorkspaceScope,
    graphicId: string,
    graphicRevision: number,
    value: unknown,
  ) {
    const settings = shareSettings.parse(value);
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, [
        "draft.read",
        "graphic.share",
        ...(settings.active ? ["asset.use" as const] : []),
      ]);
      const publication = await this.publication(
        client,
        scope.workspaceId,
        graphicId,
        graphicRevision,
      );
      const current = await this.current(
        client,
        scope.workspaceId,
        graphicId,
        graphicRevision,
      );
      this.validate(settings, current);
      if (!settings.active)
        return {
          current,
          settings,
          candidateDigest: null,
          assets: [],
          disclosure: null,
        };
      return {
        current,
        settings,
        ...(await this.candidate(client, scope, publication, settings)),
      };
    });
  }

  update(
    scope: WorkspaceScope,
    graphicId: string,
    graphicRevision: number,
    key: string,
    value: unknown,
  ) {
    const request = shareRequest.parse(value);
    const { candidateDigest, ...settings } = request;
    return this.write(
      scope,
      "graphic.share.update",
      key,
      { graphicId, graphicRevision, request },
      async (client) => {
        // Serializes first creation too; thereafter UPDATE also orders with future forks.
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [
            canonicalJson([
              "share",
              scope.workspaceId,
              graphicId,
              graphicRevision,
            ]),
          ],
        );
        const publication = await this.publication(
          client,
          scope.workspaceId,
          graphicId,
          graphicRevision,
        );
        const current = await this.current(
          client,
          scope.workspaceId,
          graphicId,
          graphicRevision,
        );
        this.validate(settings, current);
        let assets: Awaited<
          ReturnType<GraphicSharingStore["candidate"]>
        >["assets"] = [];
        if (settings.active) {
          await authorize(client, scope, ["asset.use"]);
          const candidate = await this.candidate(
            client,
            scope,
            publication,
            settings,
          );
          const expands =
            !current.active ||
            (settings.allowFork && !current.allowFork) ||
            (settings.allowReshare && !current.allowReshare);
          if (expands && !candidateDigest)
            throw new ApiError(409, "share_confirmation_required");
          if (candidateDigest && candidateDigest !== candidate.candidateDigest)
            throw new ApiError(409, "share_candidate_changed");
          assets = candidate.assets;
        }
        const result: Share = {
          id: current.id ?? randomUUID(),
          graphicId,
          graphicRevision,
          revision: current.revision + 1,
          active: settings.active,
          allowFork: settings.allowFork,
          allowReshare: settings.allowReshare,
        };
        await client.query(
          `INSERT INTO v2_authoring.graphic_shares(id, workspace_id, graphic_id, graphic_revision, revision, active, allow_fork, allow_reshare, actor_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (workspace_id, graphic_id, graphic_revision) DO UPDATE SET revision = EXCLUDED.revision,
         active = EXCLUDED.active, allow_fork = EXCLUDED.allow_fork, allow_reshare = EXCLUDED.allow_reshare,
         actor_id = EXCLUDED.actor_id, updated_at = now()`,
          [
            result.id,
            scope.workspaceId,
            graphicId,
            graphicRevision,
            result.revision,
            result.active,
            result.allowFork,
            result.allowReshare,
            scope.actorId,
          ],
        );
        for (const asset of assets)
          await client.query(
            `INSERT INTO v2_authoring.graphic_share_assets(share_id, workspace_id, asset_id, asset_revision, asset_key, sha256)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (share_id, asset_id, asset_revision) DO NOTHING`,
            [
              result.id,
              scope.workspaceId,
              asset.id,
              asset.revision,
              randomUUID(),
              asset.sha256,
            ],
          );
        if (result.active) {
          await retainGlobalRelease(
            client,
            scope,
            await releaseSource(
              client,
              scope,
              "graphic",
              graphicId,
              graphicRevision,
              this.files,
            ),
            result,
          );
        } else {
          await client.query(
            "UPDATE v2_authoring.global_resource_shares SET revision=$2,active=false,allow_fork=$3,allow_reshare=$4,updated_at=now() WHERE id=$1",
            [result.id, result.revision, result.allowFork, result.allowReshare],
          );
        }
        return {
          result,
          target: graphicId,
          before: current.revision,
          after: result.revision,
          sections: ["share"],
        };
      },
    );
  }

  copy(
    scope: WorkspaceScope,
    graphicId: string,
    graphicRevision: number,
    key: string,
    value: unknown,
  ) {
    const request = copyRequest.parse(value);
    return this.write(
      scope,
      "publication.copy",
      key,
      { graphicId, graphicRevision, request },
      async (client) => {
        const publication = await this.publication(
          client,
          scope.workspaceId,
          graphicId,
          graphicRevision,
        );
        await assertWorkspaceAssetCatalog(
          client,
          scope.workspaceId,
          [
            ...publication.definition.base.assets,
            ...publication.definition.base.fonts,
          ],
          "publication_blocked",
        );
        const origin = await graphicOrigin(
          client,
          scope.workspaceId,
          graphicId,
        );
        const scene = structuredClone(publication.definition.base);
        scene.id = randomUUID();
        scene.revision = 1;
        const draft = parseGraphicDraft({
          schemaVersion: 1,
          workspaceId: scope.workspaceId,
          id: randomUUID(),
          graphicId: randomUUID(),
          revision: 1,
          basePublication: null,
          metadata: {
            ...publication.metadata,
            title: request.title,
            programIds: request.programId
              ? [request.programId]
              : publication.metadata.programIds,
          },
          scene,
          ...(publication.definition.editorSource
            ? {
                editorSource: structuredClone(
                  publication.definition.editorSource,
                ),
              }
            : {}),
          form: publication.form,
          elementMetadata: publication.elementMetadata,
          exposedProperties: publication.definition.exposedProperties,
          ...(publication.definition.editorExposedProperties
            ? {
                editorExposedProperties:
                  publication.definition.editorExposedProperties,
              }
            : {}),
        });
        await validateProgramLinks(
          client,
          scope.workspaceId,
          draft.metadata.programIds,
        );
        await client.query(
          `INSERT INTO v2_authoring.drafts(workspace_id,id,graphic_id,revision,document,access_scope,owner_actor_id)
         VALUES ($1,$2,$3,1,$4::jsonb,$5,$6)`,
          [
            scope.workspaceId,
            draft.id,
            draft.graphicId,
            JSON.stringify(draft),
            request.scope,
            scope.actorId,
          ],
        );
        await client.query(
          `INSERT INTO v2_authoring.graphic_origins(workspace_id,draft_id,graphic_id,source_workspace_id,source_graphic_id,
         source_revision,allow_reshare,permission_snapshot,actor_id)
         VALUES ($1,$2,$3,$1,$4,$5,$6,$7::jsonb,$8)`,
          [
            scope.workspaceId,
            draft.id,
            draft.graphicId,
            graphicId,
            graphicRevision,
            origin?.allow_reshare ?? true,
            JSON.stringify({
              kind: "workspace-copy",
              inheritedAllowReshare: origin?.allow_reshare ?? true,
            }),
            scope.actorId,
          ],
        );
        await recordResourceCreation(
          client,
          scope,
          "graphic",
          draft.id,
          await snapshotResourceSource(client, {
            workspaceId: scope.workspaceId,
            kind: "graphic",
            id: publication.sourceDraft.id,
            revision: graphicRevision,
            title: publication.metadata.title,
            description: "",
          }),
        );
        const result: DraftRecord = {
          draft,
          archived: false,
          access: { scope: request.scope, ownerActorId: scope.actorId },
        };
        return {
          result,
          target: draft.id,
          before: null,
          after: 1,
          sections: ["created", "origin"],
        };
      },
    );
  }

  private async authorize(
    client: PoolClient,
    scope: WorkspaceScope,
    action: Action,
  ) {
    await authorize(
      client,
      scope,
      action === "publication.copy"
        ? ["draft.read", "draft.edit", "asset.use"]
        : ["draft.read", "graphic.share"],
    );
  }
  private async recover(
    client: PoolClient,
    scope: WorkspaceScope,
    action: Action,
    result: Result,
  ): Promise<Result> {
    if (action === "publication.copy") {
      const record = result as DraftRecord;
      const current = await readAccessibleDraft(client, scope, record.draft.id);
      return { ...record, access: current.access };
    }
    // Past receipt, not the current share state. Clients must GET share after recovery.
    return result;
  }
  operation(scope: WorkspaceScope, action: Action, key: string) {
    return transaction(this.pool, (client) =>
      this.readOperation(client, scope, action, key),
    );
  }
  async readOperation(
    client: PoolClient,
    scope: WorkspaceScope,
    action: Action,
    key: string,
  ) {
    await this.authorize(client, scope, action);
    const prior = await client.query<{ result: Result }>(
      `SELECT result FROM v2_authoring.operations WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4`,
      [scope.workspaceId, scope.actorId, action, key],
    );
    return prior.rows[0]
      ? {
          status: "committed" as const,
          action,
          key,
          result: await this.recover(
            client,
            scope,
            action,
            prior.rows[0].result,
          ),
        }
      : { status: "unknown" as const };
  }

  private write(
    scope: WorkspaceScope,
    action: Action,
    key: string,
    payload: unknown,
    change: (client: PoolClient) => Promise<{
      result: Result;
      target: string;
      before: number | null;
      after: number;
      sections: string[];
    }>,
  ) {
    const hash = digest(payload),
      identity = [scope.workspaceId, scope.actorId, action, key];
    return transaction(this.pool, async (client) => {
      await this.authorize(client, scope, action);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [canonicalJson(identity)],
      );
      const prior = await client.query<{
        request_hash: string;
        result: Result;
      }>(
        `SELECT request_hash,result FROM v2_authoring.operations WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4`,
        identity,
      );
      if (prior.rows[0]) {
        const result = await this.recover(
          client,
          scope,
          action,
          prior.rows[0].result,
        );
        if (prior.rows[0].request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        return result;
      }
      const changed = await change(client);
      await client.query(
        `INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
        [...identity, hash, JSON.stringify(changed.result)],
      );
      await client.query(
        `INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          ...identity,
          changed.target,
          changed.before,
          changed.after,
          changed.sections,
        ],
      );
      return changed.result;
    });
  }
}

export function registerGraphicSharingRoutes(
  app: FastifyInstance,
  pool: Pool,
  files?: AssetFiles,
) {
  const store = new GraphicSharingStore(pool, files);
  const base =
    "/api/v2/workspaces/:workspaceId/publications/:graphicId/revisions/:graphicRevision";
  const params = z.strictObject({
    workspaceId: resourceId,
    graphicId: resourceId,
    graphicRevision: z.coerce.number().pipe(revision),
  });
  app.get(`${base}/share`, (request) => {
    const p = params.parse(request.params);
    return store.get(
      { workspaceId: p.workspaceId, actorId: request.actorId },
      p.graphicId,
      p.graphicRevision,
    );
  });
  app.post(`${base}/share/prepare`, (request) => {
    const p = params.parse(request.params);
    return store.prepare(
      { workspaceId: p.workspaceId, actorId: request.actorId },
      p.graphicId,
      p.graphicRevision,
      request.body,
    );
  });
  app.put(`${base}/share`, (request) => {
    const p = params.parse(request.params);
    return store.update(
      { workspaceId: p.workspaceId, actorId: request.actorId },
      p.graphicId,
      p.graphicRevision,
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
  });
  app.post(`${base}/copies`, async (request, reply) => {
    const p = params.parse(request.params);
    return reply
      .code(201)
      .send(
        await store.copy(
          { workspaceId: p.workspaceId, actorId: request.actorId },
          p.graphicId,
          p.graphicRevision,
          operationKey.parse(request.headers["idempotency-key"]),
          request.body,
        ),
      );
  });
  return store;
}
