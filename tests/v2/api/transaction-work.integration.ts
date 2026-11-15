import { afterAll, expect, it } from "vitest";
import { createPool, transaction } from "../../../apps/api/src/db";
import {
  emptyRequestWork,
  requestWork,
} from "../../../apps/api/src/request-work";
import { fixtureDatabaseUrl } from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
afterAll(() => pool.end());
const settings =
  "SELECT current_setting('lock_timeout') AS lock, current_setting('statement_timeout') AS statement";

it("sets both local limits before work and restores settings after commit and rollback", async () => {
  const before = (await pool.query(settings)).rows[0];
  const work = emptyRequestWork();
  await requestWork.run(work, () =>
    transaction(pool, async (client) => {
      expect((await client.query(settings)).rows[0]).toEqual({
        lock: "5s",
        statement: "10s",
      });
    }),
  );
  expect(work.transactionQuery.count).toBe(3);
  expect((await pool.query(settings)).rows[0]).toEqual(before);
  const failure = new Error("rollback fixture");
  await expect(
    transaction(pool, async (client) => {
      expect((await client.query(settings)).rows[0]).toEqual({
        lock: "5s",
        statement: "10s",
      });
      throw failure;
    }),
  ).rejects.toBe(failure);
  expect((await pool.query(settings)).rows[0]).toEqual(before);
});
