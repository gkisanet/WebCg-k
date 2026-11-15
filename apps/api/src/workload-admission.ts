import { randomUUID } from "node:crypto";
import { canonicalJson } from "@webcg/contracts";
import type { Pool, PoolClient } from "pg";
import { transaction } from "./db";
import { ApiError } from "./errors";
import type { WorkspaceScope } from "./workspaces";

export const workloadPolicy = {
  version: 1,
  queueMs: 10000,
  leaseMs: 15000,
  heartbeatMs: 3000,
  quarantineMs: 30000,
  groups: {
    ai: {
      concurrent: 4,
      workspace: 2,
      actor: 1,
      queued: 16,
      workspaceQueued: 4,
      actorQueued: 1,
      runtimeMs: 90000,
    },
    browser: {
      concurrent: 2,
      workspace: 1,
      actor: 1,
      queued: 8,
      workspaceQueued: 2,
      actorQueued: 1,
      runtimeMs: 60000,
    },
    assets: {
      concurrent: 2,
      workspace: 1,
      actor: 1,
      queued: 8,
      workspaceQueued: 2,
      actorQueued: 1,
      runtimeMs: 60000,
    },
  },
} as const;
export type WorkloadKind = "ai" | "html" | "thumbnail" | "image" | "font";
type Group = keyof typeof workloadPolicy.groups;
const groupFor = (kind: WorkloadKind): Group =>
  kind === "ai"
    ? "ai"
    : kind === "html" || kind === "thumbnail"
      ? "browser"
      : "assets";
const busy = (kind: WorkloadKind) =>
  new ApiError(
    kind === "ai" || kind === "html" ? 429 : 503,
    kind === "ai"
      ? "cue_ai_busy"
      : kind === "html"
        ? "html_validation_busy"
        : kind === "thumbnail"
          ? "thumbnail_busy"
          : "asset_busy",
  );
const unavailable = (cause: unknown) =>
  cause instanceof ApiError ? cause : new ApiError(503, "workload_unavailable");
type Row = {
  id: string;
  actor_id: string;
  workspace_id: string;
  status: "queued" | "running";
  attempt: string | null;
};
export type WorkloadPermit = {
  signal: AbortSignal;
  /** Invoke in the business commit transaction, after expensive work and before its writes. */
  assert: (client: PoolClient) => Promise<void>;
};
function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const done = () => {
      signal.removeEventListener("abort", abort);
      resolve();
    };
    const timer = setTimeout(done, ms);
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

