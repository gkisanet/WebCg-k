import { describe, expect, it } from "vitest";
import {
  assertPlayoutLease,
  createPlayoutLease,
  joinPlayoutLease,
  parsePlayoutLease,
  parsePlayoutSessionIdentity,
  playoutSessionIdentityKey,
  releasePlayoutLease,
  renewPlayoutLease,
  takeOverPlayoutLease,
  transferPlayoutLease,
} from "../../packages/contracts/src/playout-control";

const A = { actorId: "operator-a", controllerId: "tab-a" };
const B = { actorId: "operator-b", controllerId: "tab-b" };
const identity = {
  workspaceId: "workspace",
  projectId: "project",
  runId: "run",
  sessionId: "session",
  outputId: "output",
  profile: "hd",
  kind: "rehearsal",
  bindingRevision: 1,
};
const acquire = () =>
  joinPlayoutLease(createPlayoutLease(), {
    holder: A,
    nowMs: 1000,
    ttlMs: 5000,
  }).lease;
const request = { holder: A, expectedEpoch: 1, nowMs: 2000 };

describe("scoped execution identity", () => {
  it("pins every execution scope while leaving capabilities and current PGM outside the identity", () => {
    const value = parsePlayoutSessionIdentity(identity);
    expect(value).toEqual(identity);
    expect(value).not.toBe(identity);
    for (const field of [
      "workspaceId",
      "projectId",
      "runId",
      "sessionId",
      "outputId",
      "profile",
      "kind",
      "bindingRevision",
    ])
      expect(
        playoutSessionIdentityKey({
          ...identity,
          [field]:
            field === "bindingRevision"
              ? 2
              : field === "profile"
                ? "uhd"
                : field === "kind"
                  ? "live"
                  : "different",
        }),
      ).not.toBe(playoutSessionIdentityKey(identity));
  });
  it.each(["workspaceId", "projectId", "runId", "sessionId", "outputId"])(
    "rejects an empty or NUL %s",
    (field) => {
      for (const value of ["", "bad\0id"])
        expect(() =>
          parsePlayoutSessionIdentity({ ...identity, [field]: value }),
        ).toThrow("playout_identity_invalid");
    },
  );
  it.each([
    { profile: "preview" },
    { kind: "preparing" },
    { bindingRevision: 0 },
    { bindingRevision: 1.5 },
    { bindingRevision: Number.MAX_SAFE_INTEGER + 1 },
    { capabilities: ["playout.edit"] },
    { approved: true },
  ])("rejects malformed identity or caller permission claims %j", (patch) => {
    expect(() =>
      parsePlayoutSessionIdentity({ ...identity, ...patch }),
    ).toThrow("playout_identity_invalid");
  });
});

