import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { createPool, migrate, transaction } from "../../../apps/api/src/db";
import {
  WorkloadAdmission,
  type WorkloadKind,
  type WorkloadPermit,
} from "../../../apps/api/src/workload-admission";
import { fixtureDatabaseUrl, seedWorkspace } from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl()),
  secondPool = createPool(fixtureDatabaseUrl());
let domain: string, admission: WorkloadAdmission;
const cleanup: (() => Promise<unknown>)[] = [];
const releases: (() => void)[] = [];
beforeAll(() => migrate(pool));
beforeEach(() => {
  domain = `workload-${randomUUID()}`;
  process.env.WEBCG_V2_WORKLOAD_DOMAIN = domain;
  admission = new WorkloadAdmission(pool, domain);
});
afterEach(async () => {
  for (const release of releases.splice(0)) release();
  await Promise.all(cleanup.splice(0).map((close) => close()));
  await pool.query(
    "DELETE FROM v2_authoring.workload_requests WHERE domain=$1",
    [domain],
  );
});
afterAll(async () => {
  await secondPool.end();
  await pool.end();
});
const scope = (actorId: string, workspaceId = actorId) => ({
  actorId,
  workspaceId,
});
async function rows(status?: string) {
  return (
    await pool.query(
      "SELECT * FROM v2_authoring.workload_requests WHERE domain=$1 AND ($2::text IS NULL OR status=$2) ORDER BY sequence",
      [domain, status ?? null],
    )
  ).rows;
}
function hold(
  actor: string,
  workspace = actor,
  kind: WorkloadKind = "thumbnail",
  scheduler = admission,
  signal?: AbortSignal,
  commitId?: string,
) {
  let release = () => {},
    enter = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  let permit: WorkloadPermit | undefined;
  const result = scheduler.run(
    scope(actor, workspace),
    kind,
    async (value) => {
      permit = value;
      enter();
      await gate;
      await transaction(pool, async (client) => {
        await value.assert(client);
        if (commitId)
          await client.query(
            "INSERT INTO v2_authoring.workspaces(id) VALUES($1)",
            [commitId],
          );
        await value.assert(client);
      });
      return actor;
    },
    signal,
  );
  void result.catch(() => {});
  releases.push(release);
  cleanup.push(async () => {
    release();
    await result.catch(() => {});
  });
  return {
    entered,
    release,
    result,
    get permit() {
      return permit;
    },
  };
}
it("shares global/browser capacity across pools and lets the oldest eligible waiter bypass a busy workspace", async () => {
  const a = hold("a", "one");
  await a.entered;
  const b = hold("b", "two", "html", new WorkloadAdmission(secondPool, domain));
  await b.entered;
  const blocked = hold("c", "one");
  await expect.poll(async () => (await rows("queued")).length).toBe(1);
  const eligible = hold("d", "three");
  await expect.poll(async () => (await rows("queued")).length).toBe(2);
  expect((await rows("running")).length).toBe(2);
  b.release();
  await b.result;
  await eligible.entered;
  expect(blocked.permit).toBeUndefined();
  a.release();
  await a.result;
  await blocked.entered;
  expect((await rows("running")).length).toBe(2);
});
it("limits a single actor across workspaces and rejects another queued request from that actor", async () => {
  const first = hold("same", "one", "image");
  await first.entered;
  const waiting = hold("same", "two", "font");
  await expect.poll(async () => (await rows("queued")).length).toBe(1);
  await expect(
    admission.run(scope("same", "three"), "image", async () => "unexpected"),
  ).rejects.toMatchObject({ status: 503, code: "asset_busy" });
  const other = hold("other", "three", "image");
  await other.entered;
  expect(waiting.permit).toBeUndefined();
  first.release();
  await first.result;
  await waiting.entered;
});
it("keeps work groups independent and enforces the AI global and workspace limits", async () => {
  const jobs = [
    hold("a", "one", "ai"),
    hold("b", "one", "ai"),
    hold("c", "two", "ai"),
    hold("d", "two", "ai"),
  ];
  await Promise.all(jobs.map((job) => job.entered));
  const fifth = hold("e", "three", "ai");
  await expect.poll(async () => (await rows("queued")).length).toBe(1);
  const browser = hold("a", "one", "html");
  await browser.entered;
  const asset = hold("a", "one", "font");
  await asset.entered;
  expect((await rows("running")).length).toBe(6);
  jobs[0]?.release();
  await jobs[0]?.result;
  await fifth.entered;
});
it("bounds the entire queue and removes cancelled or expired waiters without starting work", async () => {
  const a = hold("a"),
    b = hold("b");
  await Promise.all([a.entered, b.entered]);
  const controllers = Array.from({ length: 8 }, () => new AbortController());
  const queued = controllers.map((controller, i) =>
    hold(`q${i}`, `q${i}`, "thumbnail", admission, controller.signal),
  );
  await expect.poll(async () => (await rows("queued")).length).toBe(8);
  await expect(
    admission.run(scope("overflow"), "thumbnail", async () => "unexpected"),
  ).rejects.toMatchObject({ code: "thumbnail_busy" });
  await pool.query(
    "UPDATE v2_authoring.workload_requests SET queue_until=clock_timestamp()-interval '1 second' WHERE domain=$1 AND actor_id='q0'",
    [domain],
  );
  await expect(queued[0]?.result).rejects.toMatchObject({
    code: "thumbnail_busy",
  });
  for (const controller of controllers) controller.abort();
  await Promise.allSettled(queued.map((job) => job.result));
  expect((await rows("queued")).length).toBe(0);
  expect(queued.every((job) => !job.permit)).toBe(true);
});
it("quarantines an expired lease until its hold deadline and fences the old attempt's business commit", async () => {
  const commitId = `forbidden-${randomUUID()}`;
  const old = hold("old", "workspace", "image", admission, undefined, commitId);
  await old.entered;
  await pool.query(
    "UPDATE v2_authoring.workload_requests SET lease_until=clock_timestamp()-interval '1 second' WHERE domain=$1 AND actor_id='old'",
    [domain],
  );
  const next = hold("next", "workspace", "image");
  await expect.poll(async () => (await rows("queued")).length).toBe(1);
  expect(next.permit).toBeUndefined();
  await pool.query(
    "UPDATE v2_authoring.workload_requests SET hold_until=clock_timestamp()-interval '1 second' WHERE domain=$1 AND actor_id='old'",
    [domain],
  );
  await next.entered;
  old.release();
  await expect(old.result).rejects.toMatchObject({
    code: "workload_unavailable",
  });
  expect(
    (
      await pool.query("SELECT 1 FROM v2_authoring.workspaces WHERE id=$1", [
        commitId,
      ])
    ).rowCount,
  ).toBe(0);
});
it("does not free running capacity when cancellation returns before an uncooperative task settles", async () => {
  const controller = new AbortController(),
    commitId = `cancelled-${randomUUID()}`;
  const old = hold(
    "old",
    "workspace",
    "image",
    admission,
    controller.signal,
    commitId,
  );
  await old.entered;
  controller.abort();
  await expect(old.result).rejects.toMatchObject({ name: "AbortError" });
  expect((await rows("running")).length).toBe(1);
  const next = hold("next", "workspace", "image");
  await expect.poll(async () => (await rows("queued")).length).toBe(1);
  expect(next.permit).toBeUndefined();
  old.release();
  await next.entered;
  expect(
    (
      await pool.query("SELECT 1 FROM v2_authoring.workspaces WHERE id=$1", [
        commitId,
      ])
    ).rowCount,
  ).toBe(0);
});
it("renews without holding a DB transaction and fails closed when renewal storage becomes unavailable", async () => {
  let failing = false;
  const faultPool = new Proxy(secondPool, {
    get(target, name) {
      if (name === "query")
        return (sql: string, values: unknown[]) => {
          if (
            failing &&
            sql.startsWith("UPDATE v2_authoring.workload_requests")
          )
            return Promise.reject(Error("fixture_db_disconnect"));
          return target.query(sql, values);
        };
      const value = Reflect.get(target, name);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const work = hold(
    "actor",
    "space",
    "image",
    new WorkloadAdmission(faultPool, domain),
  );
  await work.entered;
  const before = (await rows("running"))[0].lease_until.getTime();
  await expect
    .poll(() => secondPool.idleCount === secondPool.totalCount)
    .toBe(true);
  await expect
    .poll(async () => (await rows("running"))[0].lease_until.getTime(), {
      timeout: 6000,
    })
    .toBeGreaterThan(before);
  failing = true;
  await expect(work.result).rejects.toMatchObject({
    code: "workload_unavailable",
  });
  expect(work.permit?.signal.aborted).toBe(true);
  expect((await rows("running")).length).toBe(1);
}, 15000);
it("rejects a mismatched shared policy and an attempt replacement cannot be deleted by the old owner", async () => {
  const job = hold("actor");
  await job.entered;
  const replacement = randomUUID();
  await pool.query(
    "UPDATE v2_authoring.workload_requests SET attempt=$2 WHERE domain=$1",
    [domain, replacement],
  );
  job.release();
  await expect(job.result).rejects.toMatchObject({
    code: "workload_unavailable",
  });
  expect((await rows())[0].attempt).toBe(replacement);
  await pool.query(
    "UPDATE v2_authoring.workload_domains SET policy=policy || '{\"version\":999}'::jsonb WHERE domain=$1",
    [domain],
  );
  await expect(
    admission.run(scope("next"), "image", async () => "unexpected"),
  ).rejects.toMatchObject({ code: "workload_unavailable" });
});

async function apiProcess(actor: string) {
  const fixture = await seedWorkspace(pool);
  await pool.query(
    "INSERT INTO v2_authoring.memberships(workspace_id,actor_id,capabilities) VALUES($1,$2,ARRAY['asset.use','asset.upload'])",
    [fixture.workspaceId, actor],
  );
  const root = await mkdtemp(join(tmpdir(), "webcg-workload-"));
  const child = fork(
    fileURLToPath(
      new URL("../fixtures/workload-api-process.ts", import.meta.url),
    ),
    [JSON.stringify({ actor, root })],
    {
      cwd: resolve("apps/api"),
      execArgv: ["--import", "tsx"],
      stdio: ["ignore", "ignore", "pipe", "ipc"],
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        WEBCG_V2_TEST_DATABASE_URL: fixtureDatabaseUrl(),
        WEBCG_V2_WORKLOAD_DOMAIN: domain,
      },
    },
  );
  let origin = "",
    entered = false,
    exited = false;
  let diagnostic = "";
  child.stderr?.on("data", (chunk) => {
    diagnostic = (diagnostic + String(chunk)).slice(-4096);
  });
  child.on("message", (message) => {
    const value = message as { type: string; origin?: string };
    if (value.type === "ready") origin = value.origin ?? "";
    if (value.type === "entered") entered = true;
  });
  const exit = new Promise<void>((resolve) =>
    child.once("close", () => {
      exited = true;
      resolve();
    }),
  );
  cleanup.push(async () => {
    if (!exited && child.connected) child.send("close");
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
    await exit;
    clearTimeout(timer);
    await rm(root, { recursive: true, force: true });
  });
  await expect
    .poll(
      () => {
        if (exited) throw Error(`fixture_api_exited: ${diagnostic}`);
        return origin;
      },
      { timeout: 15000 },
    )
    .not.toBe("");
  const bytes = await sharp({
    create: {
      width: 12,
      height: 12,
      channels: 3,
      background: `#${randomUUID().replaceAll("-", "").slice(0, 6)}`,
    },
  })
    .png()
    .toBuffer();
  const key = randomUUID();
  const upload = (input = bytes) =>
    fetch(
      `${origin}${fixture.base}/assets/images?name=Fixture&scope=workspace`,
      {
        method: "POST",
        headers: {
          authorization: "Bearer fixture",
          "idempotency-key": key,
          "content-type": "image/png",
        },
        body: input,
      },
    );
  return {
    child,
    fixture,
    upload,
    exit,
    get entered() {
      return entered;
    },
  };
}
it("three actual API processes share two transform slots; committed retries bypass a saturated budget", async () => {
  const [a, b, c] = await Promise.all([
    apiProcess("actor-a"),
    apiProcess("actor-b"),
    apiProcess("actor-c"),
  ]);
  const first = a.upload(),
    second = b.upload();
  await expect.poll(() => a.entered && b.entered).toBe(true);
  const third = c.upload();
  await expect.poll(async () => (await rows("queued")).length).toBe(1);
  expect(c.entered).toBe(false);
  expect((await rows("running")).length).toBe(2);
  a.child.send("release");
  const firstResponse = await first;
  expect(firstResponse.status).toBe(201);
  const asset = await firstResponse.json();
  await expect.poll(() => c.entered).toBe(true);
  const replay = await a.upload();
  expect(replay.status).toBe(201);
  expect((await replay.json()).id).toBe(asset.id);
  expect((await rows("queued")).length).toBe(0);
  expect((await rows("running")).length).toBe(2);
  const conflict = await a.upload(Buffer.from("different"));
  expect(conflict.status).toBe(409);
  b.child.send("release");
  c.child.send("release");
  expect((await second).status).toBe(201);
  expect((await third).status).toBe(201);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities='{}' WHERE workspace_id=$1 AND actor_id='actor-a'",
    [a.fixture.workspaceId],
  );
  expect((await a.upload()).status).toBe(403);
}, 45000);
it("a killed API leaves its permit quarantined and cannot leave a committed upload", async () => {
  const child = await apiProcess("crash-actor");
  const response = child.upload().catch(() => null);
  await expect.poll(() => child.entered).toBe(true);
  child.child.kill("SIGKILL");
  await child.exit;
  await response;
  expect((await rows("running")).length).toBe(1);
  expect(
    (
      await pool.query(
        "SELECT 1 FROM v2_authoring.operations WHERE workspace_id=$1",
        [child.fixture.workspaceId],
      )
    ).rowCount,
  ).toBe(0);
  await pool.query(
    "UPDATE v2_authoring.workload_requests SET lease_until=clock_timestamp()-interval '1 second' WHERE domain=$1",
    [domain],
  );
  const queued = hold("crash-actor", child.fixture.workspaceId, "image");
  await expect.poll(async () => (await rows("queued")).length).toBe(1);
  expect(queued.permit).toBeUndefined();
  await pool.query(
    "UPDATE v2_authoring.workload_requests SET hold_until=clock_timestamp()-interval '1 second' WHERE domain=$1 AND status='running'",
    [domain],
  );
  await queued.entered;
}, 30000);
