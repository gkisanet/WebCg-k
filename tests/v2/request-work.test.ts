import { expect, it } from "vitest";
import { ApiMetrics } from "../../apps/api/src/api-metrics";
import { createApi } from "../../apps/api/src/app";
import { createPool, transaction } from "../../apps/api/src/db";
import { emptyRequestWork, requestWork } from "../../apps/api/src/request-work";

type Pool = Parameters<typeof transaction>[0];
type PoolClient = Parameters<Parameters<typeof transaction>[1]>[0];

it("isolates concurrent HTTP authentication and transaction work without storing SQL or secrets", async () => {
  const metrics = new ApiMetrics();
  const pool = createPool("postgresql://unused:unused@127.0.0.1:1/unused");
  const app = createApi({
    pool,
    metrics,
    authenticate: async () => ({ id: "actor" }),
  });
  const releases: number[] = [];
  const originalQuery = async () => ({ rows: [] });
  const fakePool = {
    connect: async () => ({
      query: originalQuery,
      release: () => releases.push(1),
    }),
  } as unknown as Pool;
  let unblock: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  let entered: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  app.get("/profile-slow", async () => {
    entered();
    await gate;
    await transaction(fakePool, async (client) => {
      await client.query("SELECT secret", ["secret"]);
      await client.query("SELECT private");
    });
    return {};
  });
  app.get("/profile-fast", async () => {
    await transaction(fakePool, async (client) => {
      await client.query("SELECT hidden");
    });
    return {};
  });
  try {
    const headers = { authorization: "Bearer secret" };
    const slow = app
      .inject({ url: "/profile-slow", headers })
      .then((response) => response.statusCode);
    await started;
    expect(
      (await app.inject({ url: "/profile-fast", headers })).statusCode,
    ).toBe(200);
    unblock();
    expect(await slow).toBe(200);
    const snapshot = metrics.snapshot();
    const fast = snapshot.series.find((row) => row.route === "/profile-fast");
    const delayed = snapshot.series.find(
      (row) => row.route === "/profile-slow",
    );
    expect(fast?.work.authentication.count).toBe(1);
    expect(delayed?.work.authentication.count).toBe(1);
    expect(fast?.work.transactionQuery.count).toBe(3);
    expect(delayed?.work.transactionQuery.count).toBe(4);
    expect(fast?.work.transactionPool.count).toBe(1);
    expect(delayed?.work.transactionPool.count).toBe(1);
    expect(releases).toHaveLength(2);
    expect(JSON.stringify(snapshot)).not.toMatch(/secret|SELECT|hidden/);
  } finally {
    unblock();
    await app.close();
    await pool.end();
  }
});

it("counts failed queries and rollback, restores pooled client identity and preserves failure", async () => {
  const failure = new Error("private failure");
  const released: boolean[] = [];
  const query = async (sql: string) => {
    if (sql === "FAIL") throw failure;
    return { rows: [] };
  };
  const connection = {
    query,
    release: (broken: boolean) => released.push(broken),
  } as unknown as PoolClient;
  const pool = { connect: async () => connection } as unknown as Pool;
  const observation = emptyRequestWork();
  await expect(
    requestWork.run(observation, () =>
      transaction(pool, async (client) => {
        await client.query("FAIL");
      }),
    ),
  ).rejects.toBe(failure);
  expect(connection.query).toBe(query);
  expect(released).toEqual([false]);
  expect(observation.transactionQuery.count).toBe(3);
  expect(observation.transactionPool.count).toBe(1);
  expect(requestWork.getStore()).toBeUndefined();
});
