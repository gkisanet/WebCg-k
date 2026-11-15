import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  canonicalJson,
  type OutputSyncScope,
  type PlayoutExecutionSession,
  type PlayoutRendererSync,
  playoutExecuteSchema,
  playoutExecutionCommandSchema,
  playoutInvalidRequestSchema,
  playoutRebootRequestSchema,
  playoutRedeemRequestSchema,
  playoutRendererCredentialSchema,
  playoutRendererSyncQuerySchema,
  playoutRendererSyncSchema,
  playoutStageReadySchema,
} from "@webcg/contracts";
import { z } from "zod";
import type { SyncAgent } from "./agent";
import type { LocalAssetReference } from "./cache";
import type { CentralClient } from "./central";
import { errorCode, SyncError } from "./config";

type Connection = {
  scope: OutputSyncScope;
  expiresAtMs: number;
  confirmedUntilMs: number;
  bootId: string;
  generation?: number;
  signature: string;
  references: Map<string, LocalAssetReference>;
  readyHashes: Set<string>;
  stageHash?: string;
  prepared?: string;
  active?: { hash: string; sequence: number };
  error: string | null;
  lastSync?: PlayoutRendererSync;
};
const assetKey = (id: string, revision: number) =>
  canonicalJson([id, revision]);

/** Fixed renderer protocol relay. Registration/sync keys never enter a page.
 * The trusted outer renderer retains its existing scoped renderer credential;
 * sandboxed graphic HTML receives neither that credential nor a local key. */
