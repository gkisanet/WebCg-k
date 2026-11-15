import { randomUUID } from "node:crypto";
import {
  assetImageUploadMetadataSchema,
  assetResolveRequestSchema,
  assetWriteActionSchema,
  canonicalJson,
  type FontAsset,
  type ImageAsset,
  type ImageAssetOriginal,
  type ImageSourceRegion,
  imageDerivativeRequestSchema,
  type SvgSource,
} from "@webcg/contracts";
import type { Pool, PoolClient } from "pg";
import type { z } from "zod";
import { type AssetFiles, sha256 } from "./asset-files";
import {
  checkedAssetBytes,
  checkedAssetRecord,
  checkedAssetStream,
  checkedStoredAsset,
} from "./asset-integrity";
import { transaction } from "./db";
import { ApiError } from "./errors";
import {
  type FontFileInfo,
  type FontMime,
  fontUploadMetadataSchema,
  inspectFont,
} from "./font-upload";
import { normalizeImage } from "./image-upload";
import { validateProgramLinks } from "./program-references";
import { RegisteredFonts } from "./registered-fonts";
import {
  type AssetAccessRow,
  type AssetRecord,
  assetMetadataProjection,
  assetRecord,
  findAccessibleAsset,
  type ResourceScope,
  readAccessibleDraft,
  type ScopeFilter,
  workspaceAssetAccess,
} from "./resource-access";
import { activeResourceSql } from "./resource-lifecycle-state";
import {
  recordResourceCreation,
  snapshotResourceSource,
} from "./resource-provenance";
import {
  emptyImageReferences,
  staticEditorFontIssues,
  staticEditorImageOutputIssues,
  staticEditorVectorIssues,
  validEmptyImage,
} from "./static-editor-assets";
import { WorkloadAdmission, type WorkloadPermit } from "./workload-admission";
import { authorize, type Capability, type WorkspaceScope } from "./workspaces";

export const assetActionSchema = assetWriteActionSchema;
type AssetAction = z.infer<typeof assetActionSchema>;
export const resolveAssetsRequest = assetResolveRequestSchema;
type BaseRecord = {
  workspaceId: string;
  id: string;
  revision: 1;
  name: string;
  sha256: string;
  byteLength: number;
};
export type StoredAsset = BaseRecord &
  (
    | {
        kind: "image";
        mimeType: "image/png";
        width: number;
        height: number;
        descriptor: ImageAsset;
        original?: ImageAssetOriginal;
        vector?: SvgSource;
        derivedFrom?: {
          asset: { id: string; revision: number };
          sourceRegion: ImageSourceRegion;
          originalPixels: { width: number; height: number };
        };
      }
    | {
        kind: "font";
        mimeType: FontMime;
        registeredKey?: string;
        fontInfo?: FontFileInfo;
        license: string;
        source: string;
        descriptor: FontAsset;
      }
  );
const permission = (action: AssetAction): Capability[] =>
  action === "asset.font.upload"
    ? ["asset.use", "font.register", "asset.upload"]
    : [
        "asset.use",
        action === "asset.font.register" ? "font.register" : "asset.upload",
      ];
const contentUrl = (workspaceId: string, id: string) =>
  `/api/v2/workspaces/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(id)}/revisions/1/content`;
export const imageUploadMetadataSchema = assetImageUploadMetadataSchema;
export type ImageUploadMetadata = z.infer<typeof imageUploadMetadataSchema>;

export class AssetService {
  constructor(
    private pool: Pool,
    private files: AssetFiles,
    private fonts = new RegisteredFonts(),
    private admission = new WorkloadAdmission(pool),
  ) {}

  private async can(scope: WorkspaceScope, required: Capability[]) {
    await transaction(this.pool, (client) =>
      authorize(client, scope, required),
    );
  }

