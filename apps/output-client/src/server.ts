import { timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";
import Fastify from "fastify";
import { z } from "zod";
import type { SyncAgent } from "./agent";
import { errorCode, keyPattern, SyncError } from "./config";
import { scopeKey } from "./manifest";
import type { RendererBuild } from "./renderer-build";
import type { RendererRelay } from "./renderer-relay";

/** Loopback only; explicitly paired Studio may access ticket-authenticated commands. */
export function createLocalServer(
  agent: SyncAgent,
  key: string,
  port: number,
  renderer?: { relay: RendererRelay; build: RendererBuild },
  operatorOrigin?: string,
) {
  if (!keyPattern.test(key)) throw new SyncError("invalid_key");
  const app = Fastify({
    logger: false,
    bodyLimit: 1024,
    forceCloseConnections: true,
  });
  app.addHook("onRequest", async (request, reply) => {
    reply
      .header("cache-control", "no-store")
      .header("x-content-type-options", "nosniff")
      .header(
        "content-security-policy",
        "default-src 'none'; frame-ancestors 'none'",
      )
      .header("cross-origin-resource-policy", "same-origin");
    const listeningPort =
      port || (app.server.address() as AddressInfo | null)?.port;
    const host = `127.0.0.1:${listeningPort}`;
    const path = request.url.split("?")[0] ?? "";
    const commandRoute =
      !!renderer &&
      ["arm", "trigger", "renew", "cancel"].some(
        (action) => path === `/v1/commands/${action}`,
      );
    const paired =
      commandRoute &&
      !!operatorOrigin &&
      request.headers.origin === operatorOrigin;
    const rendererRoute =
      renderer && path.startsWith("/api/v2/playout-renderer/");
    const staticFile = renderer?.build.get(path);
    if (
      request.headers.host !== host ||
      (request.headers.origin !== undefined &&
        !paired &&
        (!(rendererRoute || staticFile) ||
          request.headers.origin !== `http://${host}`))
    )
      throw new SyncError("forbidden_origin", 403);
    if (paired) {
      reply
        .header("access-control-allow-origin", operatorOrigin)
        .header("vary", "Origin");
      if (request.method === "OPTIONS") {
        const headers = (
          request.headers["access-control-request-headers"] ?? ""
        )
          .toString()
          .toLowerCase()
          .split(",")
          .map((h) => h.trim())
          .filter(Boolean);
        if (
          request.headers["access-control-request-method"] !== "POST" ||
          headers.some((h) => !["authorization", "content-type"].includes(h))
        )
          throw new SyncError("forbidden_origin", 403);
        return reply
          .header("access-control-allow-methods", "POST")
          .header("access-control-allow-headers", "authorization, content-type")
          .header("access-control-allow-private-network", "true")
          .code(204)
          .send();
      }
    }
    if (
      rendererRoute ||
      (renderer &&
        [
          "/v1/commands/arm",
          "/v1/commands/trigger",
          "/v1/commands/renew",
          "/v1/commands/cancel",
        ].includes(path))
    )
      return;
    if (staticFile && request.method === "GET") {
      reply.header(
        "content-security-policy",
        "default-src 'none'; script-src 'self' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self' blob:; worker-src blob:; base-uri 'none'; frame-ancestors 'none'",
      );
      return;
    }
    const provided =
      /^Bearer ([A-Za-z0-9_-]{43})$/.exec(
        request.headers.authorization ?? "",
      )?.[1] ?? "";
    if (
      !keyPattern.test(provided) ||
      !timingSafeEqual(Buffer.from(provided), Buffer.from(key))
    )
      throw new SyncError("unauthenticated", 401);
  });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof SyncError && error.code === "asset_integrity")
      agent.wake();
    const status =
      error instanceof SyncError && error.status
        ? error.status
        : error instanceof z.ZodError
          ? 400
          : 503;
    return reply.code(status).send({
      error: {
        code:
          error instanceof z.ZodError ? "invalid_request" : errorCode(error),
      },
    });
  });
  app.get("/v1/status", () => ({
    ...agent.status(),
    ...(renderer ? { renderer: renderer.relay.status() } : {}),
  }));
  app.post("/v1/sync", (_request, reply) => {
    agent.wake();
    return reply.code(202).send({ accepted: true });
  });
  const digest = z.string().regex(/^[a-f0-9]{64}$/);
  app.get("/v1/bundles/:bundleId", (request) => {
    const { bundleId } = z
      .strictObject({ bundleId: digest })
      .parse(request.params);
    const scope = agent.readScope();
    const bundle = agent.cache.bundle(bundleId, true);
    if (!bundle || scopeKey(bundle.scope) !== scopeKey(scope))
      throw new SyncError("bundle_unavailable", 404);
    return bundle;
  });
  app.get("/v1/bundles/:bundleId/assets/:sha256", async (request, reply) => {
    const { bundleId, sha256 } = z
      .strictObject({ bundleId: digest, sha256: digest })
      .parse(request.params);
    const scope = agent.readScope();
    const asset = await agent.cache.readAsset(bundleId, sha256, scope);
    try {
      agent.assertScope(scope);
      reply.header("content-length", asset.byteLength).type(asset.mimeType);
      return reply.send(asset.stream);
    } catch (error) {
      asset.stream.destroy();
      asset.release();
      throw error;
    }
  });
  if (renderer) {
    app.options("/v1/commands/:action", (_request, reply) =>
      reply.code(403).send(),
    );
    const tokenOf = (authorization?: string) =>
      /^Bearer ([^\s]{32,256})$/.exec(authorization ?? "")?.[1] ?? null;
    const abortable = async <T>(
      reply: { raw: import("node:http").ServerResponse },
      run: (signal: AbortSignal) => Promise<T>,
    ) => {
      const controller = new AbortController();
      const close = () => {
        if (!reply.raw.writableEnded) controller.abort();
      };
      reply.raw.on("close", close);
      try {
        return await run(controller.signal);
      } finally {
        reply.raw.off("close", close);
      }
    };
    app.post("/v1/renderer-bootstrap", async (request, reply) => {
      const issued = await abortable(reply, (signal) =>
        renderer.relay.bootstrap(signal),
      );
      return {
        rendererUrl: `http://${request.headers.host}/?output=program#bootstrap=${encodeURIComponent(issued.bootstrapToken)}`,
        expiresAtMs: issued.expiresAtMs,
      };
    });
    app.addHook("onClose", async () => renderer.relay.close());
    app.post("/v1/commands/arm", { bodyLimit: 64 * 1024 }, (request, reply) => {
      const token = /^Bearer ([^\s]{1,4096})$/.exec(
        request.headers.authorization ?? "",
      )?.[1];
      if (!token) throw new SyncError("unauthenticated", 401);
      return abortable(reply, (signal) =>
        renderer.relay.arm(token, request.body, signal),
      );
    });
    app.post("/v1/commands/trigger", (request) => {
      const token = tokenOf(request.headers.authorization);
      if (!token) throw new SyncError("unauthenticated", 401);
      return renderer.relay.trigger(token);
    });
    for (const action of ["renew", "cancel"] as const)
      app.post(`/v1/commands/${action}`, (request, reply) => {
        const token = tokenOf(request.headers.authorization);
        if (!token) throw new SyncError("unauthenticated", 401);
        return abortable<unknown>(reply, (signal) =>
          renderer.relay[action](token, signal),
        );
      });
    const base = "/api/v2/playout-renderer";
    for (const kind of ["redeem", "reboot", "invalid"] as const)
      app.post(`${base}/${kind}`, { bodyLimit: 64 * 1024 }, (request, reply) =>
        abortable(reply, (signal) =>
          renderer.relay.bind(
            kind,
            tokenOf(request.headers.authorization),
            request.body,
            signal,
          ),
        ),
      );
    app.get(`${base}/sync`, (request, reply) =>
      abortable(reply, (signal) =>
        renderer.relay.sync(
          tokenOf(request.headers.authorization),
          request.query,
          signal,
        ),
      ),
    );
    for (const kind of [
      "stage-ready",
      "ready",
      "started",
      "applied",
      "failed",
    ] as const)
      app.post(`${base}/${kind}`, { bodyLimit: 64 * 1024 }, (request, reply) =>
        abortable(reply, (signal) =>
          renderer.relay.report(
            kind,
            tokenOf(request.headers.authorization),
            request.body,
            signal,
          ),
        ),
      );
    app.get(`${base}/assets/:assetId/:revision`, async (request, reply) => {
      const p = z
        .strictObject({
          assetId: z.string().regex(/^[a-zA-Z0-9_-]+$/),
          revision: z.coerce.number().int().positive().safe(),
        })
        .parse(request.params);
      const asset = await renderer.relay.asset(
        tokenOf(request.headers.authorization),
        p.assetId,
        p.revision,
      );
      return reply
        .header("content-length", asset.byteLength)
        .type(asset.mimeType)
        .send(asset.stream);
    });
    app.get("/*", (request, reply) => {
      const file = renderer.build.get(request.url.split("?")[0] ?? "");
      if (!file) throw new SyncError("not_found", 404);
      return reply.type(file.mime).send(file.body);
    });
  }
  return app;
}
