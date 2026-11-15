import { z } from "zod";
import { playoutOutputProfileSchema } from "./playout-output";
import { canonicalJson, id } from "./values";

const controlId = id.refine((value) => !value.includes("\0"));
const counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const milliseconds = counter;
const ttl = milliseconds.min(1);

/** Identifies one explicitly bound output, independently of controller or renderer boot. */
export const playoutSessionIdentitySchema = z.strictObject({
  workspaceId: controlId,
  projectId: controlId,
  runId: controlId,
  sessionId: controlId,
  outputId: controlId,
  profile: playoutOutputProfileSchema,
  kind: z.enum(["rehearsal", "live"]),
  bindingRevision: counter.min(1),
});
export type PlayoutSessionIdentity = z.infer<
  typeof playoutSessionIdentitySchema
>;

export const playoutLeaseHolderSchema = z.strictObject({
  actorId: controlId,
  controllerId: controlId,
});
export type PlayoutLeaseHolder = z.infer<typeof playoutLeaseHolderSchema>;

/**
 * `claimed` remains true after release or expiry. Rejoining never silently
 * reacquires such a lease; an explicit authorized takeover is required.
 */
export const playoutLeaseSchema = z
  .strictObject({
    epoch: counter,
    holder: playoutLeaseHolderSchema.nullable(),
    expiresAtMs: milliseconds.nullable(),
    claimed: z.boolean(),
  })
  .superRefine((lease, context) => {
    if ((lease.holder === null) !== (lease.expiresAtMs === null))
      context.addIssue({
        code: "custom",
        path: ["expiresAtMs"],
        message: "Lease holder and expiry must be present or absent together.",
      });
    if (
      (!lease.claimed &&
        (lease.epoch !== 0 ||
          lease.holder !== null ||
          lease.expiresAtMs !== null)) ||
      (lease.claimed && lease.epoch === 0)
    )
      context.addIssue({
        code: "custom",
        path: ["claimed"],
        message: "Only a never-held empty lease has epoch zero.",
      });
  });
export type PlayoutLease = z.infer<typeof playoutLeaseSchema>;

const joinRequestSchema = z.strictObject({
  holder: playoutLeaseHolderSchema,
  nowMs: milliseconds,
  ttlMs: ttl,
});
export type PlayoutLeaseJoinRequest = z.infer<typeof joinRequestSchema>;

const assertionSchema = z.strictObject({
  holder: playoutLeaseHolderSchema,
  expectedEpoch: counter,
  nowMs: milliseconds,
});
export type PlayoutLeaseAssertion = z.infer<typeof assertionSchema>;

const timedAssertionSchema = assertionSchema.extend({ ttlMs: ttl });
export type PlayoutLeaseTimedAssertion = z.infer<typeof timedAssertionSchema>;

const transferRequestSchema = timedAssertionSchema.extend({
  target: playoutLeaseHolderSchema,
});
export type PlayoutLeaseTransferRequest = z.infer<typeof transferRequestSchema>;

/**
 * Pure state validation and fencing only. The caller must authorize workspace,
 * session, action and target membership, serialize the state change, and supply
 * trusted server time/TTL. Neither a job title nor an open browser grants access.
 *
 * Error.message codes:
 * - playout_identity_invalid / playout_lease_invalid: malformed stored identity/state.
 * - playout_lease_request_invalid: malformed holder, epoch, trusted time or TTL.
 * - playout_lease_fenced: the expected epoch differs from the current epoch.
 * - playout_lease_holder_mismatch: the controller is not the exact current holder.
 * - playout_lease_expired: the current lease is absent or has reached its expiry.
 * - playout_lease_busy: explicit takeover cannot replace a currently valid holder.
 * - playout_lease_takeover_required: takeover is not an initial join operation.
 * - playout_lease_counter_overflow / playout_lease_time_overflow: unsafe increment.
 */
function parse<T>(schema: z.ZodType<T>, value: unknown, code: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(code);
  return result.data;
}

export function parsePlayoutSessionIdentity(
  value: unknown,
): PlayoutSessionIdentity {
  return parse(playoutSessionIdentitySchema, value, "playout_identity_invalid");
}

export function playoutSessionIdentityKey(value: unknown): string {
  return canonicalJson(parsePlayoutSessionIdentity(value));
}

export function parsePlayoutLease(value: unknown): PlayoutLease {
  return parse(playoutLeaseSchema, value, "playout_lease_invalid");
}

export function createPlayoutLease(): PlayoutLease {
  return { epoch: 0, holder: null, expiresAtMs: null, claimed: false };
}

function sameHolder(a: PlayoutLeaseHolder | null, b: PlayoutLeaseHolder) {
  return (
    a !== null && a.actorId === b.actorId && a.controllerId === b.controllerId
  );
}

function validAt(lease: PlayoutLease, nowMs: number) {
  return (
    lease.holder !== null &&
    lease.expiresAtMs !== null &&
    nowMs < lease.expiresAtMs
  );
}

function nextEpoch(lease: PlayoutLease): number {
  if (lease.epoch === Number.MAX_SAFE_INTEGER)
    throw new Error("playout_lease_counter_overflow");
  return lease.epoch + 1;
}