/** All API instances in one resource domain share this DB policy and queue; no long-lived connection/transaction. */
export class WorkloadAdmission {
  readonly domain: string;
  constructor(
    private readonly pool: Pool,
    domain = process.env.WEBCG_V2_WORKLOAD_DOMAIN ?? "global",
  ) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(domain))
      throw Error("invalid_workload_domain");
    this.domain = domain;
  }
  private async lock(client: PoolClient) {
    const policy = canonicalJson(workloadPolicy);
    await client.query(
      "INSERT INTO v2_authoring.workload_domains(domain,policy) VALUES($1,$2::jsonb) ON CONFLICT DO NOTHING",
      [this.domain, policy],
    );
    const row = (
      await client.query<{ policy: unknown }>(
        "SELECT policy FROM v2_authoring.workload_domains WHERE domain=$1 FOR UPDATE",
        [this.domain],
      )
    ).rows[0];
    if (!row || canonicalJson(row.policy) !== policy)
      throw new ApiError(503, "workload_unavailable");
    // An unresponsive running task retains capacity until its hard hold deadline, not merely its heartbeat expiry.
    await client.query(
      "DELETE FROM v2_authoring.workload_requests WHERE domain=$1 AND ((status='queued' AND queue_until<=clock_timestamp()) OR (status='running' AND hold_until<=clock_timestamp()))",
      [this.domain],
    );
  }
  private async enqueue(scope: WorkspaceScope, kind: WorkloadKind, id: string) {
    const group = groupFor(kind),
      limits = workloadPolicy.groups[group];
    return transaction(this.pool, async (client) => {
      await this.lock(client);
      const rows = (
        await client.query<Row>(
          "SELECT id,actor_id,workspace_id,status,attempt FROM v2_authoring.workload_requests WHERE domain=$1 AND workload_group=$2 AND status='queued'",
          [this.domain, group],
        )
      ).rows;
      if (
        rows.length >= limits.queued ||
        rows.filter((row) => row.workspace_id === scope.workspaceId).length >=
          limits.workspaceQueued ||
        rows.filter((row) => row.actor_id === scope.actorId).length >=
          limits.actorQueued
      )
        throw busy(kind);
      await client.query(
        "INSERT INTO v2_authoring.workload_requests(domain,id,workload_group,kind,workspace_id,actor_id,status,queue_until) VALUES($1,$2,$3,$4,$5,$6,'queued',clock_timestamp()+($7::int*interval '1 millisecond'))",
        [
          this.domain,
          id,
          group,
          kind,
          scope.workspaceId,
          scope.actorId,
          workloadPolicy.queueMs,
        ],
      );
      // Claim in the same transaction so a free slot does not transiently consume the actor's only waiting place.
      return this.claim(kind, id, client);
    });
  }
  private async claim(
    kind: WorkloadKind,
    id: string,
    lockedClient?: PoolClient,
  ) {
    const group = groupFor(kind),
      limits = workloadPolicy.groups[group];
    const claim = async (client: PoolClient) => {
      if (!lockedClient) await this.lock(client);
      const rows = (
        await client.query<Row>(
          "SELECT id,actor_id,workspace_id,status,attempt FROM v2_authoring.workload_requests WHERE domain=$1 AND workload_group=$2 ORDER BY sequence",
          [this.domain, group],
        )
      ).rows;
      const own = rows.find((row) => row.id === id);
      if (!own) throw busy(kind);
      const running = rows.filter((row) => row.status === "running");
      if (running.length >= limits.concurrent) return null;
      // Oldest eligible waiter wins. A busy actor/workspace cannot block unrelated waiters or jump ahead on retry.
      const next = rows.find(
        (row) =>
          row.status === "queued" &&
          running.filter((active) => active.actor_id === row.actor_id).length <
            limits.actor &&
          running.filter((active) => active.workspace_id === row.workspace_id)
            .length < limits.workspace,
      );
      if (next?.id !== id) return null;
      const attempt = randomUUID();
      await client.query(
        "UPDATE v2_authoring.workload_requests SET status='running',attempt=$3,lease_until=clock_timestamp()+($4::int*interval '1 millisecond'),hold_until=clock_timestamp()+($5::int*interval '1 millisecond') WHERE domain=$1 AND id=$2",
        [
          this.domain,
          id,
          attempt,
          workloadPolicy.leaseMs,
          limits.runtimeMs + workloadPolicy.quarantineMs,
        ],
      );
      return attempt;
    };
    return lockedClient ? claim(lockedClient) : transaction(this.pool, claim);
  }
  async run<T>(
    scope: WorkspaceScope,
    kind: WorkloadKind,
    task: (permit: WorkloadPermit) => Promise<T>,
    inputSignal?: AbortSignal,
  ): Promise<T> {
    const id = randomUUID();
    const abort = new AbortController();
    const signal = AbortSignal.any([
      abort.signal,
      ...(inputSignal ? [inputSignal] : []),
    ]);
    signal.throwIfAborted();
    let attempt = await this.enqueue(scope, kind, id).catch((cause) => {
      throw unavailable(cause);
    });
    const release = async () => {
      await this.pool.query(
        "DELETE FROM v2_authoring.workload_requests WHERE domain=$1 AND id=$2 AND ($3::uuid IS NULL OR attempt=$3)",
        [this.domain, id, attempt],
      );
    };
    try {
      while (!attempt) {
        signal.throwIfAborted();
        attempt = await this.claim(kind, id);
        if (!attempt) await sleep(100, signal);
      }
    } catch (error) {
      await release().catch(() => {});
      throw signal.aborted ? signal.reason : unavailable(error);
    }
    const assert = async (client: PoolClient) => {
      signal.throwIfAborted();
      const result = await client
        .query(
          "SELECT 1 FROM v2_authoring.workload_requests WHERE domain=$1 AND id=$2 AND attempt=$3 AND status='running' AND lease_until>clock_timestamp() AND hold_until>clock_timestamp() FOR UPDATE",
          [this.domain, id, attempt],
        )
        .catch((cause) => {
          throw unavailable(cause);
        });
      if (result.rowCount !== 1)
        throw new ApiError(503, "workload_unavailable");
      signal.throwIfAborted();
    };
    let renewing: Promise<void> | undefined;
    const heartbeat = setInterval(() => {
      if (renewing || signal.aborted) return;
      renewing = this.pool
        .query(
          "UPDATE v2_authoring.workload_requests SET lease_until=LEAST(hold_until,clock_timestamp()+($4::int*interval '1 millisecond')) WHERE domain=$1 AND id=$2 AND attempt=$3 AND status='running' AND lease_until>clock_timestamp() AND hold_until>clock_timestamp()",
          [this.domain, id, attempt, workloadPolicy.leaseMs],
        )
        .then((result) => {
          if (result.rowCount !== 1)
            abort.abort(new ApiError(503, "workload_unavailable"));
        })
        .catch(() => {
          abort.abort(new ApiError(503, "workload_unavailable"));
        })
        .finally(() => {
          renewing = undefined;
        });
    }, workloadPolicy.heartbeatMs);
    heartbeat.unref();
    const timer = setTimeout(
      () => abort.abort(new ApiError(503, "workload_unavailable")),
      workloadPolicy.groups[groupFor(kind)].runtimeMs,
    );
    timer.unref();
    let onAbort = () => {};
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
    const work = (async () => {
      signal.throwIfAborted();
      const result = await task({ signal, assert });
      await transaction(this.pool, assert).catch((cause) => {
        throw signal.aborted ? signal.reason : unavailable(cause);
      });
      return result;
    })();
    // If a task ignores cancellation, do not release its capacity early. The DB hold is the crash fallback.
    void work.finally(() => release().catch(() => {})).catch(() => {});
    try {
      return await Promise.race([work, cancelled]);
    } finally {
      clearInterval(heartbeat);
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  }
}