  async upload(
    scope: WorkspaceScope,
    key: string,
    name: string,
    bytes: Buffer,
    mimeType: string,
    audience?: ResourceScope,
    metadataValue: ImageUploadMetadata = {},
  ) {
    await this.can(scope, permission("asset.image.upload"));
    const metadata = imageUploadMetadataSchema.parse(metadataValue);
    const fingerprint = sha256(
      Buffer.from(
        canonicalJson({
          name,
          sha256: sha256(bytes),
          mimeType,
          ...(audience === undefined ? {} : { scope: audience }),
          ...metadata,
        }),
      ),
    );
    const replay = await this.replay(
      scope,
      "asset.image.upload",
      key,
      fingerprint,
    );
    if (replay) return replay;
    return this.admission.run(scope, "image", async (permit) => {
      const replay = await this.replay(
        scope,
        "asset.image.upload",
        key,
        fingerprint,
      );
      if (replay) return replay;
      const normalized = await normalizeImage(bytes, mimeType);
      const digest = sha256(normalized.bytes);
      const originalDigest = sha256(bytes);
      const id = randomUUID();
      const record: StoredAsset = {
        workspaceId: scope.workspaceId,
        id,
        revision: 1,
        name,
        kind: "image",
        mimeType: "image/png",
        sha256: digest,
        byteLength: normalized.bytes.length,
        width: normalized.width,
        height: normalized.height,
        descriptor: { id, revision: 1, url: contentUrl(scope.workspaceId, id) },
        ...(normalized.vector ? { vector: normalized.vector } : {}),
        original: {
          fileName:
            metadata.fileName ??
            `${name.slice(0, 120)}.${mimeType === "image/svg+xml" ? "svg" : mimeType === "image/jpeg" ? "jpg" : mimeType === "image/webp" ? "webp" : "png"}`,
          mimeType: mimeType as ImageAssetOriginal["mimeType"],
          byteLength: bytes.length,
          sha256: originalDigest,
          width: normalized.originalWidth,
          height: normalized.originalHeight,
          url: contentUrl(scope.workspaceId, id).replace(
            /content$/,
            "original",
          ),
        },
      };
      return this.commit(
        scope,
        "asset.image.upload",
        key,
        fingerprint,
        record,
        audience,
        metadata,
        [normalized.bytes, bytes],
        permit,
      );
    });
  }

