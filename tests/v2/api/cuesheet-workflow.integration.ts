import { randomUUID } from "node:crypto";
import type {
  CuesheetItem,
  WorkflowCatalog,
  WorkflowStage,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import { newSection, newUsage } from "../../../apps/studio/src/services/usage";
import {
  checkCueWorkflowWire,
  cueWorkflowReceiptAction,
  writeCueWorkflowWireCoverage,
} from "../fixtures/cue-workflow-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({
  pool,
  authenticate: async (token) => {
    const a = await fixtureAuthentication(token);
    return a ? { ...a, label: `이름 ${a.id}` } : null;
  },
});
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
const cue = () => `${fixture.base}/cuesheets/test-cue`;
async function request(
  method: "GET" | "PUT" | "POST",
  path: string,
  body?: unknown,
  token = "fixture-editor",
  key = randomUUID(),
) {
  const response = await app.inject({
    method,
    url: path,
    headers: { authorization: `Bearer ${token}`, "idempotency-key": key },
    ...(body ? { payload: body } : {}),
  });
  checkCueWorkflowWire(method, path, response);
  const action = cueWorkflowReceiptAction(method, path);
  if (action && response.statusCode === 200) {
    const receiptPath = `${fixture.base}/operations/${action}/${key}`;
    const receipt = await app.inject({
      url: receiptPath,
      headers: { authorization: `Bearer ${token}` },
    });
    checkCueWorkflowWire("GET", receiptPath, receipt);
    expect(receipt.statusCode, receipt.body).toBe(200);
    expect(receipt.json().result).toEqual(response.json());
  }
  return response;
}
async function catalog() {
  const r = await request("GET", `${cue()}/workflow`);
  expect(r.statusCode).toBe(200);
  return r.json() as WorkflowCatalog;
}
async function step(
  stage: WorkflowStage,
  state = "done",
  token = "fixture-editor",
  sectionId = "section-1",
) {
  const c = await catalog(),
    s = c.sections.find((s) => s.sectionId === sectionId);
  if (!s) throw Error("section missing");
  return request(
    "PUT",
    `${cue()}/workflow/${sectionId}/${stage}`,
    {
      expectedRevision: s.steps[stage]?.revision ?? 0,
      fingerprint: s.fingerprint,
      state,
    },
    token,
  );
}
async function save(items: CuesheetItem[], token = "fixture-editor") {
  const record = (await request("GET", cue())).json();
  const r = await request(
    "PUT",
    cue(),
    {
      expectedRevision: record.cuesheet.revision,
      title: "작업표",
      airDate: null,
      items,
    },
    token,
  );
  expect(r.statusCode).toBe(200);
  return r.json();
}
beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  expect(
    (await request("POST", `${fixture.base}/drafts`, { draft: fixture.draft }))
      .statusCode,
  ).toBe(201);
  const pub = (
    await request(
      "POST",
      `${fixture.base}/drafts/${fixture.draft.id}/publish`,
      { expectedRevision: 1 },
    )
  ).json().publication;
  expect(
    (
      await request("POST", `${fixture.base}/cuesheets`, {
        id: "test-cue",
        title: "작업표",
        airDate: null,
      })
    ).statusCode,
  ).toBe(201);
  const item = newUsage(
    "test-cue",
    fixture.workspaceId,
    pub,
    "item-1",
    "첫 그래픽",
  );
  item.data.values["title-field"] = "첫 문구";
  await save([
    newSection("test-cue", fixture.workspaceId, "section-1", "첫 꼭지"),
    item,
    newSection("test-cue", fixture.workspaceId, "section-2", "두 번째 꼭지"),
  ]);
});
afterAll(async () => {
  writeCueWorkflowWireCoverage("workflow");
  await app.close();
  await pool.end();
});
describe("section workflow", () => {
  it("records verified creators/editors, keeps stage writers independent and rejects stale same-stage writes", async () => {
    const c = await catalog(),
      s = c.sections[0];
    expect(s?.createdBy?.label).toBe("이름 editor");
    expect(s?.dataEditedBy?.id).toBe("editor");
    if (!s) throw Error("missing");
    const body = {
      expectedRevision: 0,
      fingerprint: s.fingerprint,
      state: "working",
    };
    const [a, b] = await Promise.all([
      request("PUT", `${cue()}/workflow/section-1/graphics`, body),
      request(
        "PUT",
        `${cue()}/workflow/section-1/data`,
        body,
        "fixture-other-editor",
      ),
    ]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect(
      (
        await request(
          "PUT",
          `${cue()}/workflow/section-1/graphics`,
          body,
          "fixture-other-editor",
        )
      ).statusCode,
    ).toBe(409);
    expect((await catalog()).sections[0]?.steps.data?.actor.id).toBe(
      "other-editor",
    );
    expect(
      (await step("graphics", "done", "fixture-other-editor")).statusCode,
    ).toBe(200);
  });
  it("requires prerequisites, invalidates only related approvals and never restores approval by reverting text", async () => {
    expect((await step("review")).statusCode).toBe(409);
    for (const s of ["graphics", "data", "finish", "review"] as const)
      expect((await step(s)).statusCode).toBe(200);
    const record = (await request("GET", cue())).json();
    const original = structuredClone(record.items);
    record.items[1].data.values["title-field"] = "수정 문구";
    await save(record.items, "fixture-other-editor");
    const c = await catalog(),
      s = c.sections[0];
    expect(s?.dataEditedBy?.id).toBe("other-editor");
    expect(s?.steps.graphics?.fingerprint).toBe(s?.fingerprints.graphics);
    for (const stage of ["data", "finish", "review"] as const)
      expect(s?.steps[stage]?.fingerprint).not.toBe(s?.fingerprints[stage]);
    await save(original);
    const restored = (await catalog()).sections[0];
    expect(restored?.steps.review?.fingerprint).not.toBe(
      restored?.fingerprints.review,
    );
    expect((await step("review")).statusCode).toBe(409);
    expect(
      (await step("graphics", "done", "fixture-editor", "section-2"))
        .statusCode,
    ).toBe(422);
  });
  it("recovers identical retries, rejects changed retries and enforces permissions/deleted sections", async () => {
    const s = (await catalog()).sections[0];
    if (!s) throw Error("missing");
    const body = {
      expectedRevision: 0,
      fingerprint: s.fingerprint,
      state: "working",
    };
    const key = randomUUID(),
      path = `${cue()}/workflow/section-1/data`;
    const a = await request("PUT", path, body, "fixture-editor", key),
      b = await request("PUT", path, body, "fixture-editor", key);
    expect(a.statusCode).toBe(200);
    expect(b.json()).toEqual(a.json());
    expect(
      (
        await request(
          "PUT",
          path,
          { ...body, state: "done" },
          "fixture-editor",
          key,
        )
      ).statusCode,
    ).toBe(409);
    expect(
      (await request("PUT", path, body, "fixture-viewer")).statusCode,
    ).toBe(403);
    expect(
      (
        await request(
          "GET",
          `${fixture.base}-other/cuesheets/test-cue/workflow`,
        )
      ).statusCode,
    ).toBe(403);
    await save([]);
    expect((await request("PUT", path, body)).statusCode).toBe(404);
  });
  it("reopening a step invalidates final review and copies begin with new creators and no approvals", async () => {
    for (const s of ["graphics", "data", "finish", "review"] as const)
      expect((await step(s)).statusCode).toBe(200);
    expect(
      (await step("data", "working", "fixture-other-editor")).statusCode,
    ).toBe(200);
    expect((await catalog()).sections[0]?.steps.review?.fingerprint).toBe("");
    const copy = await request(
      "POST",
      `${fixture.base}/cuesheets/copies`,
      { id: "copy", sourceId: "test-cue", title: "복제", airDate: null },
      "fixture-other-editor",
    );
    expect(copy.statusCode).toBe(201);
    const result = (
      await request("GET", `${fixture.base}/cuesheets/copy/workflow`)
    ).json() as WorkflowCatalog;
    expect(result.sections[0]?.createdBy?.id).toBe("other-editor");
    expect(result.sections[0]?.steps).toEqual({});
  });
});

it("recovers scoped audited and legacy workflow receipts, rejects damaged results and preserves history after archive", async () => {
  const section = (await catalog()).sections[0];
  if (!section) throw Error("section missing");
  const body = {
    expectedRevision: 0,
    fingerprint: section.fingerprint,
    state: "working",
  };
  const path = `${cue()}/workflow/${section.sectionId}/graphics`,
    key = randomUUID();
  const changed = await request("PUT", path, body, "fixture-editor", key);
  expect(changed.statusCode, changed.body).toBe(200);
  const receiptPath = `${fixture.base}/operations/cuesheet.workflow/${key}`;
  expect(
    (await request("GET", receiptPath, undefined, "fixture-viewer")).statusCode,
  ).toBe(403);
  expect(
    (
      await request("GET", receiptPath, undefined, "fixture-other-editor")
    ).json(),
  ).toEqual({ status: "unknown" });
  const envelope = (
    await pool.query(
      "SELECT result FROM v2_authoring.operations WHERE workspace_id=$1 AND action='cuesheet.workflow' AND key=$2",
      [fixture.workspaceId, key],
    )
  ).rows[0].result;
  expect(envelope.kind).toBe("cue-workflow-receipt");
  for (const patch of [
    { workspaceId: "wrong" },
    { cuesheetId: "wrong" },
    { sectionId: "wrong" },
    { revision: 999 },
    { step: "claim" },
    { version: 999 },
  ]) {
    await pool.query(
      "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND action='cuesheet.workflow' AND key=$2",
      [fixture.workspaceId, key, JSON.stringify({ ...envelope, ...patch })],
    );
    expect((await request("GET", receiptPath)).statusCode).toBe(503);
    expect(
      (await request("PUT", path, body, "fixture-editor", key)).statusCode,
    ).toBe(503);
  }
  await pool.query(
    "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND action='cuesheet.workflow' AND key=$2",
    [fixture.workspaceId, key, JSON.stringify(envelope)],
  );
  const saved = changed.json();
  for (const corrupt of [
    { ...saved, cuesheetRevision: 0 },
    {
      ...saved,
      sections: saved.sections.map((s: object) => ({
        ...s,
        sectionId: "wrong",
      })),
    },
  ]) {
    await pool.query(
      "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND action='cuesheet.workflow' AND key=$2",
      [fixture.workspaceId, key, JSON.stringify(corrupt)],
    );
    expect((await request("GET", receiptPath)).statusCode).toBe(503);
    expect(
      (await request("PUT", path, body, "fixture-editor", key)).statusCode,
    ).toBe(503);
  }
  await pool.query(
    "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND action='cuesheet.workflow' AND key=$2",
    [fixture.workspaceId, key, JSON.stringify(saved)],
  );
  const legacy = randomUUID();
  await pool.query(
    "INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) SELECT workspace_id,actor_id,action,$3,request_hash,result FROM v2_authoring.operations WHERE workspace_id=$1 AND action='cuesheet.workflow' AND key=$2",
    [fixture.workspaceId, key, legacy],
  );
  expect(
    (
      await request(
        "GET",
        `${fixture.base}/operations/cuesheet.workflow/${legacy}`,
      )
    ).json().result,
  ).toEqual(saved);
  expect(
    (await request("PUT", path, body, "fixture-editor", legacy)).json(),
  ).toEqual(saved);
  const state = (
    await request(
      "GET",
      `${fixture.base}/resources/cuesheet/test-cue/lifecycle`,
    )
  ).json();
  expect(
    (
      await request(
        "POST",
        `${fixture.base}/resources/cuesheet/test-cue/archive`,
        {
          expectedRevision: state.revision,
          lifecycleRevision: state.lifecycleRevision,
        },
      )
    ).statusCode,
  ).toBe(200);
  expect((await request("GET", `${cue()}/workflow`)).statusCode).toBe(404);
  expect((await request("PUT", path, body)).statusCode).toBe(404);
  expect(
    (await request("PUT", path, body, "fixture-editor", key)).json(),
  ).toEqual(saved);
  expect((await request("GET", receiptPath)).json().result).toEqual(saved);
});
it("refuses a stored section identity mismatch without committing a cue edit", async () => {
  const original = (
    await pool.query(
      "SELECT document FROM v2_authoring.cuesheet_workflows WHERE workspace_id=$1 AND cuesheet_id='test-cue' AND section_id='section-1'",
      [fixture.workspaceId],
    )
  ).rows[0].document;
  await pool.query(
    "UPDATE v2_authoring.cuesheet_workflows SET document=jsonb_set(document,'{sectionId}','\"wrong\"'::jsonb) WHERE workspace_id=$1 AND cuesheet_id='test-cue' AND section_id='section-1'",
    [fixture.workspaceId],
  );
  expect((await request("GET", `${cue()}/workflow`)).statusCode).toBe(503);
  const current = (await request("GET", cue())).json();
  const response = await request("PUT", cue(), {
    expectedRevision: current.cuesheet.revision,
    title: "변경",
    airDate: null,
    items: current.items,
  });
  expect(response.statusCode, response.body).toBe(503);
  expect((await request("GET", cue())).json().cuesheet.revision).toBe(
    current.cuesheet.revision,
  );
  await pool.query(
    "UPDATE v2_authoring.cuesheet_workflows SET document=$2::jsonb WHERE workspace_id=$1 AND cuesheet_id='test-cue' AND section_id='section-1'",
    [fixture.workspaceId, JSON.stringify(original)],
  );
  expect((await request("GET", `${cue()}/workflow`)).statusCode).toBe(200);
});

it("serializes one workflow key across distinct cuesheet targets", async () => {
  const other = `${fixture.base}/cuesheets/other-cue`;
  expect(
    (
      await request("POST", `${fixture.base}/cuesheets`, {
        id: "other-cue",
        title: "다른 회차",
        airDate: null,
      })
    ).statusCode,
  ).toBe(201);
  expect(
    (
      await request("PUT", other, {
        expectedRevision: 1,
        title: "다른 회차",
        airDate: null,
        items: [
          newSection("other-cue", fixture.workspaceId, "section-1", "첫 꼭지"),
        ],
      })
    ).statusCode,
  ).toBe(200);
  const first = (await catalog()).sections[0],
    second = (await request("GET", `${other}/workflow`)).json().sections[0];
  if (!first) throw Error("section missing");
  const key = randomUUID();
  const responses = await Promise.all(
    [
      [cue(), first],
      [other, second],
    ].map(async ([path, section]) =>
      request(
        "PUT",
        `${path}/workflow/section-1/graphics`,
        {
          expectedRevision: 0,
          fingerprint: (section as { fingerprint: string }).fingerprint,
          state: "working",
        },
        "fixture-editor",
        key,
      ),
    ),
  );
  expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  const rows = await pool.query(
    "SELECT count(*)::int AS count FROM v2_authoring.operations WHERE workspace_id=$1 AND action='cuesheet.workflow' AND key=$2",
    [fixture.workspaceId, key],
  );
  expect(rows.rows[0].count).toBe(1);
});
