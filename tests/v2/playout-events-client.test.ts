import type { PlayoutEventsReceipt } from "@webcg/contracts";
import { expect, it, vi } from "vitest";
import { GraphicApi } from "../../apps/studio/src/services/api";
import {
  allPlayoutChanges,
  PlayoutEventStream,
} from "../../apps/studio/src/services/playout-event-stream";
import type { StudioSession } from "../../apps/studio/src/services/session";

it("refreshes on reconnect/change, ignores unchanged timeouts, and retains the cursor during reads", async () => {
  const stop = new AbortController();
  const session = {
    snapshot: () => ({
      phase: "ready",
      ownerId: "actor",
      access: {
        workspaces: [{ id: "workspace", capabilities: ["draft.read"] }],
      },
    }),
    subscribe: () => () => {},
    accessToken: async () => "synthetic-token",
  } as unknown as StudioSession;
  const a = crypto.randomUUID(),
    b = crypto.randomUUID();
  const paths: string[] = [];
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    paths.push(String(url));
    expect(init?.headers).toMatchObject({
      Authorization: "Bearer synthetic-token",
    });
    expect(init?.cache).toBe("no-store");
    return Response.json({ cursor: paths.length < 3 ? a : b });
  });
  const api = new GraphicApi(session, "actor", "workspace", fetcher);
  let changes = 0;
  await api.watchPlayout(stop.signal, async () => {
    changes++;
    // A refresh can complete after later server changes; reconnect carries the
    // cursor from before this read, never a guessed latest state.
    await Promise.resolve();
    if (changes === 2) stop.abort();
  });
  expect(changes).toBe(2);
  expect(paths).toEqual([
    "/api/v2/workspaces/workspace/playout-events?topics=v1",
    `/api/v2/workspaces/workspace/playout-events?after=${a}&topics=v1`,
    `/api/v2/workspaces/workspace/playout-events?after=${a}&topics=v1`,
  ]);
});

it("cancels an outstanding event request when the view is disposed", async () => {
  const stop = new AbortController();
  const session = {
    snapshot: () => ({
      phase: "ready",
      ownerId: "actor",
      access: {
        workspaces: [{ id: "workspace", capabilities: ["draft.read"] }],
      },
    }),
    subscribe: () => () => {},
    accessToken: async () => "synthetic-token",
  } as unknown as StudioSession;
  const api = new GraphicApi(
    session,
    "actor",
    "workspace",
    async (_url, init) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new Error("aborted")),
          { once: true },
        );
        stop.abort();
      });
    },
  );
  const changed = vi.fn();
  await api.watchPlayout(stop.signal, changed);
  expect(changed).not.toHaveBeenCalled();
});

function streamFixture() {
  const requests: {
    after: string | undefined;
    signal: AbortSignal;
    reply: (receipt: PlayoutEventsReceipt) => void;
  }[] = [];
  let allowed = true;
  const stream = new PlayoutEventStream(
    (after, signal) =>
      new Promise((reply, reject) => {
        requests.push({ after, signal, reply });
        signal.addEventListener("abort", () => reject(new Error("aborted")), {
          once: true,
        });
      }),
    () => allowed,
  );
  return {
    stream,
    requests,
    allow: (value: boolean) => {
      allowed = value;
    },
  };
}
const receipt = () => ({
  cursor: crypto.randomUUID(),
  topics: {
    execution: crypto.randomUUID(),
    observation: crypto.randomUUID(),
    controllers: crypto.randomUUID(),
  },
});

it("shares one watch, delivers only changed topics, and survives disposal of one consumer", async () => {
  const { stream, requests } = streamFixture();
  const a = new AbortController(),
    b = new AbortController();
  const changedA = vi.fn(),
    changedB = vi.fn();
  const watchingA = stream.watch(a.signal, changedA);
  const watchingB = stream.watch(b.signal, changedB);
  expect(requests).toHaveLength(1);
  const first = receipt();
  requests[0]?.reply(first);
  await vi.waitFor(() => expect(requests).toHaveLength(2));
  expect(changedA).toHaveBeenLastCalledWith(allPlayoutChanges);
  expect(changedB).toHaveBeenLastCalledWith(allPlayoutChanges);
  a.abort();
  await watchingA;
  expect(requests[1]?.signal.aborted).toBe(false);
  requests[1]?.reply({
    ...first,
    cursor: crypto.randomUUID(),
    topics: { ...first.topics, observation: crypto.randomUUID() },
  });
  await vi.waitFor(() => expect(requests).toHaveLength(3));
  expect(changedA).toHaveBeenCalledTimes(1);
  expect(changedB).toHaveBeenLastCalledWith({
    execution: false,
    observation: true,
    controllers: false,
  });
  b.abort();
  await watchingB;
  expect(requests[2]?.signal.aborted).toBe(true);
});

it("refreshes late consumers and does not let a failed or disposed reader strand the watch", async () => {
  const { stream, requests } = streamFixture();
  const a = new AbortController(),
    b = new AbortController();
  const watchingA = stream.watch(a.signal, () => {
    throw new Error("view failed");
  });
  const first = receipt();
  requests[0]?.reply(first);
  await vi.waitFor(() => expect(requests).toHaveLength(2));
  const changed = vi.fn(() => new Promise<void>(() => {}));
  const watchingB = stream.watch(b.signal, changed);
  await vi.waitFor(() =>
    expect(changed).toHaveBeenCalledWith(allPlayoutChanges),
  );
  requests[1]?.reply(receipt());
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
  b.abort();
  await watchingB;
  await vi.waitFor(() => expect(requests).toHaveLength(3));
  a.abort();
  await watchingA;
});

it("closes on lost access and can start a new subscription after access returns", async () => {
  const { stream, requests, allow } = streamFixture();
  const a = new AbortController(),
    b = new AbortController();
  const changed = vi.fn();
  const watchingA = stream.watch(a.signal, changed);
  allow(false);
  requests[0]?.reply(receipt());
  await watchingA;
  expect(changed).not.toHaveBeenCalled();
  allow(true);
  const watchingB = stream.watch(b.signal, changed);
  expect(requests).toHaveLength(2);
  expect(requests[1]?.after).toBeUndefined();
  requests[1]?.reply(receipt());
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  b.abort();
  await watchingB;
});

it("negotiates once with an older API and refreshes all views from legacy hints", async () => {
  const stop = new AbortController();
  const session = {
    snapshot: () => ({
      phase: "ready",
      ownerId: "actor",
      access: {
        workspaces: [{ id: "workspace", capabilities: ["draft.read"] }],
      },
    }),
    subscribe: () => () => {},
    accessToken: async () => "synthetic-token",
  } as unknown as StudioSession;
  const paths: string[] = [];
  const api = new GraphicApi(session, "actor", "workspace", async (url) => {
    paths.push(String(url));
    return paths.length === 1
      ? Response.json({ error: "invalid_request" }, { status: 400 })
      : Response.json({ cursor: crypto.randomUUID() });
  });
  const changed = vi.fn(() => stop.abort());
  await api.watchPlayout(stop.signal, changed);
  expect(paths).toEqual([
    "/api/v2/workspaces/workspace/playout-events?topics=v1",
    "/api/v2/workspaces/workspace/playout-events",
  ]);
  expect(changed).toHaveBeenCalledWith(allPlayoutChanges);
});
