import { expect } from "vitest";
import { lockCommunicationDelivery } from "../../../apps/api/src/communication-delivery";
import type { createPool } from "../../../apps/api/src/db";

/** Observe real PostgreSQL lock waiters, never infer ordering from a sleep. */
export async function pausedCommunicationDelivery<W, R>(
  pool: ReturnType<typeof createPool>,
  workspace: string,
  write: () => Promise<W>,
  read: () => Promise<R>,
) {
  const holder = await pool.connect();
  let pendingWrite: Promise<W> | undefined, pendingRead: Promise<R> | undefined;
  try {
    await holder.query("BEGIN");
    await lockCommunicationDelivery(holder, workspace);
    const pid = (
      await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")
    ).rows[0]?.pid;
    if (!pid) throw Error("missing_fixture_pid");
    const waiting = async (mode: string) =>
      (
        await pool.query<{ waiting: boolean }>(
          "SELECT EXISTS(SELECT 1 FROM pg_locks a JOIN pg_locks b USING(locktype,database,classid,objid,objsubid) WHERE a.pid=$1 AND a.locktype='advisory' AND a.granted AND NOT b.granted AND b.mode=$2) AS waiting",
          [pid, mode],
        )
      ).rows[0]?.waiting;
    let writeFinished = false,
      readFinished = false;
    pendingWrite = write().then((result) => {
      writeFinished = true;
      return result;
    });
    await expect.poll(() => waiting("ExclusiveLock")).toBe(true);
    pendingRead = read().then((result) => {
      readFinished = true;
      return result;
    });
    await expect.poll(() => waiting("ShareLock")).toBe(true);
    expect(writeFinished).toBe(false);
    expect(readFinished).toBe(false);
    await holder.query("COMMIT");
    return { write: await pendingWrite, read: await pendingRead };
  } finally {
    await holder.query("ROLLBACK");
    holder.release();
    await Promise.allSettled([pendingWrite, pendingRead]);
  }
}
