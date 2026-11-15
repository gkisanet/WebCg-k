import {
  type OutputSyncManifest,
  type OutputSyncScope,
  outputClientAccessSchema,
  outputClientSchema,
  outputSyncEventsSchema,
  outputSyncGrantSchema,
} from "@webcg/contracts";
import { z } from "zod";
import { SyncError } from "./config";
import { boundedJson, checkedManifest, scopeKey } from "./manifest";

type Grant = z.infer<typeof outputSyncGrantSchema>;
export class CentralClient {
  private grant: Grant | null = null;
  private issuing: Promise<Grant> | null = null;
  constructor(
    readonly apiUrl: string,
    private readonly registrationKey: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}
  private async request(
    path: string,
    key: string,
    signal: AbortSignal,
    init: RequestInit = {},
    grantScope?: OutputSyncScope,
  ): Promise<Response> {
    const response = await this.fetcher(`${this.apiUrl}/output-client${path}`, {
      ...init,
      signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
      redirect: "error",
      headers: {
        authorization: `Bearer ${key}`,
        "accept-encoding": "identity",
        ...init.headers,
      },
    });
    if (!response.ok && response.status !== 304) {
      await response.body?.cancel();
      // An in-flight poll/download can outlive our own grant rotation. Retry
      // once with the replacement only within the exact same authority scope;
      // its successful server response, never the old 401, establishes access.
      if (response.status === 401 && grantScope) {
        const replacement = this.issuing
          ? await this.issuing.catch(() => null)
          : this.grant;
        if (
          replacement &&
          replacement.token !== key &&
          scopeKey(replacement.scope) === scopeKey(grantScope)
        )
          return this.request(path, replacement.token, signal, init);
      }
      if (response.status === 401 && this.grant?.token === key)
        this.grant = null;
      throw new SyncError(
        response.status === 401
          ? "unauthenticated"
          : response.status === 403
            ? "forbidden"
            : response.status === 409
              ? "binding_changed"
              : "central_unavailable",
        response.status,
      );
    }
    return response;
  }
  async credential(signal: AbortSignal): Promise<Grant> {
    if (this.grant && this.grant.expiresAtMs > Date.now() + 60_000)
      return this.grant;
    if (this.issuing) return this.issuing;
    this.issuing = (async () => {
      const response = await this.request(
        "/binding",
        this.registrationKey,
        signal,
      );
      const client = outputClientSchema.parse(
        await boundedJson(response, 64 * 1024),
      );
      if (!client.binding || client.revoked || client.expiresAtMs <= Date.now())
        throw new SyncError("unbound");
      const issued = await this.request(
        "/sync-grants",
        this.registrationKey,
        signal,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ expectedBindingRevision: client.revision }),
        },
      );
      const grant = outputSyncGrantSchema.parse(
        await boundedJson(issued, 64 * 1024),
      );
      if (
        grant.scope.workspaceId !== client.workspaceId ||
        grant.scope.clientId !== client.id ||
        grant.scope.bindingRevision !== client.revision ||
        grant.scope.projectId !== client.binding.projectId ||
        grant.scope.sessionId !== client.binding.sessionId ||
        grant.scope.profile !== client.binding.profile ||
        grant.expiresAtMs <= Date.now()
      )
        throw new SyncError("grant_integrity");
      this.grant = grant;
      return grant;
    })().finally(() => {
      this.issuing = null;
    });
    return this.issuing;
  }
  async manifest(signal: AbortSignal, previous?: OutputSyncManifest) {
    const grant = await this.credential(signal);
    const known =
      previous && scopeKey(previous.scope) === scopeKey(grant.scope)
        ? previous
        : undefined;
    const response = await this.request(
      "/sync/manifest",
      grant.token,
      signal,
      { headers: known ? { "if-none-match": `"${known.bundleId}"` } : {} },
      grant.scope,
    );
    const manifest =
      response.status === 304 && known
        ? known
        : checkedManifest(
            await boundedJson(response, 8 * 1024 ** 2),
            grant.scope,
          );
    if (response.headers.get("etag") !== `"${manifest.bundleId}"`)
      throw new SyncError("manifest_integrity");
    if (known && manifest.project.revision < known.project.revision)
      throw new SyncError("stale_response");
    return { manifest, expiresAtMs: grant.expiresAtMs };
  }
  async asset(
    manifest: OutputSyncManifest,
    sha256: string,
    signal: AbortSignal,
  ) {
    const grant = await this.credential(signal);
    if (scopeKey(grant.scope) !== scopeKey(manifest.scope))
      throw new SyncError("binding_changed");
    return this.request(
      `/sync/assets/${sha256}?bundleId=${manifest.bundleId}`,
      grant.token,
      signal,
      {},
      grant.scope,
    );
  }
  async events(
    after: string | undefined,
    signal: AbortSignal,
    waitMs = 25_000,
  ) {
    const grant = await this.credential(signal);
    const params = new URLSearchParams({
      waitMs: String(waitMs),
      ...(after ? { after } : {}),
    });
    const response = await this.request(
      `/sync/events?${params}`,
      grant.token,
      signal,
      {},
      grant.scope,
    );
    const result = outputSyncEventsSchema.parse(
      await boundedJson(response, 64 * 1024),
    );
    if (scopeKey(result.scope) !== scopeKey(grant.scope))
      throw new SyncError("grant_integrity");
    return result;
  }
  async rendererBootstrap(scope: OutputSyncScope, signal: AbortSignal) {
    const access = outputClientAccessSchema.parse(
      await boundedJson(
        await this.request("/access", this.registrationKey, signal),
        64 * 1024,
      ),
    );
    const client = access.client;
    if (
      client.id !== scope.clientId ||
      client.workspaceId !== scope.workspaceId ||
      client.revision !== scope.bindingRevision ||
      client.binding?.projectId !== scope.projectId ||
      client.binding.sessionId !== scope.sessionId ||
      client.binding.profile !== scope.profile
    )
      throw new SyncError("binding_changed", 409);
    const result = z
      .strictObject({
        clientId: z.string(),
        bindingRevision: z.number(),
        rendererUrl: z.string().url(),
        expiresAtMs: z.number(),
      })
      .parse(
        await boundedJson(
          await this.request(
            "/renderer-bootstrap",
            this.registrationKey,
            signal,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: scope.bindingRevision,
                expectedRendererGeneration: access.rendererGeneration,
              }),
            },
          ),
          64 * 1024,
        ),
      );
    if (
      result.clientId !== scope.clientId ||
      result.bindingRevision !== scope.bindingRevision
    )
      throw new SyncError("binding_changed", 409);
    const token = new URLSearchParams(
      new URL(result.rendererUrl).hash.slice(1),
    ).get("bootstrap");
    if (
      !token ||
      token.length < 32 ||
      token.length > 256 ||
      result.expiresAtMs <= Date.now()
    )
      throw new SyncError("bootstrap_invalid");
    return { bootstrapToken: token, expiresAtMs: result.expiresAtMs };
  }
  /** Operator authorization is supplied only for this reservation, never the
   * registration/sync key. Destination is derived from the current binding. */
  async reserveCommand(
    scope: OutputSyncScope,
    operatorToken: string,
    key: string,
    body: unknown,
    signal: AbortSignal,
  ) {
    const e = encodeURIComponent;
    const response = await this.fetcher(
      `${this.apiUrl}/workspaces/${e(scope.workspaceId)}/playout-projects/${e(scope.projectId)}/sessions/${e(scope.sessionId)}/commands`,
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
        headers: {
          authorization: `Bearer ${operatorToken}`,
          "content-type": "application/json",
          "idempotency-key": key,
        },
        body: JSON.stringify(body),
      },
    );
    const value = await boundedJson(response, 16 * 1024 ** 2);
    if (!response.ok)
      throw new SyncError("local_reservation_rejected", response.status);
    return value;
  }
  /** Only the relay's fixed renderer routes may call this; never a URL proxy. */
  async rendererRequest(
    path: string,
    token: string | null,
    body: unknown,
    signal: AbortSignal,
  ) {
    if (
      !/^\/(sync|events|redeem|reboot|invalid|stage-ready|ready|started|applied|failed)(\?|$)/.test(
        path,
      )
    )
      throw new SyncError("invalid_renderer_route", 400);
    const response = await this.fetcher(
      `${this.apiUrl}/playout-renderer${path}`,
      {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      },
    );
    const value = await boundedJson(response, 16 * 1024 ** 2);
    if (!response.ok) {
      const code = z
        .object({
          error: z.object({ code: z.string().regex(/^[a-z0-9_]{1,80}$/) }),
        })
        .safeParse(value);
      throw new SyncError(
        code.success ? code.data.error.code : "renderer_unavailable",
        response.status,
      );
    }
    return value;
  }
}