describe("trusted caller lease transitions", () => {
  it("claims the first empty lease once, without mutating or sharing request objects", () => {
    const empty = createPlayoutLease();
    const holder = { ...A };
    const result = joinPlayoutLease(empty, { holder, nowMs: 0, ttlMs: 5000 });
    expect(empty).toEqual(createPlayoutLease());
    expect(result).toEqual({
      role: "main",
      lease: {
        epoch: 1,
        holder: A,
        expiresAtMs: 5000,
        claimed: true,
      },
    });
    holder.controllerId = "changed";
    expect(result.lease.holder).toEqual(A);
  });
  it("a second caller is backup and cannot steal ownership or renew its expiry by joining", () => {
    const lease = acquire();
    const result = joinPlayoutLease(lease, {
      holder: B,
      nowMs: 2000,
      ttlMs: 9000,
    });
    expect(result.role).toBe("backup");
    expect(result.lease).toEqual(lease);
    expect(result.lease).not.toBe(lease);
    expect(() => assertPlayoutLease(lease, { ...request, holder: B })).toThrow(
      "playout_lease_holder_mismatch",
    );
  });
  it("the same account's duplicate tab stays backup, but the same valid controller may rejoin without renewal", () => {
    const lease = acquire();
    expect(
      joinPlayoutLease(lease, {
        holder: { ...A, controllerId: "duplicate" },
        nowMs: 2000,
        ttlMs: 5000,
      }).role,
    ).toBe("backup");
    const same = joinPlayoutLease(lease, {
      holder: A,
      nowMs: 2000,
      ttlMs: 9000,
    });
    expect(same.role).toBe("main");
    expect(same.lease).toEqual(lease);
  });
  it("expiry does not automatically promote backup or reacquire the old main", () => {
    const lease = acquire();
    for (const holder of [A, B])
      expect(
        joinPlayoutLease(lease, { holder, nowMs: 6000, ttlMs: 5000 }),
      ).toEqual({ role: "backup", lease });
    expect(() =>
      assertPlayoutLease(lease, { ...request, nowMs: 6000 }),
    ).toThrow("playout_lease_expired");
    expect(() =>
      renewPlayoutLease(lease, { ...request, nowMs: 6000, ttlMs: 5000 }),
    ).toThrow("playout_lease_expired");
  });
  it("renewal requires the exact epoch and holder and preserves the fencing epoch", () => {
    const lease = acquire();
    const renewed = renewPlayoutLease(lease, { ...request, ttlMs: 7000 });
    expect(renewed).toEqual({ ...lease, expiresAtMs: 9000 });
    expect(lease.expiresAtMs).toBe(6000);
    expect(() =>
      renewPlayoutLease(lease, { ...request, expectedEpoch: 0, ttlMs: 7000 }),
    ).toThrow("playout_lease_fenced");
  });
  it("explicit handoff increments epoch and fences all commands or heartbeats from the old controller", () => {
    const lease = acquire();
    const transferred = transferPlayoutLease(lease, {
      ...request,
      target: B,
      ttlMs: 5000,
    });
    expect(transferred).toEqual({
      epoch: 2,
      holder: B,
      expiresAtMs: 7000,
      claimed: true,
    });
    expect(() => assertPlayoutLease(transferred, request)).toThrow(
      "playout_lease_fenced",
    );
    expect(() =>
      renewPlayoutLease(transferred, { ...request, ttlMs: 5000 }),
    ).toThrow("playout_lease_fenced");
    expect(() =>
      assertPlayoutLease(transferred, { ...request, expectedEpoch: 2 }),
    ).toThrow("playout_lease_holder_mismatch");
    expect(
      assertPlayoutLease(transferred, {
        holder: B,
        expectedEpoch: 2,
        nowMs: 3000,
      }),
    ).toEqual(transferred);
  });
  it("even explicit self-handoff starts a new epoch rather than silently retaining queued authority", () => {
    expect(
      transferPlayoutLease(acquire(), { ...request, target: A, ttlMs: 5000 })
        .epoch,
    ).toBe(2);
  });
  it("release fences pending work and requires explicit takeover for every later join", () => {
    const released = releasePlayoutLease(acquire(), request);
    expect(released).toEqual({
      epoch: 2,
      holder: null,
      expiresAtMs: null,
      claimed: true,
    });
    expect(
      joinPlayoutLease(released, { holder: B, nowMs: 3000, ttlMs: 5000 }).role,
    ).toBe("backup");
    const taken = takeOverPlayoutLease(released, {
      holder: B,
      expectedEpoch: 2,
      nowMs: 3000,
      ttlMs: 5000,
    });
    expect(taken).toEqual({
      epoch: 3,
      holder: B,
      expiresAtMs: 8000,
      claimed: true,
    });
    expect(() => assertPlayoutLease(taken, request)).toThrow(
      "playout_lease_fenced",
    );
  });
  it("takeover is explicit after expiry, never replaces a valid main or resets a never-held lease", () => {
    expect(() =>
      takeOverPlayoutLease(acquire(), {
        holder: B,
        expectedEpoch: 1,
        nowMs: 5999,
        ttlMs: 5000,
      }),
    ).toThrow("playout_lease_busy");
    const taken = takeOverPlayoutLease(acquire(), {
      holder: B,
      expectedEpoch: 1,
      nowMs: 6000,
      ttlMs: 5000,
    });
    expect(taken).toEqual({
      epoch: 2,
      holder: B,
      expiresAtMs: 11000,
      claimed: true,
    });
    expect(() =>
      takeOverPlayoutLease(createPlayoutLease(), {
        holder: B,
        expectedEpoch: 0,
        nowMs: 1000,
        ttlMs: 5000,
      }),
    ).toThrow("playout_lease_takeover_required");
    expect(() =>
      takeOverPlayoutLease(acquire(), {
        holder: B,
        expectedEpoch: 0,
        nowMs: 6000,
        ttlMs: 5000,
      }),
    ).toThrow("playout_lease_fenced");
  });
  it.each(["holder", "epoch", "expiry"])(
    "an invalid %s cannot release or hand off a lease",
    (kind) => {
      const patch =
        kind === "holder"
          ? { holder: B }
          : kind === "epoch"
            ? { expectedEpoch: 0 }
            : { nowMs: 6000 };
      const expected =
        kind === "holder"
          ? "holder_mismatch"
          : kind === "epoch"
            ? "fenced"
            : "expired";
      expect(() =>
        releasePlayoutLease(acquire(), { ...request, ...patch }),
      ).toThrow(`playout_lease_${expected}`);
      expect(() =>
        transferPlayoutLease(acquire(), {
          ...request,
          ...patch,
          target: B,
          ttlMs: 5000,
        }),
      ).toThrow(`playout_lease_${expected}`);
    },
  );
  it.each([
    { nowMs: -1 },
    { nowMs: 0.5 },
    { nowMs: Number.NaN },
    { nowMs: Infinity },
    { ttlMs: 0 },
    { ttlMs: -1 },
    { ttlMs: 0.5 },
    { ttlMs: Number.MAX_SAFE_INTEGER + 1 },
    { holder: { ...A, capabilities: ["playout.edit"] } },
    { approved: true },
  ])("rejects invalid trusted time or caller permission claims %j", (patch) => {
    expect(() =>
      joinPlayoutLease(createPlayoutLease(), {
        holder: A,
        nowMs: 1000,
        ttlMs: 5000,
        ...patch,
      }),
    ).toThrow("playout_lease_request_invalid");
  });
  it("rejects unsafe expiry addition and epoch overflow without changing state", () => {
    expect(() =>
      joinPlayoutLease(createPlayoutLease(), {
        holder: A,
        nowMs: Number.MAX_SAFE_INTEGER,
        ttlMs: 1,
      }),
    ).toThrow("playout_lease_time_overflow");
    const lease = { ...acquire(), epoch: Number.MAX_SAFE_INTEGER };
    expect(() =>
      transferPlayoutLease(lease, {
        ...request,
        expectedEpoch: lease.epoch,
        target: B,
        ttlMs: 5000,
      }),
    ).toThrow("playout_lease_counter_overflow");
    expect(() =>
      releasePlayoutLease(lease, { ...request, expectedEpoch: lease.epoch }),
    ).toThrow("playout_lease_counter_overflow");
    expect(lease.holder).toEqual(A);
  });
  it.each([
    { ...createPlayoutLease(), holder: A },
    { ...createPlayoutLease(), expiresAtMs: 5000 },
    { ...createPlayoutLease(), epoch: 1 },
    { ...createPlayoutLease(), claimed: true },
    { ...acquire(), claimed: false },
    { ...acquire(), epoch: -1 },
    { ...acquire(), epoch: 1.5 },
    { ...acquire(), ownerActorId: A.actorId },
  ])("rejects inconsistent stored lease state %j", (lease) => {
    expect(() => parsePlayoutLease(lease)).toThrow("playout_lease_invalid");
  });
});
