import {
  canonicalJson,
  HTML_OUTPUT_RUNTIME_VERSION,
  htmlRequiredImages,
  materializeGraphicUsage,
  materializeNativeMotionUsage,
  RUNTIME_VERSION,
  THUMBNAIL_METHOD,
  type Thumbnail,
  thumbnailMediaQuerySchema,
  thumbnailParamsSchema,
  thumbnailSizeSchema,
} from "@webcg/contracts";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import type { z } from "zod";
import type { ThumbnailCaptureInput } from "../../studio/src/services/thumbnail-capture";
import { type AssetFiles, sha256 } from "./asset-files";
import { AssetService } from "./assets";
import { CatalogStore } from "./catalog-resources";
import { transaction } from "./db";
import { ApiError } from "./errors";
import { PublicationStore } from "./publications";
import type { ThumbnailCache } from "./thumbnail-cache";
import {
  checkedThumbnailEntry,
  checkedThumbnailTarget,
} from "./thumbnail-integrity";
import type { ThumbnailRenderer } from "./thumbnail-renderer";
import { WorkloadAdmission } from "./workload-admission";
import { authorize, type WorkspaceScope } from "./workspaces";

const params = thumbnailParamsSchema;
type Target = z.infer<typeof params> & { width: number; height: number };
export function registerThumbnailRoutes(
  app: FastifyInstance,
  options: {
    pool: Pool;
    files?: AssetFiles;
    renderer?: ThumbnailRenderer;
    cache?: ThumbnailCache;
  },
) {
  const native = new PublicationStore(options.pool, options.files);
  const html = new CatalogStore(options.pool, options.files);
  const assets = options.files
    ? new AssetService(options.pool, options.files)
    : null;
  async function prepare(
    scope: WorkspaceScope,
    target: Target,
    withBytes: boolean,
  ) {
    await transaction(options.pool, (client) =>
      authorize(client, scope, ["draft.read", "asset.use"]),
    );
    const publication =
      target.kind === "native"
        ? await native.get(scope, target.id, target.revision)
        : await html.htmlPublication(scope, target.id, target.revision);
    const input: ThumbnailCaptureInput = {
      width: target.width,
      height: target.height,
      assets: [],
    };
    let refs: Array<{ id: string; revision: number; url: string }>;
    if ("definition" in publication) {
      const usage = {
        schemaVersion: 1,
        workspaceId: scope.workspaceId,
        cuesheetId: "thumbnail",
        id: "thumbnail",
        revision: 1,
        title: "썸네일",
        parentId: null,
        instance: {
          id: "thumbnail",
          revision: 1,
          definitionRef: { id: target.id, revision: target.revision },
          variantId: null,
          overrides: {},
        },
        data: { revision: 1, values: {} },
      };
      const scene = publication.definition.base;
      const motion =
        !!publication.definition.editorSource?.document.motion?.steps.length;
      const request = {
        schemaVersion: 1,
        publication,
        usage,
        dataAssets: {
          schemaVersion: 1,
          workspaceId: scope.workspaceId,
          assets: [],
          assetFamilies: [],
        },
        output: {
          width: scene.width,
          height: scene.height,
          imageQuality: motion ? "strict" : "allow-upscale",
        },
        runtimeVersion: RUNTIME_VERSION,
        timeMs: 0,
      };
      input.native = motion
        ? materializeNativeMotionUsage(request).input
        : materializeGraphicUsage(request).input;
      const document =
        "kind" in input.native
          ? input.native.input.document
          : input.native.document;
      refs = [...document.fonts, ...document.assets];
    } else {
      input.html = publication.document;
      refs = [
        ...(publication.document.fonts ?? []).map((binding) => binding.font),
        ...htmlRequiredImages(publication.document).map((image) => image.asset),
      ];
    }
    const unique = [
      ...new Map(
        refs.map((ref) => [`${ref.id}@${ref.revision}`, ref]),
      ).values(),
    ].sort((a, b) => a.id.localeCompare(b.id) || a.revision - b.revision);
    const identities = [];
    let retained = 0;
    for (const ref of unique) {
      if (!assets) throw new ApiError(503, "asset_unavailable");
      const record = await assets.get(scope, ref.id, ref.revision);
      retained += record.byteLength;
      if (retained > 128 * 1024 * 1024 || record.descriptor.url !== ref.url)
        throw new ApiError(422, "usage_invalid");
      identities.push({
        id: ref.id,
        revision: ref.revision,
        sha256: record.sha256,
        byteLength: record.byteLength,
      });
      if (withBytes) {
        const bytes = await options.files?.read(
          record.sha256,
          record.byteLength,
        );
        if (!bytes) throw new ApiError(503, "asset_unavailable");
        input.assets.push({
          url: ref.url,
          mimeType: record.mimeType,
          bytes: bytes.toString("base64"),
        });
      }
    }
    const key = sha256(
      Buffer.from(
        canonicalJson({
          target,
          publication,
          identities,
          method: THUMBNAIL_METHOD,
          runtimeVersion: RUNTIME_VERSION,
          htmlRuntimeVersion: HTML_OUTPUT_RUNTIME_VERSION,
        }),
      ),
    );
    return { key, input };
  }
  const base =
    "/api/v2/workspaces/:workspaceId/thumbnails/:kind/:id/revisions/:revision";
  async function handle(
    request: FastifyRequest,
    reply: FastifyReply,
    media?: "poster" | "motion",
  ) {
    const identity = params.parse(request.params);
    const query = (
      media ? thumbnailMediaQuerySchema : thumbnailSizeSchema
    ).parse(request.query);
    const target = { ...identity, width: query.width, height: query.height };
    const scope = {
      workspaceId: identity.workspaceId,
      actorId: request.actorId,
    };
    const before = await prepare(scope, target, false);
    const cache = options.cache;
    if (!cache || (!media && !options.renderer))
      throw new ApiError(503, "thumbnail_unavailable");
    if (media && (query as { key?: string }).key !== before.key)
      throw new ApiError(404, "not_found");
    const abort = new AbortController();
    const cancelled = () => {
      if (!reply.raw.writableEnded) abort.abort();
    };
    reply.raw.once("close", cancelled);
    try {
      const entry = media
        ? await cache.read(before.key)
        : await cache.get(
            before.key,
            (signal) =>
              new WorkloadAdmission(options.pool).run(
                scope,
                "thumbnail",
                async (permit) => {
                  const prepared = await prepare(scope, target, true);
                  if (before.key !== prepared.key)
                    throw new ApiError(409, "thumbnail_changed");
                  const pixels = await options
                    .renderer?.(prepared.input, permit.signal)
                    .catch(() => {
                      throw new ApiError(503, "thumbnail_unavailable");
                    });
                  if (!pixels) throw new ApiError(503, "thumbnail_unavailable");
                  const metadata: Thumbnail = {
                    schemaVersion: 1,
                    ...target,
                    key: before.key,
                    method: THUMBNAIL_METHOD,
                    durationMs: pixels.durationMs,
                    poster: {
                      mimeType: "image/png",
                      byteLength: pixels.poster.length,
                      sha256: sha256(pixels.poster),
                    },
                    motion: pixels.motion
                      ? {
                          mimeType: "video/webm",
                          byteLength: pixels.motion.length,
                          sha256: sha256(pixels.motion),
                        }
                      : null,
                  };
                  return { metadata, ...pixels };
                },
                signal,
              ),
            abort.signal,
          );
      if (!entry) throw new ApiError(404, "not_found");
      checkedThumbnailEntry(entry, before.key);
      checkedThumbnailTarget(entry.metadata, target, before.key);
      const after = await prepare(scope, target, false);
      abort.signal.throwIfAborted();
      if (before.key !== after.key)
        throw new ApiError(409, "thumbnail_changed");
      reply
        .header("Cache-Control", "private, no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Cross-Origin-Resource-Policy", "same-origin");
      if (!media) return entry.metadata;
      const bytes = media === "poster" ? entry.poster : entry.motion;
      if (!bytes) throw new ApiError(404, "not_found");
      return reply
        .type(media === "poster" ? "image/png" : "video/webm")
        .send(bytes);
    } finally {
      reply.raw.removeListener("close", cancelled);
    }
  }
  app.get(base, (request, reply) => handle(request, reply));
  app.get(`${base}/poster`, (request, reply) =>
    handle(request, reply, "poster"),
  );
  app.get(`${base}/motion`, (request, reply) =>
    handle(request, reply, "motion"),
  );
  app.addHook("onClose", async () => {
    await options.cache?.close();
  });
}
