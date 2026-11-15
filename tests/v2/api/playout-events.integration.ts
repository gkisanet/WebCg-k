import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createPool, migrate } from "../../../apps/api/src/db";
import { PlayoutEvents } from "../../../apps/api/src/playout-events";
import { fixtureDatabaseUrl, seedWorkspace } from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const first = new PlayoutEvents(pool),
  second = new PlayoutEvents(pool);
let scope: { workspaceId: string };
const signal = () => new AbortController().signal;
beforeAll(() => migrate(pool));
beforeEach(async () => {
  scope = { workspaceId: (await seedWorkspace(pool)).workspaceId };
});
afterAll(async () => {
  await Promise.all([first.close(), second.close()]);
  await pool.end();
});
const change = (workspaceId: string) =>
  pool.query(
    "UPDATE v2_authoring.memberships SET authority_revision=authority_revision+1 WHERE workspace_id=$1 AND actor_id='editor'",
    [workspaceId],
  );

it("wakes independent API listeners only after commit and catches changes during reconnect gaps", async () => {
  const a = await first.wait(scope, undefined, signal(), "a");
  const b = await second.wait(scope, undefined, signal(), "b");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "UPDATE v2_authoring.memberships SET authority_revision=authority_revision+1 WHERE workspace_id=$1 AND actor_id='editor'",
      [scope.workspaceId],
    );
    expect(await first.wait(scope, a.cursor, signal(), "a", 100)).toEqual(a);
    const pending = first.wait(scope, a.cursor, signal(), "a");
    await client.query("COMMIT");
    expect((await pending).cursor).not.toBe(a.cursor);
    // The second API had no pending HTTP request when the transaction committed.
    expect((await second.wait(scope, b.cursor, signal(), "b")).cursor).not.toBe(
      b.cursor,
    );
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});

it("does not deliver rolled-back or another workspace's changes", async () => {
  const current = await first.wait(scope, undefined, signal(), "a");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "UPDATE v2_authoring.memberships SET authority_revision=authority_revision+1 WHERE workspace_id=$1 AND actor_id='editor'",
      [scope.workspaceId],
    );
    await client.query("ROLLBACK");
    const other = await seedWorkspace(pool);
    await change(other.workspaceId);
    expect(await first.wait(scope, current.cursor, signal(), "a", 100)).toEqual(
      current,
    );
  } finally {
    client.release();
  }
});

it("releases aborted waiters, bounds per-owner requests and holds no pool connection while waiting", async () => {
  const current = await first.wait(scope, undefined, signal(), "a");
  const stops = Array.from({ length: 8 }, () => new AbortController());
  const waits = stops.map((stop) =>
    first
      .wait(scope, current.cursor, stop.signal, "a")
      .catch((error: unknown) => error),
  );
  await expect(
    first.wait(scope, current.cursor, signal(), "a"),
  ).rejects.toMatchObject({ status: 429 });
  // All eight pool clients remain available despite eight outstanding watches.
  const clients = await Promise.all(
    Array.from({ length: 8 }, () => pool.connect()),
  );
  for (const client of clients) client.release();
  for (const stop of stops) stop.abort();
  expect(
    (await Promise.all(waits)).every((value) => value instanceof Error),
  ).toBe(true);
  expect(await first.wait(scope, undefined, signal(), "a")).toEqual(current);
});

it("invalidates opaque cursors when LISTEN reconnects", async () => {
  const current = await first.wait(scope, undefined, signal(), "a");
  const listener = (first as unknown as { client: { end(): Promise<void> } })
    .client;
  await listener.end();
  expect(
    (await first.wait(scope, current.cursor, signal(), "a")).cursor,
  ).not.toBe(current.cursor);
});