function expiresAt(nowMs: number, ttlMs: number): number {
  if (ttlMs > Number.MAX_SAFE_INTEGER - nowMs)
    throw new Error("playout_lease_time_overflow");
  return nowMs + ttlMs;
}

function requireEpoch(lease: PlayoutLease, expectedEpoch: number) {
  if (lease.epoch !== expectedEpoch) throw new Error("playout_lease_fenced");
}

function requireHolder(lease: PlayoutLease, request: PlayoutLeaseAssertion) {
  requireEpoch(lease, request.expectedEpoch);
  if (!sameHolder(lease.holder, request.holder))
    throw new Error("playout_lease_holder_mismatch");
  if (!validAt(lease, request.nowMs)) throw new Error("playout_lease_expired");
}

/** Only the first ever qualified join can claim automatically. It does not renew. */
export function joinPlayoutLease(
  leaseValue: unknown,
  requestValue: PlayoutLeaseJoinRequest,
): { role: "main" | "backup"; lease: PlayoutLease } {
  const lease = parsePlayoutLease(leaseValue);
  const request = parse(
    joinRequestSchema,
    requestValue,
    "playout_lease_request_invalid",
  );
  if (!lease.claimed)
    return {
      role: "main",
      lease: {
        epoch: nextEpoch(lease),
        holder: request.holder,
        expiresAtMs: expiresAt(request.nowMs, request.ttlMs),
        claimed: true,
      },
    };
  return {
    role:
      sameHolder(lease.holder, request.holder) && validAt(lease, request.nowMs)
        ? "main"
        : "backup",
    lease,
  };
}

/** Validates the exact holder and epoch; expiry at the boundary is already invalid. */
export function assertPlayoutLease(
  leaseValue: unknown,
  requestValue: PlayoutLeaseAssertion,
): PlayoutLease {
  const lease = parsePlayoutLease(leaseValue);
  const request = parse(
    assertionSchema,
    requestValue,
    "playout_lease_request_invalid",
  );
  requireHolder(lease, request);
  return lease;
}

/** A separate explicit renewal by the current valid holder preserves its epoch. */
export function renewPlayoutLease(
  leaseValue: unknown,
  requestValue: PlayoutLeaseTimedAssertion,
): PlayoutLease {
  const lease = parsePlayoutLease(leaseValue);
  const request = parse(
    timedAssertionSchema,
    requestValue,
    "playout_lease_request_invalid",
  );
  requireHolder(lease, request);
  return {
    ...lease,
    expiresAtMs: expiresAt(request.nowMs, request.ttlMs),
  };
}

/** The caller authorizes the target. Even transfer to the same controller fences old work. */
export function transferPlayoutLease(
  leaseValue: unknown,
  requestValue: PlayoutLeaseTransferRequest,
): PlayoutLease {
  const lease = parsePlayoutLease(leaseValue);
  const request = parse(
    transferRequestSchema,
    requestValue,
    "playout_lease_request_invalid",
  );
  requireHolder(lease, request);
  return {
    epoch: nextEpoch(lease),
    holder: request.target,
    expiresAtMs: expiresAt(request.nowMs, request.ttlMs),
    claimed: true,
  };
}

/** Release fences old commands and retains history that prevents implicit reacquisition. */
export function releasePlayoutLease(
  leaseValue: unknown,
  requestValue: PlayoutLeaseAssertion,
): PlayoutLease {
  const lease = assertPlayoutLease(leaseValue, requestValue);
  return {
    epoch: nextEpoch(lease),
    holder: null,
    expiresAtMs: null,
    claimed: true,
  };
}

/** Explicit authorized takeover only; an expired holder is never promoted by join. */
export function takeOverPlayoutLease(
  leaseValue: unknown,
  requestValue: PlayoutLeaseTimedAssertion,
): PlayoutLease {
  const lease = parsePlayoutLease(leaseValue);
  const request = parse(
    timedAssertionSchema,
    requestValue,
    "playout_lease_request_invalid",
  );
  requireEpoch(lease, request.expectedEpoch);
  if (!lease.claimed) throw new Error("playout_lease_takeover_required");
  if (validAt(lease, request.nowMs)) throw new Error("playout_lease_busy");
  return {
    epoch: nextEpoch(lease),
    holder: request.holder,
    expiresAtMs: expiresAt(request.nowMs, request.ttlMs),
    claimed: true,
  };
}

/** One explicit click claims an empty lease; same-account moves fence the old window. */
export function claimPlayoutLease(
  leaseValue: unknown,
  requestValue: PlayoutLeaseTimedAssertion,
): PlayoutLease {
  const lease = parsePlayoutLease(leaseValue);
  const request = parse(
    timedAssertionSchema,
    requestValue,
    "playout_lease_request_invalid",
  );
  requireEpoch(lease, request.expectedEpoch);
  if (
    validAt(lease, request.nowMs) &&
    lease.holder?.actorId !== request.holder.actorId
  )
    throw new Error("playout_lease_busy");
  return {
    epoch: nextEpoch(lease),
    holder: request.holder,
    expiresAtMs: expiresAt(request.nowMs, request.ttlMs),
    claimed: true,
  };
}
