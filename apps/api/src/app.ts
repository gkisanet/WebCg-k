import {
  assetImageUploadQuerySchema,
  assetPageQuerySchema,
  assetRegisteredFontKeySchema,
  assetRegisterFontRequestSchema,
  cuesheetListQuerySchema,
  nativeDraftQuerySchema,
  nativeHistoryQuerySchema,
  nativeInspectRequestSchema,
  nativePublicationQuerySchema,
  nativeRevisionsQuerySchema,
  operationPreparationActionSchema,
  operationPreparationIdSchema,
  operationResultChunkQuerySchema,
  programListQuerySchema,
  sessionQuerySchema,
  type WorkspaceOperationAction,
  workspaceOperationActionSchema,
} from "@webcg/contracts";
import Fastify from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import {
  type ApiServiceRole,
  serviceAllowsPath,
} from "../../../packages/contracts/src/playout-routing";
import { registerAiContract } from "./ai-contract";
import { type AiSettingsService, registerAiSettings } from "./ai-settings";
import { ApiMetrics, registerApiMetrics } from "./api-metrics";
import { registerAssetContract } from "./asset-contract";
import { sendAssetDownload } from "./asset-download";
import type { AssetFiles } from "./asset-files";
import { registerAssetMetadataRoutes } from "./asset-metadata";
import { AssetService } from "./assets";
import type { Authenticate } from "./auth";
import { registerAuthoringContract } from "./authoring-contract";
import { registerAutomationRoutes } from "./automation";
import { registerAutomationAlertRoutes } from "./automation-alerts";
import { registerAutomationApprovalRoutes } from "./automation-approvals";
import { registerAutomationContract } from "./automation-contract";
import { registerAutomationGrantRoutes } from "./automation-grants";
import { registerAutomationOutputGrantRoutes } from "./automation-output-grants";
import { registerAutomationPlayoutRoutes } from "./automation-playout";
import { registerBundleRoutes } from "./bundles";
import { registerCatalogContract } from "./catalog-contract";
import { registerCatalogRoutes } from "./catalog-resources";
import { registerCommunicationRoutes } from "./communication";
import { registerCommunicationContract } from "./communication-contract";
import { registerCommunicationNews } from "./communication-news";
import { registerCommunicationNotices } from "./communication-notices";
import { registerContextProjectContract } from "./context-project-contract";
import {
  type ContextualAction,
  type ContextualReader,
  contextualOperationResult,
} from "./contextual-operation-result";
import { registerCueWorkflowContract } from "./cue-workflow-contract";
import { readWorkflowOperation } from "./cue-workflow-integrity";
import { type CueAiGateway, registerCuesheetAi } from "./cuesheet-ai";
import { registerCuesheetDesignRoutes } from "./cuesheet-designs";
import { registerCuesheetHandoff } from "./cuesheet-handoff";
import {
  cuesheetOperationResult,
  isCachedCuesheetAction,
} from "./cuesheet-operation-result";
import { registerCuesheetPlayoutRoutes } from "./cuesheet-playout";
import { registerCuesheetWorkflow } from "./cuesheet-workflow";
import { CuesheetStore } from "./cuesheets";
import { registerDesignLibraryContract } from "./design-library-contract";
import {
  designLibraryOperationResult,
  isCachedDesignLibraryAction,
} from "./design-library-operation-result";
import { registerDesignTasks } from "./design-tasks";
import {
  registerDocumentContract,
  registerDocumentRoutes,
} from "./document-contract";
import { DraftStore, operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import { fontUploadMetadataSchema, MAX_FONT_UPLOAD_BYTES } from "./font-upload";
import { registerGlobalSharing } from "./global-sharing";
import { registerGraphicResourceMetadataRoutes } from "./graphic-resource-metadata";
import { registerGraphicSharingRoutes } from "./graphic-sharing";
import { registerHandoffNotifications } from "./handoff-notifications";
import { registerHtmlAi } from "./html-ai";
import {
  HtmlValidationService,
  type HtmlValidator,
  registerHtmlValidationRoutes,
} from "./html-validations";
import { withHttpAbort } from "./http-abort";
import { MAX_UPLOAD_BYTES } from "./image-upload";
import { registerLifecycleContract } from "./lifecycle-contract";
import { registerLiveStudioRelay } from "./live-studio-relay";
import {
  readMemberManagementOperation,
  registerMemberManagement,
} from "./member-management";
import { registerOnboarding } from "./onboarding";
import { registerOnboardingContract } from "./onboarding-contract";
import { readOnboardingOperation } from "./onboarding-integrity";
import { registerWorkspaceOperationContract } from "./operation-contract";
import { operationResultTransfer } from "./operation-result";
import { OperationResultPreparations } from "./operation-result-preparations";
import { registerOutputClientRoutes } from "./output-clients";
import { registerOutputSyncRoutes } from "./output-sync";
import { registerPlayoutMonitorRoutes } from "./playout-monitor";
import {
  PlayoutOutputPreparationStore,
  registerPlayoutOutputRoutes,
} from "./playout-output-preparations";
import { registerPlayoutRoutes } from "./playout-projects";
import { registerPlayoutQualificationRoutes } from "./playout-qualification";
import { registerPlayoutSessionContract } from "./playout-session-contract";
import { registerPlayoutSessionRoutes } from "./playout-sessions";
import { registerPlayoutSourceRoutes } from "./playout-source";
import { registerPlayoutSourceNotifications } from "./playout-source-notifications";
import { registerPlayoutUrgentRoutes } from "./playout-urgent";
import { registerProductionContract } from "./production-contract";
import { registerProgramDesignRoutes } from "./program-designs";
import { ProgramStore } from "./programs";
import {
  isCachedProjectAction,
  projectOperationResult,
} from "./project-operation-result";
import { registerProjectWorkflowContract } from "./project-workflow-contract";
import { PublicationStore } from "./publications";
import type { RegisteredFonts } from "./registered-fonts";
import { measureRequestWork } from "./request-work";
import { registerResourceLifecycleRoutes } from "./resource-lifecycle";
import { registerResourceProvenance } from "./resource-provenance";
import { registerSvgAi } from "./svg-ai";
import type { ThumbnailCache } from "./thumbnail-cache";
import { registerThumbnailContract } from "./thumbnail-contract";
import type { ThumbnailRenderer } from "./thumbnail-renderer";
import { registerThumbnailRoutes } from "./thumbnails";
import { registerWhiteboards } from "./whiteboards";
import { registerWorkspaceManagement } from "./workspace-management";
import { workspaceMembers } from "./workspace-members";
import { sessionAccess, type WorkspaceScope } from "./workspaces";

declare module "fastify" {
  interface FastifyRequest {
    actorId: string;
    actorLabel: string;
  }
}

const scopeParams = z.object({ workspaceId: resourceId });
const draftParams = scopeParams.extend({ draftId: resourceId });
const graphicParams = scopeParams.extend({ graphicId: resourceId });
const cuesheetParams = scopeParams.extend({ cuesheetId: resourceId });
const graphicRevisionParams = graphicParams.extend({
  graphicRevision: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
});
/** Required trusted authentication injection; no development-token fallback. Pool owned by caller. */
export function createApi(options: {
  pool: Pool;
  serviceRole?: ApiServiceRole;
  authenticate: Authenticate;
  assetFiles?: AssetFiles;
  registeredFonts?: RegisteredFonts;
  publicRendererUrl?: string;
  cueAi?: CueAiGateway;
  aiSettings?: AiSettingsService;
  htmlValidator?: HtmlValidator;
  thumbnailRenderer?: ThumbnailRenderer;
  thumbnailCache?: ThumbnailCache;
  metrics?: ApiMetrics;
  isReady?: () => boolean;
}) {
  if (typeof options.authenticate !== "function")
    throw new Error("Authentication adapter required");
  const app = Fastify({
    bodyLimit: 2 * 1024 * 1024,
    logger: false,
    requestTimeout: 15000,
    routerOptions: { maxParamLength: 1920 }, // 160 UTF-16 ID units can be percent-encoded in paths.
  });
  registerApiMetrics(app, options.metrics ?? new ApiMetrics());
  const store = new DraftStore(options.pool);
  const publications = new PublicationStore(options.pool, options.assetFiles);
  const cuesheets = new CuesheetStore(options.pool);
  const programs = new ProgramStore(options.pool);
  registerThumbnailContract(app);
  registerThumbnailRoutes(app, {
    pool: options.pool,
    files: options.assetFiles,
    renderer: options.thumbnailRenderer,
    cache: options.thumbnailCache,
  });
  const assets = options.assetFiles
    ? new AssetService(
        options.pool,
        options.assetFiles,
        options.registeredFonts,
      )
    : null;
  const assetService = () => {
    if (!assets) throw new ApiError(503, "asset_unavailable");
    return assets;
  };
  app.addContentTypeParser(
    [
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/svg+xml",
      "font/woff2",
      "font/woff",
      "font/ttf",
      "font/otf",
      "application/octet-stream",
    ],
    { parseAs: "buffer", bodyLimit: MAX_UPLOAD_BYTES },
    (_request, body, done) => done(null, body),
  );
  app.decorateRequest("actorId", "");
  app.decorateRequest("actorLabel", "");
  app.addHook("onRequest", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (options.isReady && !options.isReady())
      throw new ApiError(503, "temporarily_unavailable");
    if (
      (request.routeOptions.config as { rendererAuth?: boolean })
        .rendererAuth === true ||
      (request.routeOptions.config as { outputClientAuth?: boolean })
        .outputClientAuth === true
    )
      return;
    const authorization = request.headers.authorization;
    if (
      typeof authorization !== "string" ||
      authorization.length > 16384 ||
      !/^Bearer [^\s]+$/i.test(authorization)
    )
      throw new ApiError(401, "unauthenticated");
    const actor = await measureRequestWork("authentication", () =>
      options.authenticate(authorization.slice(7)),
    );
    if (!actor) throw new ApiError(401, "unauthenticated");
    request.actorId = resourceId.parse(actor.id);
    request.actorLabel = actor.label?.slice(0, 160) || actor.id;
  });
  if (options.serviceRole && options.serviceRole !== "all")
    app.addHook("onRequest", async (request) => {
      if (
        (request.routeOptions.config as { serviceCommon?: boolean })
          .serviceCommon
      )
        return;
      if (
        !serviceAllowsPath(
          options.serviceRole ?? "all",
          request.routeOptions.url ?? request.url.split("?", 1)[0] ?? "",
        )
      )
        throw new ApiError(404, "not_found");
    });
  app.setErrorHandler((error: unknown, _request, reply) => {
    if (error instanceof ApiError)
      return reply.code(error.status).send({
        error: {
          code: error.code,
          ...(error.currentRevision === undefined
            ? {}
            : { currentRevision: error.currentRevision }),
        },
      });
    if (error instanceof z.ZodError)
      return reply.code(400).send({ error: { code: "invalid_request" } });
    const code =
      error && typeof error === "object" && "code" in error
        ? error.code
        : undefined;
    if (code === "23505")
      return reply.code(409).send({ error: { code: "already_exists" } });
    if (
      code === "23514" &&
      (error as { constraint?: string }).constraint === "resource_inactive"
    )
      return reply.code(404).send({ error: { code: "not_found" } });
    if (code === "22P05" || code === "22021")
      return reply.code(400).send({ error: { code: "invalid_request" } });
    const status =
      error && typeof error === "object" && "statusCode" in error
        ? error.statusCode
        : undefined;
    if (status === 400 || status === 413 || status === 415)
      return reply.code(status).send({
        error: {
          code: status === 413 ? "payload_too_large" : "invalid_request",
        },
      });
    // Never echo SQL, provider errors, tokens, connection strings or manuscript text.
    return reply.code(503).send({ error: { code: "temporarily_unavailable" } });
  });
  registerCommunicationContract(app);
  registerOnboardingContract(app);
  registerOnboarding(app, options.pool);
  registerMemberManagement(app, options.pool);
  registerWorkspaceOperationContract(app);
  registerDocumentContract(app);
  registerDocumentRoutes(app, options.pool);
  registerAiContract(app);
  registerAiSettings(app, options.aiSettings);
  registerHtmlAi(app, options.pool, options.aiSettings);
  registerSvgAi(app, options.pool, options.aiSettings);
  registerCuesheetAi(app, options.pool, options.cueAi, options.aiSettings);
  registerCueWorkflowContract(app);
  registerDesignLibraryContract(app);
  registerProjectWorkflowContract(app);
  registerProductionContract(app);
  registerContextProjectContract(app);
  registerLifecycleContract(app);
  registerResourceLifecycleRoutes(app, options.pool, options.assetFiles);
  registerResourceProvenance(app, options.pool);
  registerWorkspaceManagement(app, options.pool);
  registerCuesheetWorkflow(app, options.pool);
  registerCuesheetHandoff(app, options.pool);
  registerCuesheetPlayoutRoutes(app, options.pool);
  registerPlayoutMonitorRoutes(app, options.pool);
  registerHandoffNotifications(app, options.pool);
  registerPlayoutSourceNotifications(app, options.pool);
  registerCommunicationNews(app, options.pool);
  registerAssetContract(app);
  registerAuthoringContract(app);
  registerAutomationContract(app);
  registerPlayoutSessionContract(app);
  registerAutomationRoutes(app, options.pool);
  registerAutomationGrantRoutes(app, options.pool);
  registerAutomationOutputGrantRoutes(app, options.pool);
  registerAutomationApprovalRoutes(app, options.pool);
  registerAutomationAlertRoutes(app, options.pool);
  registerAutomationPlayoutRoutes(app, options.pool);
  const playout = registerPlayoutRoutes(app, options.pool);
  const playoutSource = registerPlayoutSourceRoutes(app, options.pool);
  const playoutUrgent = registerPlayoutUrgentRoutes(app, options.pool);
  const qualification = registerPlayoutQualificationRoutes(app, options.pool);
  const rehearsalPreparations = new PlayoutOutputPreparationStore(
    options.pool,
    options.assetFiles,
    "rehearsal",
  );
  const sessions = registerPlayoutSessionRoutes(
    app,
    options.pool,
    options.assetFiles,
    rehearsalPreparations,
  );
  registerOutputClientRoutes(
    app,
    options.pool,
    sessions,
    options.publicRendererUrl,
  );
  registerOutputSyncRoutes(app, options.pool, options.assetFiles);
  const playoutOutput = registerPlayoutOutputRoutes(
    app,
    options.pool,
    options.assetFiles,
  );
  const base = "/api/v2/workspaces/:workspaceId";
  app.get(`${base}/programs`, async (request) => {
    const { workspaceId } = scopeParams.parse(request.params);
    const { after, limit, q } = programListQuerySchema.parse(request.query);
    return programs.list(
      { workspaceId, actorId: request.actorId },
      after,
      limit,
      q,
    );
  });
  app.get(`${base}/programs/:programId`, async (request) => {
    const { workspaceId, programId } = scopeParams
      .extend({ programId: resourceId })
      .parse(request.params);
    return programs.get({ workspaceId, actorId: request.actorId }, programId);
  });
  app.post(`${base}/programs`, async (request, reply) => {
    const { workspaceId } = scopeParams.parse(request.params);
    const result = await programs.create(
      { workspaceId, actorId: request.actorId },
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
    return reply.code(201).send(result);
  });
  app.put(`${base}/programs/:programId`, async (request) => {
    const { workspaceId, programId } = scopeParams
      .extend({ programId: resourceId })
      .parse(request.params);
    return programs.save(
      { workspaceId, actorId: request.actorId },
      programId,
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
  });
  app.get("/api/v2/session", async (request) => {
    const { after } = sessionQuerySchema.parse(request.query);
    return sessionAccess(
      options.pool,
      request.actorId,
      after,
      request.actorLabel,
    );
  });
  app.get(`${base}/members`, async (request) => {
    const { workspaceId } = scopeParams.parse(request.params);
    return workspaceMembers(
      options.pool,
      { workspaceId, actorId: request.actorId },
      request.query,
    );
  });
  app.get(`${base}/drafts`, async (request) => {
    const { workspaceId } = scopeParams.parse(request.params);
    const { after, limit, scope } = nativeDraftQuerySchema.parse(request.query);
    return store.list(
      { workspaceId, actorId: request.actorId },
      after,
      limit,
      scope,
    );
  });
  app.post(`${base}/drafts`, async (request, reply) => {
    const { workspaceId } = scopeParams.parse(request.params);
    const result = await store.create(
      { workspaceId, actorId: request.actorId },
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
    return reply.code(201).send(result);
  });
  app.get(`${base}/drafts/:draftId`, async (request) => {
    const { workspaceId, draftId } = draftParams.parse(request.params);
    return store.get({ workspaceId, actorId: request.actorId }, draftId);
  });
  app.get(`${base}/drafts/:draftId/design-usage`, async (request) => {
    const { workspaceId, draftId } = draftParams.parse(request.params);
    return store.designUsage(
      { workspaceId, actorId: request.actorId },
      draftId,
    );
  });
  app.put(`${base}/drafts/:draftId`, async (request) => {
    const { workspaceId, draftId } = draftParams.parse(request.params);
    return store.save(
      { workspaceId, actorId: request.actorId },
      draftId,
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
  });
  app.post(`${base}/drafts/:draftId/archive`, async (request) => {
    const { workspaceId, draftId } = draftParams.parse(request.params);
    return store.archive(
      { workspaceId, actorId: request.actorId },
      draftId,
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
  });
  app.post(`${base}/drafts/:draftId/inspect`, async (request) => {
    const { workspaceId, draftId } = draftParams.parse(request.params);
    const { revision } = nativeInspectRequestSchema.parse(request.body);
    return store.inspect(
      { workspaceId, actorId: request.actorId },
      draftId,
      revision,
    );
  });
  app.post(`${base}/drafts/:draftId/publish/prepare`, async (request) => {
    const { workspaceId, draftId } = draftParams.parse(request.params);
    return publications.prepare(
      { workspaceId, actorId: request.actorId },
      draftId,
      request.body,
    );
  });
  app.post(`${base}/drafts/:draftId/publish`, async (request, reply) => {
    const { workspaceId, draftId } = draftParams.parse(request.params);
    const result = await publications.publish(
      { workspaceId, actorId: request.actorId },
      draftId,
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
    return reply.code(201).send(result);
  });
  app.get(`${base}/publications`, async (request) => {
    const { workspaceId } = scopeParams.parse(request.params);
    const { after, limit, q, programId } = nativePublicationQuerySchema.parse(
      request.query,
    );
    return publications.list(
      { workspaceId, actorId: request.actorId },
      after,
      limit,
      { q, programId },
    );
  });
  app.get(`${base}/publications/:graphicId`, async (request) => {
    const { workspaceId, graphicId } = graphicParams.parse(request.params);
    return publications.get(
      { workspaceId, actorId: request.actorId },
      graphicId,
    );
  });
  app.get(`${base}/publications/:graphicId/revisions`, async (request) => {
    const { workspaceId, graphicId } = graphicParams.parse(request.params);
    const { after, limit } = nativeRevisionsQuerySchema.parse(request.query);
    return publications.revisions(
      { workspaceId, actorId: request.actorId },
      graphicId,
      after === undefined ? undefined : String(after),
      limit,
    );
  });
  app.get(
    `${base}/publications/:graphicId/revisions/:graphicRevision`,
    async (request) => {
      const { workspaceId, graphicId, graphicRevision } =
        graphicRevisionParams.parse(request.params);
      return publications.get(
        { workspaceId, actorId: request.actorId },
        graphicId,
        graphicRevision,
      );
    },
  );
  app.get(`${base}/publications/:graphicId/usage`, async (request) => {
    const { workspaceId, graphicId } = graphicParams.parse(request.params);
    return cuesheets.usage(
      { workspaceId, actorId: request.actorId },
      graphicId,
    );
  });
  app.get(`${base}/cuesheets`, async (request) => {
    const { workspaceId } = scopeParams.parse(request.params);
    const { after, limit, date, q, programId, assigneeActorId } =
      cuesheetListQuerySchema.parse(request.query);
    return cuesheets.list(
      { workspaceId, actorId: request.actorId },
      after,
      limit,
      date,
      { q, programId, assigneeActorId },
    );
  });
  app.post(`${base}/cuesheets/copies`, async (request, reply) => {
    const { workspaceId } = scopeParams.parse(request.params);
    const result = await cuesheets.duplicate(
      { workspaceId, actorId: request.actorId, actorLabel: request.actorLabel },
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
    return reply.code(201).send(result);
  });
  app.post(
    `${base}/cuesheets`,
    { bodyLimit: 24 * 1024 * 1024 },
    async (request, reply) => {
      const { workspaceId } = scopeParams.parse(request.params);
      const result = await cuesheets.create(
        { workspaceId, actorId: request.actorId },
        operationKey.parse(request.headers["idempotency-key"]),
        request.body,
      );
      return reply.code(201).send(result);
    },
  );
  app.get(`${base}/cuesheets/:cuesheetId`, async (request) => {
    const { workspaceId, cuesheetId } = cuesheetParams.parse(request.params);
    return cuesheets.get({ workspaceId, actorId: request.actorId }, cuesheetId);
  });
  app.patch(`${base}/cuesheets/:cuesheetId/basic-info`, async (request) => {
    const { workspaceId, cuesheetId } = cuesheetParams.parse(request.params);
    return cuesheets.basicInfo(
      { workspaceId, actorId: request.actorId, actorLabel: request.actorLabel },
      cuesheetId,
      operationKey.parse(request.headers["idempotency-key"]),
      request.body,
    );
  });
  app.put(
    `${base}/cuesheets/:cuesheetId/items`,
    { bodyLimit: 24 * 1024 * 1024 },
    async (request) => {
      const { workspaceId, cuesheetId } = cuesheetParams.parse(request.params);
      return cuesheets.saveItems(
        {
          workspaceId,
          actorId: request.actorId,
          actorLabel: request.actorLabel,
        },
        cuesheetId,
        operationKey.parse(request.headers["idempotency-key"]),
        request.body,
      );
    },
  );
  app.put(
    `${base}/cuesheets/:cuesheetId`,
    { bodyLimit: 24 * 1024 * 1024 },
    async (request) => {
      const { workspaceId, cuesheetId } = cuesheetParams.parse(request.params);
      return cuesheets.save(
        {
          workspaceId,
          actorId: request.actorId,
          actorLabel: request.actorLabel,
        },
        cuesheetId,
        operationKey.parse(request.headers["idempotency-key"]),
        request.body,
      );
    },
  );
  app.get(`${base}/drafts/:draftId/history`, async (request) => {
    const { workspaceId, draftId } = draftParams.parse(request.params);
    const { after, limit } = nativeHistoryQuerySchema.parse(request.query);
    return store.history(
      { workspaceId, actorId: request.actorId },
      draftId,
      after,
      limit,
    );
  });
  const contextualReaders: Record<ContextualAction, ContextualReader> = {
    "draft.create": (client, scope, key) =>
      store.readOperation(client, scope, "draft.create", key),
    "draft.save": (client, scope, key) =>
      store.readOperation(client, scope, "draft.save", key),
    "draft.archive": (client, scope, key) =>
      store.readOperation(client, scope, "draft.archive", key),
    "publication.create": (client, scope, key, onAssets) =>
      publications.readOperation(
        client,
        scope,
        "publication.create",
        key,
        onAssets,
      ),
    "publication.copy": (client, scope, key) =>
      sharing.readOperation(client, scope, "publication.copy", key),
    "catalog.create": (client, scope, key, onAssets) =>
      catalog.readOperation(client, scope, "catalog.create", key, onAssets),
    "catalog.save": (client, scope, key, onAssets) =>
      catalog.readOperation(client, scope, "catalog.save", key, onAssets),
    "catalog.share": (client, scope, key, onAssets) =>
      catalog.readOperation(client, scope, "catalog.share", key, onAssets),
    "catalog.html.publish": (client, scope, key, onAssets) =>
      catalog.readOperation(
        client,
        scope,
        "catalog.html.publish",
        key,
        onAssets,
      ),
  };
  const operationReaders: Record<
    WorkspaceOperationAction,
    (scope: WorkspaceScope, key: string) => Promise<unknown>
  > = {
    "draft.create": (scope, key) => store.operation(scope, "draft.create", key),
    "draft.save": (scope, key) => store.operation(scope, "draft.save", key),
    "draft.archive": (scope, key) =>
      store.operation(scope, "draft.archive", key),
    "publication.create": (scope, key) =>
      publications.operation(scope, "publication.create", key),
    "publication.copy": (scope, key) =>
      sharing.operation(scope, "publication.copy", key),
    "graphic.share.update": (scope, key) =>
      sharing.operation(scope, "graphic.share.update", key),
    "graphic.resource.metadata": (scope, key) =>
      graphicResourceMetadata.operation(scope, key),
    "asset.image.upload": (scope, key) =>
      assetService().operation(scope, "asset.image.upload", key),
    "asset.font.register": (scope, key) =>
      assetService().operation(scope, "asset.font.register", key),
    "asset.font.upload": (scope, key) =>
      assetService().operation(scope, "asset.font.upload", key),
    "asset.image.derivative": (scope, key) =>
      assetService().operation(scope, "asset.image.derivative", key),
    "asset.image.metadata": (scope, key) => assetMetadata.operation(scope, key),
    "program.create": (scope, key) =>
      programs.operation(scope, key, "program.create"),
    "program.save": (scope, key) =>
      programs.operation(scope, key, "program.save"),
    "cuesheet.create": (scope, key) =>
      cuesheets.operation(scope, "cuesheet.create", key),
    "cuesheet.save": (scope, key) =>
      cuesheets.operation(scope, "cuesheet.save", key),
    "cuesheet.items.save": (scope, key) =>
      cuesheets.operation(scope, "cuesheet.items.save", key),
    "cuesheet.duplicate": (scope, key) =>
      cuesheets.operation(scope, "cuesheet.duplicate", key),
    "cuesheet.basic-info": (scope, key) =>
      cuesheets.operation(scope, "cuesheet.basic-info", key),
    "cuesheet.append": (scope, key) =>
      cuesheets.operation(scope, "cuesheet.append", key),
    "cuesheet.event.apply": (scope, key) =>
      cuesheets.operation(scope, "cuesheet.event.apply", key),
    "catalog.create": (scope, key) =>
      catalog.operation(scope, "catalog.create", key),
    "catalog.save": (scope, key) =>
      catalog.operation(scope, "catalog.save", key),
    "catalog.share": (scope, key) =>
      catalog.operation(scope, "catalog.share", key),
    "catalog.html.publish": (scope, key) =>
      catalog.operation(scope, "catalog.html.publish", key),
    "communication.write": (scope, key) => communication.operation(scope, key),
    "communication.notice.write": (scope, key) => notices.operation(scope, key),
    "design.task.write": (scope, key) => designTasks.operation(scope, key),
    "cuesheet.workflow": (scope, key) =>
      readWorkflowOperation(options.pool, scope, "cuesheet.workflow", key),
    "cuesheet.handoff": (scope, key) =>
      readWorkflowOperation(options.pool, scope, "cuesheet.handoff", key),
    "program.design.create": (scope, key) =>
      programDesigns.operation(scope, "program.design.create", key),
    "program.design.save": (scope, key) =>
      programDesigns.operation(scope, "program.design.save", key),
    "program.design.publish": (scope, key) =>
      programDesigns.operation(scope, "program.design.publish", key),
    "program.design.default": (scope, key) =>
      programDesigns.operation(scope, "program.design.default", key),
    "cuesheet.design.apply": (scope, key) =>
      cuesheetDesigns.operation(scope, key),
    "bundle.publish": (scope, key) =>
      bundles.operation(scope, "bundle.publish", key),
    "bundle.draft.open": (scope, key) =>
      bundles.operation(scope, "bundle.draft.open", key),
    "bundle.draft.save": (scope, key) =>
      bundles.operation(scope, "bundle.draft.save", key),
    "bundle.release.publish": (scope, key) =>
      bundles.operation(scope, "bundle.release.publish", key),
    "playout.source.apply": (scope, key) => playoutSource.operation(scope, key),
    "playout.urgent.add": (scope, key) =>
      playoutUrgent.operation(scope, "playout.urgent.add", key),
    "playout.waiting.place": (scope, key) =>
      playoutUrgent.operation(scope, "playout.waiting.place", key),
    "membership.rehearsal": (scope, key) =>
      qualification.operation(scope, "membership.rehearsal", key),
    "membership.manage": (scope, key) =>
      readMemberManagementOperation(
        options.pool,
        scope.workspaceId,
        scope.actorId,
        key,
      ),
    "playout.create": (scope, key) =>
      playout.operation(scope, "playout.create", key),
    "playout.edit": (scope, key) =>
      playout.operation(scope, "playout.edit", key),
    "playout.convert": (scope, key) =>
      playout.operation(scope, "playout.convert", key),
    "workspace.create": (scope, key) =>
      readOnboardingOperation(options.pool, scope.actorId, key, {
        workspaceId: scope.workspaceId,
        action: "workspace.create",
      }),
    "workspace.join": (scope, key) =>
      readOnboardingOperation(options.pool, scope.actorId, key, {
        workspaceId: scope.workspaceId,
        action: "workspace.join",
      }),
    "workspace.invite": (scope, key) =>
      readOnboardingOperation(options.pool, scope.actorId, key, {
        workspaceId: scope.workspaceId,
        action: "workspace.invite",
      }),
    "workspace.invite-revoke": (scope, key) =>
      readOnboardingOperation(options.pool, scope.actorId, key, {
        workspaceId: scope.workspaceId,
        action: "workspace.invite-revoke",
      }),
    "membership.job": (scope, key) =>
      readOnboardingOperation(options.pool, scope.actorId, key, {
        workspaceId: scope.workspaceId,
        action: "membership.job",
      }),
    "playout.output.prepare": (scope, key) =>
      playoutOutput.operation(scope, key),
    "playout.rehearsal.prepare": (scope, key) =>
      rehearsalPreparations.operation(scope, key),
  };
  const resultPreparations = new OperationResultPreparations(options.pool);
  for (const mode of ["start", "get", "cancel"] as const) {
    app.route({
      method: mode === "get" ? "GET" : "POST",
      url: `${base}/operations/:action/:key/result/preparations/:id${mode === "cancel" ? "/cancel" : ""}`,
      bodyLimit: 2048,
      handler: async (request, reply) => {
        const identity = scopeParams
          .extend({
            action: operationPreparationActionSchema,
            key: operationKey,
            id: operationPreparationIdSchema,
          })
          .parse(request.params);
        identity.id = identity.id.toLowerCase();
        z.strictObject({}).parse(request.query);
        if (mode !== "get") z.strictObject({}).parse(request.body ?? {});
        const result = await resultPreparations[mode](
          { workspaceId: identity.workspaceId, actorId: request.actorId },
          identity,
        );
        return reply.code(mode === "start" ? 202 : 200).send(result);
      },
    });
  }
  app.get(`${base}/operations/:action/:key`, async (request) => {
    const { workspaceId, action, key } = scopeParams
      .extend({ action: workspaceOperationActionSchema, key: operationKey })
      .parse(request.params);
    return operationReaders[action](
      { workspaceId, actorId: request.actorId },
      key,
    );
  });
  for (const suffix of ["result", "result/chunks"] as const) {
    app.get(
      `${base}/operations/:action/:key/${suffix}`,
      async (request, reply) => {
        const identity = scopeParams
          .extend({ action: workspaceOperationActionSchema, key: operationKey })
          .parse(request.params);
        const chunk =
          suffix === "result/chunks"
            ? operationResultChunkQuerySchema.parse(request.query)
            : undefined;
        if (!chunk) z.strictObject({}).parse(request.query);
        const cached = isCachedCuesheetAction(identity.action)
          ? cuesheetOperationResult
          : isCachedProjectAction(identity.action)
            ? projectOperationResult
            : isCachedDesignLibraryAction(identity.action)
              ? designLibraryOperationResult
              : undefined;
        const contextualReader = Object.hasOwn(
          contextualReaders,
          identity.action,
        )
          ? contextualReaders[identity.action as ContextualAction]
          : undefined;
        if (cached || contextualReader) {
          const result = await withHttpAbort(reply, async (signal) => {
            const scope = {
              workspaceId: identity.workspaceId,
              actorId: request.actorId,
            };
            const result = contextualReader
              ? await contextualOperationResult(
                  options.pool,
                  scope,
                  identity,
                  contextualReader,
                  chunk,
                  signal,
                )
              : await cached?.(
                  options.pool,
                  {
                    workspaceId: identity.workspaceId,
                    actorId: request.actorId,
                  },
                  identity,
                  chunk,
                  signal,
                );
            signal.throwIfAborted();
            return result;
          });
          if (result) return result;
        }
        const receipt = await operationReaders[identity.action](
          { workspaceId: identity.workspaceId, actorId: request.actorId },
          identity.key,
        );
        return operationResultTransfer(receipt, identity, chunk);
      },
    );
  }
  app.get(`${base}/assets`, async (request) => {
    const { workspaceId } = scopeParams.parse(request.params);
    const { kind, after, limit, scope } = assetPageQuerySchema.parse(
      request.query,
    );
    return assetService().list(
      { workspaceId, actorId: request.actorId },
      kind,
      after,
      limit,
      scope,
    );
  });
  app.post(
    `${base}/assets/images`,
    { bodyLimit: MAX_UPLOAD_BYTES },
    async (request, reply) => {
      const { workspaceId } = scopeParams.parse(request.params);
      const { name, scope, fileName, programId, description } =
        assetImageUploadQuerySchema.parse(request.query);
      if (!Buffer.isBuffer(request.body))
        throw new ApiError(400, "invalid_request");
      const record = await assetService().upload(
        { workspaceId, actorId: request.actorId },
        operationKey.parse(request.headers["idempotency-key"]),
        name,
        request.body,
        request.headers["content-type"]?.split(";")[0]?.trim() ?? "",
        scope,
        { fileName, programId, description },
      );
      return reply.code(201).send(record);
    },
  );
  app.get(`${base}/registered-fonts`, async (request) => {
    const { workspaceId } = scopeParams.parse(request.params);
    return assetService().registeredFonts({
      workspaceId,
      actorId: request.actorId,
    });
  });
  app.get(
    `${base}/registered-fonts/:registeredKey/content`,
    async (request, reply) => {
      const { workspaceId, registeredKey } = scopeParams
        .extend({ registeredKey: assetRegisteredFontKeySchema })
        .parse(request.params);
      const bytes = await assetService().registeredFontContent(
        { workspaceId, actorId: request.actorId },
        registeredKey,
      );
      return reply
        .type("font/woff2")
        .header("content-length", bytes.length)
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", "default-src 'none'; sandbox")
        .header("cross-origin-resource-policy", "same-origin")
        .send(bytes);
    },
  );
  app.post(`${base}/assets/fonts`, async (request, reply) => {
    const { workspaceId } = scopeParams.parse(request.params);
    const { registeredKey } = assetRegisterFontRequestSchema.parse(
      request.body,
    );
    return reply
      .code(201)
      .send(
        await assetService().registerFont(
          { workspaceId, actorId: request.actorId },
          operationKey.parse(request.headers["idempotency-key"]),
          registeredKey,
        ),
      );
  });
  app.post(
    `${base}/assets/fonts/upload`,
    { bodyLimit: MAX_FONT_UPLOAD_BYTES },
    async (request, reply) => {
      const { workspaceId } = scopeParams.parse(request.params);
      const metadata = fontUploadMetadataSchema.parse(request.query);
      if (!Buffer.isBuffer(request.body))
        throw new ApiError(400, "invalid_request");
      const record = await assetService().uploadFont(
        { workspaceId, actorId: request.actorId },
        operationKey.parse(request.headers["idempotency-key"]),
        request.body,
        metadata,
      );
      return reply.code(201).send(record);
    },
  );
  app.post(`${base}/assets/resolve`, async (request) => {
    const { workspaceId } = scopeParams.parse(request.params);
    return assetService().resolve(
      { workspaceId, actorId: request.actorId },
      request.body,
    );
  });
  const assetParams = scopeParams.extend({
    assetId: resourceId,
    assetRevision: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  });
  app.get(
    `${base}/assets/:assetId/revisions/:assetRevision`,
    async (request) => {
      const { workspaceId, assetId, assetRevision } = assetParams.parse(
        request.params,
      );
      return assetService().get(
        { workspaceId, actorId: request.actorId },
        assetId,
        assetRevision,
      );
    },
  );
  app.get(
    `${base}/assets/:assetId/revisions/:assetRevision/content`,
    async (request, reply) => {
      const { workspaceId, assetId, assetRevision } = assetParams.parse(
        request.params,
      );
      return sendAssetDownload(reply, (signal) =>
        assetService().download(
          { workspaceId, actorId: request.actorId },
          assetId,
          assetRevision,
          false,
          signal,
        ),
      );
    },
  );
  app.post(`${base}/drafts/:draftId/assets/inspect`, async (request) => {
    const { workspaceId, draftId } = draftParams.parse(request.params);
    const { revision } = nativeInspectRequestSchema.parse(request.body);
    return assetService().inspectDraft(
      { workspaceId, actorId: request.actorId },
      draftId,
      revision,
    );
  });
  const assetMetadata = registerAssetMetadataRoutes(
    app,
    options.pool,
    options.assetFiles,
  );
  const graphicResourceMetadata = registerGraphicResourceMetadataRoutes(
    app,
    options.pool,
  );
  const programDesigns = registerProgramDesignRoutes(app, options.pool);
  const communication = registerCommunicationRoutes(app, options.pool);
  registerWhiteboards(app, options.pool);
  const notices = registerCommunicationNotices(app, options.pool);
  const designTasks = registerDesignTasks(app, options.pool);
  registerCatalogContract(app);
  const catalog = registerCatalogRoutes(app, options.pool, options.assetFiles);
  const htmlValidation = new HtmlValidationService(
    options.pool,
    catalog,
    options.assetFiles,
    options.htmlValidator,
  );
  catalog.validation = htmlValidation;
  registerHtmlValidationRoutes(app, htmlValidation);
  const sharing = registerGraphicSharingRoutes(
    app,
    options.pool,
    options.assetFiles,
  );
  registerGlobalSharing(app, options.pool, options.assetFiles);
  const bundles = registerBundleRoutes(app, options.pool);
  const cuesheetDesigns = registerCuesheetDesignRoutes(app, options.pool);
  registerLiveStudioRelay(app, options.pool);
  return app;
}