  async registeredFonts(scope: WorkspaceScope) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["asset.use"]);
      const rows = await client.query<{
        registered_key: string;
        id: string;
        archived_at: Date | null;
      }>(
        `SELECT a.document->>'registeredKey' AS registered_key,a.id,l.archived_at
         FROM v2_authoring.assets a
         LEFT JOIN v2_authoring.resource_lifecycle l
           ON l.workspace_id=a.workspace_id AND l.kind='font' AND l.resource_id=a.id
         WHERE a.workspace_id=$1 AND a.kind='font'
           AND a.document->>'registeredKey' IS NOT NULL AND l.purged_at IS NULL`,
        [scope.workspaceId],
      );
      const registrations = new Map(
        rows.rows.map((row) => [
          row.registered_key,
          {
            assetId: row.id,
            archivedAt: row.archived_at?.toISOString() ?? null,
          },
        ]),
      );
      return {
        items: this.fonts.list().map((font) => {
          const registration = registrations.get(font.key);
          return { ...font, ...(registration ? { registration } : {}) };
        }),
      };
    });
  }

  async registeredFontContent(scope: WorkspaceScope, key: string) {
    await this.can(scope, ["asset.use"]);
    const { bytes } = await this.fonts.read(key);
    await this.can(scope, ["asset.use"]);
    return bytes;
  }

  async registerFont(
    scope: WorkspaceScope,
    key: string,
    registeredKey: string,
  ) {
    await this.can(scope, permission("asset.font.register"));
    const { metadata, bytes } = await this.fonts.read(registeredKey);
    const digest = sha256(bytes);
    const id = `font-${randomUUID()}`;
    const record: StoredAsset = {
      workspaceId: scope.workspaceId,
      id,
      revision: 1,
      name: metadata.name,
      kind: "font",
      mimeType: "font/woff2",
      registeredKey,
      license: metadata.license,
      source: metadata.source,
      sha256: digest,
      byteLength: bytes.length,
      descriptor: {
        id,
        revision: 1,
        url: contentUrl(scope.workspaceId, id),
        weight: metadata.weight,
        style: metadata.style,
      },
    };
    return this.commit(
      scope,
      "asset.font.register",
      key,
      sha256(Buffer.from(canonicalJson({ registeredKey, metadata }))),
      record,
      "workspace",
      undefined,
      [bytes],
    );
  }

  async uploadFont(
    scope: WorkspaceScope,
    key: string,
    bytes: Buffer,
    metadataValue: unknown,
  ) {
    await this.can(scope, permission("asset.font.upload"));
    const metadata = fontUploadMetadataSchema.parse(metadataValue);
    const fingerprint = sha256(
      Buffer.from(canonicalJson({ ...metadata, sha256: sha256(bytes) })),
    );
    const replay = await this.replay(
      scope,
      "asset.font.upload",
      key,
      fingerprint,
    );
    if (replay) return replay;
    return this.admission.run(scope, "font", async (permit) => {
      const replay = await this.replay(
        scope,
        "asset.font.upload",
        key,
        fingerprint,
      );
      if (replay) return replay;
      const { info, mimeType } = await inspectFont(bytes);
      const digest = sha256(bytes),
        id = `font-${randomUUID()}`;
      const record: StoredAsset = {
        workspaceId: scope.workspaceId,
        id,
        revision: 1,
        kind: "font",
        name: metadata.name,
        mimeType,
        fontInfo: info,
        license: metadata.license,
        source: metadata.source,
        sha256: digest,
        byteLength: bytes.length,
        descriptor: {
          id,
          revision: 1,
          url: contentUrl(scope.workspaceId, id),
          weight: info.weight,
          style: info.style,
        },
      };
      return this.commit(
        scope,
        "asset.font.upload",
        key,
        fingerprint,
        record,
        metadata.scope,
        undefined,
        [bytes],
        permit,
      );
    });
  }

  private replay(
    scope: WorkspaceScope,
    action: AssetAction,
    key: string,
    fingerprint: string,
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, permission(action));
      const row = (
        await client.query<{ request_hash: string; result: StoredAsset }>(
          "SELECT request_hash,result FROM v2_authoring.operations WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4",
          [scope.workspaceId, scope.actorId, action, key],
        )
      ).rows[0];
      if (!row) return null;
      const result = await this.response(client, scope, row.result);
      if (row.request_hash !== fingerprint)
        throw new ApiError(409, "idempotency_conflict");
      return result;
    });
  }

  private commit(
    scope: WorkspaceScope,
    action: AssetAction,
    key: string,
    fingerprint: string,
    record: StoredAsset,
    audience: ResourceScope = "workspace",
    metadata?: ImageUploadMetadata,
    content: Buffer[] = [],
    permit?: WorkloadPermit,
  ) {
    return transaction(this.pool, async (client) => {
      const identity = [scope.workspaceId, scope.actorId, action, key];
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [canonicalJson(identity)],
      );
      const prior = await client.query<{
        request_hash: string;
        result: StoredAsset;
      }>(
        "SELECT request_hash, result FROM v2_authoring.operations WHERE workspace_id = $1 AND actor_id = $2 AND action = $3 AND key = $4",
        identity,
      );
      if (prior.rows[0]) {
        await authorize(client, scope, permission(action));
        const result = await this.response(client, scope, prior.rows[0].result);
        if (prior.rows[0].request_hash !== fingerprint)
          throw new ApiError(409, "idempotency_conflict");
        return result;
      }
      // Only content/operation locks are held during preparation. Membership is
      // checked afterwards so a permission change can complete without waiting.
      for (const digest of [...new Set(content.map(sha256))].sort())
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [canonicalJson(["asset-content", digest])],
        );
      for (const data of content) await this.files.put(data);
      await authorize(client, scope, permission(action));
      if (action === "asset.font.register" && record.kind === "font") {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [
            canonicalJson([
              "font-registration",
              scope.workspaceId,
              record.registeredKey,
            ]),
          ],
        );
        const existing = await client.query<{ archived_at: Date | null }>(
          `SELECT l.archived_at FROM v2_authoring.assets a LEFT JOIN v2_authoring.resource_lifecycle l ON l.workspace_id=a.workspace_id AND l.kind='font' AND l.resource_id=a.id WHERE a.workspace_id=$1 AND a.kind='font' AND a.document->>'registeredKey'=$2 AND l.purged_at IS NULL LIMIT 1`,
          [scope.workspaceId, record.registeredKey],
        );
        if (existing.rows[0])
          throw new ApiError(
            409,
            existing.rows[0].archived_at ? "resource_in_use" : "already_exists",
          );
      }
      await permit?.assert(client);
      let origin = null;
      if (record.kind === "image" && record.derivedFrom) {
        const source = await findAccessibleAsset(
          client,
          scope,
          record.derivedFrom.asset.id,
          record.derivedFrom.asset.revision,
        );
        if (source?.kind !== "image" || !source.original)
          throw new ApiError(404, "not_found");
        origin = await snapshotResourceSource(client, {
          workspaceId: scope.workspaceId,
          kind: "image",
          id: source.id,
          revision: source.revision,
          title: (source.metadata?.title ?? source.name).slice(0, 160),
          description: source.metadata?.description ?? "",
        });
      }
      if (metadata?.programId)
        await validateProgramLinks(client, scope.workspaceId, [
          metadata.programId,
        ]);
      await client.query(
        "INSERT INTO v2_authoring.assets(workspace_id, id, revision, kind, document, access_scope, owner_actor_id) VALUES ($1, $2, 1, $3, $4::jsonb, $5, $6)",
        [
          scope.workspaceId,
          record.id,
          record.kind,
          JSON.stringify(record),
          audience,
          scope.actorId,
        ],
      );
      if (record.kind === "image")
        await recordResourceCreation(client, scope, "image", record.id, origin);
      if (record.kind === "image" && metadata) {
        await client.query(
          `INSERT INTO v2_authoring.image_asset_metadata(workspace_id,asset_id,title,program_id,description)
           VALUES($1,$2,$3,$4,$5)`,
          [
            scope.workspaceId,
            record.id,
            record.name.slice(0, 120),
            metadata.programId ?? null,
            metadata.description ?? "",
          ],
        );
      }
      await client.query(
        "INSERT INTO v2_authoring.operations(workspace_id, actor_id, action, key, request_hash, result) VALUES ($1,$2,$3,$4,$5,$6::jsonb)",
        [...identity, fingerprint, JSON.stringify(record)],
      );
      await client.query(
        `INSERT INTO v2_authoring.audit(workspace_id, actor_id, action, key, target_id, before_revision, after_revision, changed_sections)
         VALUES ($1,$2,$3,$4,$5,NULL,1,ARRAY['asset.registered'])`,
        [...identity, record.id],
      );
      const result = await this.response(client, scope, record);
      await permit?.assert(client);
      return result;
    });
  }

  private async response(
    client: PoolClient,
    scope: WorkspaceScope,
    record: StoredAsset,
  ): Promise<AssetRecord> {
    checkedStoredAsset(record, scope.workspaceId);
    const current = await findAccessibleAsset(
      client,
      scope,
      record.id,
      record.revision,
    );
    if (!current) throw new ApiError(404, "not_found");
    checkedAssetRecord(current, scope.workspaceId, record.id, record.revision);
    if (current.sha256 !== record.sha256 || current.kind !== record.kind)
      throw Error("asset_receipt_identity");
    return current;
  }

  operation(scope: WorkspaceScope, action: AssetAction, key: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, permission(action));
      const found = await client.query<{ result: StoredAsset }>(
        "SELECT result FROM v2_authoring.operations WHERE workspace_id = $1 AND actor_id = $2 AND action = $3 AND key = $4",
        [scope.workspaceId, scope.actorId, action, key],
      );
      return found.rows[0]
        ? {
            status: "committed",
            action,
            key,
            result:
              action === "asset.image.derivative"
                ? derivativeResult(
                    await this.response(client, scope, found.rows[0].result),
                  )
                : await this.response(client, scope, found.rows[0].result),
          }
        : { status: "unknown" };
    });
  }

  list(
    scope: WorkspaceScope,
    kind: "image" | "font" | undefined,
    after: string | undefined,
    limit: number,
    filter: ScopeFilter = "all",
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["asset.use"]);
      const rows = await client.query<AssetAccessRow>(
        `SELECT a.document - 'vector' AS document, a.access_scope, a.owner_actor_id, ${workspaceAssetAccess} AS workspace_usable,
         ${assetMetadataProjection("$5")}
         FROM v2_authoring.assets a WHERE a.workspace_id = $1
         AND ${activeResourceSql("a.kind", "a.workspace_id", "a.id", true)}
         AND ($2::text IS NULL OR a.kind = $2) AND ($3::text IS NULL OR a.id COLLATE "C" > $3)
         AND NOT (a.document ? 'derivedFrom')
         AND (${workspaceAssetAccess} OR a.owner_actor_id = $5)
         AND ($6 = 'all' OR ($6 = 'workspace' AND ${workspaceAssetAccess})
           OR ($6 = 'private' AND a.access_scope = 'private' AND a.owner_actor_id = $5 AND NOT ${workspaceAssetAccess}))
         ORDER BY a.id COLLATE "C" LIMIT $4`,
        [
          scope.workspaceId,
          kind ?? null,
          after ?? null,
          limit + 1,
          scope.actorId,
          filter,
        ],
      );
      const items = rows.rows
        .slice(0, limit)
        .map((row) => checkedAssetRecord(assetRecord(row), scope.workspaceId));
      return {
        items,
        nextCursor:
          rows.rows.length > limit ? (items.at(-1)?.id ?? null) : null,
      };
    });
  }

  get(scope: WorkspaceScope, id: string, revision: number) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["asset.use"]);
      const record = await findAccessibleAsset(client, scope, id, revision);
      if (!record) throw new ApiError(404, "not_found");
      return checkedAssetRecord(record, scope.workspaceId, id, revision);
    });
  }

  async download(
    scope: WorkspaceScope,
    id: string,
    revision: number,
    original: boolean,
    signal?: AbortSignal,
  ) {
    const read = () =>
      transaction(this.pool, async (client) => {
        await authorize(client, scope, ["asset.use"]);
        const asset = await findAccessibleAsset(client, scope, id, revision);
        if (!asset || (original && (asset.kind !== "image" || !asset.original)))
          throw new ApiError(404, "not_found");
        const record = checkedAssetRecord(
          asset,
          scope.workspaceId,
          id,
          revision,
        );
        return original && record.kind === "image" && record.original
          ? record.original
          : record;
      });
    const captured = await read();
    const stream = await checkedAssetStream(this.files, captured, signal);
    try {
      // No DB connection/authority lock is held during filesystem verification or transmission.
      signal?.throwIfAborted();
      const current = await read();
      if (
        current.sha256 !== captured.sha256 ||
        current.byteLength !== captured.byteLength ||
        current.mimeType !== captured.mimeType
      )
        throw new ApiError(503, "asset_unavailable");
      signal?.throwIfAborted();
      return {
        stream,
        byteLength: captured.byteLength,
        mimeType: captured.mimeType,
        ...(original && "fileName" in captured
          ? { fileName: captured.fileName }
          : {}),
      };
    } catch (error) {
      stream.destroy();
      throw error;
    }
  }
  /** Raw files have a separate ACL. A publication grant alone never reaches this path. */
  original(scope: WorkspaceScope, id: string, revision: number) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["asset.use"]);
      const record = await findAccessibleAsset(client, scope, id, revision);
      if (record?.kind !== "image" || !record.original)
        throw new ApiError(404, "not_found");
      checkedAssetRecord(record, scope.workspaceId, id, revision);
      return {
        record,
        original: record.original,
        bytes: await checkedAssetBytes(this.files, record.original),
      };
    });
  }

  async prepareDerivative(
    scope: WorkspaceScope,
    id: string,
    revision: number,
    key: string,
    value: unknown,
  ) {
    // Creating another managed file uses the existing asset.upload capability.
    // It also requires raw-original access; output publication grants are insufficient.
    await this.can(scope, permission("asset.image.derivative"));
    const request = imageDerivativeRequestSchema.parse(value);
    const {
      record: source,
      original,
      bytes,
    } = await this.original(scope, id, revision);
    const fingerprint = sha256(
      Buffer.from(
        canonicalJson({
          id,
          revision,
          ...request,
          originalSha256: original.sha256,
        }),
      ),
    );
    const replay = await this.replay(
      scope,
      "asset.image.derivative",
      key,
      fingerprint,
    );
    if (replay) return derivativeResult(replay);
    return this.admission.run(scope, "image", async (permit) => {
      const replay = await this.replay(
        scope,
        "asset.image.derivative",
        key,
        fingerprint,
      );
      if (replay) return derivativeResult(replay);
      await this.original(scope, id, revision);
      // Keep an existing vector's preview/output relationship independent of
      // future importer changes; its raw original is still verified above.
      const normalized = await normalizeImage(
        source.vector ? Buffer.from(source.vector.svg) : bytes,
        original.mimeType,
        request,
      );
      const digest = sha256(normalized.bytes);
      const targetId = randomUUID();
      const record: StoredAsset = {
        workspaceId: scope.workspaceId,
        id: targetId,
        revision: 1,
        name: `${source.name.slice(0, 140)} · 출력 영역`,
        kind: "image",
        mimeType: "image/png",
        sha256: digest,
        byteLength: normalized.bytes.length,
        width: normalized.width,
        height: normalized.height,
        descriptor: {
          id: targetId,
          revision: 1,
          url: contentUrl(scope.workspaceId, targetId),
        },
        derivedFrom: {
          asset: { id, revision },
          sourceRegion: normalized.sourceRegion,
          originalPixels: {
            width: normalized.originalWidth,
            height: normalized.originalHeight,
          },
        },
      };
      const saved = await this.commit(
        scope,
        "asset.image.derivative",
        key,
        fingerprint,
        record,
        source.access.scope,
        undefined,
        [normalized.bytes],
        permit,
      );
      return derivativeResult(saved);
    });
  }

  resolve(scope: WorkspaceScope, value: unknown) {
    const request = resolveAssetsRequest.parse(value);
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["asset.use"]);
      const result: { images: AssetRecord[]; fonts: AssetRecord[] } = {
        images: [],
        fonts: [],
      };
      for (const kind of ["images", "fonts"] as const) {
        const seen = new Set<string>();
        for (const ref of request[kind]) {
          if (seen.has(ref.id)) throw new ApiError(400, "invalid_request");
          seen.add(ref.id);
          const record = await findAccessibleAsset(
            client,
            scope,
            ref.id,
            ref.revision,
            request.usage,
          );
          if (!record || record.kind !== (kind === "images" ? "image" : "font"))
            throw new ApiError(404, "not_found");
          checkedAssetRecord(record, scope.workspaceId, ref.id, ref.revision);
          result[kind].push(record);
        }
      }
      return result;
    });
  }

  inspectDraft(scope: WorkspaceScope, id: string, revision: number) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read", "asset.use"]);
      const { draft, archived, access } = await readAccessibleDraft(
        client,
        scope,
        id,
      );
      if (archived) throw new ApiError(404, "not_found");
      if (draft.revision !== revision)
        throw new ApiError(409, "revision_conflict", draft.revision);
      const diagnostics: { code: string; path: (string | number)[] }[] = [];
      const images = new Map<string, StoredAsset>();
      const records: StoredAsset[] = [];
      const emptyImages = emptyImageReferences(draft.scene, draft.editorSource);
      for (const catalog of ["assets", "fonts"] as const) {
        for (const [index, descriptor] of draft.scene[catalog].entries()) {
          const path = ["scene", catalog, index];
          const stored = await findAccessibleAsset(
            client,
            scope,
            descriptor.id,
            descriptor.revision,
            access.scope === "private" ? "personal" : "workspace",
          );
          if (
            !stored ||
            stored.kind !== (catalog === "assets" ? "image" : "font")
          ) {
            diagnostics.push({ code: "asset_not_available", path });
            continue;
          }
          if (canonicalJson(stored.descriptor) !== canonicalJson(descriptor)) {
            diagnostics.push({ code: "asset_descriptor_mismatch", path });
            continue;
          }
          try {
            const bytes = await this.files.read(
              stored.sha256,
              stored.byteLength,
            );
            const empty = emptyImages.get(
              canonicalJson([stored.id, stored.revision]),
            );
            if (empty && !(await validEmptyImage(stored, bytes)))
              diagnostics.push({
                code: "editor_empty_image_invalid",
                path: empty.path,
              });
          } catch {
            diagnostics.push({ code: "asset_unavailable", path });
          }
          records.push(stored);
          if (stored.kind === "image") images.set(stored.id, stored);
        }
      }
      diagnostics.push(...staticEditorFontIssues(draft.editorSource, records));
      diagnostics.push(
        ...staticEditorVectorIssues(draft.editorSource, records),
      );
      diagnostics.push(
        ...(await staticEditorImageOutputIssues(
          client,
          scope,
          draft.editorSource,
          draft.scene,
          records,
        )),
      );
      for (const { ref, path } of emptyImages.values())
        if (images.get(ref.id)?.revision !== ref.revision)
          diagnostics.push({ code: "editor_empty_image_invalid", path });
      for (const [familyIndex, family] of draft.scene.assetFamilies.entries()) {
        for (const [index, variant] of family.variants.entries()) {
          const stored = images.get(variant.asset.id);
          if (
            stored?.kind !== "image" ||
            stored.revision !== variant.asset.revision ||
            stored.sha256 !== variant.sha256 ||
            stored.width !== variant.pixelWidth ||
            stored.height !== variant.pixelHeight
          )
            diagnostics.push({
              code: "asset_variant_mismatch",
              path: ["scene", "assetFamilies", familyIndex, "variants", index],
            });
        }
      }
      return {
        draftId: id,
        revision,
        kind: "asset-integrity-only",
        status: diagnostics.length ? "blocked" : "ready",
        diagnostics,
      };
    });
  }
}

export function derivativeResult(asset: AssetRecord) {
  if (asset.kind !== "image" || !asset.derivedFrom)
    throw new ApiError(404, "not_found");
  return {
    asset,
    sourceRegion: asset.derivedFrom.sourceRegion,
    pixels: { width: asset.width, height: asset.height },
    originalPixels: asset.derivedFrom.originalPixels,
  };
}
