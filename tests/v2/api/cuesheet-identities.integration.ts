import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  type CuesheetItem,
  fieldVersions,
  type GraphicPublication,
  type GraphicUsage,
  graphicFieldEdit,
  isCuesheetGraphic,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import type { CuesheetRecord } from "../../../apps/api/src/cuesheets";
import { createPool, migrate, transaction } from "../../../apps/api/src/db";
import { newSection, newUsage } from "../../../apps/studio/src/services/usage";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({ pool, authenticate: fixtureAuthentication });
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
let publication: GraphicPublication;
const request = (
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: object,
  key = randomUUID(),
  base = fixture.base,
) =>
  app.inject({
    method,
    url: base + path,
    headers: {
      authorization: "Bearer fixture-editor",
      "idempotency-key": key,
    },
    ...(payload === undefined ? {} : { payload }),
  });
const get = async (id = "cue", base = fixture.base) => {
  const response = await request(
    "GET",
    `/cuesheets/${id}`,
    undefined,
    undefined,
    base,
  );
  expect(response.statusCode, response.body).toBe(200);
  return response.json<CuesheetRecord>();
};
const fullBody = (record: CuesheetRecord, items: CuesheetItem[]) => ({
  expectedRevision: record.cuesheet.revision,
  title: record.cuesheet.title,
  airDate: record.cuesheet.airDate,
  programId: record.cuesheet.programId,
  items,
});
async function save(
  record: CuesheetRecord,
  items: CuesheetItem[],
  key = randomUUID(),
  base = fixture.base,
) {
  const response = await request(
    "PUT",
    `/cuesheets/${record.cuesheet.id}`,
    fullBody(record, items),
    key,
    base,
  );
  expect(response.statusCode, response.body).toBe(200);
  return response.json<CuesheetRecord>();
}
async function createCue(id = "cue", base = fixture.base) {
  const response = await request(
    "POST",
    "/cuesheets",
    { id, title: "항목 수명 검증", airDate: null },
    undefined,
    base,
  );
  expect(response.statusCode, response.body).toBe(201);
  return get(id, base);
}
async function publish(target = fixture) {
  const created = await request(
    "POST",
    "/drafts",
    { draft: target.draft },
    undefined,
    target.base,
  );
  expect(created.statusCode, created.body).toBe(201);
  const released = await request(
    "POST",
    `/drafts/${target.draft.id}/publish`,
    { expectedRevision: 1 },
    undefined,
    target.base,
  );
  expect(released.statusCode, released.body).toBe(201);
  return released.json<{ publication: GraphicPublication }>().publication;
}
function graphic(record: CuesheetRecord, id = "graphic") {
  const item = record.items.find((item) => item.id === id);
  if (!item || !isCuesheetGraphic(item))
    throw new Error("graphic fixture missing");
  return item;
}
const ledger = async (id = "cue", workspaceId = fixture.workspaceId) => {
  const result = await pool.query<{ item_id: string; last_revision: string }>(
    `SELECT item_id,last_revision::text FROM v2_authoring.cuesheet_item_identities
     WHERE workspace_id=$1 AND cuesheet_id=$2 ORDER BY item_id`,
    [workspaceId, id],
  );
  return Object.fromEntries(
    result.rows.map((row) => [row.item_id, Number(row.last_revision)]),
  );
};
const noWriteReceipt = async (key: string) => {
  for (const table of ["operations", "audit"] as const) {
    const rows = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM v2_authoring.${table} WHERE workspace_id=$1 AND key=$2`,
      [fixture.workspaceId, key],
    );
    expect(rows.rows[0]?.count).toBe(0);
  }
};

beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  publication = await publish();
  const empty = await createCue();
  const item = newUsage(
    "cue",
    fixture.workspaceId,
    publication,
    "graphic",
    "첫 그래픽",
  );
  item.data.values["title-field"] = "첫 문구";
  await save(empty, [
    newSection("cue", fixture.workspaceId, "section", "첫 꼭지"),
    item,
  ]);
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

describe("permanent cuesheet item revision ledger", () => {
  it.each(["same-content", "changed-content", "changed-kind"])(
    "restores a deleted ID with a new server token for %s",
    async (mode) => {
      const initial = await get();
      const old = graphic(initial);
      const deleted = await save(
        initial,
        initial.items.filter((item) => item.id !== old.id),
      );
      expect((await ledger())[old.id]).toBe(old.revision);
      let restored: CuesheetItem = structuredClone(old);
      if (mode === "changed-content") {
        restored.title = "새 제목";
        restored.data.values["title-field"] = "새 문구";
      }
      if (mode === "changed-kind")
        restored = newSection(
          "cue",
          fixture.workspaceId,
          old.id,
          "복구된 꼭지",
        );
      restored.revision = 999; // The client cannot choose an identity token.
      const key = randomUUID();
      const body = fullBody(deleted, [...deleted.items, restored]);
      const response = await request("PUT", "/cuesheets/cue", body, key);
      expect(response.statusCode, response.body).toBe(200);
      const result = response.json<CuesheetRecord>();
      expect(result.items.find((item) => item.id === old.id)?.revision).toBe(
        old.revision + 1,
      );
      expect((await ledger())[old.id]).toBe(old.revision + 1);
      const retried = await request("PUT", "/cuesheets/cue", body, key);
      expect(retried.statusCode, retried.body).toBe(200);
      expect(retried.json()).toEqual(result);
      expect(await get()).toEqual(result);
      if (mode !== "changed-kind") {
        const unchanged = await save(result, result.items);
        expect(graphic(unchanged).revision).toBe(old.revision + 1);
      }
    },
  );

  it("rejects an old field proof after identical restore even with the latest structure revision", async () => {
    const initial = await get();
    const old = graphic(initial);
    const local = structuredClone(old);
    local.data.values["title-field"] = "늦게 도착한 과거 초안";
    const fields = graphicFieldEdit(
      old,
      local,
      fieldVersions(initial.cuesheet.fieldVersions, old.id, old.revision),
    );
    expect(fields).toBeDefined();
    const deleted = await save(
      initial,
      initial.items.filter((item) => item.id !== old.id),
    );
    const restored = await save(deleted, [...deleted.items, old]);
    const key = randomUUID();
    const stale = await request(
      "PUT",
      "/cuesheets/cue/items",
      {
        expectedStructureRevision: restored.cuesheet.structureRevision,
        changes: [{ expectedRevision: old.revision, item: local, fields }],
      },
      key,
    );
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().error.code).toBe("revision_conflict");
    expect(await get()).toEqual(restored);
    await noWriteReceipt(key);
    const current = graphic(restored);
    const next = structuredClone(current);
    next.data.values["title-field"] = "현재 항목의 문구";
    const body = {
      expectedStructureRevision: restored.cuesheet.structureRevision,
      changes: [
        {
          expectedRevision: current.revision,
          item: next,
          fields: graphicFieldEdit(
            current,
            next,
            fieldVersions(
              restored.cuesheet.fieldVersions,
              current.id,
              current.revision,
            ),
          ),
        },
      ],
    };
    const currentKey = randomUUID();
    const updated = await request(
      "PUT",
      "/cuesheets/cue/items",
      body,
      currentKey,
    );
    expect(updated.statusCode, updated.body).toBe(200);
    expect(graphic(updated.json<CuesheetRecord>()).revision).toBe(
      current.revision + 1,
    );
    expect(
      (await request("PUT", "/cuesheets/cue/items", body, currentKey)).json(),
    ).toEqual(updated.json());
  });

  it("starts fresh IDs at one, preserves unchanged tokens and advances existing content changes", async () => {
    const initial = await get();
    const old = graphic(initial);
    const deleted = await save(
      initial,
      initial.items.filter((item) => item.id !== old.id),
    );
    const fresh = newUsage(
      "cue",
      fixture.workspaceId,
      publication,
      randomUUID(),
      "새 그래픽",
    );
    fresh.revision = 999;
    const next = await save(deleted, [...deleted.items, fresh]);
    expect(graphic(next, fresh.id).revision).toBe(1);
    expect(await ledger()).toMatchObject({
      [old.id]: old.revision,
      [fresh.id]: 1,
    });
    const changed = structuredClone(next.items);
    const item = changed.find(
      (item): item is GraphicUsage =>
        item.id === fresh.id && isCuesheetGraphic(item),
    );
    if (!item) throw new Error("new item missing");
    item.title = "수정된 제목";
    item.revision = 42;
    const updated = await save(next, changed);
    expect(graphic(updated, fresh.id).revision).toBe(2);
    expect(updated.items.find((item) => item.id === "section")).toEqual(
      next.items.find((item) => item.id === "section"),
    );
    expect(graphic(await save(updated, updated.items), fresh.id).revision).toBe(
      2,
    );
  });

  it("records every direct item writer and advances above historical maxima without altering unchanged legacy content", async () => {
    const initial = await get();
    const high = { ...graphic(initial), revision: 17 };
    await pool.query(
      "UPDATE v2_authoring.cuesheet_items SET document=$4::jsonb WHERE workspace_id=$1 AND cuesheet_id=$2 AND id=$3",
      [fixture.workspaceId, "cue", high.id, JSON.stringify(high)],
    );
    expect((await ledger())[high.id]).toBe(17);
    // Trusted legacy rows can already have a lower token than saved history.
    await pool.query(
      "UPDATE v2_authoring.cuesheet_items SET document=$4::jsonb WHERE workspace_id=$1 AND cuesheet_id=$2 AND id=$3",
      [
        fixture.workspaceId,
        "cue",
        high.id,
        JSON.stringify({ ...high, revision: 2 }),
      ],
    );
    const low = await get();
    const unchanged = await save(low, low.items);
    expect(graphic(unchanged).revision).toBe(2);
    expect((await ledger())[high.id]).toBe(17);
    const changed = structuredClone(unchanged.items);
    const current = changed.find((item) => isCuesheetGraphic(item));
    if (!current) throw new Error("item missing");
    current.title = "이력을 넘는 수정";
    const updated = await save(unchanged, changed);
    expect(graphic(updated).revision).toBe(18);
    expect((await ledger())[high.id]).toBe(18);
    const deleted = await save(
      updated,
      updated.items.filter((item) => item.id !== high.id),
    );
    const restored = await save(deleted, [...deleted.items, graphic(initial)]);
    expect(graphic(restored).revision).toBe(19);
  });

  it("isolates the same item ID by cuesheet and workspace", async () => {
    const first = await get();
    const changed = structuredClone(first.items);
    const original = changed.find((item) => isCuesheetGraphic(item));
    if (!original) throw new Error("item missing");
    original.title = "첫 큐시트만 수정";
    await save(first, changed);
    const otherCue = await createCue("other-cue");
    const other = await save(otherCue, [
      newUsage(
        "other-cue",
        fixture.workspaceId,
        publication,
        "graphic",
        "별도 큐시트",
      ),
    ]);
    expect(graphic(other).revision).toBe(1);
    const secondWorkspace = await seedWorkspace(pool);
    const secondPublication = await publish(secondWorkspace);
    const secondCue = await createCue("cue", secondWorkspace.base);
    const second = await save(
      secondCue,
      [
        newUsage(
          "cue",
          secondWorkspace.workspaceId,
          secondPublication,
          "graphic",
          "별도 공간",
        ),
      ],
      undefined,
      secondWorkspace.base,
    );
    expect(graphic(second).revision).toBe(1);
    expect((await ledger()).graphic).toBe(2);
    expect((await ledger("other-cue")).graphic).toBe(1);
    expect((await ledger("cue", secondWorkspace.workspaceId)).graphic).toBe(1);
  });

  it("uses the same historical maximum for design application and its exact retry receipt", async () => {
    const initial = await get();
    const current = await save(
      { ...initial, cuesheet: { ...initial.cuesheet, programId: "weekend" } },
      initial.items,
    );
    const replacement = await publish({
      ...fixture,
      draft: {
        ...structuredClone(fixture.draft),
        id: randomUUID(),
        graphicId: randomUUID(),
      },
    });
    const designId = randomUUID();
    const base = `/programs/weekend/designs/${designId}`;
    const created = await request("POST", "/programs/weekend/designs", {
      id: designId,
      title: "정적 검증 테마",
    });
    expect(created.statusCode, created.body).toBe(201);
    const changed = await request("PUT", base, {
      expectedRevision: 1,
      title: "정적 검증 테마",
      mappings: [
        {
          key: "primary",
          title: "기본 그래픽",
          graphicId: replacement.definition.id,
          revision: replacement.definition.revision,
        },
      ],
    });
    expect(changed.statusCode, changed.body).toBe(200);
    const released = await request("POST", `${base}/releases`, {
      expectedRevision: 2,
    });
    expect(released.statusCode, released.body).toBe(201);
    const old = graphic(current);
    for (const revision of [21, old.revision])
      await pool.query(
        "UPDATE v2_authoring.cuesheet_items SET document=$4::jsonb WHERE workspace_id=$1 AND cuesheet_id=$2 AND id=$3",
        [
          fixture.workspaceId,
          "cue",
          old.id,
          JSON.stringify({ ...old, revision }),
        ],
      );
    const body = {
      expectedRevision: current.cuesheet.revision,
      design: { id: designId, revision: 1 },
      choices: [{ itemId: old.id, mappingKey: "primary", keepOverrides: true }],
    };
    const key = randomUUID();
    const applied = await request(
      "POST",
      "/cuesheets/cue/design-apply",
      body,
      key,
    );
    expect(applied.statusCode, applied.body).toBe(200);
    const result = applied.json<CuesheetRecord>();
    expect(graphic(result).instance.definitionRef).toEqual({
      id: replacement.definition.id,
      revision: replacement.definition.revision,
    });
    expect(graphic(result).instance.definitionRef.id).not.toBe(
      old.instance.definitionRef.id,
    );
    expect(graphic(result).revision).toBe(22);
    expect((await ledger())[old.id]).toBe(22);
    expect(await get()).toEqual(result);
    const retried = await request(
      "POST",
      "/cuesheets/cue/design-apply",
      body,
      key,
    );
    expect(retried.statusCode, retried.body).toBe(200);
    expect(retried.json()).toEqual(result);
  });

  it("records duplicated fresh identities with their copied token even when it exceeds the new cue head", async () => {
    let source = await get();
    for (let n = 0; n < 3; n++) {
      const items = structuredClone(source.items);
      const item = items.find((item) => isCuesheetGraphic(item));
      if (!item) throw new Error("item missing");
      item.title = `복제 전 수정 ${n}`;
      source = await save(source, items);
    }
    const response = await request("POST", "/cuesheets/copies", {
      id: "copy",
      sourceId: "cue",
      sourceRevision: source.cuesheet.revision,
      title: "복제 큐시트",
      airDate: null,
    });
    expect(response.statusCode, response.body).toBe(201);
    const copied = response.json<CuesheetRecord>();
    const copyGraphic = copied.items.find(isCuesheetGraphic);
    if (!copyGraphic) throw new Error("copy item missing");
    expect(copied.cuesheet.revision).toBe(1);
    expect(copyGraphic.revision).toBe(graphic(source).revision);
    expect(copyGraphic.id).not.toBe(graphic(source).id);
    expect((await ledger("copy"))[copyGraphic.id]).toBe(copyGraphic.revision);
    const deleted = await save(
      copied,
      copied.items.filter((item) => item.id !== copyGraphic.id),
    );
    const restored = await save(deleted, [...deleted.items, copyGraphic]);
    expect(graphic(restored, copyGraphic.id).revision).toBe(
      copyGraphic.revision + 1,
    );
    expect(await get()).toEqual(source);
  });

  it("rolls failed writes back without consuming a fresh identity or modifying operation/audit history", async () => {
    const initial = await get();
    const fresh = newUsage(
      "cue",
      fixture.workspaceId,
      publication,
      randomUUID(),
      "실패 후 재시도",
    );
    const invalid = structuredClone(fresh);
    invalid.instance.definitionRef.id = randomUUID();
    const key = randomUUID();
    const failed = await request(
      "PUT",
      "/cuesheets/cue",
      fullBody(initial, [...initial.items, invalid]),
      key,
    );
    expect(failed.statusCode, failed.body).toBe(422);
    expect(failed.json().error.code).toBe("publication_missing");
    expect(await get()).toEqual(initial);
    expect((await ledger())[fresh.id]).toBeUndefined();
    await noWriteReceipt(key);
    const saved = await save(initial, [...initial.items, fresh]);
    expect(graphic(saved, fresh.id).revision).toBe(1);
    const rollbackId = randomUUID();
    const rollbackItem = newSection(
      "cue",
      fixture.workspaceId,
      rollbackId,
      "롤백 항목",
    );
    await expect(
      transaction(pool, async (client) => {
        await client.query(
          `INSERT INTO v2_authoring.cuesheet_items(workspace_id,cuesheet_id,id,position,parent_id,kind,graphic_id,graphic_revision,document)
         VALUES($1,$2,$3,$4,NULL,'section',NULL,NULL,$5::jsonb)`,
          [
            fixture.workspaceId,
            "cue",
            rollbackId,
            saved.items.length,
            JSON.stringify(rollbackItem),
          ],
        );
        throw new Error("fixture rollback");
      }),
    ).rejects.toThrow("fixture rollback");
    expect((await ledger())[rollbackId]).toBeUndefined();
    expect(await get()).toEqual(saved);
  });

  it("rejects token overflow without changing the cue or leaving a write receipt", async () => {
    const initial = await get();
    const old = graphic(initial);
    const deleted = await save(
      initial,
      initial.items.filter((item) => item.id !== old.id),
    );
    await pool.query(
      "UPDATE v2_authoring.cuesheet_item_identities SET last_revision=$4 WHERE workspace_id=$1 AND cuesheet_id=$2 AND item_id=$3",
      [fixture.workspaceId, "cue", old.id, String(Number.MAX_SAFE_INTEGER)],
    );
    const key = randomUUID();
    const failed = await request(
      "PUT",
      "/cuesheets/cue",
      fullBody(deleted, [...deleted.items, old]),
      key,
    );
    expect(failed.statusCode, failed.body).toBe(409);
    expect(failed.json().error.code).toBe("revision_conflict");
    expect(failed.json().error.currentRevision).toBe(deleted.cuesheet.revision);
    expect(await get()).toEqual(deleted);
    await noWriteReceipt(key);
  });
});

it("backfills historical source maxima before enabling all-writer recording and keeps them after source deletion", async () => {
  // A dedicated schema exercises the migration's pre-install history without
  // touching installed migration checksums or other fixture workspaces.
  const schema = `fixture_identity_${randomUUID().replaceAll("-", "")}`;
  const migration = await readFile(
    new URL(
      "../../../apps/api/migrations/030-cuesheet-item-identities.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const historicalItem = (
    id: string,
    revision: unknown,
    workspaceId = "scope",
    cuesheetId = "historical",
  ) => ({
    id,
    workspaceId,
    cuesheetId,
    revision,
  });
  const project = (items: unknown[]) => ({
    workspaceId: "scope",
    source: { cuesheetId: "historical", items },
  });
  const layer = (
    id: string,
    revision: unknown,
    cuesheetId = "historical",
    workspaceId = "scope",
  ) => ({
    block: {
      sourceItemId: id,
      sourceItemRevision: revision,
      usage: { id: `project-block-${id}`, workspaceId, cuesheetId },
    },
  });
  const snapshot = (layers: unknown[], workspaceId = "scope") => ({
    workspaceId,
    layers,
  });
  await transaction(pool, async (client) => {
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(
      `CREATE TABLE ${schema}.workspaces(id text PRIMARY KEY)`,
    );
    await client.query(
      `CREATE TABLE ${schema}.cuesheet_items(workspace_id text,cuesheet_id text,id text,document jsonb)`,
    );
    await client.query(
      `CREATE TABLE ${schema}.operations(workspace_id text,result jsonb)`,
    );
    for (const table of [
      "playout_preparations",
      "playout_grid_backups",
      "playout_sessions",
      "playout_execution_commands",
      "playout_output_preparations",
    ])
      await client.query(
        `CREATE TABLE ${schema}.${table}(workspace_id text,document jsonb)`,
      );
    await client.query(
      `INSERT INTO ${schema}.workspaces(id) VALUES('scope'),('other-scope')`,
    );
    await client.query(
      `INSERT INTO ${schema}.cuesheet_items VALUES($1,$2,$3,$4::jsonb)`,
      [
        "scope",
        "historical",
        "shared",
        JSON.stringify(historicalItem("shared", 1)),
      ],
    );
    const operation = {
      cuesheet: { workspaceId: "scope", id: "historical" },
      items: [
        historicalItem("shared", 6),
        historicalItem("operation-only", 5),
        historicalItem("wrong-workspace", 50, "other-scope"),
        historicalItem("wrong-cue", 50, "scope", "other-cue"),
        historicalItem("string-token", "90"),
        historicalItem("fractional", 1.5),
      ],
    };
    await client.query(
      `INSERT INTO ${schema}.operations VALUES($1,$2::jsonb)`,
      ["scope", JSON.stringify(operation)],
    );
    // Absent arrays and malformed unrelated operation results must be ignored.
    await client.query(
      `INSERT INTO ${schema}.operations VALUES('scope','{"items":{}}'::jsonb),('scope','null'::jsonb)`,
    );
    const documents: [string, object][] = [
      [
        "playout_preparations",
        project([
          historicalItem("shared", 9),
          historicalItem("project-only", 7),
        ]),
      ],
      [
        "playout_grid_backups",
        project([
          historicalItem("shared", 11),
          historicalItem("backup-only", 8),
        ]),
      ],
      [
        "playout_sessions",
        {
          observed: {
            snapshot: snapshot([
              layer("shared", 12),
              layer("observed-only", 10),
              layer("wrong-output-scope", 60, "historical", "other-scope"),
            ]),
          },
        },
      ],
      [
        "playout_execution_commands",
        {
          snapshot: snapshot([
            layer("shared", 13),
            layer("command-only", 11),
            layer("mixed-cue", 14, "other-cue"),
          ]),
        },
      ],
      [
        "playout_output_preparations",
        {
          candidate: snapshot([
            layer("shared", 15),
            layer("candidate-only", 12),
            layer("output-string-token", "99"),
          ]),
        },
      ],
    ];
    for (const [table, document] of documents)
      await client.query(
        `INSERT INTO ${schema}.${table} VALUES($1,$2::jsonb)`,
        ["scope", JSON.stringify(document)],
      );
    await client.query(
      `INSERT INTO ${schema}.playout_sessions VALUES($1,$2::jsonb)`,
      [
        "scope",
        JSON.stringify({
          observed: {
            snapshot: snapshot(
              [layer("wrong-snapshot-scope", 70)],
              "other-scope",
            ),
          },
        }),
      ],
    );
    await client.query(
      `INSERT INTO ${schema}.playout_preparations VALUES($1,$2::jsonb)`,
      [
        "absent-workspace",
        JSON.stringify({
          workspaceId: "absent-workspace",
          source: {
            cuesheetId: "historical",
            items: [historicalItem("no-workspace", 77, "absent-workspace")],
          },
        }),
      ],
    );
    await client.query(migration.replaceAll("v2_authoring", schema));
    const result = await client.query<{
      cuesheet_id: string;
      item_id: string;
      last_revision: string;
    }>(
      `SELECT cuesheet_id,item_id,last_revision::text FROM ${schema}.cuesheet_item_identities ORDER BY cuesheet_id,item_id`,
    );
    expect(
      Object.fromEntries(
        result.rows.map((row) => [
          `${row.cuesheet_id}/${row.item_id}`,
          Number(row.last_revision),
        ]),
      ),
    ).toEqual({
      "historical/backup-only": 8,
      "historical/candidate-only": 12,
      "historical/command-only": 11,
      "historical/observed-only": 10,
      "historical/operation-only": 5,
      "historical/project-only": 7,
      "historical/shared": 15,
      "other-cue/mixed-cue": 14,
    });
    await client.query(
      `UPDATE ${schema}.cuesheet_items SET document=$1::jsonb WHERE id='shared'`,
      [JSON.stringify(historicalItem("shared", 17))],
    );
    await client.query(
      `UPDATE ${schema}.cuesheet_items SET document=$1::jsonb WHERE id='shared'`,
      [JSON.stringify(historicalItem("shared", 2))],
    );
    await client.query(
      `INSERT INTO ${schema}.cuesheet_items VALUES($1,$2,$3,$4::jsonb)`,
      [
        "scope",
        "historical",
        "inserted-after-migration",
        JSON.stringify(historicalItem("inserted-after-migration", 19)),
      ],
    );
    for (const table of [
      "cuesheet_items",
      "operations",
      ...documents.map(([table]) => table),
    ])
      await client.query(`DELETE FROM ${schema}.${table}`);
    const retained = await client.query<{
      item_id: string;
      last_revision: string;
    }>(
      `SELECT item_id,last_revision::text FROM ${schema}.cuesheet_item_identities WHERE item_id IN ('shared','inserted-after-migration') ORDER BY item_id`,
    );
    expect(retained.rows).toEqual([
      { item_id: "inserted-after-migration", last_revision: "19" },
      { item_id: "shared", last_revision: "17" },
    ]);
    await client.query(`DROP SCHEMA ${schema} CASCADE`);
  });
});
