import {
  canonicalJson,
  PLAYOUT_OBSERVATION_TTL_MS,
  type PlayoutMonitorDetail,
  type PlayoutMonitorPage,
  type PlayoutMonitorSummary,
  type PlayoutMotionSample,
  type PlayoutOrigin,
  type PlayoutOutputAsset,
  type PlayoutRenderInput,
  type PlayoutSessionIdentity,
  playoutExecutionInstanceId,
  playoutMonitorDetailSchema,
  playoutMonitorPageSchema,
  playoutOutputSnapshotKey,
  playoutSessionIdentityKey,
  readPlayoutSourceOrigin,
} from "@webcg/contracts";

type WatchLayer = {
  id: string;
  input: PlayoutRenderInput;
  motion?: PlayoutMotionSample;
};

export type TimedPgmSummary = {
  summary: PlayoutMonitorSummary;
  serverNowMs: number;
  receivedAtMs: number;
  roundTripMs: number;
};
export type TimedPgmDetail = {
  detail: PlayoutMonitorDetail;
  serverNowMs: number;
  receivedAtMs: number;
  roundTripMs: number;
};

/** Every binding component is part of the target. A title or project ID alone
 * must never match an old run, output route or replaced binding. */
export const pgmWatchIdentityKey = playoutSessionIdentityKey;

/** SQL discovery uses COLLATE C (UTF-8 byte order), which agrees with ASCII
 * but differs from UTF-16 comparison for supplementary-plane IDs. */
export function comparePgmSessionIds(left: string, right: string): number {
  const encoder = new TextEncoder();
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const delta = (a[index] ?? 0) - (b[index] ?? 0);
    if (delta) return delta;
  }
  return a.length - b.length;
}

export function confirmedPgmObservation(
  timed: TimedPgmSummary | TimedPgmDetail,
  nowMs: number,
  paused = false,
): boolean {
  const summary = "summary" in timed ? timed.summary : timed.detail.observation;
  const confirmedAt = summary.confirmation.lastConfirmedAtMs;
  if (
    paused ||
    summary.confirmation.state !== "confirmed" ||
    confirmedAt === null ||
    !Number.isSafeInteger(timed.serverNowMs) ||
    timed.serverNowMs < confirmedAt ||
    !Number.isFinite(timed.receivedAtMs) ||
    timed.receivedAtMs < 0 ||
    !Number.isFinite(timed.roundTripMs) ||
    timed.roundTripMs < 0 ||
    !Number.isFinite(nowMs) ||
    nowMs < timed.receivedAtMs ||
    ("detail" in timed && timed.serverNowMs !== timed.detail.serverNowMs)
  )
    return false;
  // The full round trip conservatively bounds transport delay. Only monotonic
  // elapsed time ages the response; local wall-clock time cannot renew it.
  return (
    timed.serverNowMs -
      confirmedAt +
      timed.roundTripMs +
      (nowMs - timed.receivedAtMs) <=
    PLAYOUT_OBSERVATION_TTL_MS
  );
}

type MonitorReader = {
  workspace: string;
  playoutMonitorList: (
    outlet: "1TV" | "2TV",
    after: string | null,
    signal?: AbortSignal,
  ) => Promise<PlayoutMonitorPage>;
};

/** Return a new list only after every page validates. A failed later page must
 * never refresh a partial directory or remove still remembered watch targets. */
