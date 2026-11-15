import { createHash, randomUUID } from "node:crypto";
import {
  type Capability,
  canonicalJson,
  catalogResourceSchema,
  type GlobalResourceKind,
  globalResourceKindSchema,
  globalShareApproveSchema,
  globalShareImportResultSchema,
  globalShareImportSchema,
  globalShareListQuerySchema,
  globalSharePageSchema,
  globalShareSettingsSchema,
  globalShareSummarySchema,
  globalShareWriteSchema,
  parseGraphicDraft,
  type ResourceSource,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import type { AssetFiles } from "./asset-files";
import { checkedAssetBytes, checkedStoredAsset } from "./asset-integrity";
import type { StoredAsset } from "./assets";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { readExternalPermission } from "./external-permissions";
import {
  assetPermissions,
  type ReleaseSource,
  releaseSource,
  retainGlobalRelease,
  type ShareState,
} from "./global-share-snapshots";
import { registerGlobalSharingContract } from "./global-sharing-contract";
import { findAccessibleAsset, readAccessibleDraft } from "./resource-access";
import { assertResourceActive } from "./resource-lifecycle-state";
import { recordResourceCreation } from "./resource-provenance";
import { authorize, type WorkspaceScope } from "./workspaces";

type Row = {
  id: string;
  source_workspace_id: string;
  kind: GlobalResourceKind;
  source_id: string;
  source_revision: string;
  revision: string;
  active: boolean;
  allow_fork: boolean;
  allow_reshare: boolean;
  title: string;
  description: string;
  creator_label: string | null;
  created_at: Date;
  payload: unknown;
  attribution: ResourceSource | null;
};
type FileRow = { asset_key: string; document: StoredAsset };
const hash = (v: unknown) =>
  createHash("sha256").update(canonicalJson(v)).digest("hex");
const settings = (row?: Row): ShareState =>
  row
    ? {
        id: row.id,
        revision: Number(row.revision),
        active: row.active,
        allowFork: row.allow_fork,
        allowReshare: row.allow_reshare,
      }
    : {
        id: null,
        revision: 0,
        active: false,
        allowFork: false,
        allowReshare: false,
      };
const settingsCaps: Capability[] = ["draft.read", "graphic.share"];
const importCaps: Capability[] = [
  "draft.read",
  "draft.edit",
  "asset.use",
  "graphic.fork",
];
type Action =
  | "global.share.update"
  | "global.share.import"
  | "global.share.approve";
const manageParams = z.object({
  workspaceId: resourceId,
  kind: globalResourceKindSchema,
  id: resourceId,
  revision: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

/** References are rewritten by their contract position; strings and field/node IDs are never substituted. */
export function remapGlobalScene<T>(
  value: T,
  assets: Map<string, StoredAsset>,
  families = new Map<string, string>(),
  position = "",
): T {
  if (Array.isArray(value))
    return value.map((v) =>
      remapGlobalScene(v, assets, families, position),
    ) as T;
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const refPositions = new Set([
    "assets",
    "fonts",
    "asset",
    "font",
    "emptyImage",
    "source",
    "output",
  ]);
  if (
    refPositions.has(position) &&
    typeof record.id === "string" &&
    typeof record.revision === "number"
  ) {
    const asset = assets.get(canonicalJson([record.id, record.revision]));
    if (!asset) throw new ApiError(422, "share_blocked");
    return {
      ...record,
      id: asset.id,
      revision: 1,
      ...("url" in record ? { url: asset.descriptor.url } : {}),
    } as T;
  }
  if (
    (position === "family" || position === "assetFamilies") &&
    typeof record.id === "string"
  ) {
    let id = families.get(record.id);
    if (!id) {
      id = randomUUID();
      families.set(record.id, id);
    }
    return Object.fromEntries(
      Object.entries(record).map(([k, v]) => [
        k,
        k === "id"
          ? id
          : k === "revision"
            ? 1
            : remapGlobalScene(v, assets, families, k),
      ]),
    ) as T;
  }
  return Object.fromEntries(
    Object.entries(record).map(([k, v]) => [
      k,
      remapGlobalScene(v, assets, families, k),
    ]),
  ) as T;
}

export class GlobalSharingStore {
  constructor(
    private readonly pool: Pool,
    private readonly files?: AssetFiles,
  ) {}
  private async sourceLock(
    client: PoolClient,
    scope: WorkspaceScope,
    kind: GlobalResourceKind,
    id: string,
    revision: number,
  ) {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      canonicalJson([
        kind === "graphic" ? "share" : "global-share",
        scope.workspaceId,
        id,
        revision,
      ]),
    ]);
  }
  private async current(
    client: PoolClient,
    scope: WorkspaceScope,
    kind: GlobalResourceKind,
    id: string,
    revision: number,
  ) {
    const rows = await client.query<Row>(
      "SELECT * FROM v2_authoring.global_resource_shares WHERE source_workspace_id=$1 AND kind=$2 AND source_id=$3 AND source_revision=$4 FOR UPDATE",
      [scope.workspaceId, kind, id, revision],
    );
    if (rows.rows[0]) return settings(rows.rows[0]);
    if (kind === "graphic") {
      const prior = await client.query<{
        id: string;
        revision: string;
        active: boolean;
        allow_fork: boolean;
        allow_reshare: boolean;
      }>(
        "SELECT * FROM v2_authoring.graphic_shares WHERE workspace_id=$1 AND graphic_id=$2 AND graphic_revision=$3 FOR UPDATE",
        [scope.workspaceId, id, revision],
      );
      const row = prior.rows[0];
      if (row)
        return {
          id: row.id,
          revision: Number(row.revision),
          active: row.active,
          allowFork: row.allow_fork,
          allowReshare: row.allow_reshare,
        };
    }
    return settings();
  }
  get(
    scope: WorkspaceScope,
    kind: GlobalResourceKind,
    id: string,
    revision: number,
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, settingsCaps);
      await this.sourceLock(client, scope, kind, id, revision);
      // A former source owner may be gone. Managers can still withdraw a retained release.
      return this.current(client, scope, kind, id, revision);
    });
  }
  private async candidate(
    client: PoolClient,
    scope: WorkspaceScope,
    kind: GlobalResourceKind,
    id: string,
    revision: number,
    input: z.infer<typeof globalShareSettingsSchema>,
  ) {
    const current = await this.current(client, scope, kind, id, revision);
    if (input.expectedShareRevision !== current.revision)
      throw new ApiError(409, "revision_conflict", current.revision);
    await authorize(client, scope, ["asset.use"]);
    const retained = (
      await client.query<Row>(
        "SELECT * FROM v2_authoring.global_resource_shares WHERE source_workspace_id=$1 AND kind=$2 AND source_id=$3 AND source_revision=$4",
        [scope.workspaceId, kind, id, revision],
      )
    ).rows[0];
    const source: ReleaseSource = retained
      ? {
          kind,
          id,
          revision,
          title: retained.title,
          description: retained.description,
          payload: retained.payload,
          attribution: retained.attribution,
          assets: (await this.fileRows(client, retained.id)).map(
            (f) => f.document,
          ),
        }
      : await releaseSource(client, scope, kind, id, revision, this.files);
    for (const asset of source.assets) {
      if (!this.files) throw new ApiError(503, "asset_unavailable");
      await checkedAssetBytes(this.files, asset);
    }
    const assets = await assetPermissions(client, scope, source, input);
    return {
      current,
      source,
      assets,
      candidateDigest: hash({ source, input, assets }),
    };
  }
  prepare(
    scope: WorkspaceScope,
    kind: GlobalResourceKind,
    id: string,
    revision: number,
    input: unknown,
  ) {
    const request = globalShareSettingsSchema.parse(input);
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, settingsCaps);
      await this.sourceLock(client, scope, kind, id, revision);
      const candidate = await this.candidate(
        client,
        scope,
        kind,
        id,
        revision,
        request,
      );
      return {
        current: candidate.current,
        title: candidate.source.title,
        description: candidate.source.description,
        assets: candidate.assets,
        candidateDigest: candidate.candidateDigest,
        // The administrator sees precisely the content/defaults offered to other workspaces.
        disclosure: candidate.source.payload,
      };
    });
  }
  private async write<T>(
    scope: WorkspaceScope,
    action: Action,
    key: string,
    input: unknown,
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    return transaction(this.pool, async (client) => {
      await authorize(
        client,
        scope,
        action === "global.share.import" ? importCaps : settingsCaps,
      );
      const identity = [scope.workspaceId, scope.actorId, action, key];
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [canonicalJson(identity)],
      );
      const prior = await client.query<{ request_hash: string; result: T }>(
        "SELECT request_hash,result FROM v2_authoring.operations WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4",
        identity,
      );
      if (prior.rows[0]) {
        if (prior.rows[0].request_hash !== hash(input))
          throw new ApiError(409, "idempotency_conflict");
        if (action === "global.share.import")
          await this.checkImported(client, scope, prior.rows[0].result);
        return prior.rows[0].result;
      }
      const result = await work(client);
      await client.query(
        "INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES($1,$2,$3,$4,$5,$6::jsonb)",
        [...identity, hash(input), JSON.stringify(result)],
      );
      await client.query(
        "INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,target_id,key,after_revision,changed_sections) VALUES($1,$2,$3,$4,$5,1,$6)",
        [
          scope.workspaceId,
          scope.actorId,
          action,
          typeof input === "object" && input !== null && "id" in input
            ? String(input.id)
            : "global-library",
          key,
          ["global-sharing"],
        ],
      );
      return result;
    });
  }
  update(
    scope: WorkspaceScope,
    kind: GlobalResourceKind,
    id: string,
    revision: number,
    key: string,
    input: unknown,
  ) {
    const request = globalShareWriteSchema.parse(input);
    return this.write(
      scope,
      "global.share.update",
      key,
      { kind, id, revision, request },
      async (client) => {
        await this.sourceLock(client, scope, kind, id, revision);
        const current = await this.current(client, scope, kind, id, revision);
        if (request.expectedShareRevision !== current.revision)
          throw new ApiError(409, "revision_conflict", current.revision);
        if (!request.active && !current.id)
          throw new ApiError(404, "not_found");
        const result = {
          id: current.id ?? randomUUID(),
          revision: current.revision + 1,
          active: request.active,
          allowFork: request.allowFork,
          allowReshare: request.allowReshare,
        };
        if (request.active) {
          const { candidateDigest: _, ...inputSettings } = request;
          const candidate = await this.candidate(
            client,
            scope,
            kind,
            id,
            revision,
            inputSettings,
          );
          if (!request.candidateDigest)
            throw new ApiError(409, "share_confirmation_required");
          if (candidate.candidateDigest !== request.candidateDigest)
            throw new ApiError(409, "share_candidate_changed");
          if (candidate.assets.some((a) => !a.allowed))
            throw new ApiError(422, "share_blocked");
          await retainGlobalRelease(client, scope, candidate.source, result);
        } else {
          await client.query(
            "UPDATE v2_authoring.global_resource_shares SET revision=$2,active=false,allow_fork=$3,allow_reshare=$4,updated_at=now() WHERE id=$1",
            [result.id, result.revision, result.allowFork, result.allowReshare],
          );
        }
        if (kind === "graphic") {
          await client.query(
            `INSERT INTO v2_authoring.graphic_shares(id,workspace_id,graphic_id,graphic_revision,revision,active,allow_fork,allow_reshare,actor_id)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(workspace_id,graphic_id,graphic_revision) DO UPDATE SET revision=EXCLUDED.revision,active=EXCLUDED.active,allow_fork=EXCLUDED.allow_fork,allow_reshare=EXCLUDED.allow_reshare,actor_id=EXCLUDED.actor_id,updated_at=now()`,
            [
              result.id,
              scope.workspaceId,
              id,
              revision,
              result.revision,
              result.active,
              result.allowFork,
              result.allowReshare,
              scope.actorId,
            ],
          );
        }
        return result;
      },
    );
  }
  approve(
    scope: WorkspaceScope,
    kind: GlobalResourceKind,
    id: string,
    revision: number,
    key: string,
    input: unknown,
  ) {
    const request = globalShareApproveSchema.parse(input);
    return this.write(
      scope,
      "global.share.approve",
      key,
      { kind, id, revision, request },
      async (client) => {
        const owner = await client.query(
          "SELECT 1 FROM v2_authoring.workspaces WHERE id=$1 AND owner_actor_id=$2",
          [scope.workspaceId, scope.actorId],
        );
        if (!owner.rowCount) throw new ApiError(403, "forbidden");
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('global-permission-administration',0))",
        );
        await this.sourceLock(client, scope, kind, id, revision);
        const { candidateDigest, basis, ...inputSettings } = request;
        const candidate = await this.candidate(
          client,
          scope,
          kind,
          id,
          revision,
          inputSettings,
        );
        if (candidateDigest !== candidate.candidateDigest)
          throw new ApiError(409, "share_candidate_changed");
        // Permission administration uses the asset UPDATE lock, the same as the operator CLI.
        for (const asset of candidate.source.assets) {
          await client.query(
            "SELECT 1 FROM v2_authoring.assets WHERE workspace_id=$1 AND id=$2 AND revision=$3 FOR UPDATE",
            [scope.workspaceId, asset.id, asset.revision],
          );
          const prior = await readExternalPermission(
            client,
            scope.workspaceId,
            asset.id,
            asset.revision,
          );
          await client.query(
            `INSERT INTO v2_authoring.asset_external_permissions(workspace_id,asset_id,asset_revision,revision,sha256,allow_preview,allow_transfer,allow_reshare,basis,approved_by)
          VALUES($1,$2,$3,$4,$5,true,$6,$7,$8,$9)`,
            [
              scope.workspaceId,
              asset.id,
              asset.revision,
              (prior?.revision ?? 0) + 1,
              asset.sha256,
              request.allowFork,
              request.allowReshare,
              basis,
              scope.actorId,
            ],
          );
        }
        return { approved: true };
      },
    );
  }
  private async visible(client: PoolClient, id: string, lock = false) {
    const rows = await client.query<Row>(
      `SELECT * FROM v2_authoring.global_resource_shares WHERE id=$1 AND active ${lock ? "FOR UPDATE" : "FOR SHARE"}`,
      [id],
    );
    const row = rows.rows[0];
    if (!row) throw new ApiError(404, "not_found");
    return row;
  }
  private async fileRows(client: PoolClient, id: string) {
    return (
      await client.query<FileRow>(
        "SELECT asset_key,document FROM v2_authoring.global_resource_files WHERE share_id=$1 ORDER BY source_asset_id",
        [id],
      )
    ).rows;
  }
  private async checkPermissions(
    client: PoolClient,
    row: Row,
    files: FileRow[],
    transfer: boolean,
  ) {
    for (const file of files) {
      await client.query(
        "SELECT 1 FROM v2_authoring.assets WHERE workspace_id=$1 AND id=$2 AND revision=$3 FOR SHARE",
        [row.source_workspace_id, file.document.id, file.document.revision],
      );
      const permission = await readExternalPermission(
        client,
        row.source_workspace_id,
        file.document.id,
        file.document.revision,
      );
      if (
        !permission ||
        permission.sha256 !== file.document.sha256 ||
        !permission.allowPreview ||
        (transfer && !permission.allowTransfer)
      )
        throw new ApiError(404, "not_found");
    }
  }
  list(scope: WorkspaceScope, input: unknown) {
    const query = globalShareListQuerySchema.parse(input);
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read", "asset.use"]);
      if (query.managed) await authorize(client, scope, settingsCaps);
      const rows = await client.query<Row & { file_count: string }>(
        `SELECT s.*, (SELECT count(*) FROM v2_authoring.global_resource_files f WHERE f.share_id=s.id)::text AS file_count
        FROM v2_authoring.global_resource_shares s WHERE (active OR $5::boolean) AND (NOT $5::boolean OR source_workspace_id=$6) AND kind=$1 AND ($2::uuid IS NULL OR id>$2)
        AND strpos(lower(title),lower($3))>0
        AND ($5::boolean OR NOT EXISTS(SELECT 1 FROM v2_authoring.global_resource_files f WHERE f.share_id=s.id AND NOT EXISTS(
          SELECT 1 FROM v2_authoring.asset_external_permissions p WHERE p.workspace_id=s.source_workspace_id AND p.asset_id=f.source_asset_id AND p.asset_revision=f.source_asset_revision
          AND p.revision=(SELECT max(p2.revision) FROM v2_authoring.asset_external_permissions p2 WHERE p2.workspace_id=p.workspace_id AND p2.asset_id=p.asset_id AND p2.asset_revision=p.asset_revision)
          AND p.sha256=f.sha256 AND p.allow_preview))) ORDER BY id LIMIT $4`,
        [
          query.kind,
          query.after ?? null,
          query.q,
          query.limit + 1,
          !!query.managed,
          scope.workspaceId,
        ],
      );
      const items = rows.rows.slice(0, query.limit).map((row) =>
        globalShareSummarySchema.parse({
          id: row.id,
          kind: row.kind,
          sourceRevision: Number(row.source_revision),
          revision: Number(row.revision),
          title: row.title,
          description: row.description,
          creatorLabel: row.creator_label,
          createdAt: row.created_at.toISOString(),
          allowFork: row.allow_fork,
          allowReshare: row.allow_reshare,
          fileCount: Number(row.file_count),
          active: row.active,
          ...(query.managed
            ? {
                management: {
                  id: row.source_id,
                  revision: Number(row.source_revision),
                },
              }
            : {}),
        }),
      );
      return globalSharePageSchema.parse({
        items,
        nextCursor: rows.rows.length > query.limit ? items.at(-1)?.id : null,
      });
    });
  }
  detail(scope: WorkspaceScope, id: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read", "asset.use"]);
      const row = await this.visible(client, id),
        files = await this.fileRows(client, id);
      await this.checkPermissions(client, row, files, false);
      // File metadata is projected separately. No source workspace URLs or IDs are returned.
      const mapped = new Map(
        files.map((f) => [
          canonicalJson([f.document.id, f.document.revision]),
          {
            ...f.document,
            id: f.asset_key,
            revision: 1 as const,
            descriptor: {
              ...f.document.descriptor,
              id: f.asset_key,
              revision: 1,
              url: `/api/v2/workspaces/${encodeURIComponent(scope.workspaceId)}/global-shares/${id}/files/${f.asset_key}/content`,
            },
          } as StoredAsset,
        ]),
      );
      const payload = remapGlobalScene(row.payload, mapped);
      return {
        id: row.id,
        kind: row.kind,
        title: row.title,
        description: row.description,
        revision: Number(row.revision),
        sourceRevision: Number(row.source_revision),
        allowFork: row.allow_fork,
        allowReshare: row.allow_reshare,
        payload,
        files: files.map((f) => ({
          key: f.asset_key,
          kind: f.document.kind,
          sha256: f.document.sha256,
          byteLength: f.document.byteLength,
          url: `/global-shares/${id}/files/${f.asset_key}/content`,
        })),
      };
    });
  }
  content(scope: WorkspaceScope, id: string, key: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read", "asset.use"]);
      const row = await this.visible(client, id),
        files = await this.fileRows(client, id);
      await this.checkPermissions(client, row, files, false);
      const file = files.find((f) => f.asset_key === key);
      if (!file) throw new ApiError(404, "not_found");
      if (!this.files) throw new ApiError(503, "asset_unavailable");
      return {
        bytes: await checkedAssetBytes(this.files, file.document),
        mimeType: file.document.mimeType,
      };
    });
  }
  import(scope: WorkspaceScope, id: string, key: string, input: unknown) {
    const request = globalShareImportSchema.parse(input);
    return this.write(
      scope,
      "global.share.import",
      key,
      { id, request },
      async (client) => {
        const row = await this.visible(client, id, true);
        if (!row.allow_fork) throw new ApiError(403, "forbidden");
        if (Number(row.revision) !== request.expectedShareRevision)
          throw new ApiError(409, "revision_conflict", Number(row.revision));
        const fileRows = await this.fileRows(client, id);
        await this.checkPermissions(client, row, fileRows, true);
        if (
          row.kind === "font" ||
          fileRows.some((f) => f.document.kind === "font")
        )
          await authorize(client, scope, ["font.register"]);
        if (fileRows.length) await authorize(client, scope, ["asset.upload"]);
        const assets = new Map<string, StoredAsset>();
        for (const file of fileRows) {
          if (!this.files) throw new ApiError(503, "asset_unavailable");
          const asset = structuredClone(file.document),
            target = randomUUID();
          await client.query(
            "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
            [canonicalJson(["asset-content", asset.sha256])],
          );
          await checkedAssetBytes(this.files, asset);
          asset.workspaceId = scope.workspaceId;
          asset.id = target;
          asset.revision = 1;
          asset.descriptor = {
            ...asset.descriptor,
            id: target,
            revision: 1,
            url: `/api/v2/workspaces/${encodeURIComponent(scope.workspaceId)}/assets/${target}/revisions/1/content`,
          };
          if (asset.kind === "image")
            asset.original = {
              fileName: `${asset.name.slice(0, 120)}.png`,
              mimeType: "image/png",
              sha256: asset.sha256,
              byteLength: asset.byteLength,
              width: asset.width,
              height: asset.height,
              url: asset.descriptor.url.replace(/content$/, "original"),
            };
          const checked = checkedStoredAsset(asset, scope.workspaceId);
          await client.query(
            "INSERT INTO v2_authoring.assets(workspace_id,id,revision,kind,document,access_scope,owner_actor_id) VALUES($1,$2,1,$3,$4::jsonb,$5,$6)",
            [
              scope.workspaceId,
              target,
              asset.kind,
              JSON.stringify(checked),
              request.scope,
              scope.actorId,
            ],
          );
          if (asset.kind === "image")
            await client.query(
              "INSERT INTO v2_authoring.image_asset_metadata(workspace_id,asset_id,title,description) VALUES($1,$2,$3,$4)",
              [
                scope.workspaceId,
                target,
                row.kind === "image" ? request.title : asset.name,
                row.kind === "image" ? row.description : "",
              ],
            );
          await client.query(
            "INSERT INTO v2_authoring.global_resource_origins(workspace_id,kind,resource_id,share_id,share_revision,allow_reshare) VALUES($1,$2,$3,$4,$5,$6)",
            [
              scope.workspaceId,
              asset.kind,
              target,
              id,
              Number(row.revision),
              row.allow_reshare,
            ],
          );
          assets.set(
            canonicalJson([file.document.id, file.document.revision]),
            checked,
          );
        }
        let target: string = randomUUID();
        const payload = remapGlobalScene(row.payload, assets);
        if (row.kind === "graphic") {
          const p = payload as {
            scene: unknown;
            form: unknown;
            elementMetadata: unknown;
            exposedProperties: unknown;
          };
          const scene = {
            ...(p.scene as object),
            id: randomUUID(),
            revision: 1,
          };
          const draft = parseGraphicDraft({
            schemaVersion: 1,
            workspaceId: scope.workspaceId,
            id: target,
            graphicId: randomUUID(),
            revision: 1,
            basePublication: null,
            metadata: {
              title: request.title,
              programIds: [],
              purposeRef: null,
            },
            scene,
            form: p.form,
            elementMetadata: p.elementMetadata,
            exposedProperties: p.exposedProperties,
          });
          await client.query(
            "INSERT INTO v2_authoring.drafts(workspace_id,id,graphic_id,revision,document,access_scope,owner_actor_id) VALUES($1,$2,$3,1,$4::jsonb,$5,$6)",
            [
              scope.workspaceId,
              target,
              draft.graphicId,
              JSON.stringify(draft),
              request.scope,
              scope.actorId,
            ],
          );
          await client.query(
            `INSERT INTO v2_authoring.graphic_origins(workspace_id,draft_id,graphic_id,source_workspace_id,source_graphic_id,source_revision,source_share_id,allow_reshare,permission_snapshot,actor_id)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)`,
            [
              scope.workspaceId,
              target,
              draft.graphicId,
              row.source_workspace_id,
              row.source_id,
              Number(row.source_revision),
              id,
              row.allow_reshare,
              JSON.stringify({
                shareId: id,
                shareRevision: Number(row.revision),
              }),
              scope.actorId,
            ],
          );
        } else if (row.kind === "grid" || row.kind === "html") {
          const value = catalogResourceSchema.parse({
            ...(payload as object),
            title: request.title,
            programId: null,
          });
          await client.query(
            "INSERT INTO v2_authoring.catalog_resources(workspace_id,id,kind,revision,document,access_scope,owner_actor_id) VALUES($1,$2,$3,1,$4::jsonb,$5,$6)",
            [
              scope.workspaceId,
              target,
              row.kind,
              JSON.stringify(value),
              request.scope,
              scope.actorId,
            ],
          );
        } else {
          const asset = [...assets.values()][0];
          if (!asset) throw Error("global_file_missing");
          target = asset.id;
        }
        await client.query(
          "INSERT INTO v2_authoring.global_resource_origins(workspace_id,kind,resource_id,share_id,share_revision,allow_reshare) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
          [
            scope.workspaceId,
            row.kind,
            target,
            id,
            Number(row.revision),
            row.allow_reshare,
          ],
        );
        if (row.kind !== "font")
          await recordResourceCreation(
            client,
            scope,
            row.kind,
            target,
            row.attribution,
          );
        return globalShareImportResultSchema.parse({
          shareId: id,
          kind: row.kind,
          id: target,
          revision: 1,
          scope: request.scope,
        });
      },
    );
  }
  private async checkImported(
    client: PoolClient,
    scope: WorkspaceScope,
    input: unknown,
  ) {
    const result = globalShareImportResultSchema.parse(input);
    const dependencies = await this.fileRows(client, result.shareId);
    if (dependencies.length) await authorize(client, scope, ["asset.upload"]);
    if (dependencies.some((f) => f.document.kind === "font"))
      await authorize(client, scope, ["font.register"]);
    if (result.kind === "graphic")
      await readAccessibleDraft(client, scope, result.id);
    else if (result.kind === "grid" || result.kind === "html") {
      const rows = await client.query(
        "SELECT 1 FROM v2_authoring.catalog_resources WHERE workspace_id=$1 AND id=$2 AND kind=$3 AND (access_scope='workspace' OR owner_actor_id=$4)",
        [scope.workspaceId, result.id, result.kind, scope.actorId],
      );
      if (!rows.rowCount) throw new ApiError(404, "not_found");
      await assertResourceActive(
        client,
        scope.workspaceId,
        result.kind,
        result.id,
      );
    } else if (!(await findAccessibleAsset(client, scope, result.id, 1)))
      throw new ApiError(404, "not_found");
    return result;
  }
  operation(scope: WorkspaceScope, action: Action, key: string) {
    return transaction(this.pool, async (client) => {
      await authorize(
        client,
        scope,
        action === "global.share.import" ? importCaps : settingsCaps,
      );
      const rows = await client.query<{ result: unknown }>(
        "SELECT result FROM v2_authoring.operations WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4",
        [scope.workspaceId, scope.actorId, action, key],
      );
      if (!rows.rows[0]) return { status: "unknown" };
      const result =
        action === "global.share.import"
          ? await this.checkImported(client, scope, rows.rows[0].result)
          : rows.rows[0].result;
      return { status: "committed", result };
    });
  }
}

