import { randomUUID } from "node:crypto";
import {
  type GraphicUsage,
  isNativeMotionPlayoutInput,
  type PlayoutExecutionSession,
  type PlayoutOutputPreparation,
  type PlayoutProject,
  playoutOutputPreparationPayload,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { sha256 } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import {
  type TextDraft,
  textSave,
} from "../../../apps/studio/src/connected/cuesheet/cuesheet-text";
import type { CuesheetRecord } from "../../../apps/studio/src/services/api";
import { newUsage } from "../../../apps/studio/src/services/usage";
import { nativeMotionStepFixture } from "../fixtures/native-motion-step";
import { checkPlayoutSessionWire } from "../fixtures/playout-session-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({ pool, authenticate: fixtureAuthentication });
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
const request = async (
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: object,
  token = "fixture-editor",
  key = randomUUID(),
) => {
  const response = await app.inject({
    method,
    url: fixture.base + path,
    headers: { authorization: `Bearer ${token}`, "idempotency-key": key },
    ...(payload === undefined ? {} : { payload }),
  });
  checkPlayoutSessionWire(method, fixture.base + path, response);
  return response;
};
const read = async () =>
  (await request("GET", "/cuesheets/motion-cue")).json() as CuesheetRecord;
const change = (base: CuesheetRecord, patch: Partial<TextDraft>) => {
  const result = textSave({
    base,
    item: base.items[0] as GraphicUsage,
    values: {},
    ...patch,
  });
  if (!result) throw Error("fixture change missing");
  return result;
};
beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.edit') WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  const { draft, publication } = nativeMotionStepFixture(fixture.workspaceId);
  expect((await request("POST", "/drafts", { draft })).statusCode).toBe(201);
  // This isolated test seed does not enable the product publish endpoint.
  await pool.query(
    `INSERT INTO v2_authoring.publications(workspace_id,graphic_id,revision,source_draft_id,source_draft_revision,actor_id,document) VALUES($1,$2,1,$3,1,'editor',$4::jsonb)`,
    [
      fixture.workspaceId,
      draft.graphicId,
      draft.id,
      JSON.stringify(publication),
    ],
  );
  const item = newUsage(
    "motion-cue",
    fixture.workspaceId,
    publication,
    "motion-item",
    "모션 항목",
  );
  expect(
    (
      await request("POST", "/cuesheets", {
        id: "motion-cue",
        title: "모션 큐시트",
        airDate: null,
      })
    ).statusCode,
  ).toBe(201);
  expect(
    (
      await request("PUT", "/cuesheets/motion-cue", {
        expectedRevision: 1,
        title: "모션 큐시트",
        airDate: null,
        items: [item],
      })
    ).statusCode,
  ).toBe(200);
});
afterAll(async () => {
  await app.close();
  await pool.end();
});
it("persists step-only edits, receipt replay and independent stale text edits in either order", async () => {
  for (const reverse of [false, true]) {
    const base = await read();
    const target = reverse ? "detail" : "hold";
    const step = change(base, { motionStep: target });
    const text = change(base, { values: { headline: `다른 문구 ${reverse}` } });
    const bodies = reverse ? [text, step] : [step, text];
    for (const body of bodies) {
      const key = randomUUID();
      const result = await request(
        "PUT",
        "/cuesheets/motion-cue/items",
        body,
        "fixture-editor",
        key,
      );
      expect(result.statusCode, result.body).toBe(200);
      const replay = await request(
        "PUT",
        "/cuesheets/motion-cue/items",
        body,
        "fixture-editor",
        key,
      );
      expect(replay.statusCode).toBe(200);
      expect(replay.json()).toEqual(result.json());
    }
    const item = (await read()).items[0] as GraphicUsage;
    expect(item.motionStep).toBe(target);
    expect(item.data.values.headline).toBe(`다른 문구 ${reverse}`);
    expect(item.instance.revision).toBe(
      (base.items[0] as GraphicUsage).instance.revision,
    );
  }
});
it("rejects concurrent and ABA start edits while allowing an explicit latest reset", async () => {
  const base = await read();
  expect(
    (
      await request(
        "PUT",
        "/cuesheets/motion-cue/items",
        change(base, { motionStep: "hold" }),
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(
        "PUT",
        "/cuesheets/motion-cue/items",
        change(base, { motionStep: "detail" }),
      )
    ).statusCode,
  ).toBe(409);
  const latest = await read();
  expect(
    (
      await request(
        "PUT",
        "/cuesheets/motion-cue/items",
        change(latest, { motionStep: null }),
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await request(
        "PUT",
        "/cuesheets/motion-cue/items",
        change(base, { motionStep: "detail" }),
      )
    ).statusCode,
  ).toBe(409);
  expect((await read()).items[0]).not.toHaveProperty("motionStep");
});
it("rejects invalid steps and unauthorized writes without changing stored data", async () => {
  const base = await read();
  expect(
    (
      await request(
        "PUT",
        "/cuesheets/motion-cue/items",
        change(base, { motionStep: "missing" }),
      )
    ).statusCode,
  ).toBe(422);
  expect(
    (
      await request(
        "PUT",
        "/cuesheets/motion-cue/items",
        change(base, { motionStep: "hold" }),
        "fixture-viewer",
      )
    ).statusCode,
  ).toBe(403);
  expect(await read()).toEqual(base);
});
it("pins selected start in project creation and sequence duplication without later cue leakage", async () => {
  const base = await read();
  expect(
    (
      await request(
        "PUT",
        "/cuesheets/motion-cue/items",
        change(base, { motionStep: "hold" }),
      )
    ).statusCode,
  ).toBe(200);
  const saved = await read();
  const created = await request("POST", "/playout-projects", {
    id: "motion-project",
    title: "모션 고정본",
    outlet: "1TV",
    cuesheet: { id: "motion-cue", expectedRevision: saved.cuesheet.revision },
    layout: {},
  });
  expect(created.statusCode, created.body).toBe(201);
  const project = created.json().project as PlayoutProject;
  expect(project.source.items[0]).toHaveProperty("motionStep", "hold");
  expect(project.sequences[0]?.blocks[0]?.usage).toHaveProperty(
    "motionStep",
    "hold",
  );
  expect(
    (
      await request(
        "PUT",
        "/cuesheets/motion-cue/items",
        change(saved, { motionStep: "detail" }),
      )
    ).statusCode,
  ).toBe(200);
  const duplicate = await request(
    "POST",
    "/playout-projects/motion-project/commands",
    {
      expectedRevision: project.revision,
      edit: {
        kind: "sequence.duplicate",
        sequenceId: project.sequences[0]?.id,
        title: "모션 복사",
      },
    },
  );
  expect(duplicate.statusCode, duplicate.body).toBe(200);
  for (const sequence of (duplicate.json().project as PlayoutProject).sequences)
    expect(sequence.blocks[0]?.usage).toHaveProperty("motionStep", "hold");
});

it("reviews and applies native start changes with source/project CAS, including default reset", async () => {
  const initial = await read();
  const created = await request("POST", "/playout-projects", {
    id: "review-project",
    title: "모션 단계 비교",
    outlet: "1TV",
    cuesheet: { id: "motion-cue", expectedRevision: initial.cuesheet.revision },
    layout: {},
  });
  expect(created.statusCode, created.body).toBe(201);
  let project = created.json().project as PlayoutProject;
  const sequenceId = project.sequences[0]?.id;
  for (const motionStep of ["hold", null]) {
    const before = await read();
    expect(
      (
        await request(
          "PUT",
          "/cuesheets/motion-cue/items",
          change(before, { motionStep }),
        )
      ).statusCode,
    ).toBe(200);
    const response = await request(
      "GET",
      `/playout-projects/review-project/source-review?sequenceId=${sequenceId}`,
    );
    expect(response.statusCode, response.body).toBe(200);
    const { review, token } =
      response.json() as import("@webcg/contracts").PlayoutSourceReviewResponse;
    const target = review.blocks[0];
    expect(
      target?.rows.find((row) => row.facet.kind === "motionStep"),
    ).toMatchObject({ comparison: "source-only" });
    const applied = await request(
      "POST",
      "/playout-projects/review-project/source-apply",
      {
        sequenceId,
        expectedProjectRevision: project.revision,
        expectedCuesheetRevision: review.cuesheetRevision,
        reviewToken: token,
        blocks: [
          {
            blockId: target?.blockId,
            decisions: [{ facet: { kind: "motionStep" }, choice: "source" }],
          },
        ],
      },
    );
    expect(applied.statusCode, applied.body).toBe(200);
    project = (await request("GET", "/playout-projects/review-project")).json()
      .project;
    const usage = project.sequences[0]?.blocks[0]?.usage;
    if (!usage || "kind" in usage) throw Error("fixture usage missing");
    expect(usage.motionStep).toBe(motionStep ?? undefined);
  }
});

async function motionProject() {
  const source = await read();
  const response = await request("POST", "/playout-projects", {
    id: "step-project",
    title: "프로젝트 단계 편집",
    outlet: "1TV",
    cuesheet: { id: "motion-cue", expectedRevision: source.cuesheet.revision },
    layout: {},
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json().project as PlayoutProject;
}
const projectPath = "/playout-projects/step-project";
const loadMotionProject = async () =>
  (await request("GET", projectPath)).json().project as PlayoutProject;
const firstSequence = (project: PlayoutProject) => {
  const sequence = project.sequences[0];
  if (!sequence) throw Error("fixture sequence missing");
  return sequence;
};
it("edits project native starts with revision CAS, receipt replay and source/data isolation", async () => {
  const project = await motionProject(),
    sequence = firstSequence(project),
    block = sequence.blocks[0];
  if (!block || "kind" in block.usage) throw Error("fixture block missing");
  const source = await read();
  const body = {
    expectedRevision: project.revision,
    edit: {
      kind: "block.motion-step",
      sequenceId: sequence.id,
      blockId: block.id,
      motionStep: "hold",
    },
  };
  const key = randomUUID();
  const saved = await request(
    "POST",
    `${projectPath}/commands`,
    body,
    "fixture-editor",
    key,
  );
  expect(saved.statusCode, saved.body).toBe(200);
  const replay = await request(
    "POST",
    `${projectPath}/commands`,
    body,
    "fixture-editor",
    key,
  );
  expect(replay.json()).toEqual(saved.json());
  expect(
    (
      await request("POST", `${projectPath}/commands`, {
        ...body,
        edit: { ...body.edit, motionStep: "detail" },
      })
    ).statusCode,
  ).toBe(409);
  const current = await loadMotionProject();
  const usage = firstSequence(current).blocks[0]?.usage;
  expect(usage).toMatchObject({
    motionStep: "hold",
    data: block.usage.data,
    instance: block.usage.instance,
  });
  expect(await read()).toEqual(source);
  const comparison = await request(
    "GET",
    `${projectPath}/source-review?sequenceId=${sequence.id}`,
  );
  expect(comparison.statusCode).toBe(200);
  expect(
    comparison
      .json()
      .review.blocks[0].rows.find(
        (row: { facet: { kind: string } }) => row.facet.kind === "motionStep",
      ).comparison,
  ).toBe("project-only");
  const reset = await request("POST", `${projectPath}/commands`, {
    ...body,
    expectedRevision: current.revision,
    edit: { ...body.edit, motionStep: null },
  });
  expect(reset.statusCode, reset.body).toBe(200);
  expect(
    firstSequence(await loadMotionProject()).blocks[0]?.usage,
  ).not.toHaveProperty("motionStep");
});
it("rejects invalid steps, missing values and read-only project writes without persisting changes", async () => {
  const project = await motionProject(),
    sequence = firstSequence(project);
  const edit = {
    kind: "block.motion-step",
    sequenceId: sequence.id,
    blockId: sequence.blocks[0]?.id,
  };
  expect(
    (
      await request("POST", `${projectPath}/commands`, {
        expectedRevision: project.revision,
        edit: { ...edit, motionStep: "unknown" },
      })
    ).statusCode,
  ).toBe(422);
  expect(
    (
      await request("POST", `${projectPath}/commands`, {
        expectedRevision: project.revision,
        edit,
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await request(
        "POST",
        `${projectPath}/commands`,
        {
          expectedRevision: project.revision,
          edit: { ...edit, motionStep: "hold" },
        },
        "fixture-viewer",
      )
    ).statusCode,
  ).toBe(403);
  expect(await loadMotionProject()).toEqual(project);
});
it("binds urgent start overrides/reset into the review token and preserves source inheritance", async () => {
  const base = await read();
  expect(
    (
      await request(
        "PUT",
        "/cuesheets/motion-cue/items",
        change(base, { motionStep: "hold" }),
      )
    ).statusCode,
  ).toBe(200);
  const project = await motionProject(),
    sequence = firstSequence(project);
  const before = await read();
  const original = before.items[0] as GraphicUsage;
  const addedSource = {
    ...structuredClone(original),
    id: "new-urgent-source",
    revision: 1,
    instance: { ...original.instance, id: "new-urgent-instance", revision: 1 },
  };
  expect(
    (
      await request("PUT", "/cuesheets/motion-cue", {
        expectedRevision: before.cuesheet.revision,
        title: before.cuesheet.title,
        airDate: null,
        items: [...before.items, addedSource],
      })
    ).statusCode,
  ).toBe(200);
  const cue = await read();
  const item = cue.items[1] as GraphicUsage;
  const proposal = {
    expectedRevision: project.revision,
    sequenceId: sequence.id,
    source: {
      kind: "cue",
      sourceItemId: item.id,
      expectedCuesheetRevision: cue.cuesheet.revision,
      expectedItemRevision: item.revision,
    },
    placement: { afterBlockId: null, parentBlockId: null, trackId: null },
  };
  const inherited = await request(
    "POST",
    `${projectPath}/urgent-preview`,
    proposal,
  );
  expect(inherited.statusCode, inherited.body).toBe(200);
  expect(inherited.json().usage.motionStep).toBe("hold");
  const preview = await request("POST", `${projectPath}/urgent-preview`, {
    ...proposal,
    inputs: { motionStep: null },
  });
  expect(preview.statusCode, preview.body).toBe(200);
  expect(preview.json().usage).not.toHaveProperty("motionStep");
  const overridden = await request("POST", `${projectPath}/urgent-preview`, {
    ...proposal,
    inputs: { motionStep: "detail" },
  });
  expect(overridden.statusCode, overridden.body).toBe(200);
  expect(overridden.json().usage.motionStep).toBe("detail");
  expect(
    (
      await request("POST", `${projectPath}/urgent-add`, {
        ...proposal,
        inputs: { motionStep: "detail" },
        reviewToken: preview.json().reviewToken,
      })
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await request("POST", `${projectPath}/urgent-preview`, {
        ...proposal,
        inputs: { motionStep: "missing" },
      })
    ).statusCode,
  ).toBe(422);
  const added = await request("POST", `${projectPath}/urgent-add`, {
    ...proposal,
    inputs: { motionStep: "detail" },
    reviewToken: overridden.json().reviewToken,
  });
  expect(added.statusCode, added.body).toBe(200);
  expect(
    firstSequence(added.json().project).blocks.find(
      (b) => b.id === added.json().entryId,
    )?.usage,
  ).toHaveProperty("motionStep", "detail");
  expect(await read()).toEqual(cue);
});
it("edits an urgent waiting start and requires a fresh placement token before preserving it in the timeline", async () => {
  let project = await motionProject();
  const sequence = firstSequence(project),
    item = (await read()).items[0] as GraphicUsage;
  const body = {
    expectedRevision: project.revision,
    sequenceId: sequence.id,
    source: { kind: "publication", definitionRef: item.instance.definitionRef },
    placement: {
      afterBlockId: null,
      parentBlockId: null,
      trackId: "missing-track",
    },
    inputs: { motionStep: "hold" },
  };
  const preview = await request("POST", `${projectPath}/urgent-preview`, body);
  expect(preview.statusCode, preview.body).toBe(200);
  expect(preview.json().proposal.kind).toBe("waiting");
  const added = await request("POST", `${projectPath}/urgent-add`, {
    ...body,
    reviewToken: preview.json().reviewToken,
  });
  expect(added.statusCode, added.body).toBe(200);
  project = added.json().project;
  const waitingId = added.json().entryId as string;
  const placement = { afterBlockId: null, parentBlockId: null, trackId: null };
  const before = firstSequence(project).waiting?.[0];
  const reviewed = await request("POST", `${projectPath}/urgent-preview`, {
    expectedRevision: project.revision,
    sequenceId: sequence.id,
    source: { kind: "waiting", waitingId },
    placement,
  });
  expect(reviewed.statusCode, reviewed.body).toBe(200);
  const edited = await request("POST", `${projectPath}/commands`, {
    expectedRevision: project.revision,
    edit: {
      kind: "waiting.motion-step",
      sequenceId: sequence.id,
      waitingId,
      motionStep: "detail",
    },
  });
  expect(edited.statusCode, edited.body).toBe(200);
  project = edited.json().project;
  const after = firstSequence(project).waiting?.[0];
  if (!before || "kind" in before.usage)
    throw Error("fixture native waiting missing");
  expect(after?.usage).toMatchObject({
    motionStep: "detail",
    data: before.usage.data,
    instance: before.usage.instance,
  });
  const place = {
    expectedRevision: project.revision,
    sequenceId: sequence.id,
    waitingId,
    placement,
  };
  expect(
    (
      await request("POST", `${projectPath}/waiting-place`, {
        ...place,
        reviewToken: reviewed.json().reviewToken,
      })
    ).statusCode,
  ).toBe(409);
  const fresh = await request("POST", `${projectPath}/urgent-preview`, {
    expectedRevision: project.revision,
    sequenceId: sequence.id,
    source: { kind: "waiting", waitingId },
    placement,
  });
  const placed = await request("POST", `${projectPath}/waiting-place`, {
    ...place,
    reviewToken: fresh.json().reviewToken,
  });
  expect(placed.statusCode, placed.body).toBe(200);
  expect(
    firstSequence(placed.json().project).blocks.find((b) => b.id === waitingId)
      ?.usage,
  ).toEqual(after?.usage);
});

it("stores immutable HD/UHD motion session candidates and replays receipts without editing source or project", async () => {
  const source = await read();
  expect(
    (
      await request(
        "PUT",
        "/cuesheets/motion-cue/items",
        change(source, { motionStep: "hold" }),
      )
    ).statusCode,
  ).toBe(200);
  const project = await motionProject();
  const sequence = project.sequences[0];
  const block = sequence?.blocks[0];
  if (!sequence || !block) throw Error("fixture block missing");
  const body = {
    expectedRevision: project.revision,
    sequenceId: sequence.id,
    blockId: block.id,
    profile: "hd",
  };
  for (const profile of ["hd", "uhd"]) {
    const key = randomUUID();
    const payload = { ...body, profile };
    const response = await request(
      "POST",
      `${projectPath}/output-preparations`,
      payload,
      "fixture-editor",
      key,
    );
    expect(response.statusCode, response.body).toBe(201);
    const preparation = response.json().preparation as PlayoutOutputPreparation;
    const input = preparation.candidate.layers[0]?.input;
    if (!input || !isNativeMotionPlayoutInput(input))
      throw Error("motion candidate missing");
    expect(input.step).toBe("hold");
    expect(input.publication).toEqual(
      (block.usage as GraphicUsage).instance.definitionRef,
    );
    expect(input.program.motion.steps.map((step) => step.id)).toEqual([
      "intro",
      "hold",
      "detail",
    ]);
    expect(input.output.width).toBe(profile === "hd" ? 1920 : 3840);
    expect(preparation.digest).toBe(
      sha256(Buffer.from(playoutOutputPreparationPayload(preparation))),
    );
    const replay = await request(
      "POST",
      `${projectPath}/output-preparations`,
      payload,
      "fixture-editor",
      key,
    );
    expect(replay.statusCode, replay.body).toBe(201);
    expect(replay.json()).toEqual(response.json());
    const reopened = await request(
      "GET",
      `${projectPath}/output-preparations/${preparation.id}`,
      undefined,
      "fixture-viewer",
    );
    expect(reopened.statusCode, reopened.body).toBe(200);
    expect(reopened.json()).toEqual(response.json());
  }
  expect(
    (
      await request(
        "POST",
        `${projectPath}/output-preparations`,
        body,
        "fixture-viewer",
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await request("POST", `${projectPath}/output-preparations`, {
        ...body,
        expectedRevision: 99,
      })
    ).statusCode,
  ).toBe(409);
  expect(await loadMotionProject()).toEqual(project);
  const counts = await pool.query(
    "SELECT count(*)::int AS count FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  expect(counts.rows[0]?.count).toBe(0);
});

async function motionRehearsal(nativeMotion: boolean) {
  const project = await motionProject();
  const sequence = project.sequences[0];
  const block = sequence?.blocks[0];
  if (!sequence || !block) throw Error("fixture block missing");
  const prepared = await request("POST", `${projectPath}/output-preparations`, {
    expectedRevision: project.revision,
    sequenceId: sequence.id,
    blockId: block.id,
    profile: "hd",
  });
  expect(prepared.statusCode, prepared.body).toBe(201);
  const preparation = prepared.json().preparation as PlayoutOutputPreparation;
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.rehearse') WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  const created = await request("POST", `${projectPath}/sessions`, {
    expectedRevision: project.revision,
    profile: "hd",
  });
  expect(created.statusCode, created.body).toBe(201);
  let session = created.json().session as PlayoutExecutionSession;
  const path = `${projectPath}/sessions/${session.identity.sessionId}`;
  const joined = await request("POST", `${path}/lease`, {
    kind: "join",
    controllerId: "motion-controller",
  });
  expect(joined.statusCode, joined.body).toBe(200);
  session = joined.json().session;
  const bootstrap = await request("POST", `${path}/renderer-bootstrap`, {
    controllerId: "motion-controller",
    epoch: session.lease.epoch,
  });
  expect(bootstrap.statusCode, bootstrap.body).toBe(200);
  const bootId = randomUUID();
  const redeemed = await app.inject({
    method: "POST",
    url: "/api/v2/playout-renderer/redeem",
    payload: {
      bootstrapToken: bootstrap.json().bootstrapToken,
      bootId,
      nativeMotion,
    },
  });
  expect(redeemed.statusCode, redeemed.body).toBe(200);
  session = redeemed.json().session;
  const restored = await app.inject({
    method: "POST",
    url: "/api/v2/playout-renderer/applied",
    headers: { authorization: `Bearer ${redeemed.json().rendererToken}` },
    payload: {
      kind: "restore",
      bootId,
      generation: session.renderer?.generation,
      sequence: session.progress,
      snapshotHash: session.observed.hash,
    },
  });
  expect(restored.statusCode, restored.body).toBe(200);
  session = restored.json().session;
  return {
    project,
    sequence,
    block,
    preparation,
    session,
    path,
    bootId,
    rendererToken: redeemed.json().rendererToken as string,
  };
}

it("refuses motion TAKE before renderer lifecycle acceptance without creating a command or changing observed state", async () => {
  const { block, preparation, session, path } = await motionRehearsal(false);
  const response = await request("POST", `${path}/commands`, {
    controllerId: "motion-controller",
    epoch: session.lease.epoch,
    expectedProgress: session.progress,
    expectedObservedHash: session.observed.hash,
    expiresAtMs: Date.now() + 20000,
    command: {
      kind: "take",
      preparationId: preparation.id,
      targetBlockId: block.id,
      digest: preparation.digest,
    },
  });
  expect(response.statusCode, response.body).toBe(422);
  expect(response.json().error.code).toBe(
    "native_motion_execution_unsupported",
  );
  const after = (await request("GET", path)).json()
    .session as PlayoutExecutionSession;
  expect(after.observed).toEqual(session.observed);
  expect(after.desired).toEqual(session.desired);
  expect(after.pendingCommandId).toBeNull();
  expect(after.sequence).toBe(0);
  const counts = await pool.query(
    "SELECT count(*)::int AS count FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  expect(counts.rows[0]?.count).toBe(0);
  const cut = await request("POST", `${path}/commands`, {
    controllerId: "motion-controller",
    epoch: session.lease.epoch,
    expectedProgress: session.progress,
    expectedObservedHash: session.observed.hash,
    expiresAtMs: Date.now() + 20000,
    command: { kind: "cut" },
  });
  expect(cut.statusCode, cut.body).toBe(202);
  expect(cut.json().command.snapshot.layers).toEqual([]);
});

it("records actual motion positions, blocks playing NEXT, preserves UPDATE time and permits mid-step OUT", async () => {
  const f = await motionRehearsal(true);
  let session = f.session;
  const action = async (command: object) =>
    request("POST", `${f.path}/commands`, {
      controllerId: "motion-controller",
      epoch: session.lease.epoch,
      expectedProgress: session.progress,
      expectedObservedHash: session.observed.hash,
      expiresAtMs: Date.now() + 20000,
      command,
    });
  const report = async (
    route: string,
    command: import("@webcg/contracts").PlayoutExecutionCommand,
    motion?: object[],
  ) =>
    app.inject({
      method: "POST",
      url: `/api/v2/playout-renderer/${route}`,
      headers: { authorization: `Bearer ${f.rendererToken}` },
      payload: {
        bootId: f.bootId,
        generation: session.renderer?.generation,
        commandId: command.id,
        sequence: command.sequence,
        snapshotHash: command.snapshotHash,
        ...(route === "applied"
          ? { kind: "command", ...(motion ? { motion } : {}) }
          : {}),
      },
    });
  const take = await action({
    kind: "take",
    preparationId: f.preparation.id,
    digest: f.preparation.digest,
  });
  expect(take.statusCode, take.body).toBe(202);
  const command = take.json().command;
  expect(take.json().session.observed.snapshot.layers).toEqual([]);
  expect((await report("ready", command)).statusCode).toBe(200);
  expect((await report("applied", command)).statusCode).toBe(422);
  expect(
    (
      await report("applied", command, [
        { blockId: f.block.id, step: "intro", timeMs: 301, playing: false },
      ])
    ).statusCode,
  ).toBe(422);
  const applied = await report("applied", command, [
    { blockId: f.block.id, step: "intro", timeMs: 150, playing: true },
  ]);
  expect(applied.statusCode, applied.body).toBe(200);
  session = applied.json().session;
  expect(session.observed.motion?.[0]).toMatchObject({
    step: "intro",
    timeMs: 150,
    playing: true,
  });
  const stale = await request("POST", `${f.path}/commands`, {
    controllerId: "motion-controller",
    epoch: session.lease.epoch,
    expectedProgress: session.progress,
    expectedObservedHash: "0".repeat(64),
    expiresAtMs: Date.now() + 20000,
    command: { kind: "out", blockId: f.block.id },
  });
  expect(stale.statusCode, stale.body).toBe(409);
  expect(stale.json().error.code).toBe("playout_progress_conflict");
  const blockedNext = await action({
    kind: "next",
    blockId: f.block.id,
    expectedStep: "intro",
  });
  expect(blockedNext.statusCode, blockedNext.body).toBe(409);
  expect(
    (
      await report("applied", command, [
        { blockId: f.block.id, step: "intro", timeMs: 100, playing: true },
      ])
    ).statusCode,
  ).toBe(422);
  const edited = await request("POST", `${projectPath}/commands`, {
    expectedRevision: f.project.revision,
    edit: {
      kind: "block.motion-step",
      sequenceId: f.sequence.id,
      blockId: f.block.id,
      motionStep: "detail",
    },
  });
  expect(edited.statusCode, edited.body).toBe(200);
  const prepared = await request("POST", `${projectPath}/output-preparations`, {
    expectedRevision: edited.json().project.revision,
    sequenceId: f.sequence.id,
    blockId: f.block.id,
    profile: "hd",
  });
  expect(prepared.statusCode, prepared.body).toBe(201);
  const updated = await action({
    kind: "update",
    preparationId: prepared.json().preparation.id,
    digest: prepared.json().preparation.digest,
    targetBlockId: f.block.id,
  });
  expect(updated.statusCode, updated.body).toBe(202);
  const update = updated.json().command;
  expect(update.snapshot.layers[0].input.step).toBe("intro");
  expect((await report("ready", update)).statusCode).toBe(200);
  const updatedFrame = await report("applied", update, [
    { blockId: f.block.id, step: "intro", timeMs: 200, playing: true },
  ]);
  expect(updatedFrame.statusCode, updatedFrame.body).toBe(200);
  session = updatedFrame.json().session;
  const out = await action({ kind: "out", blockId: f.block.id });
  expect(out.statusCode, out.body).toBe(202);
  expect((await report("ready", out.json().command)).statusCode).toBe(200);
  const ended = await report("applied", out.json().command, []);
  expect(ended.statusCode, ended.body).toBe(200);
  expect(ended.json().session.observed.snapshot.layers).toEqual([]);
  expect(ended.json().session.observed.motion).toBeUndefined();
});

it("permits playing NEXT when interruptPlaying is set while keeping default NEXT blocked", async () => {
  const f = await motionRehearsal(true);
  let session = f.session;
  const action = async (command: object) =>
    request("POST", `${f.path}/commands`, {
      controllerId: "motion-controller",
      epoch: session.lease.epoch,
      expectedProgress: session.progress,
      expectedObservedHash: session.observed.hash,
      expiresAtMs: Date.now() + 20000,
      command,
    });
  const take = await action({
    kind: "take",
    preparationId: f.preparation.id,
    digest: f.preparation.digest,
  });
  expect(take.statusCode).toBe(202);
  const cmd1 = take.json().command;
  await app.inject({
    method: "POST",
    url: "/api/v2/playout-renderer/ready",
    headers: { authorization: `Bearer ${f.rendererToken}` },
    payload: {
      bootId: f.bootId,
      generation: session.renderer?.generation,
      commandId: cmd1.id,
      sequence: cmd1.sequence,
      snapshotHash: cmd1.snapshotHash,
    },
  });
  const applied = await app.inject({
    method: "POST",
    url: "/api/v2/playout-renderer/applied",
    headers: { authorization: `Bearer ${f.rendererToken}` },
    payload: {
      kind: "command",
      bootId: f.bootId,
      generation: session.renderer?.generation,
      commandId: cmd1.id,
      sequence: cmd1.sequence,
      snapshotHash: cmd1.snapshotHash,
      motion: [
        { blockId: f.block.id, step: "intro", timeMs: 120, playing: true },
      ],
    },
  });
  expect(applied.statusCode).toBe(200);
  session = applied.json().session;

  const blocked = await action({
    kind: "next",
    blockId: f.block.id,
    expectedStep: "intro",
  });
  expect(blocked.statusCode).toBe(409);

  const interrupted = await action({
    kind: "next",
    blockId: f.block.id,
    expectedStep: "intro",
    interruptPlaying: true,
  });
  expect(interrupted.statusCode, interrupted.body).toBe(202);
  expect(interrupted.json().command.snapshot.layers[0].input.step).toBe("hold");
});