export async function readPgmMonitorPages(
  api: MonitorReader,
  outlet: "1TV" | "2TV",
  signal: AbortSignal,
  now: () => number = () => performance.now(),
): Promise<TimedPgmSummary[]> {
  const result: TimedPgmSummary[] = [];
  const sessions = new Set<string>();
  const projects = new Set<string>();
  const cursors = new Set<string>();
  let after: string | null = null;
  let previousSessionId: string | null = null;
  do {
    signal.throwIfAborted();
    const startedAtMs = now();
    const value = await api.playoutMonitorList(outlet, after, signal);
    const receivedAtMs = now();
    signal.throwIfAborted();
    const page = playoutMonitorPageSchema.parse(value);
    if (
      page.workspaceId !== api.workspace ||
      page.outlet !== outlet ||
      !Number.isFinite(startedAtMs) ||
      startedAtMs < 0 ||
      !Number.isFinite(receivedAtMs) ||
      receivedAtMs < startedAtMs
    )
      throw new Error("invalid_pgm_watch_page");
    for (const summary of page.items) {
      const { sessionId, projectId } = summary.identity;
      if (
        sessions.has(sessionId) ||
        projects.has(canonicalJson([projectId, summary.identity.kind])) ||
        (previousSessionId !== null &&
          comparePgmSessionIds(sessionId, previousSessionId) <= 0)
      )
        throw new Error("invalid_pgm_watch_directory");
      sessions.add(sessionId);
      projects.add(canonicalJson([projectId, summary.identity.kind]));
      previousSessionId = sessionId;
      result.push({
        summary,
        serverNowMs: page.serverNowMs,
        receivedAtMs,
        roundTripMs: receivedAtMs - startedAtMs,
      });
    }
    after = page.nextCursor;
    if (after !== null) {
      if (cursors.has(after)) throw new Error("invalid_pgm_watch_cursor");
      cursors.add(after);
    }
  } while (after !== null);
  return result;
}

/** All returned execution sessions have a tab, including confirmed empty or
 * currently unknown output. Selection does not depend on the latest frame. */
export function sortPgmWatchTargets(
  summaries: readonly TimedPgmSummary[],
  currentProjectId: string,
  mode?: "rehearsal" | "live",
): TimedPgmSummary[] {
  return summaries
    .filter((target) => !mode || target.summary.identity.kind === mode)
    .sort((a, b) => {
      const aCurrent = a.summary.identity.projectId === currentProjectId;
      const bCurrent = b.summary.identity.projectId === currentProjectId;
      if (aCurrent !== bCurrent) return aCurrent ? -1 : 1;
      const left = a.summary.identity.sessionId;
      const right = b.summary.identity.sessionId;
      return comparePgmSessionIds(left, right);
    });
}

/** A trusted API consumer verifies the observed snapshot before storing it.
 * The canonical execution key deliberately excludes timeline/audit metadata. */
export async function validatePgmWatchDetail(
  value: unknown,
  expectedIdentity: PlayoutSessionIdentity,
): Promise<void> {
  const detail = playoutMonitorDetailSchema.parse(value);
  if (
    pgmWatchIdentityKey(detail.observation.identity) !==
    pgmWatchIdentityKey(expectedIdentity)
  )
    throw new Error("pgm_watch_identity_mismatch");
  const bytes = new TextEncoder().encode(
    playoutOutputSnapshotKey(detail.snapshot),
  );
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hash = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  if (hash !== detail.observation.observed.hash)
    throw new Error("pgm_watch_snapshot_hash_mismatch");
}

export type PgmWatchSource = {
  identity: PlayoutSessionIdentity;
  blockId: string;
  instanceId: string;
  sourceItemId: string | null;
  sourceCuesheetId: string | null;
  sourceOrigin: PlayoutOrigin;
  sequenceRef: { id: string; revision: number };
};
export type PgmWatchFrame = {
  profile: PlayoutSessionIdentity["profile"];
  kind: PlayoutSessionIdentity["kind"];
  layers: WatchLayer[];
  paintOrder: string[];
  assets: PlayoutOutputAsset[];
  sourceMap: Record<string, PgmWatchSource>;
  contributors: TimedPgmDetail[];
  confirmed: boolean;
};

/** Compact stable names are rendering keys, not authorization or state hashes.
 * Collisions are detected against exact sources below and fail the whole plan. */
function shortRenderingKey(value: string): string {
  let first = 0xcbf29ce484222325n;
  let second = 0x84222325cbf29ce4n;
  for (let index = 0; index < value.length; index++) {
    const unit = BigInt(value.charCodeAt(index));
    first = BigInt.asUintN(64, (first ^ unit) * 0x100000001b3n);
    second = BigInt.asUintN(64, (second ^ unit) * 0x100000001b3n);
  }
  return (
    first.toString(16).padStart(16, "0") + second.toString(16).padStart(16, "0")
  );
}

/** Private reconstruction of verified frozen observations, never a program
 * renderer acknowledgement. Contributor order is the visible project-tab
 * order; each project's frozen paintOrder remains intact. Different run IDs
 * may be explicitly watched together but are never enrolled in a program run.
 * The caller validates snapshot hashes through its trusted API/detail reader.
 * Missing targets, incompatible profiles and conflicts fail the entire frame. */
