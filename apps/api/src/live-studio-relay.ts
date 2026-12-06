import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  type LiveOutputChannelReceipt,
  type LiveOutputState,
  liveOutputChannelIdSchema,
  liveOutputChannelReceiptSchema,
  liveOutputPublishSchema,
  liveOutputReadKeySchema,
  liveOutputStateSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { transaction } from "./db";
import { resourceId } from "./drafts";
import { ApiError } from "./errors";
import { authorize } from "./workspaces";

const MAX_CHANNELS = 200;
const CHANNEL_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_WAITERS_PER_CHANNEL = 16;
const MAX_LONG_POLL_MS = 10_000;

type RelayEntry = {
  channelId: string;
  workspaceId: string;
  ownerActorId: string;
  readKeyHash: Buffer;
  expiresAtMs: number;
  state: LiveOutputState;
  waiters: Set<() => void>;
};

function hashKey(key: string): Buffer {
  return createHash("sha256").update(key, "utf8").digest();
}

/**
 * Bounded in-memory real-time broadcast relay bridging Live Quick Studio TAKE/OUT/CUT
 * commands to separate OBS Browser Source (CEF) or standalone renderer windows.
 */
export class LiveStudioRelayStore {
  private readonly channels = new Map<string, RelayEntry>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  private pruneExpired() {
    const current = this.now();
    for (const [id, entry] of this.channels) {
      if (entry.expiresAtMs <= current) {
        this.notifyWaiters(entry);
        this.channels.delete(id);
      }
    }
  }

  private notifyWaiters(entry: RelayEntry) {
    if (!entry.waiters.size) return;
    const pending = [...entry.waiters];
    entry.waiters.clear();
    for (const wake of pending) wake();
  }

  createChannel(
    workspaceId: string,
    actorId: string,
  ): LiveOutputChannelReceipt {
    this.pruneExpired();
    // LRU eviction to keep relay memory strictly bounded under load
    while (this.channels.size >= MAX_CHANNELS) {
      const oldestKey = this.channels.keys().next().value;
      if (!oldestKey) break;
      const oldest = this.channels.get(oldestKey);
      if (oldest) this.notifyWaiters(oldest);
      this.channels.delete(oldestKey);
    }

    const channelId = randomBytes(16).toString("hex");
    const readKey = randomBytes(24).toString("hex");
    const current = this.now();
    const expiresAtMs = current + CHANNEL_TTL_MS;
    const updatedAt = new Date(current).toISOString();

    const state = liveOutputStateSchema.parse({
      channelId,
      revision: 0,
      cameraPreset: "two-shot",
      styleTheme: "studio-dark",
      action: "idle",
      card: null,
      updatedAt,
    });

    this.channels.set(channelId, {
      channelId,
      workspaceId,
      ownerActorId: actorId,
      readKeyHash: hashKey(readKey),
      expiresAtMs,
      state,
      waiters: new Set(),
    });

    return liveOutputChannelReceiptSchema.parse({
      channelId,
      readKey,
      expiresAt: new Date(expiresAtMs).toISOString(),
    });
  }

  publish(
    workspaceId: string,
    channelId: string,
    rawBody: unknown,
  ): LiveOutputState {
    this.pruneExpired();
    const validChannel = liveOutputChannelIdSchema.parse(channelId);
    const entry = this.channels.get(validChannel);
    // Cross-workspace isolation (prevent IDOR across workspaces)
    if (!entry || entry.workspaceId !== workspaceId) {
      throw new ApiError(404, "not_found");
    }

    const payload = liveOutputPublishSchema.parse(rawBody);
    const current = this.now();
    entry.expiresAtMs = current + CHANNEL_TTL_MS;
    entry.state = liveOutputStateSchema.parse({
      channelId: entry.channelId,
      revision: entry.state.revision + 1,
      cameraPreset: payload.cameraPreset,
      ...(payload.customLayout ? { customLayout: payload.customLayout } : {}),
      styleTheme: payload.styleTheme,
      action: payload.action,
      card: payload.action === "cut" ? null : payload.card,
      ...(payload.action === "cut"
        ? { layers: { top: null, side: null, lower: null } }
        : payload.layers
          ? { layers: payload.layers }
          : {}),
      updatedAt: new Date(current).toISOString(),
    });

    // Refresh insertion order for LRU eviction and wake all waiting OBS readers
    this.channels.delete(validChannel);
    this.channels.set(validChannel, entry);
    this.notifyWaiters(entry);
    return entry.state;
  }

