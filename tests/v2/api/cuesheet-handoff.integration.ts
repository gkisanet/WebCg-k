import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  CuesheetItem,
  WorkflowCatalog,
  WorkflowStage,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import { newSection, newUsage } from "../../../apps/studio/src/services/usage";
import {
  checkCueWorkflowWire,
  cueWorkflowReceiptAction,
  writeCueWorkflowWireCoverage,
} from "../fixtures/cue-workflow-wire-contract";
import { imageFixture } from "./asset-fixtures";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({
  pool,
  assetFiles: new LocalAssetFiles(
    await mkdtemp(join(tmpdir(), "webcg-handoff-")),
  ),
  authenticate: async (token) => {
    if (token === "fixture-designer2")
      return { id: "designer2", label: "디자이너 둘" };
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
  await pool.query(
    "UPDATE v2_authoring.memberships SET job_role='designer' WHERE workspace_id=$1 AND actor_id='other-editor'",
    [fixture.workspaceId],
  );
  await pool.query(
    "INSERT INTO v2_authoring.memberships(workspace_id,actor_id,capabilities,job_role) VALUES($1,'designer2',ARRAY['draft.read','cuesheet.edit'],'designer')",
    [fixture.workspaceId],
  );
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
  writeCueWorkflowWireCoverage("handoff");
  await app.close();
  await pool.end();
});
const endpoint = () => `${cue()}/workflow/section-1/handoff`;
async function handoff(
  action: string,
  extra: object = {},
  token = "fixture-editor",
) {
  const section = (await catalog()).sections[0];
  if (!section) throw Error("missing section");
  return request(
    "PUT",
    endpoint(),
    {
      action,
      expectedRevision: section.handoff?.revision ?? 0,
      fingerprint: section.fingerprint,
      ...extra,
    },
    token,
  );
}
const register = () =>
  handoff("request", {
    body: "이름·직함 자막 의뢰",
    attachments: [],
  });
async function ready() {
  for (const stage of ["request", "graphics", "data", "finish"] as const)
    expect((await step(stage)).statusCode).toBe(200);
}
it("persists request, designer self-claim, pinned submission and approval without an ownership lock", async () => {
  expect((await register()).statusCode).toBe(200);
  expect((await handoff("claim", {}, "fixture-other-editor")).statusCode).toBe(
    200,
  );
  await ready();
  expect((await handoff("submit", {}, "fixture-other-editor")).statusCode).toBe(
    200,
  );
  const section = (await catalog()).sections[0];
  expect(section?.handoff?.assignee?.id).toBe("other-editor");
  expect(section?.handoff?.submission?.actor.label).toBe("이름 other-editor");
  const submissionRevision = section?.handoff?.submission?.revision;
  expect(
    (
      await handoff("review", {
        submissionRevision,
        decision: "approved",
        comment: "방송 문구 확인",
      })
    ).statusCode,
  ).toBe(200);
  const approved = (await catalog()).sections[0];
  expect(approved?.steps.review?.state).toBe("done");
  expect(approved?.steps.review?.fingerprint).toBe(
    approved?.fingerprints.review,
  );
  expect(approved?.handoff?.submission?.items).toHaveLength(2);
  // The assigned designer does not prevent another editor from taking over.
  expect(
    (
      await handoff("request", {
        body: "긴급 의뢰 변경",
        attachments: [],
      })
    ).statusCode,
  ).toBe(200);
  const revised = (await catalog()).sections[0];
  expect(revised?.handoff?.submission?.valid).toBe(false);
  expect(revised?.handoff?.submission?.body).toBe("이름·직함 자막 의뢰");
  expect(revised?.steps.review?.fingerprint).not.toBe(
    revised?.fingerprints.review,
  );
});
it("rejects missing prerequisites, old submission approvals and manual review bypass", async () => {
  expect((await handoff("submit")).statusCode).toBe(422);
  await register();
  expect((await handoff("submit")).statusCode).toBe(409);
  await ready();
  expect((await step("review")).statusCode).toBe(409);
  await handoff("submit");
  const old = (await catalog()).sections[0]?.handoff?.submission?.revision;
  await handoff("submit");
  expect(
    (
      await handoff("review", {
        submissionRevision: old,
        decision: "approved",
        comment: "",
      })
    ).statusCode,
  ).toBe(409);
  const current = (await catalog()).sections[0]?.handoff?.submission?.revision;
  expect(
    (
      await handoff("review", {
        submissionRevision: current,
        decision: "changes",
        comment: "",
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await handoff("review", {
        submissionRevision: current,
        decision: "changes",
        comment: "직함 재확인",
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await handoff("review", {
        submissionRevision: current,
        decision: "approved",
        comment: "",
      })
    ).statusCode,
  ).toBe(409);
  expect((await step("review")).statusCode).toBe(409);
});
it("invalidates a submitted snapshot on content change, revert and stage reopening", async () => {
  await register();
  await ready();
  await handoff("submit");
  const c = (await request("GET", cue())).json(),
    old = structuredClone(c.items);
  c.items[1].data.values["title-field"] = "수정";
  await save(c.items);
  expect((await catalog()).sections[0]?.handoff?.submission?.valid).toBe(false);
  await save(old);
  expect((await catalog()).sections[0]?.handoff?.submission?.valid).toBe(false);
  await ready();
  await handoff("submit");
  await step("data", "working");
  expect((await catalog()).sections[0]?.handoff?.submission?.valid).toBe(false);
});
it("rejects simultaneous request writes, stale request fingerprints and deleted sections without resurrecting data", async () => {
  const s = (await catalog()).sections[0];
  const body = {
    action: "request",
    expectedRevision: 0,
    fingerprint: s?.fingerprint,
    body: "동시 의뢰",
    attachments: [],
  };
  const race = await Promise.all([
    request("PUT", endpoint(), body),
    request(
      "PUT",
      endpoint(),
      { ...body, body: "두 번째" },
      "fixture-other-editor",
    ),
  ]);
  expect(race.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect(
    (
      await request("PUT", `${cue()}/workflow/section-1/graphics`, {
        expectedRevision: 0,
        fingerprint: s?.fingerprint,
        state: "done",
      })
    ).statusCode,
  ).toBe(409);
  const c = (await request("GET", cue())).json();
  await save(c.items.filter((i: CuesheetItem) => i.id !== "section-1"));
  expect((await request("PUT", endpoint(), body)).statusCode).toBe(404);
});
it("validates team image attachments, rejected reporter assignment, and current permissions", async () => {
  const upload = await app.inject({
    method: "POST",
    url: `${fixture.base}/assets/images?name=Reference`,
    headers: {
      authorization: "Bearer fixture-editor",
      "idempotency-key": randomUUID(),
      "content-type": "image/png",
    },
    payload: await imageFixture(),
  });
  expect(upload.statusCode).toBe(201);
  const asset = upload.json();
  const attachments = [{ id: asset.id, revision: asset.revision }];
  expect(
    (
      await handoff("request", {
        body: "첨부 의뢰",
        attachments,
        assigneeId: "viewer",
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await handoff("request", {
        body: "첨부 의뢰",
        attachments,
      })
    ).statusCode,
  ).toBe(200);
  expect((await catalog()).sections[0]?.handoff?.attachments[0]?.name).toBe(
    "Reference",
  );
  await ready();
  await handoff("submit");
  const submitted = (await catalog()).sections[0]?.handoff?.submission
    ?.revision;
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_remove(capabilities,'asset.use') WHERE workspace_id=$1 AND actor_id='other-editor'",
    [fixture.workspaceId],
  );
  expect(
    (
      await handoff(
        "review",
        { submissionRevision: submitted, decision: "approved", comment: "" },
        "fixture-other-editor",
      )
    ).statusCode,
  ).toBe(403);
  const privateUpload = await app.inject({
    method: "POST",
    url: `${fixture.base}/assets/images?name=Private&scope=private`,
    headers: {
      authorization: "Bearer fixture-editor",
      "idempotency-key": randomUUID(),
      "content-type": "image/png",
    },
    payload: await imageFixture(),
  });
  expect(privateUpload.statusCode).toBe(201);
  const privateAsset = privateUpload.json();
  attachments[0] = { id: privateAsset.id, revision: privateAsset.revision };
  expect(
    (
      await handoff("request", {
        body: "비공개 거절",
        attachments,
      })
    ).statusCode,
  ).toBe(422);
  expect(
    (
      await handoff("request", {
        body: "없는 첨부",
        attachments: [{ id: randomUUID(), revision: 1 }],
      })
    ).statusCode,
  ).toBe(422);
  expect(
    (
      await handoff(
        "request",
        { body: "권한 없음", attachments: [] },
        "fixture-viewer",
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request(
        "GET",
        `${fixture.base}/handoff-notifications`,
        undefined,
        "bad-token",
      )
    ).statusCode,
  ).toBe(401);
});
it("recovers a lost response with the identical key and audits only one committed change", async () => {
  const s = (await catalog()).sections[0],
    key = randomUUID();
  const body = {
    action: "request",
    expectedRevision: 0,
    fingerprint: s?.fingerprint,
    body: "한 번만 저장",
    attachments: [],
  };
  const first = await request("PUT", endpoint(), body, "fixture-editor", key);
  expect(first.statusCode).toBe(200);
  expect(
    (await request("PUT", endpoint(), body, "fixture-editor", key)).json(),
  ).toEqual(first.json());
  expect(
    (
      await request(
        "PUT",
        endpoint(),
        { ...body, body: "다른 요청" },
        "fixture-editor",
        key,
      )
    ).statusCode,
  ).toBe(409);
  const audit = await pool.query(
    "SELECT count(*)::int AS count FROM v2_authoring.audit WHERE workspace_id=$1 AND action='cuesheet.handoff'",
    [fixture.workspaceId],
  );
  expect(audit.rows[0].count).toBe(1);
  const copied = await request("POST", `${fixture.base}/cuesheets/copies`, {
    id: "copied-cue",
    sourceId: "test-cue",
    title: "복제 회차",
    airDate: null,
  });
  expect(copied.statusCode).toBe(201);
  expect(
    (
      await request("GET", `${fixture.base}/cuesheets/copied-cue/workflow`)
    ).json().sections[0].handoff,
  ).toBeUndefined();
});

it("broadcasts once to every workspace designer, keeps independent read state, and allows safe self-claim/takeover", async () => {
  const other = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET job_role='designer' WHERE workspace_id=$1",
    [other.workspaceId],
  );
  const section = (await catalog()).sections[0];
  const body = {
    action: "request",
    expectedRevision: 0,
    fingerprint: section?.fingerprint,
    body: "전체 디자이너 의뢰",
    attachments: [],
  };
  const key = randomUUID();
  expect(
    (await request("PUT", endpoint(), body, "fixture-editor", key)).statusCode,
  ).toBe(200);
  expect(
    (await request("PUT", endpoint(), body, "fixture-editor", key)).statusCode,
  ).toBe(200);
  const inbox = async (token: string, base = fixture.base) =>
    (
      await request("GET", `${base}/handoff-notifications`, undefined, token)
    ).json();
  const notices = await inbox("fixture-other-editor");
  expect(notices.items).toHaveLength(1);
  expect((await inbox("fixture-designer2")).items).toHaveLength(1);
  expect((await inbox("fixture-editor")).items).toHaveLength(0);
  expect((await inbox("fixture-viewer")).items).toHaveLength(0);
  expect((await inbox("fixture-other-editor", other.base)).items).toHaveLength(
    0,
  );
  expect((await catalog()).sections[0]?.handoff).toMatchObject({
    assignee: null,
    delivery: { audience: "designers", recipientCount: 2 },
  });
  expect((await handoff("claim")).statusCode).toBe(403);
  const current = (await catalog()).sections[0];
  const claim = {
    action: "claim",
    expectedRevision: current?.handoff?.revision,
    fingerprint: current?.fingerprint,
  };
  const race = await Promise.all([
    request("PUT", endpoint(), claim, "fixture-other-editor"),
    request("PUT", endpoint(), claim, "fixture-designer2"),
  ]);
  expect(race.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect((await handoff("claim", {}, "fixture-designer2")).statusCode).toBe(
    200,
  );
  expect((await catalog()).sections[0]?.handoff?.assignee?.id).toBe(
    "designer2",
  );
  expect(
    (
      await request(
        "PUT",
        `${fixture.base}/handoff-notifications/${notices.items[0].id}/read`,
        {},
        "fixture-designer2",
      )
    ).statusCode,
  ).toBe(404);
  expect(
    (
      await request(
        "PUT",
        `${fixture.base}/handoff-notifications/${notices.items[0].id}/read`,
        {},
        "fixture-other-editor",
      )
    ).statusCode,
  ).toBe(200);
  expect((await inbox("fixture-other-editor")).items[0].read).toBe(true);
  expect((await inbox("fixture-designer2")).items[0].read).toBe(false);
  expect(
    (await handoff("request", { body: "全員に再伝達", attachments: [] }))
      .statusCode,
  ).toBe(200);
  expect((await inbox("fixture-designer2")).items).toHaveLength(2);
  // Membership role changes apply immediately, independent of cached session or notification rows.
  await pool.query(
    "UPDATE v2_authoring.memberships SET job_role='other' WHERE workspace_id=$1 AND actor_id='designer2'",
    [fixture.workspaceId],
  );
  expect((await inbox("fixture-designer2")).items).toHaveLength(0);
  expect((await handoff("claim", {}, "fixture-designer2")).statusCode).toBe(
    403,
  );
  const unread = (
    await request(
      "GET",
      `${fixture.base}/communication/unread`,
      undefined,
      "fixture-other-editor",
    )
  ).json();
  expect(unread.designUnread).toBe(1);
  const c = (await request("GET", cue())).json();
  await save(c.items.filter((i: CuesheetItem) => i.id !== "section-1"));
  expect((await inbox("fixture-other-editor")).items).toHaveLength(0);
});

it("validates handoff receipt audit revision and current caller rights before recovery", async () => {
  const section = (await catalog()).sections[0];
  if (!section) throw Error("section missing");
  const body = {
      action: "request",
      expectedRevision: 0,
      fingerprint: section.fingerprint,
      body: "검사 의뢰",
      attachments: [],
    },
    key = randomUUID();
  const saved = await request("PUT", endpoint(), body, "fixture-editor", key);
  expect(saved.statusCode, saved.body).toBe(200);
  const receipt = `${fixture.base}/operations/cuesheet.handoff/${key}`,
    broken = saved.json();
  const envelope = (
    await pool.query(
      "SELECT result FROM v2_authoring.operations WHERE workspace_id=$1 AND action='cuesheet.handoff' AND key=$2",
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
      "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND action='cuesheet.handoff' AND key=$2",
      [fixture.workspaceId, key, JSON.stringify({ ...envelope, ...patch })],
    );
    expect((await request("GET", receipt)).statusCode).toBe(503);
    expect(
      (await request("PUT", endpoint(), body, "fixture-editor", key))
        .statusCode,
    ).toBe(503);
  }
  await pool.query(
    "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND action='cuesheet.handoff' AND key=$2",
    [fixture.workspaceId, key, JSON.stringify(envelope)],
  );
  broken.sections[0].handoff.revision++;
  await pool.query(
    "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND action='cuesheet.handoff' AND key=$2",
    [fixture.workspaceId, key, JSON.stringify(broken)],
  );
  expect((await request("GET", receipt)).statusCode).toBe(503);
  expect(
    (await request("PUT", endpoint(), body, "fixture-editor", key)).statusCode,
  ).toBe(503);
  await pool.query(
    "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND action='cuesheet.handoff' AND key=$2",
    [fixture.workspaceId, key, saved.body],
  );
  expect((await request("GET", receipt)).json().result).toEqual(saved.json());
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read']::text[] WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  expect((await request("GET", receipt)).statusCode).toBe(403);
});