export function buildPgmWatchFrame(
  details: readonly TimedPgmDetail[],
  options: {
    workspaceId: string;
    outlet: "1TV" | "2TV";
    nowMs: number;
    paused?: boolean;
    expectedIdentities?: readonly PlayoutSessionIdentity[];
  },
): PgmWatchFrame {
  if (!details.length) throw new Error("pgm_watch_inputs_missing");
  const expected = new Set(
    (
      options.expectedIdentities ??
      details.map((item) => item.detail.observation.identity)
    ).map(pgmWatchIdentityKey),
  );
  if (
    expected.size !== (options.expectedIdentities?.length ?? details.length) ||
    expected.size !== details.length
  )
    throw new Error("pgm_watch_inputs_missing");
  const layers: WatchLayer[] = [];
  const paintOrder: string[] = [];
  const sources = new Map<string, PgmWatchSource>();
  const assets = new Map<string, PlayoutOutputAsset>();
  const sessions = new Set<string>();
  let profile: PlayoutSessionIdentity["profile"] | null = null;
  let kind: PlayoutSessionIdentity["kind"] | null = null;
  let confirmed = true;
  for (const timed of details) {
    const detail = playoutMonitorDetailSchema.parse(timed.detail);
    const { identity } = detail.observation;
    const identityKey = pgmWatchIdentityKey(identity);
    if (
      detail.workspaceId !== options.workspaceId ||
      detail.observation.project.outlet !== options.outlet ||
      detail.serverNowMs !== timed.serverNowMs ||
      !expected.delete(identityKey) ||
      sessions.has(identity.sessionId)
    )
      throw new Error("pgm_watch_identity_mismatch");
    sessions.add(identity.sessionId);
    if (
      (profile !== null && profile !== identity.profile) ||
      (kind !== null && kind !== identity.kind)
    )
      throw new Error("pgm_watch_profile_mismatch");
    profile = identity.profile;
    kind = identity.kind;
    confirmed &&= confirmedPgmObservation(timed, options.nowMs, options.paused);
    const namespace = shortRenderingKey(identityKey);
    const byBlockId = new Map(
      detail.snapshot.layers.map((layer) => [layer.blockId, layer]),
    );
    for (const blockId of detail.snapshot.paintOrder) {
      const layer = byBlockId.get(blockId);
      if (!layer) throw new Error("pgm_watch_inputs_missing");
      const id = `pgm-${namespace}-${shortRenderingKey(canonicalJson(blockId))}`;
      if (sources.has(id))
        throw new Error("pgm_watch_layer_identity_collision");
      const origin = readPlayoutSourceOrigin(layer.block);
      sources.set(id, {
        identity,
        blockId,
        instanceId: playoutExecutionInstanceId(layer.block),
        sourceItemId: origin.kind === "cue" ? origin.sourceItemId : null,
        sourceCuesheetId: origin.kind === "cue" ? origin.cuesheetId : null,
        sourceOrigin: origin,
        sequenceRef: layer.sequenceRef,
      });
      const motion = detail.motion?.find(
        (sample) => sample.blockId === blockId,
      );
      layers.push({ id, input: layer.input, ...(motion ? { motion } : {}) });
      paintOrder.push(id);
      if (layers.length > 16) throw new Error("pgm_watch_layer_limit");
    }
    for (const asset of detail.snapshot.assets) {
      const key = canonicalJson([asset.id, asset.revision]);
      const previous = assets.get(key);
      if (previous && canonicalJson(previous) !== canonicalJson(asset))
        throw new Error("pgm_watch_asset_conflict");
      if (!previous) assets.set(key, asset);
    }
  }
  if (
    layers.length +
      details.filter((c) => !!c.detail.snapshot.whiteboard).length >
    16
  )
    throw new Error("pgm_watch_layer_limit");
  if (expected.size || profile === null || kind === null)
    throw new Error("pgm_watch_inputs_missing");
  return {
    profile,
    kind,
    layers,
    paintOrder,
    assets: [...assets.values()],
    sourceMap: Object.fromEntries(sources),
    contributors: [...details],
    confirmed,
  };
}