export function registerGlobalSharing(
  app: FastifyInstance,
  pool: Pool,
  files?: AssetFiles,
) {
  registerGlobalSharingContract(app);
  const store = new GlobalSharingStore(pool, files),
    base = "/api/v2/workspaces/:workspaceId/global-shares";
  const scope = (request: {
    actorId: string;
    actorLabel?: string;
    params: unknown;
  }) => ({
    workspaceId: z.object({ workspaceId: resourceId }).parse(request.params)
      .workspaceId,
    actorId: request.actorId,
    actorLabel: request.actorLabel,
  });
  const source = `${base}/manage/:kind/:id/revisions/:revision`;
  app.get(source, (r) => {
    const p = manageParams.parse(r.params);
    return store.get(scope(r), p.kind, p.id, p.revision);
  });
  app.post(`${source}/prepare`, (r) => {
    const p = manageParams.parse(r.params);
    return store.prepare(scope(r), p.kind, p.id, p.revision, r.body);
  });
  app.put(source, (r) => {
    const p = manageParams.parse(r.params);
    return store.update(
      scope(r),
      p.kind,
      p.id,
      p.revision,
      operationKey.parse(r.headers["idempotency-key"]),
      r.body,
    );
  });
  app.post(`${source}/approve-assets`, (r) => {
    const p = manageParams.parse(r.params);
    return store.approve(
      scope(r),
      p.kind,
      p.id,
      p.revision,
      operationKey.parse(r.headers["idempotency-key"]),
      r.body,
    );
  });
  app.get(base, (r) => store.list(scope(r), r.query));
  app.get(`${base}/operations/:action/:key`, (r) => {
    const p = z
      .object({
        action: z.enum([
          "global.share.update",
          "global.share.import",
          "global.share.approve",
        ]),
        key: operationKey,
      })
      .parse(r.params);
    return store.operation(scope(r), p.action, p.key);
  });
  app.get(`${base}/:id`, (r) =>
    store.detail(scope(r), z.object({ id: z.uuid() }).parse(r.params).id),
  );
  app.post(`${base}/:id/imports`, (r) =>
    store.import(
      scope(r),
      z.object({ id: z.uuid() }).parse(r.params).id,
      operationKey.parse(r.headers["idempotency-key"]),
      r.body,
    ),
  );
  app.get(`${base}/:id/files/:key/content`, async (r, reply) => {
    const p = z.object({ id: z.uuid(), key: z.uuid() }).parse(r.params);
    const result = await store.content(scope(r), p.id, p.key);
    return reply
      .header("Content-Type", result.mimeType)
      .header("X-Content-Type-Options", "nosniff")
      .send(result.bytes);
  });
  return store;
}