  async readState(
    channelId: string,
    bearerKey: string,
    options: { afterRevision?: number; waitMs?: number; signal?: AbortSignal },
  ): Promise<LiveOutputState> {
    this.pruneExpired();
    const parsedId = liveOutputChannelIdSchema.safeParse(channelId);
    const parsedKey = liveOutputReadKeySchema.safeParse(bearerKey);
    if (!parsedId.success || !parsedKey.success) {
      throw new ApiError(401, "unauthenticated");
    }

    const entry = this.channels.get(parsedId.data);
    if (!entry) throw new ApiError(404, "not_found");

    const candidateHash = hashKey(parsedKey.data);
    if (
      candidateHash.length !== entry.readKeyHash.length ||
      !timingSafeEqual(candidateHash, entry.readKeyHash)
    ) {
      throw new ApiError(401, "unauthenticated");
    }

    const after = options.afterRevision;
    const waitMs = Math.max(
      0,
      Math.min(MAX_LONG_POLL_MS, Math.floor(options.waitMs ?? 0)),
    );

    if (
      after === undefined ||
      entry.state.revision > after ||
      waitMs <= 0 ||
      entry.waiters.size >= MAX_WAITERS_PER_CHANNEL ||
      options.signal?.aborted
    ) {
      return entry.state;
    }

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        entry.waiters.delete(finish);
        options.signal?.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, waitMs);
      entry.waiters.add(finish);
      options.signal?.addEventListener("abort", finish, { once: true });
    });

    return entry.state;
  }
}

const scopeParams = z.strictObject({ workspaceId: resourceId });
const channelParams = scopeParams.extend({
  channelId: liveOutputChannelIdSchema,
});
const outputParams = z.strictObject({ channelId: liveOutputChannelIdSchema });
const outputQuery = z.strictObject({
  after: z.coerce.number().int().min(0).optional(),
  waitMs: z.coerce.number().int().min(0).max(MAX_LONG_POLL_MS).optional(),
});

export function registerLiveStudioRelay(
  app: FastifyInstance,
  pool: Pool,
  relay = new LiveStudioRelayStore(),
) {
  const base = "/api/v2/workspaces/:workspaceId/live-studio";

  // 1. Issue a new cryptographically signed live output channel for OBS Browser Source
  app.post(
    `${base}/channels`,
    { config: { serviceCommon: true } },
    async (request, reply) => {
      const { workspaceId } = scopeParams.parse(request.params);
      await transaction(pool, (c) =>
        authorize(c, { workspaceId, actorId: request.actorId }, [
          "playout.rehearse",
        ]),
      );
      const receipt = relay.createChannel(workspaceId, request.actorId);
      return reply.code(201).send(receipt);
    },
  );

  // 2. Push real-time TAKE / OUT / CUT state from Live Quick Studio to connected OBS outputs
  app.post(
    `${base}/channels/:channelId/state`,
    { config: { serviceCommon: true } },
    async (request) => {
      const { workspaceId, channelId } = channelParams.parse(request.params);
      await transaction(pool, (c) =>
        authorize(c, { workspaceId, actorId: request.actorId }, [
          "playout.rehearse",
        ]),
      );
      return relay.publish(workspaceId, channelId, request.body);
    },
  );

  // 3. Long-poll state stream authenticated strictly via Authorization: Bearer <readKey>
  app.get(
    "/api/v2/live-studio-output/:channelId/state",
    { config: { rendererAuth: true, serviceCommon: true } },
    async (request) => {
      const { channelId } = outputParams.parse(request.params);
      const query = outputQuery.parse(request.query);
      const auth = request.headers.authorization;
      if (typeof auth !== "string" || !/^Bearer [^\s]+$/i.test(auth)) {
        throw new ApiError(401, "unauthenticated");
      }
      const key = auth.slice(7);
      const abort = new AbortController();
      request.raw.once("close", () => abort.abort());
      return relay.readState(channelId, key, {
        afterRevision: query.after,
        waitMs: query.waitMs ?? 8000,
        signal: abort.signal,
      });
    },
  );

  return relay;
}
