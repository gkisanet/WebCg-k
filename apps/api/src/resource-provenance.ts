import {
  provenanceKindSchema,
  type ResourceSource,
  resourceProvenanceSchema,
  resourceSourceSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { transaction } from "./db";
import { resourceId } from "./drafts";
import { ApiError } from "./errors";
import { assertResourceActive } from "./resource-lifecycle-state";
import { authorize, type WorkspaceScope } from "./workspaces";

type Kind = z.infer<typeof provenanceKindSchema>;
const tables = {
  graphic: "drafts",
  grid: "catalog_resources",
  html: "catalog_resources",
  image: "assets",
  bundle: "graphic_bundles",
} as const;

/** Read only attribution, never private source documents. Older resources use their creation audit. */
export async function resourceAttribution(
  client: PoolClient,
  workspaceId: string,
  kind: Kind,
  id: string,
) {
  const stored = (
    await client.query<{
      creator_id: string;
      creator_label: string;
      created_at: Date;
      source: unknown;
    }>(
      "SELECT creator_id,creator_label,created_at,source FROM v2_authoring.resource_provenance WHERE workspace_id=$1 AND kind=$2 AND resource_id=$3",
      [workspaceId, kind, id],
    )
  ).rows[0];
  if (stored)
    return {
      createdAt: stored.created_at.toISOString(),
      creator: { id: stored.creator_id, label: stored.creator_label },
      source: stored.source ? resourceSourceSchema.parse(stored.source) : null,
    };
  const actions =
    kind === "graphic"
      ? ["draft.create", "publication.copy"]
      : kind === "grid" || kind === "html"
        ? ["catalog.create", "catalog.share"]
        : kind === "bundle"
          ? ["bundle.publish"]
          : ["asset.image.upload", "asset.image.derivative"];
  const row = (
    await client.query<{
      actor_id: string;
      actor_label: string | null;
      created_at: Date;
    }>(
      `SELECT a.actor_id,m.actor_label,a.created_at FROM v2_authoring.audit a
     LEFT JOIN v2_authoring.memberships m ON m.workspace_id=a.workspace_id AND m.actor_id=a.actor_id
     WHERE a.workspace_id=$1 AND a.target_id=$2 AND a.action=ANY($3::text[]) ORDER BY a.id LIMIT 1`,
      [workspaceId, id, actions],
    )
  ).rows[0];
  return {
    createdAt: row?.created_at.toISOString() ?? null,
    creator: row
      ? { id: row.actor_id, label: row.actor_label ?? row.actor_id }
      : null,
    source: null,
  };
}

async function legacySource(
  client: PoolClient,
  workspaceId: string,
  kind: Kind,
  id: string,
) {
  if (kind === "graphic") {
    const source = (
      await client.query<{
        workspace_id: string;
        source_id: string;
        revision: string;
        title: string;
      }>(
        `SELECT o.source_workspace_id AS workspace_id,p.document#>>'{sourceDraft,id}' AS source_id,o.source_revision AS revision,p.document#>>'{metadata,title}' AS title
       FROM v2_authoring.graphic_origins o JOIN v2_authoring.publications p ON p.workspace_id=o.source_workspace_id AND p.graphic_id=o.source_graphic_id AND p.revision=o.source_revision WHERE o.workspace_id=$1 AND o.draft_id=$2`,
        [workspaceId, id],
      )
    ).rows[0];
    if (source)
      return snapshotResourceSource(client, {
        workspaceId: source.workspace_id,
        kind,
        id: source.source_id,
        revision: Number(source.revision),
        title: source.title,
        description: "",
      });
  } else if (kind === "grid" || kind === "html") {
    const source = (
      await client.query<{
        shared_source_id: string;
        shared_source_revision: string;
        title: string;
        description: string;
      }>(
        "SELECT shared_source_id,shared_source_revision,document->>'title' AS title,document->>'description' AS description FROM v2_authoring.catalog_resources WHERE workspace_id=$1 AND id=$2 AND shared_source_id IS NOT NULL",
        [workspaceId, id],
      )
    ).rows[0];
    if (source)
      return snapshotResourceSource(client, {
        workspaceId,
        kind,
        id: source.shared_source_id,
        revision: Number(source.shared_source_revision),
        title: source.title,
        description: source.description,
      });
  }
  return null;
}

export async function snapshotResourceSource(
  client: PoolClient,
  source: Omit<ResourceSource, "createdAt" | "creator">,
) {
  const attribution = await resourceAttribution(
    client,
    source.workspaceId,
    source.kind,
    source.id,
  );
  return resourceSourceSchema.parse({
    ...source,
    createdAt: attribution.createdAt,
    creator: attribution.creator,
  });
}

export async function recordResourceCreation(
  client: PoolClient,
  scope: WorkspaceScope,
  kind: Kind,
  id: string,
  source: ResourceSource | null = null,
) {
  if (source) {
    // Carry server-owned re-sharing restrictions through Save As and team copies.
    await client.query(
      `INSERT INTO v2_authoring.global_resource_origins(workspace_id,kind,resource_id,share_id,share_revision,allow_reshare)
       SELECT $1,$2,$3,share_id,share_revision,allow_reshare FROM v2_authoring.global_resource_origins
       WHERE workspace_id=$4 AND kind=$5 AND resource_id=$6 ON CONFLICT DO NOTHING`,
      [scope.workspaceId, kind, id, source.workspaceId, source.kind, source.id],
    );
  }
  const member = (
    await client.query<{ actor_label: string | null }>(
      "SELECT actor_label FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
      [scope.workspaceId, scope.actorId],
    )
  ).rows[0];
  await client.query(
    "INSERT INTO v2_authoring.resource_provenance(workspace_id,kind,resource_id,creator_id,creator_label,source) VALUES($1,$2,$3,$4,$5,$6::jsonb)",
    [
      scope.workspaceId,
      kind,
      id,
      scope.actorId,
      scope.actorLabel ?? member?.actor_label ?? scope.actorId,
      source ? JSON.stringify(resourceSourceSchema.parse(source)) : null,
    ],
  );
}

export function registerResourceProvenance(app: FastifyInstance, pool: Pool) {
  app.get(
    "/api/v2/workspaces/:workspaceId/resource-provenance/:kind/:resourceId",
    async (request) => {
      const {
        workspaceId,
        kind,
        resourceId: id,
      } = z
        .strictObject({
          workspaceId: resourceId,
          kind: provenanceKindSchema,
          resourceId,
        })
        .parse(request.params);
      const scope = { workspaceId, actorId: request.actorId };
      const { publicationRevision } = z
        .strictObject({
          publicationRevision: z.coerce
            .number()
            .int()
            .positive()
            .max(Number.MAX_SAFE_INTEGER)
            .optional(),
        })
        .parse(request.query);
      return transaction(pool, async (client) => {
        await authorize(
          client,
          scope,
          kind === "image" ? ["asset.use"] : ["draft.read"],
        );
        if (publicationRevision !== undefined) {
          if (kind !== "graphic") throw new ApiError(400, "invalid_request");
          const publication = (
            await client.query<{ source_id: string }>(
              "SELECT document#>>'{sourceDraft,id}' AS source_id FROM v2_authoring.publications WHERE workspace_id=$1 AND graphic_id=$2 AND revision=$3",
              [workspaceId, id, publicationRevision],
            )
          ).rows[0];
          if (!publication) throw new ApiError(404, "not_found");
          const attribution = await resourceAttribution(
            client,
            workspaceId,
            kind,
            publication.source_id,
          );
          return resourceProvenanceSchema.parse({
            kind,
            id,
            ...attribution,
            source:
              attribution.source ??
              (await legacySource(
                client,
                workspaceId,
                kind,
                publication.source_id,
              )),
          });
        }
        const restricted = kind !== "bundle";
        const row = await client.query(
          `SELECT 1 FROM v2_authoring.${tables[kind]} r WHERE workspace_id=$1 AND id=$2 ${kind === "grid" || kind === "html" || kind === "image" ? "AND kind=$4" : ""} ${restricted ? `AND (access_scope='workspace' OR owner_actor_id=$3 ${kind === "image" ? "OR EXISTS(SELECT 1 FROM v2_authoring.image_asset_workspace_grants g WHERE g.workspace_id=r.workspace_id AND g.asset_id=r.id AND g.asset_revision=r.revision)" : ""})` : ""} LIMIT 1`,
          [
            workspaceId,
            id,
            ...(restricted ? [scope.actorId] : []),
            ...(kind === "grid" || kind === "html" || kind === "image"
              ? [kind]
              : []),
          ],
        );
        if (!row.rowCount) throw new ApiError(404, "not_found");
        await assertResourceActive(client, workspaceId, kind, id);
        const attribution = await resourceAttribution(
          client,
          workspaceId,
          kind,
          id,
        );
        return resourceProvenanceSchema.parse({
          kind,
          id,
          ...attribution,
          source:
            attribution.source ??
            (await legacySource(client, workspaceId, kind, id)),
        });
      });
    },
  );
}
