import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, expect, it } from "vitest";
import { createPool } from "../../../apps/api/src/db";
import { fixtureDatabaseUrl } from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
afterAll(() => pool.end());
it("upgrades two mode ledgers without deletion and permits mode changes only on the chosen output", async () => {
  const client = await pool.connect();
  const schema = `unified_upgrade_${randomUUID().replaceAll("-", "")}`;
  try {
    await client.query("BEGIN");
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`CREATE TABLE ${schema}.playout_sessions (
      workspace_id text NOT NULL,project_id text NOT NULL,id text PRIMARY KEY,document jsonb NOT NULL
    )`);
    await client.query(`CREATE UNIQUE INDEX playout_session_project_mode ON ${schema}.playout_sessions
      (workspace_id,project_id,(document#>>'{identity,kind}'))`);
    const document = (kind: string, lastSeenAtMs: number) => ({
      identity: { kind },
      createdAtMs: 100,
      renderer: { lastSeenAtMs },
    });
    for (const [id, kind, seen] of [
      ["a", "live", 200],
      ["b", "rehearsal", 300],
      ["c", "live", 100],
    ] as const)
      await client.query(
        `INSERT INTO ${schema}.playout_sessions VALUES('workspace',$1,$2,$3::jsonb)`,
        [
          id === "c" ? "other-project" : "project",
          id,
          JSON.stringify(document(kind, seen)),
        ],
      );
    const sql = await readFile(
      new URL(
        "../../../apps/api/migrations/069-unified-project-output.sql",
        import.meta.url,
      ),
      "utf8",
    );
    await client.query(sql.replaceAll("v2_authoring", schema));
    const rows = await client.query(
      `SELECT id,retired FROM ${schema}.playout_sessions ORDER BY id`,
    );
    expect(rows.rows).toEqual([
      { id: "a", retired: true },
      { id: "b", retired: false },
      { id: "c", retired: false },
    ]);
    await client.query(
      `UPDATE ${schema}.playout_sessions SET document=jsonb_set(document,'{identity,kind}','"live"') WHERE id='b'`,
    );
    expect(
      (
        await client.query(
          `SELECT count(*)::int AS count FROM ${schema}.playout_sessions`,
        )
      ).rows[0].count,
    ).toBe(3);
    await client.query("SAVEPOINT duplicate_output");
    await expect(
      client.query(
        `INSERT INTO ${schema}.playout_sessions VALUES('workspace','project','d',$1::jsonb,false)`,
        [JSON.stringify(document("rehearsal", 400))],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    await client.query("ROLLBACK TO SAVEPOINT duplicate_output");
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});