export class RendererRelay {
  private hold: {
    token: string;
    ticket: string;
    cursor: string;
    commandId?: string;
    sync?: PlayoutRendererSync;
    stage: NonNullable<PlayoutRendererSync["stage"]>;
    phase: "reserving" | "armed" | "triggered" | "blocked";
    deadline: number;
    sampledAt: number;
    confirmedAt: number;
    released: boolean;
    renewing: boolean;
    wake: Set<() => void>;
    stop: AbortController;
  } | null = null;
  close() {
    this.hold?.stop.abort();
    for (const wake of this.hold?.wake ?? []) wake();
    this.hold = null;
  }
  async arm(operatorToken: string, body: unknown, signal: AbortSignal) {
    if (this.hold) throw new SyncError("local_command_busy", 409);
    const token = [...this.connections].find(
      ([, c]) => c === this.current,
    )?.[0];
    const c = this.readable(token ?? null);
    if (c.lastSync?.session.identity.kind !== "rehearsal")
      throw new SyncError("local_trigger_rehearsal_only", 409);
    const stage = c.lastSync?.stage;
    const request = playoutExecuteSchema.parse(body);
    if (
      !token ||
      !stage ||
      c.prepared !== stage.snapshotHash ||
      request.command.kind !== "position" ||
      canonicalJson(request.command) !==
        canonicalJson(
          stage.action ?? {
            kind: "position",
            preparationId: stage.preparationId,
            digest: stage.digest,
          },
        )
    )
      throw new SyncError("local_assets_not_ready", 409);
    const hold: NonNullable<RendererRelay["hold"]> = {
      token,
      stage,
      ticket: randomBytes(32).toString("base64url"),
      cursor: randomUUID(),
      phase: "reserving",
      deadline: 0,
      sampledAt: 0,
      confirmedAt: 0,
      released: false,
      renewing: false,
      wake: new Set(),
      stop: new AbortController(),
    };
    this.hold = hold; // Install before the first await: no sync can leak the reservation.
    try {
      const value = z
        .object({ command: playoutExecutionCommandSchema })
        .parse(
          await this.central.reserveCommand(
            c.scope,
            operatorToken,
            randomUUID(),
            request,
            signal,
          ),
        );
      hold.commandId = value.command.id;
      const sent = performance.now();
      const sync = playoutRendererSyncSchema.parse(
        await this.central.rendererRequest("/sync", token, undefined, signal),
      );
      if (this.hold !== hold || this.current !== c)
        throw new SyncError("playout_renderer_fenced", 409);
      this.checkSession(c, sync.session);
      // Preserve a newer central CUT even when it superseded this command
      // between reservation acceptance and the permit read.
      hold.sync = sync;
      if (sync.session.identity.kind !== "rehearsal")
        throw new SyncError("local_trigger_rehearsal_only", 409);
      if (
        sync.directive.kind !== "command" ||
        sync.directive.command.id !== hold.commandId ||
        !sync.directive.permit ||
        sync.directive.command.snapshotHash !== stage.snapshotHash
      )
        throw new SyncError("local_permit_unavailable", 409);
      hold.sampledAt = sent;
      hold.sync = sync;
      hold.confirmedAt = performance.now();
      hold.deadline = Math.min(
        sent + 750,
        sent +
          sync.directive.permit.validUntilMs -
          sync.directive.permit.serverNowMs,
      );
      this.agent.cache.recordLocalCommand(
        hold.commandId,
        "armed",
        sync.directive.command,
      );
      hold.phase = "armed";
      void this.watchHold(hold);
      return {
        ticket: hold.ticket,
        commandId: hold.commandId,
        sequence: value.command.sequence,
        validForMs: Math.max(0, hold.deadline - performance.now()),
      };
    } catch (error) {
      // Even a lost acceptance response may have reserved a real command.
      // Keep withholding it; a fresh renderer bootstrap reconciles/cancels it.
      hold.phase = "blocked";
      if (
        !hold.commandId &&
        error instanceof SyncError &&
        error.status &&
        [400, 401, 403, 404, 409, 422].includes(error.status) &&
        this.hold === hold
      )
        this.close();
      if (this.hold === hold) void this.watchHold(hold);
      throw error;
    }
  }
  private ticket(ticket: string) {
    const h = this.hold;
    if (
      !h ||
      !/^[A-Za-z0-9_-]{43}$/.test(ticket) ||
      !timingSafeEqual(Buffer.from(ticket), Buffer.from(h.ticket))
    )
      throw new SyncError("unauthenticated", 401);
    this.readable(h.token);
    return h;
  }
  async renew(ticket: string, signal: AbortSignal) {
    const h = this.ticket(ticket);
    const directive = h.sync?.directive;
    if (
      h.released ||
      h.phase !== "armed" ||
      performance.now() >= h.deadline ||
      directive?.kind !== "command"
    )
      throw new SyncError("local_permit_expired", 409);
    if (h.renewing) throw new SyncError("local_renew_busy", 409);
    h.renewing = true;
    try {
      const c = this.connection(h.token);
      const sent = performance.now();
      const value = z
        .object({
          command: playoutExecutionCommandSchema,
          serverNowMs: z.number().int(),
          validUntilMs: z.number().int(),
        })
        .parse(
          await this.central.rendererRequest(
            "/ready",
            h.token,
            {
              commandId: h.commandId,
              sequence: directive.command.sequence,
              snapshotHash: directive.command.snapshotHash,
              bootId: c.bootId,
              generation: c.generation,
              renewLocalReservation: true,
            },
            signal,
          ),
        );
      // A response arriving after cancellation, TAKE or expiry cannot revive it.
      if (
        this.hold !== h ||
        h.released ||
        h.phase !== "armed" ||
        performance.now() >= h.deadline
      )
        throw new SyncError("local_permit_expired", 409);
      if (!h.sync) throw new SyncError("local_command_changed", 409);
      h.sync = {
        ...h.sync,
        directive: {
          kind: "command",
          command: value.command,
          permit: {
            serverNowMs: value.serverNowMs,
            validUntilMs: value.validUntilMs,
          },
        },
      };
      h.sampledAt = sent;
      h.confirmedAt = performance.now();
      h.deadline = sent + Math.min(750, value.validUntilMs - value.serverNowMs);
      return {
        commandId: h.commandId,
        validForMs: Math.max(0, h.deadline - performance.now()),
      };
    } catch (error) {
      if (this.hold === h && !h.released) {
        h.phase = "blocked";
        for (const wake of h.wake) wake();
      }
      throw error;
    } finally {
      h.renewing = false;
    }
  }
  async cancel(ticket: string, signal: AbortSignal) {
    const h = this.ticket(ticket);
    if (h.released) throw new SyncError("local_command_already_triggered", 409);
    const directive = h.sync?.directive;
    if (directive?.kind !== "command" || directive.command.id !== h.commandId)
      throw new SyncError("local_command_changed", 409);
    h.phase = "blocked";
    // Keep central observation alive until cancellation is confirmed. A racing
    // CUT must still reach the renderer if /failed loses its response or rejects.
    for (const wake of h.wake) wake();
    const c = this.connection(h.token);
    await this.central.rendererRequest(
      "/failed",
      h.token,
      {
        commandId: h.commandId,
        sequence: directive.command.sequence,
        snapshotHash: directive.command.snapshotHash,
        bootId: c.bootId,
        generation: c.generation,
        reason: "expired",
      },
      signal,
    );
    this.agent.cache.recordLocalCommand(directive.command.id, "cancelled", {
      sequence: directive.command.sequence,
    });
    if (this.hold === h) this.close();
    return { cancelled: true };
  }
  trigger(ticket: string) {
    const h = this.ticket(ticket);
    this.readable(h.token);
    if (h.released) return { commandId: h.commandId, duplicate: true };
    if (
      h.phase !== "armed" ||
      !h.commandId ||
      performance.now() >= h.deadline ||
      performance.now() - h.confirmedAt > 250
    )
      throw new SyncError("local_permit_expired", 409);
    try {
      this.agent.cache.recordLocalCommand(
        h.commandId,
        "triggered",
        h.sync?.directive,
      );
    } catch (error) {
      h.phase = "blocked";
      throw error;
    }
    if (performance.now() >= h.deadline) {
      h.phase = "blocked";
      throw new SyncError("local_permit_expired", 409);
    }
    h.released = true;
    h.phase = "triggered";
    for (const wake of h.wake) wake();
    return { commandId: h.commandId, duplicate: false };
  }
  private async watchHold(h: NonNullable<RendererRelay["hold"]>) {
    while (this.hold === h && !h.stop.signal.aborted) {
      try {
        const sync = playoutRendererSyncSchema.parse(
          await this.central.rendererRequest(
            "/sync",
            h.token,
            undefined,
            h.stop.signal,
          ),
        );
        const connection = this.connection(h.token);
        this.checkSession(connection, sync.session);
        this.confirm(connection);
        if (h.sync) h.sync = { ...h.sync, session: sync.session };
        // Lost reserve responses never authorize playback. Identify the exact
        // staged snapshot only to keep withholding it while observing later CUT.
        if (
          !h.commandId &&
          sync.directive.kind === "command" &&
          sync.directive.command.snapshotHash === h.stage.snapshotHash
        ) {
          h.commandId = sync.directive.command.id;
          h.sync = sync;
        }
        if (
          sync.directive.kind !== "command" ||
          sync.directive.command.id !== h.commandId ||
          sync.directive.command.status === "unconfirmed"
        ) {
          h.phase = "blocked";
          // A real central cancellation/CUT wins. Wake any local long poll.
          h.sync = sync;
          for (const wake of h.wake) wake();
          // Once the central reservation is gone, resume ordinary sync. Keeping
          // a cached idle directive here would hide all subsequent commands.
          if (sync.directive.kind !== "command") {
            this.close();
            return;
          }
          // Continue observing a superseding CUT until it is applied or cleared.
        }
        h.confirmedAt = performance.now();
      } catch (error) {
        if (this.hold === h) {
          h.phase = "blocked";
          for (const wake of h.wake) wake();
        }
        if (error instanceof SyncError && [401, 403].includes(error.status))
          return;
      }
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          h.stop.signal.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, 100);
        h.stop.signal.addEventListener("abort", done, { once: true });
      });
    }
  }
  private async heldSync(
    h: NonNullable<RendererRelay["hold"]>,
    signal: AbortSignal,
  ) {
    if (h.phase !== "triggered")
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          h.wake.delete(done);
          signal.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, 100);
        h.wake.add(done);
        signal.addEventListener("abort", done, { once: true });
        if (signal.aborted) done();
      });
    if (this.hold !== h || signal.aborted)
      throw new SyncError("local_command_changed", 409);
    const source = h.sync ?? this.connection(h.token).lastSync;
    if (!source) throw new SyncError("local_permit_unavailable", 409);
    // This service already waits/wakes each held poll. Preserve the long-poll
    // contract so the renderer does not add its legacy 250ms polling fallback.
    // This local cursor is only a wait hint, never playback authority; after
    // the hold closes the central server treats it as a changed cursor.
    const sync = { ...source, cursor: h.cursor };
    if (
      sync.session.pendingCommandId !== h.commandId ||
      (sync.directive.kind === "command" &&
        (sync.directive.command.id !== h.commandId ||
          sync.directive.command.status === "unconfirmed"))
    )
      return sync;
    if (
      h.phase === "triggered" &&
      sync.directive.kind === "command" &&
      sync.directive.permit
    ) {
      const elapsed = performance.now() - h.sampledAt;
      return {
        ...sync,
        waitedMs: 0,
        directive: {
          ...sync.directive,
          permit: {
            serverNowMs: sync.directive.permit.serverNowMs + Math.ceil(elapsed),
            validUntilMs: Math.min(
              sync.directive.permit.validUntilMs,
              sync.directive.permit.serverNowMs + 750,
            ),
          },
        },
      };
    }
    return {
      ...sync,
      waitedMs: 0,
      directive: { kind: "idle" as const },
      stage: h.stage,
    };
  }
  private pending: {
    token: string;
    scope: OutputSyncScope;
    expiresAtMs: number;
  } | null = null;
  private connections = new Map<string, Connection>();
  private bootstrapBusy = false;
  private current: Connection | null = null;
  constructor(
    private readonly agent: SyncAgent,
    private readonly central: CentralClient,
  ) {}

  async bootstrap(signal: AbortSignal) {
    if (this.bootstrapBusy) throw new SyncError("renderer_start_pending", 409);
    this.bootstrapBusy = true;
    try {
      const scope = this.agent.readScope();
      const issued = await this.central.rendererBootstrap(scope, signal);
      this.agent.assertScope(scope);
      this.pending = {
        token: issued.bootstrapToken,
        scope,
        expiresAtMs: issued.expiresAtMs,
      };
      return issued;
    } finally {
      this.bootstrapBusy = false;
    }
  }
  private connection(token: string | null) {
    const connection = token ? this.connections.get(token) : undefined;
    if (!connection || connection.expiresAtMs <= Date.now())
      throw new SyncError("unauthenticated", 401);
    this.agent.assertScope(connection.scope);
    return connection;
  }
  private checkSession(
    connection: Connection,
    session: PlayoutExecutionSession,
  ) {
    const { scope } = connection,
      identity = session.identity;
    if (
      identity.workspaceId !== scope.workspaceId ||
      identity.projectId !== scope.projectId ||
      identity.sessionId !== scope.sessionId ||
      identity.profile !== scope.profile ||
      session.renderer?.bootId !== connection.bootId ||
      (connection.generation !== undefined &&
        session.renderer?.generation !== connection.generation)
    )
      throw new SyncError("playout_renderer_fenced", 409);
    connection.generation = session.renderer?.generation;
  }
  private fresh(
    scope: OutputSyncScope,
    bootId: string,
    expiresAtMs: number,
  ): Connection {
    return {
      scope,
      bootId,
      expiresAtMs,
      confirmedUntilMs: 0,
      signature: "",
      references: new Map(),
      readyHashes: new Set(),
      error: null,
    };
  }
  private prune(except: string) {
    for (const token of this.connections.keys())
      if (token !== except) this.connections.delete(token);
  }
  private confirm(connection: Connection) {
    const now = Date.now();
    if (connection.confirmedUntilMs <= now) connection.prepared = undefined;
    connection.confirmedUntilMs = now + 30_000;
  }
  private readable(token: string | null) {
    const connection = this.connection(token);
    if (
      connection !== this.current ||
      connection.confirmedUntilMs <= Date.now()
    )
      throw new SyncError("renderer_authority_unconfirmed", 503);
    return connection;
  }
  async bind(
    kind: "redeem" | "reboot" | "invalid",
    token: string | null,
    body: unknown,
    signal: AbortSignal,
  ) {
    const parsed =
      kind === "redeem"
        ? {
            ...playoutRedeemRequestSchema.parse(body),
            localPrepared: true as const,
          }
        : kind === "reboot"
          ? playoutRebootRequestSchema.parse(body)
          : playoutInvalidRequestSchema.parse(body);
    let scope: OutputSyncScope;
    let expiresAtMs: number;
    if (kind === "redeem") {
      if (
        !("bootstrapToken" in parsed) ||
        !this.pending ||
        this.pending.token !== parsed.bootstrapToken ||
        this.pending.expiresAtMs <= Date.now()
      )
        throw new SyncError("unauthenticated", 401);
      scope = this.pending.scope;
      expiresAtMs = this.pending.expiresAtMs;
      this.agent.assertScope(scope);
    } else {
      const previous = this.connection(token);
      scope = previous.scope;
      expiresAtMs = previous.expiresAtMs;
    }
    // Candidate recovery uses the same credential chosen by the existing renderer
    // protocol. A lost committed response is probed through central /sync.
    const candidate = parsed.nextRendererToken;
    if (!candidate) throw new SyncError("renderer_candidate_required", 400);
    for (const [key, value] of this.connections)
      if (value.expiresAtMs <= Date.now()) this.connections.delete(key);
    if (this.connections.size >= 4 && !this.connections.has(candidate))
      throw new SyncError("renderer_start_pending", 429);
    const connection = this.fresh(scope, parsed.bootId, expiresAtMs);
    this.connections.set(candidate, connection);
    const value = playoutRendererCredentialSchema.parse(
      await this.central.rendererRequest(
        `/${kind}`,
        kind === "redeem" ? null : token,
        parsed,
        signal,
      ),
    );
    this.agent.assertScope(scope);
    this.checkSession(connection, value.session);
    if (value.rendererToken !== candidate)
      throw new SyncError("renderer_candidate_mismatch", 503);
    connection.expiresAtMs = value.expiresAtMs;
    this.confirm(connection);
    this.close();
    this.current = connection;
    this.prune(candidate);
    if (kind === "redeem") this.pending = null;
    return value;
  }
  private async observe(
    connection: Connection,
    sync: PlayoutRendererSync,
    current: () => boolean,
  ) {
    this.checkSession(connection, sync.session);
    connection.lastSync = sync;
    this.confirm(connection);
    if (sync.credentialExpiresAtMs !== undefined)
      connection.expiresAtMs = sync.credentialExpiresAtMs;
    const snapshots = [
      sync.session.observed,
      sync.session.desired,
      ...(sync.stage
        ? [{ hash: sync.stage.snapshotHash, snapshot: sync.stage.snapshot }]
        : []),
      ...(sync.directive.kind === "command"
        ? [
            {
              hash: sync.directive.command.snapshotHash,
              snapshot: sync.directive.command.snapshot,
            },
          ]
        : []),
    ];
    const signature = canonicalJson(
      [...new Set(snapshots.map((s) => s.hash))].sort(),
    );
    connection.stageHash = sync.stage?.snapshotHash;
    if (connection.prepared !== connection.stageHash)
      connection.prepared = undefined;
    const intact = [...connection.references.values()].every((r) =>
      this.agent.cache.isComplete(r.bundleId),
    );
    const assets = snapshots.flatMap((s) => s.snapshot.assets);
    const covered =
      intact &&
      assets.every((asset) => {
        const previous = connection.references.get(
          assetKey(asset.id, asset.revision),
        );
        return (
          previous && canonicalJson(previous.asset) === canonicalJson(asset)
        );
      });
    if (connection.signature !== signature && covered) {
      // A warm command and CUT must not queue behind a background download.
      // Existing pins already protect these exact bytes. Release surplus pins
      // later, only if this observed set is still current when the writer runs.
      const previousSize = connection.references.size;
      connection.references = new Map(
        assets.map((asset) => {
          const key = assetKey(asset.id, asset.revision);
          return [key, connection.references.get(key) as LocalAssetReference];
        }),
      );
      connection.readyHashes = new Set(snapshots.map((s) => s.hash));
      connection.signature = signature;
      connection.error = null;
      if (previousSize > connection.references.size)
        void this.agent.cache
          .holdAssets(
            connection.scope,
            assets,
            "renderer",
            () => current() && connection.signature === signature,
          )
          .catch(() => {});
    }
    if (connection.signature !== signature || !intact) {
      try {
        const references = await this.agent.cache.holdAssets(
          connection.scope,
          assets,
          "renderer",
          current,
        );
        if (!current()) throw new SyncError("playout_renderer_fenced", 409);
        this.agent.assertScope(connection.scope);
        connection.references = new Map(
          references.map((r) => [assetKey(r.asset.id, r.asset.revision), r]),
        );
        connection.readyHashes = new Set(snapshots.map((s) => s.hash));
        connection.signature = signature;
        connection.error = null;
      } catch (error) {
        if (
          !(
            error instanceof SyncError &&
            error.code === "local_assets_not_ready"
          )
        )
          throw error;
        connection.error = error.code;
        connection.prepared = undefined;
        this.agent.wake();
        // Omitting an unavailable speculative stage clears an earlier failed warm
        // attempt. A later sync retries it once background download is complete.
        return { ...sync, stage: undefined };
      }
    }
    if (!current()) throw new SyncError("playout_renderer_fenced", 409);
    connection.error = null;
    this.current = connection;
    return sync;
  }
  async sync(token: string | null, query: unknown, signal: AbortSignal) {
    const connection = this.connection(token);
    if (this.hold?.token === token) return this.heldSync(this.hold, signal);
    const recovering = this.current !== connection;
    const current = () =>
      token !== null && this.connections.get(token) === connection;
    const parsed = playoutRendererSyncQuerySchema.parse(query);
    // Request a full snapshot for pin/descriptor validation. Existing renderer
    // negotiation falls back after this explicit 400 instead of guessing hashes.
    if (parsed.wire) throw new SyncError("local_full_snapshot_required", 400);
    const params = new URLSearchParams(
      Object.entries(parsed).map(([key, value]) => [key, String(value)]),
    );
    try {
      const sync = playoutRendererSyncSchema.parse(
        await this.central.rendererRequest(
          `/sync?${params}`,
          token,
          undefined,
          signal,
        ),
      );
      this.agent.assertScope(connection.scope);
      if (!current()) throw new SyncError("playout_renderer_fenced", 409);
      if (this.hold?.token === token) return this.heldSync(this.hold, signal);
      const result = await this.observe(connection, sync, current);
      if (token && recovering) {
        this.close();
        this.prune(token);
      }
      return result;
    } catch (error) {
      connection.error = errorCode(error);
      if (
        error instanceof SyncError &&
        ([401, 403].includes(error.status) ||
          error.code === "playout_renderer_fenced")
      )
        connection.expiresAtMs = 0;
      throw error;
    }
  }
  async report(
    path: "stage-ready" | "ready" | "started" | "applied" | "failed",
    token: string | null,
    body: unknown,
    signal: AbortSignal,
  ) {
    const connection = this.connection(token);
    const report = z
      .object({
        snapshotHash: z.string(),
        bootId: z.string(),
        generation: z.number(),
        sequence: z.number().optional(),
      })
      .parse(body);
    if (
      report.bootId !== connection.bootId ||
      report.generation !== connection.generation
    )
      throw new SyncError("playout_renderer_fenced", 409);
    if (path === "stage-ready") {
      playoutStageReadySchema.parse(body);
      if (
        report.snapshotHash !== connection.stageHash ||
        !connection.readyHashes.has(report.snapshotHash) ||
        [...connection.references.values()].some(
          (r) => !this.agent.cache.isComplete(r.bundleId),
        )
      )
        throw new SyncError("local_assets_not_ready", 409);
    }
    const reportingHold = this.hold;
    const changedOutput =
      path === "applied" &&
      (connection.active?.hash !== report.snapshotHash ||
        connection.active.sequence !== report.sequence);
    const heldCommand = this.hold?.sync?.directive;
    const heldReport =
      this.hold?.token === token &&
      heldCommand?.kind === "command" &&
      heldCommand.command.id === this.hold?.commandId &&
      typeof body === "object" &&
      body !== null &&
      Reflect.get(body, "commandId") === heldCommand.command.id;
    if (heldReport && !this.hold?.released && path !== "stage-ready")
      throw new SyncError("local_trigger_required", 409);
    // A held command must use its original short permit, never renew on TAKE.
    if (path === "ready" && heldReport)
      throw new SyncError("local_permit_expired", 409);
    if (path === "applied" && heldReport && this.hold?.commandId) {
      if (
        report.sequence !== heldCommand?.command.sequence ||
        report.snapshotHash !== heldCommand.command.snapshotHash
      )
        throw new SyncError("local_command_changed", 409);
      this.agent.cache.recordLocalCommand(this.hold.commandId, "applied", body);
    }
    const value = await this.central.rendererRequest(
      `/${path}`,
      token,
      body,
      signal,
    );
    this.agent.assertScope(connection.scope);
    this.confirm(connection);
    if (path === "stage-ready") connection.prepared = report.snapshotHash;
    // Idle heartbeats acknowledge the current output, not the withheld TAKE.
    // They must neither release its gate nor erase the prepared receipt.
    if (
      path === "applied" &&
      this.hold === reportingHold &&
      reportingHold?.token === token &&
      (heldReport || changedOutput)
    )
      this.close();
    if (path === "applied" && report.sequence !== undefined) {
      connection.active = {
        hash: report.snapshotHash,
        sequence: report.sequence,
      };
      if (changedOutput) connection.prepared = undefined;
    }
    if (path === "failed") {
      connection.prepared = undefined;
      connection.error = "render_failed";
    }
    return value;
  }
  async asset(token: string | null, id: string, revision: number) {
    const connection = this.readable(token);
    const reference = connection.references.get(assetKey(id, revision));
    if (!reference) throw new SyncError("local_assets_not_ready", 503);
    const result = await this.agent.cache.readAsset(
      reference.bundleId,
      reference.asset.sha256,
      connection.scope,
    );
    try {
      this.readable(token);
    } catch (error) {
      result.stream.destroy();
      result.release();
      throw error;
    }
    return result;
  }
  status() {
    const c = this.current;
    if (!c) return null;
    let authorized =
      c.expiresAtMs > Date.now() && c.confirmedUntilMs > Date.now();
    try {
      this.agent.assertScope(c.scope);
    } catch {
      authorized = false;
    }
    return {
      localCommand: this.hold
        ? {
            id: this.hold.commandId ?? null,
            phase: this.hold.phase,
            validForMs: Math.max(0, this.hold.deadline - performance.now()),
          }
        : null,
      bootId: c.bootId,
      generation: c.generation,
      authorized,
      prepared: authorized ? (c.prepared ?? null) : null,
      active: c.active ?? null,
      bundles: [...new Set([...c.references.values()].map((r) => r.bundleId))],
      lastError: c.error,
    };
  }
}
