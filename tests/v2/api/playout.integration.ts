import { randomUUID } from "node:crypto";
import type { PlayoutEdit, PlayoutProject } from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import {
  removeTimelineGap,
  timelineGaps,
} from "../../../apps/studio/src/features/playout/timeline-editing";
import { newSection, newUsage } from "../../../apps/studio/src/services/usage";
import {
  checkContextProjectWire,
  writeContextProjectWireCoverage,
} from "../fixtures/context-project-wire-contract";
import { htmlTransitionFixture } from "../fixtures/html-transitions";
import { nativePlayoutUsage } from "../helpers/native-playout";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  fixtureHtmlValidator,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({
  htmlValidator: fixtureHtmlValidator,
  pool,
  authenticate: fixtureAuthentication,
});
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
const request = async (
  method: "GET" | "POST" | "PUT",
  path: string,
  body?: unknown,
  token = "fixture-editor",
  key = randomUUID(),
) => {
  const response = await app.inject({
    method,
    url: fixture.base + path,
    headers: { authorization: `Bearer ${token}`, "idempotency-key": key },
    ...(body ? { payload: body } : {}),
  });
  checkContextProjectWire(method, fixture.base + path, response);
  return response;
};
const createBody = () => ({
  id: "project",
  title: "첫 리허설",
  outlet: "1TV",
  cuesheet: { id: "cue", expectedRevision: 2 },
  layout: {},
});
const create = async () => {
  const r = await request("POST", "/playout-projects", createBody());
  expect(r.statusCode).toBe(201);
  const project = r.json().project as PlayoutProject;
  expect(project.sequences).toHaveLength(1);
  expect(project.sequences[0]?.title).toBe(project.title);
  for (const block of project.sequences[0]?.blocks ?? []) {
    const source = project.source.items.find(
      (item) => item.id === block.sourceItemId,
    );
    expect(source).toBeDefined();
    expect(block.sourceCheckpoint).toEqual({
      schemaVersion: 1,
      origin: {
        workspaceId: project.workspaceId,
        cuesheetId: project.source.cuesheetId,
        sourceItemId: block.sourceItemId,
      },
      seed: {
        cuesheetRevision: project.source.revision,
        itemRevision: source?.revision,
      },
      acknowledgements: [],
    });
  }
  return project;
};
const edit = (
  p: PlayoutProject,
  change: PlayoutEdit["edit"],
  key = randomUUID(),
  token = "fixture-editor",
) =>
  request(
    "POST",
    `/playout-projects/${p.id}/commands`,
    { expectedRevision: p.revision, edit: change },
    token,
    key,
  );
beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.edit') WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  await request("POST", "/drafts", { draft: fixture.draft });
  const published = await request(
    "POST",
    `/drafts/${fixture.draft.id}/publish`,
    { expectedRevision: 1 },
  );
  expect(published.statusCode).toBe(201);
  const pub = published.json().publication;
  await request("POST", "/cuesheets", {
    id: "cue",
    title: "보도 큐시트",
    airDate: null,
  });
  const parent = newUsage(
    "cue",
    fixture.workspaceId,
    pub,
    "hold",
    "유지 그래픽",
  );
  parent.data.values["title-field"] = "기본 문구";
  const child = {
    ...structuredClone(parent),
    id: "child",
    title: "첫 항목",
    parentId: "hold",
  };
  const second = {
    ...structuredClone(child),
    id: "second",
    title: "다음 항목",
  };
  expect(
    (
      await request("PUT", "/cuesheets/cue", {
        expectedRevision: 1,
        title: "보도 큐시트",
        airDate: null,
        items: [
          newSection("cue", fixture.workspaceId, "section", "첫 꼭지"),
          parent,
          child,
          second,
        ],
      })
    ).statusCode,
  ).toBe(200);
});
afterAll(async () => {
  writeContextProjectWireCoverage("projects");
  await app.close();
  await pool.end();
});
describe("playout preparation API", () => {
  it("removes selected empty space with batch placement, replay/revision protection and reversible geometry without deleting graphics", async () => {
    let project = await create();
    const sequence = project.sequences[0];
    const [parent, first, second] = sequence?.blocks ?? [];
    if (!sequence || !parent || !first || !second) throw Error("fixture");
    const before = structuredClone(sequence);
    const gap = timelineGaps(sequence).find(
      (item) => item.trackId === first.trackId,
    );
    if (!gap) throw Error("fixture gap");
    const placements = removeTimelineGap(sequence, gap);
    const body = {
      kind: "blocks.place" as const,
      sequenceId: sequence.id,
      placements,
    };
    expect(
      (await edit(project, body, randomUUID(), "fixture-viewer")).statusCode,
    ).toBe(403);
    const key = randomUUID();
    const response = await edit(project, body, key);
    expect(response.statusCode, response.body).toBe(200);
    expect((await edit(project, body, key)).json()).toEqual(response.json());
    expect((await edit(project, body)).statusCode).toBe(409);
    project = response.json().project;
    const after = project.sequences[0];
    expect(after?.blocks.map((block) => block.id)).toEqual(
      before.blocks.map((block) => block.id),
    );
    expect(after?.blocks.find((block) => block.id === second.id)?.startGu).toBe(
      first.startGu + first.widthGu,
    );
    expect(
      after?.blocks.map((block) => [
        block.widthGu,
        block.usage,
        block.transitions,
      ]),
    ).toEqual(
      before.blocks.map((block) => [
        block.widthGu,
        block.usage,
        block.transitions,
      ]),
    );
    const undone = await edit(project, {
      kind: "blocks.place",
      sequenceId: sequence.id,
      placements: before.blocks
        .filter((block) => placements.some((p) => p.blockId === block.id))
        .map((block) => ({
          blockId: block.id,
          startGu: block.startGu,
          widthGu: block.widthGu,
          trackId: block.trackId,
        })),
    });
    expect(undone.statusCode, undone.body).toBe(200);
    expect(
      undone
        .json()
        .project.sequences[0].blocks.map(
          (block: { startGu: number }) => block.startGu,
        ),
    ).toEqual(before.blocks.map((block) => block.startGu));
    const redone = await edit(undone.json().project, body);
    expect(redone.statusCode, redone.body).toBe(200);
    expect(
      redone
        .json()
        .project.sequences[0].blocks.map(
          (block: { startGu: number }) => block.startGu,
        ),
    ).toEqual(after?.blocks.map((block) => block.startGu));
  });
  it("adds tracks idempotently and enforces locks across direct, branch, destination and undo edits", async () => {
    let project = await create();
    const sequence = project.sequences[0],
      parent = sequence?.blocks.find((b) => !b.parentBlockId),
      child = sequence?.blocks.find((b) => !!b.parentBlockId);
    if (!sequence || !parent || !child) throw Error("fixture");
    const add = { kind: "track.add" as const, sequenceId: sequence.id },
      key = randomUUID();
    expect(
      (await edit(project, add, randomUUID(), "fixture-viewer")).statusCode,
    ).toBe(403);
    const added = await edit(project, add, key);
    expect(added.statusCode, added.body).toBe(200);
    expect((await edit(project, add, key)).json()).toEqual(added.json());
    expect(
      (await request("GET", `/operations/playout.edit/${key}`)).json().result,
    ).toEqual(added.json());
    expect((await edit(project, add)).statusCode).toBe(409);
    project = added.json().project;
    expect(project.sequences[0]?.tracks).toHaveLength(
      sequence.tracks.length + 1,
    );
    expect(project.sequences[0]?.blocks).toEqual(sequence.blocks);
    const locked = await edit(project, {
      kind: "track.lock",
      sequenceId: sequence.id,
      trackId: child.trackId,
      locked: true,
    });
    project = locked.json().project;
    const before = structuredClone(project);
    const changes: PlayoutEdit["edit"][] = [
      {
        kind: "block.place",
        sequenceId: sequence.id,
        blockId: child.id,
        startGu: child.startGu,
        widthGu: child.widthGu,
        trackId: child.trackId,
      },
      { kind: "blocks.delete", sequenceId: sequence.id, blockIds: [parent.id] },
      {
        kind: "blocks.duplicate",
        sequenceId: sequence.id,
        blockIds: [parent.id],
      },
      {
        kind: "block.transitions",
        sequenceId: sequence.id,
        blockId: child.id,
        transitions: { in: { kind: "cut" }, out: { kind: "cut" } },
      },
      {
        kind: "block.text",
        sequenceId: sequence.id,
        blockId: child.id,
        fieldId: "headline",
        value: "잠금 우회",
      },
    ];
    for (const change of changes) {
      const rejected = await edit(project, change);
      expect(rejected.statusCode, rejected.body).toBe(422);
      expect(rejected.json().error.code).toBe("timeline_track_locked");
    }
    expect(
      (await request("GET", `/playout-projects/${project.id}`)).json().project,
    ).toEqual(before);
    const hidden = await edit(project, {
      kind: "track.visibility",
      sequenceId: sequence.id,
      trackId: child.trackId,
      hidden: true,
    });
    expect(hidden.statusCode, hidden.body).toBe(200);
    project = hidden.json().project;
    expect(project.sequences[0]?.blocks).toEqual(sequence.blocks);
    const unlocked = await edit(project, {
      kind: "track.lock",
      sequenceId: sequence.id,
      trackId: child.trackId,
      locked: false,
    });
    expect(unlocked.statusCode).toBe(200);
    project = unlocked.json().project;
    const deleteKey = randomUUID();
    const removed = await edit(
      project,
      { kind: "blocks.delete", sequenceId: sequence.id, blockIds: [parent.id] },
      deleteKey,
    );
    expect(removed.statusCode, removed.body).toBe(200);
    project = removed.json().project;
    project = (
      await edit(project, {
        kind: "track.lock",
        sequenceId: sequence.id,
        trackId: child.trackId,
        locked: true,
      })
    ).json().project;
    const restored = await edit(project, {
      kind: "blocks.revert",
      sequenceId: sequence.id,
      operationKey: deleteKey,
    });
    expect(restored.statusCode, restored.body).toBe(422);
    expect(restored.json().error.code).toBe("timeline_track_locked");
    while ((project.sequences[0]?.tracks.length ?? 0) < 16)
      project = (await edit(project, add)).json().project;
    expect((await edit(project, add)).statusCode).toBe(422);
  });
  it("duplicates/deletes branches with scoped server-recorded undo, replay and revision fencing", async () => {
    const original = await create();
    const sequence = original.sequences[0],
      parent = sequence?.blocks.find((b) => !b.parentBlockId);
    if (!sequence || !parent) throw Error("fixture");
    const key = randomUUID();
    const command = {
      kind: "blocks.duplicate" as const,
      sequenceId: sequence.id,
      blockIds: [parent.id],
    };
    const response = await edit(original, command, key);
    expect(response.statusCode, response.body).toBe(200);
    let project = response.json().project as PlayoutProject;
    expect((await edit(original, command, key)).json()).toEqual(
      response.json(),
    );
    expect((await edit(original, command)).statusCode).toBe(409);
    const additions =
      project.sequences[0]?.blocks.filter(
        (b) => !sequence.blocks.some((old) => old.id === b.id),
      ) ?? [];
    expect(additions).toHaveLength(3);
    expect(additions.every((b) => b.sourceOrigin?.kind === "publication")).toBe(
      true,
    );
    const revert = {
      kind: "blocks.revert" as const,
      sequenceId: sequence.id,
      operationKey: key,
    };
    expect(
      (await edit(project, revert, randomUUID(), "fixture-viewer")).statusCode,
    ).toBe(403);
    expect(
      (await edit(project, { ...revert, operationKey: randomUUID() }))
        .statusCode,
    ).toBe(409);
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.edit') WHERE workspace_id=$1 AND actor_id='other-editor'",
      [fixture.workspaceId],
    );
    expect(
      (await edit(project, revert, randomUUID(), "fixture-other-editor"))
        .statusCode,
    ).toBe(409);
    const undone = await edit(project, revert);
    expect(undone.statusCode, undone.body).toBe(200);
    project = undone.json().project;
    expect(project.sequences[0]?.blocks).toEqual(sequence.blocks);
    const deletionKey = randomUUID();
    const deleted = await edit(
      project,
      { kind: "blocks.delete", sequenceId: sequence.id, blockIds: [parent.id] },
      deletionKey,
    );
    expect(deleted.statusCode, deleted.body).toBe(200);
    project = deleted.json().project;
    expect(project.sequences[0]?.blocks).toHaveLength(0);
    const restored = await edit(project, {
      ...revert,
      operationKey: deletionKey,
    });
    expect(restored.statusCode, restored.body).toBe(200);
    expect(
      restored
        .json()
        .project.sequences[0].blocks.map((b: { id: string }) => b.id),
    ).toEqual(sequence.blocks.map((b) => b.id));
    expect(
      (await request("GET", "/cuesheets/cue")).json().cuesheet.revision,
    ).toBe(2);
  });
  it("defaults new blocks to FADE and validates declared HTML motion direction on save", async () => {
    const initial = await create();
    expect(
      initial.sequences[0]?.blocks.every(
        (block) =>
          block.transitions?.in.kind === "fade" &&
          block.transitions.out.kind === "fade",
      ),
    ).toBe(true);
    const initialSequence = initial.sequences[0];
    const native = initialSequence?.blocks[0];
    if (!native || !initialSequence) throw Error("native fixture missing");
    expect(
      (
        await edit(initial, {
          kind: "block.transitions",
          sequenceId: initialSequence.id,
          blockId: native.id,
          transitions: { in: { kind: "builtin" }, out: { kind: "cut" } },
        })
      ).statusCode,
    ).toBe(400);
    const document = htmlTransitionFixture().publication.document;
    document.playoutMotion = { in: true, out: false };
    const created = await request("POST", "/catalog/html", {
      id: "motion-html",
      scope: "private",
      value: {
        kind: "html",
        title: "자체 모션",
        description: "",
        width: 1920,
        height: 1080,
        html: document.html,
        document,
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const published = await request(
      "POST",
      "/catalog/html/motion-html/publications",
      { expectedRevision: 1, programId: null },
    );
    expect(published.statusCode, published.body).toBe(200);
    const publication = published.json();
    const cue = (await request("GET", "/cuesheets/cue")).json();
    const usage = {
      ...htmlTransitionFixture().block.usage,
      workspaceId: fixture.workspaceId,
      cuesheetId: "cue",
      ref: { id: publication.id, revision: publication.revision },
    };
    const saved = await request("PUT", "/cuesheets/cue", {
      expectedRevision: cue.cuesheet.revision,
      title: cue.cuesheet.title,
      airDate: null,
      items: [usage],
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const response = await request("POST", "/playout-projects", {
      ...createBody(),
      id: "html-project",
      cuesheet: { id: "cue", expectedRevision: cue.cuesheet.revision + 1 },
    });
    expect(response.statusCode, response.body).toBe(201);
    let project = response.json().project as PlayoutProject;
    const sequence = project.sequences[0],
      block = sequence?.blocks[0];
    if (!sequence || !block) throw Error("HTML fixture missing");
    expect(block.transitions).toEqual({
      in: { kind: "builtin" },
      out: { kind: "fade", durationMs: 300 },
    });
    const command = {
      kind: "block.transitions" as const,
      sequenceId: sequence.id,
      blockId: block.id,
      transitions: {
        in: { kind: "builtin" as const },
        out: { kind: "fade" as const, durationMs: 300 },
      },
    };
    const accepted = await edit(project, command);
    expect(accepted.statusCode, accepted.body).toBe(200);
    project = accepted.json().project;
    const rejected = await edit(project, {
      ...command,
      transitions: { in: { kind: "builtin" }, out: { kind: "builtin" } },
    });
    expect(rejected.statusCode, rejected.body).toBe(422);
    const after = (
      await request("GET", `/playout-projects/${project.id}`)
    ).json().project;
    expect(after.revision).toBe(project.revision);
    expect(after.sequences[0].blocks[0].transitions).toEqual(
      command.transitions,
    );
  });
  it("saves step dividers with revision, permission, replay, undo and resize constraints", async () => {
    const document = htmlTransitionFixture().publication.document;
    document.steps.push({ id: "third", label: "셋째 단계" });
    const created = await request("POST", "/catalog/html", {
      id: "motion-html",
      scope: "private",
      value: {
        kind: "html",
        title: "자체 모션",
        description: "",
        width: 1920,
        height: 1080,
        html: document.html,
        document,
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const published = await request(
      "POST",
      "/catalog/html/motion-html/publications",
      { expectedRevision: 1, programId: null },
    );
    expect(published.statusCode, published.body).toBe(200);
    const publication = published.json();
    const cue = (await request("GET", "/cuesheets/cue")).json();
    const usage = {
      ...htmlTransitionFixture().block.usage,
      workspaceId: fixture.workspaceId,
      cuesheetId: "cue",
      ref: { id: publication.id, revision: publication.revision },
    };
    const saved = await request("PUT", "/cuesheets/cue", {
      expectedRevision: cue.cuesheet.revision,
      title: cue.cuesheet.title,
      airDate: null,
      items: [usage],
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const response = await request("POST", "/playout-projects", {
      ...createBody(),
      id: "html-project",
      cuesheet: { id: "cue", expectedRevision: cue.cuesheet.revision + 1 },
    });
    expect(response.statusCode, response.body).toBe(201);
    let project = response.json().project as PlayoutProject;
    const sequence = project.sequences[0],
      block = sequence?.blocks[0];
    if (!sequence || !block) throw Error("HTML fixture missing");
    const expanded = await edit(project, {
      kind: "block.place",
      sequenceId: sequence.id,
      blockId: block.id,
      trackId: block.trackId,
      startGu: block.startGu,
      widthGu: 10,
    });
    expect(expanded.statusCode, expanded.body).toBe(200);
    project = expanded.json().project;
    const command = {
      kind: "block.step-boundaries" as const,
      sequenceId: sequence.id,
      blockId: block.id,
      stepBoundariesGu: [4, 7],
    };
    expect(
      (await edit(project, command, randomUUID(), "fixture-viewer")).statusCode,
    ).toBe(403);
    for (const boundaries of [[0, 7], [4, 4], [7, 4], [4, 10], [4], [4.5, 7]]) {
      const rejected = await edit(project, {
        ...command,
        stepBoundariesGu: boundaries,
      });
      expect([400, 422]).toContain(rejected.statusCode);
    }
    const key = randomUUID();
    const accepted = await edit(project, command, key);
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect((await edit(project, command, key)).json()).toEqual(accepted.json());
    expect((await edit(project, command)).statusCode).toBe(409);
    project = accepted.json().project;
    expect(project.sequences[0]?.blocks[0]?.stepBoundariesGu).toEqual([4, 7]);
    expect(project.sequences[0]?.blocks[0]?.usage).toEqual(block.usage);
    const trim = {
      kind: "block.place" as const,
      sequenceId: sequence.id,
      blockId: block.id,
      trackId: block.trackId,
      startGu: block.startGu,
      widthGu: 7,
    };
    expect((await edit(project, trim)).statusCode).toBe(422);
    const undoKey = randomUUID();
    const undone = await edit(
      project,
      { kind: "blocks.revert", sequenceId: sequence.id, operationKey: key },
      undoKey,
    );
    expect(undone.statusCode, undone.body).toBe(200);
    project = undone.json().project;
    expect(project.sequences[0]?.blocks[0]).not.toHaveProperty(
      "stepBoundariesGu",
    );
    const redone = await edit(project, {
      kind: "blocks.revert",
      sequenceId: sequence.id,
      operationKey: undoKey,
    });
    expect(redone.statusCode, redone.body).toBe(200);
    project = redone.json().project;
    expect(project.sequences[0]?.blocks[0]?.stepBoundariesGu).toEqual([4, 7]);
    const trimmed = await edit(project, { ...trim, widthGu: 8 });
    expect(trimmed.statusCode, trimmed.body).toBe(200);
    expect(
      trimmed.json().project.sequences[0].blocks[0].stepBoundariesGu,
    ).toEqual([4, 7]);
  });
  it("filters project summaries by their frozen program instead of a later cue association", async () => {
    const unrelated = await create();
    const cue = (await request("GET", "/cuesheets/cue")).json();
    expect(
      (
        await request("PUT", "/cuesheets/cue", {
          expectedRevision: cue.cuesheet.revision,
          title: cue.cuesheet.title,
          airDate: null,
          programId: "weekend",
          items: cue.items,
        })
      ).statusCode,
    ).toBe(200);
    const created = await request("POST", "/playout-projects", {
      ...createBody(),
      id: "linked-project",
      cuesheet: { id: "cue", expectedRevision: cue.cuesheet.revision + 1 },
    });
    expect(created.statusCode).toBe(201);
    const page = (
      await request("GET", "/playout-projects?programId=weekend&limit=1")
    ).json();
    expect(page.items.map((p: { id: string }) => p.id)).toEqual([
      "linked-project",
    ]);
    expect(page.items[0].programId).toBe("weekend");
    expect(page.nextCursor).toBeNull();
    expect(unrelated.programId).toBeNull();
    expect(
      (await request("GET", "/playout-projects?programId=missing")).json()
        .items,
    ).toEqual([]);
  });
  it("reads older projects without silently adding source checkpoints to their document", async () => {
    const project = await create();
    for (const sequence of project.sequences)
      for (const block of sequence.blocks) delete block.sourceCheckpoint;
    await pool.query(
      "UPDATE v2_authoring.playout_preparations SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, project.id, JSON.stringify(project)],
    );
    const response = await request("GET", `/playout-projects/${project.id}`);
    expect(response.statusCode).toBe(200);
    expect(response.json().project).toEqual(project);
    const stored = await pool.query<{ document: unknown }>(
      "SELECT document FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, project.id],
    );
    expect(stored.rows[0]?.document).toEqual(project);
  });

  it("stores a batch atomically, rejects invalid/stale geometry and persists an independent time plan", async () => {
    const project = await create(),
      sequence = must(project.sequences[0]);
    const placements = sequence.blocks.map((block) => ({
      blockId: block.id,
      startGu: block.startGu + 3,
      widthGu: block.widthGu,
      trackId: block.trackId,
    }));
    const key = randomUUID();
    const response = await edit(
      project,
      { kind: "blocks.place", sequenceId: sequence.id, placements },
      key,
    );
    expect(response.statusCode, response.body).toBe(200);
    const moved = response.json().project as PlayoutProject;
    expect(
      (
        await edit(
          project,
          { kind: "blocks.place", sequenceId: sequence.id, placements },
          key,
        )
      ).json().project,
    ).toEqual(moved);
    expect(
      (
        await edit(project, {
          kind: "blocks.place",
          sequenceId: sequence.id,
          placements,
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await edit(moved, {
          kind: "blocks.place",
          sequenceId: sequence.id,
          placements: [must(placements[0]), must(placements[0])],
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (await request("GET", `/playout-projects/${project.id}`)).json().project,
    ).toEqual(moved);
    const event = {
      id: "time-event",
      blockId: must(sequence.blocks[0]).id,
      action: "take" as const,
      delayMs: 1500,
    };
    const planned = await edit(moved, {
      kind: "sequence.time-plan",
      sequenceId: sequence.id,
      events: [event],
    });
    expect(planned.statusCode, planned.body).toBe(200);
    expect(planned.json().project.sequences[0].timePlan).toEqual([event]);
    expect(planned.json().project.sequences[0].blocks).toEqual(
      moved.sequences[0]?.blocks,
    );
    const rejected = await edit(planned.json().project, {
      kind: "sequence.time-plan",
      sequenceId: sequence.id,
      events: [{ ...event, blockId: "missing" }],
    });
    expect(rejected.statusCode).toBe(422);
    expect(
      (await request("GET", `/playout-projects/${project.id}`)).json().project,
    ).toEqual(planned.json().project);
  });
  it("stores one sequence under the creation project title and keeps an explicit rename on later writes and reads", async () => {
    const body = { ...createBody(), title: "  뉴스 · 사용자 프로젝트  " };
    const response = await request("POST", "/playout-projects", body);
    expect(response.statusCode).toBe(201);
    const created = response.json().project as PlayoutProject;
    expect(created.title).toBe("뉴스 · 사용자 프로젝트");
    expect(created.source.title).toBe("보도 큐시트");
    expect(created.sequences).toHaveLength(1);
    const sequence = must(created.sequences[0]);
    expect(sequence.title).toBe(created.title);
    const renamedResponse = await edit(created, {
      kind: "sequence.rename",
      sequenceId: sequence.id,
      title: "직접 정한 방송 순서",
    });
    expect(renamedResponse.statusCode).toBe(200);
    const renamed = renamedResponse.json().project as PlayoutProject;
    const editedResponse = await edit(renamed, {
      kind: "block.text",
      sequenceId: sequence.id,
      blockId: must(sequence.blocks[1]).id,
      fieldId: "title-field",
      value: "변경한 방송 문구",
    });
    expect(editedResponse.statusCode).toBe(200);
    const edited = editedResponse.json().project as PlayoutProject;
    expect(edited.sequences).toHaveLength(1);
    expect(edited.sequences[0]?.title).toBe("직접 정한 방송 순서");
    expect(edited.title).toBe(created.title);
    expect(edited.source).toEqual(created.source);
    expect(
      (await request("GET", `/playout-projects/${created.id}`)).json().project,
    ).toEqual(edited);
  });
  it("reorders a duplicated sequence without changing its original", async () => {
    const p = await create(),
      s = p.sequences[0];
    if (!s) throw new Error("fixture");
    const copied = (
      await edit(p, {
        kind: "sequence.duplicate",
        sequenceId: s.id,
        title: "긴급",
      })
    ).json().project as PlayoutProject;
    const c = copied.sequences[1],
      a = c?.blocks[1],
      b = c?.blocks[2];
    if (!c || !a || !b) throw new Error("fixture");
    for (const [index, originalBlock] of s.blocks.entries()) {
      const copiedBlock = c.blocks[index];
      expect(copiedBlock?.sourceCheckpoint).toEqual(
        originalBlock.sourceCheckpoint,
      );
      expect(copiedBlock?.id).not.toBe(originalBlock.id);
      expect(nativePlayoutUsage(copiedBlock?.usage).instance.id).not.toBe(
        nativePlayoutUsage(originalBlock.usage).instance.id,
      );
    }
    const result = await edit(copied, {
      kind: "block.swap",
      sequenceId: c.id,
      blockId: a.id,
      otherBlockId: b.id,
    });
    expect(result.statusCode).toBe(200);
    expect(result.json().project.sequences[0]).toEqual(s);
    expect(result.json().project.sequences[1].blocks[1].startGu).toBe(
      b.startGu,
    );
    expect(result.json().project.sequences[1].blocks[2].startGu).toBe(
      a.startGu,
    );
  });
  it("pins a consistent source, preserves it after source edits, and reports the current revision", async () => {
    const p = await create();
    const r = (await request("GET", "/cuesheets/cue")).json();
    r.items[1].data.values["title-field"] = "기자 수정";
    expect(
      (
        await request("PUT", "/cuesheets/cue", {
          expectedRevision: 2,
          title: "보도 큐시트",
          airDate: null,
          items: r.items,
        })
      ).statusCode,
    ).toBe(200);
    const reopened = (await request("GET", `/playout-projects/${p.id}`)).json();
    expect(reopened.project).toEqual(p);
    expect(reopened.currentSourceRevision).toBe(3);
    expect(
      (
        await request("POST", "/playout-projects", {
          ...createBody(),
          id: "stale",
        })
      ).statusCode,
    ).toBe(409);
  });
  it("deduplicates simultaneous creation and recovers its result without adding projects", async () => {
    const key = randomUUID();
    const results = await Promise.all([
      request("POST", "/playout-projects", createBody(), "fixture-editor", key),
      request("POST", "/playout-projects", createBody(), "fixture-editor", key),
    ]);
    expect(results.map((r) => r.statusCode)).toEqual([201, 201]);
    expect(results[0]?.json()).toEqual(results[1]?.json());
    expect(
      (await request("GET", `/operations/playout.create/${key}`)).json().status,
    ).toBe("committed");
    expect(
      (await request("GET", "/playout-projects")).json().items,
    ).toHaveLength(1);
    expect(
      (
        await request(
          "POST",
          "/playout-projects",
          { ...createBody(), title: "다른 요청" },
          "fixture-editor",
          key,
        )
      ).statusCode,
    ).toBe(409);
  });
  it("keeps emergency text in the project and rejects stale/invalid writes atomically", async () => {
    const p = await create(),
      s = p.sequences[0],
      b = s?.blocks[1];
    if (!s || !b) throw new Error("fixture");
    const change = {
      kind: "block.text" as const,
      sequenceId: s.id,
      blockId: b.id,
      fieldId: "title-field",
      value: "긴급 문구",
    };
    const saved = await edit(p, change);
    expect(saved.statusCode).toBe(200);
    expect(
      nativePlayoutUsage(saved.json().project.sequences[0].blocks[1].usage).data
        .values["title-field"],
    ).toBe("긴급 문구");
    expect(
      (await request("GET", "/cuesheets/cue")).json().items[2].data.values[
        "title-field"
      ],
    ).toBe("기본 문구");
    expect((await edit(p, { ...change, value: "뒤늦은 값" })).statusCode).toBe(
      409,
    );
    const latest = saved.json().project;
    expect(
      (await edit(latest, { ...change, fieldId: "missing" })).statusCode,
    ).toBe(422);
    expect(
      (await request("GET", `/playout-projects/${p.id}`)).json().project,
    ).toEqual(latest);
  });
  it("copies a sequence once on retry and gives it independent blocks", async () => {
    const p = await create(),
      s = p.sequences[0];
    if (!s) throw new Error("fixture");
    const key = randomUUID(),
      change = {
        kind: "sequence.duplicate" as const,
        sequenceId: s.id,
        title: "긴급 순서",
      };
    const r = await edit(p, change, key);
    expect(r.statusCode).toBe(200);
    expect((await edit(p, change, key)).json()).toEqual(r.json());
    const next = r.json().project as PlayoutProject,
      c = next.sequences[1];
    expect(next.sequences).toHaveLength(2);
    expect(next.sequences[0]).toEqual(s);
    expect(c?.title).toBe(change.title);
    expect(c?.copiedFrom).toEqual({ id: s.id, revision: s.revision });
    expect(c?.layout).toEqual(s.layout);
    expect(c?.tracks.map((track) => track.title)).toEqual(
      s.tracks.map((track) => track.title),
    );
    expect(c?.blocks.map((block) => [block.startGu, block.widthGu])).toEqual(
      s.blocks.map((block) => [block.startGu, block.widthGu]),
    );
    expect(c?.blocks[1]?.parentBlockId).toBe(c?.blocks[0]?.id);
    expect(c?.blocks.map((b) => b.sourceItemId)).toEqual(
      s.blocks.map((b) => b.sourceItemId),
    );
    expect(nativePlayoutUsage(c?.blocks[0]?.usage).instance.id).not.toBe(
      nativePlayoutUsage(s.blocks[0]?.usage).instance.id,
    );
    expect(next.source).toEqual(p.source);
    expect(
      (await request("GET", `/playout-projects/${p.id}`)).json().project,
    ).toEqual(next);
  });
  it("moves one block and protects parent ranges/overlaps without moving neighbors", async () => {
    const p = await create(),
      s = p.sequences[0],
      b = s?.blocks[1];
    if (!s || !b) throw new Error("fixture");
    const change = {
      kind: "block.place" as const,
      sequenceId: s.id,
      blockId: b.id,
      startGu: b.startGu + 1,
      widthGu: b.widthGu,
      trackId: b.trackId,
    };
    const r = await edit(p, change);
    expect(r.statusCode).toBe(200);
    const next = r.json().project as PlayoutProject;
    expect(next.sequences[0]?.blocks.filter((v) => v.id !== b.id)).toEqual(
      s.blocks.filter((v) => v.id !== b.id),
    );
    expect((await edit(next, { ...change, startGu: 1000 })).statusCode).toBe(
      422,
    );
    expect(
      (await edit(next, { ...change, startGu: s.blocks[2]?.startGu ?? 0 }))
        .statusCode,
    ).toBe(422);
  });
  it("does not turn reporter/editor or viewer access into project editing authority", async () => {
    expect(
      (
        await request(
          "POST",
          "/playout-projects",
          createBody(),
          "fixture-other-editor",
        )
      ).statusCode,
    ).toBe(403);
    const p = await create(),
      s = p.sequences[0];
    if (!s) throw new Error("fixture");
    expect(
      (
        await request(
          "GET",
          `/playout-projects/${p.id}`,
          undefined,
          "fixture-viewer",
        )
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await edit(
          p,
          { kind: "sequence.rename", sequenceId: s.id, title: "거부" },
          randomUUID(),
          "fixture-viewer",
        )
      ).statusCode,
    ).toBe(403);
    await pool.query(
      "DELETE FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    expect((await request("GET", "/playout-projects")).statusCode).toBe(403);
  });
  it("records edits and isolates another workspace", async () => {
    const p = await create();
    expect(
      (await request("GET", `/playout-projects/${p.id}/history`)).json()
        .items[0].action,
    ).toBe("playout.create");
    const other = await seedWorkspace(pool);
    const r = await app.inject({
      method: "GET",
      url: `${other.base}/playout-projects/${p.id}`,
      headers: { authorization: "Bearer fixture-editor" },
    });
    expect(r.statusCode).toBe(404);
  });
  it("records the edited graphic, field and revisions without storing input values in audit metadata", async () => {
    const p = await create();
    const sequence = p.sequences[0];
    const block = sequence?.blocks[0];
    if (!sequence || !block) throw Error("missing editable fixture block");
    const value = "송출 작업 기록 검증 문구";
    const response = await edit(p, {
      kind: "block.text",
      sequenceId: sequence.id,
      blockId: block.id,
      fieldId: "title-field",
      value,
    });
    expect(response.statusCode, response.body).toBe(200);
    const history = await request("GET", `/playout-projects/${p.id}/history`);
    expect(history.statusCode, history.body).toBe(200);
    expect(history.json().items[0]).toMatchObject({
      action: "block.text",
      targetIds: [block.id],
      fieldIds: ["title-field"],
      sequenceId: sequence.id,
      beforeRevision: 1,
      afterRevision: 2,
      actorId: "editor",
    });
    expect(history.json().executions).toEqual([]);
    const metadata = await pool.query(
      "SELECT changed_sections FROM v2_authoring.audit WHERE workspace_id=$1 AND target_id=$2 ORDER BY id DESC LIMIT 1",
      [fixture.workspaceId, p.id],
    );
    expect(JSON.stringify(metadata.rows)).not.toContain(value);
  });
});

it("legacy projects require explicit conversion; preserve a backup/source and recover one committed conversion", async () => {
  const p = await create();
  const legacy = {
    ...p,
    schemaVersion: 1,
    sequences: p.sequences.map((s) => ({
      ...s,
      layout: { fps: "30", gapFrames: 15, paddingFrames: 15, blockFrames: 150 },
      blocks: s.blocks.map(({ startGu, widthGu, steps: _steps, ...b }) => ({
        ...b,
        startFrame: startGu * 150,
        durationFrames: widthGu * 150,
      })),
    })),
  };
  await pool.query(
    "UPDATE v2_authoring.playout_preparations SET document=$3::jsonb WHERE workspace_id=$1 AND id=$2",
    [fixture.workspaceId, p.id, JSON.stringify(legacy)],
  );
  const read = await request("GET", `/playout-projects/${p.id}`);
  expect(read.json().conversionRequired).toBe(true);
  expect(read.json().project.schemaVersion).toBe(2);
  expect(
    (
      await pool.query(
        "SELECT document FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2",
        [fixture.workspaceId, p.id],
      )
    ).rows[0].document,
  ).toEqual(legacy);
  expect(
    (
      await edit(p, {
        kind: "sequence.rename",
        sequenceId: must(p.sequences[0]).id,
        title: "premature",
      })
    ).json().error.code,
  ).toBe("playout_conversion_required");
  const path = `/playout-projects/${p.id}/grid-conversion`,
    body = { expectedRevision: p.revision },
    key = randomUUID();
  expect((await request("POST", path, body, "fixture-viewer")).statusCode).toBe(
    403,
  );
  expect(
    (await request("POST", path, { expectedRevision: p.revision + 1 }))
      .statusCode,
  ).toBe(409);
  const results = await Promise.all([
    request("POST", path, body, "fixture-editor", key),
    request("POST", path, body, "fixture-editor", key),
  ]);
  expect(results.map((r) => r.statusCode)).toEqual([200, 200]);
  expect(must(results[0]).json()).toEqual(must(results[1]).json());
  const converted = must(results[0]).json().project as PlayoutProject;
  expect(converted.revision).toBe(p.revision + 1);
  expect(converted.source).toEqual(p.source);
  expect(converted.sequences[0]?.blocks.map((b) => b.usage)).toEqual(
    p.sequences[0]?.blocks.map((b) => b.usage),
  );
  expect(
    (await request("GET", `/operations/playout.convert/${key}`)).json().result
      .project,
  ).toEqual(converted);
  const backups = await pool.query(
    "SELECT document FROM v2_authoring.playout_grid_backups WHERE workspace_id=$1 AND project_id=$2",
    [fixture.workspaceId, p.id],
  );
  expect(backups.rows.map((r) => r.document)).toEqual([legacy]);
  expect(
    (await request("GET", `/playout-projects/${p.id}`)).json()
      .conversionRequired,
  ).toBe(false);
  expect((await request("POST", path, body)).statusCode).toBe(409);
  expect(
    (
      await edit(converted, {
        kind: "sequence.rename",
        sequenceId: must(converted.sequences[0]).id,
        title: "GU sequence",
      })
    ).statusCode,
  ).toBe(200);
});

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Missing fixture value");
  return value;
}

it("stores independent IN/OUT transitions and marker/range edits with revision fencing, replay and clone independence", async () => {
  let p = await create();
  const source = structuredClone(p.source),
    sequence = p.sequences[0],
    block = sequence?.blocks[0];
  if (!sequence || !block) throw Error("sequence missing");
  const transitions = {
    in: { kind: "fade" as const, durationMs: 300 },
    out: { kind: "fade" as const, durationMs: 500 },
  };
  const change: PlayoutEdit["edit"] = {
      kind: "block.transitions",
      sequenceId: sequence.id,
      blockId: block.id,
      transitions,
    },
    key = randomUUID();
  const saved = await edit(p, change, key);
  expect(saved.statusCode, saved.body).toBe(200);
  expect((await edit(p, change, key)).json()).toEqual(saved.json());
  expect((await edit(p, change)).statusCode).toBe(409);
  p = saved.json().project;
  expect(p.sequences[0]?.blocks[0]).toMatchObject({
    id: block.id,
    startGu: block.startGu,
    widthGu: block.widthGu,
    transitions,
  });
  const marker = {
    id: "marker-a",
    gu: 3,
    label: "긴급 확인",
    color: "#ff9900",
    note: "PVW 확인",
  };
  const added = await edit(p, {
    kind: "marker.upsert",
    sequenceId: sequence.id,
    marker,
  });
  expect(added.statusCode, added.body).toBe(200);
  p = added.json().project;
  const ranged = await edit(p, {
    kind: "sequence.range",
    sequenceId: sequence.id,
    range: { inGu: 1, outGu: 8 },
  });
  expect(ranged.statusCode, ranged.body).toBe(200);
  p = ranged.json().project;
  const copied = await edit(p, {
    kind: "sequence.duplicate",
    sequenceId: sequence.id,
    title: "긴급 순서",
  });
  expect(copied.statusCode, copied.body).toBe(200);
  p = copied.json().project;
  expect(p.sequences[1]?.markers?.[0]).toMatchObject({
    ...marker,
    id: expect.any(String),
  });
  expect(p.sequences[1]?.markers?.[0]?.id).not.toBe(marker.id);
  expect(p.sequences[1]?.range).toEqual({ inGu: 1, outGu: 8 });
  expect(p.sequences[1]?.blocks[0]?.transitions).toEqual(transitions);
  const deleted = await edit(p, {
    kind: "marker.delete",
    sequenceId: sequence.id,
    markerId: marker.id,
  });
  expect(deleted.statusCode, deleted.body).toBe(200);
  p = deleted.json().project;
  expect(p.sequences[0]?.markers).toEqual([]);
  expect(p.sequences[1]?.markers).toHaveLength(1);
  expect(p.source).toEqual(source);
  const commands = await pool.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1",
    [fixture.workspaceId],
  );
  expect(commands.rows[0]?.n).toBe(0);
});
it("rejects annotation/transition writes without edit permission and invalid ranges/timing without changing project", async () => {
  const p = await create(),
    seq = p.sequences[0],
    b = seq?.blocks[0];
  if (!seq || !b) throw Error("sequence missing");
  const marker = {
    id: "marker-a",
    gu: 2,
    label: "범위",
    color: "#ff9900",
    note: "",
  };
  expect(
    (
      await edit(
        p,
        { kind: "marker.upsert", sequenceId: seq.id, marker },
        randomUUID(),
        "fixture-viewer",
      )
    ).statusCode,
  ).toBe(403);
  for (const change of [
    {
      kind: "sequence.range",
      sequenceId: seq.id,
      range: { inGu: 5, outGu: 4 },
    },
    {
      kind: "block.transitions",
      sequenceId: seq.id,
      blockId: b.id,
      transitions: {
        in: { kind: "fade", durationMs: 0 },
        out: { kind: "cut" },
      },
    },
    {
      kind: "marker.upsert",
      sequenceId: seq.id,
      marker: { ...marker, gu: -1 },
    },
  ])
    expect(
      (
        await request("POST", `/playout-projects/${p.id}/commands`, {
          expectedRevision: p.revision,
          edit: change,
        })
      ).statusCode,
    ).toBe(400);
  expect(
    (await request("GET", `/playout-projects/${p.id}`)).json().project,
  ).toEqual(p);
});

it("atomically ripple-deletes a gap with CUT faces, replay and full undo/redo", async () => {
  const cue = (await request("GET", "/cuesheets/cue")).json();
  const root = cue.items.find((item: { instance?: unknown }) => item.instance);
  if (!root) throw Error("native fixture missing");
  const savedCue = await request("PUT", "/cuesheets/cue", {
    expectedRevision: cue.cuesheet.revision,
    title: cue.cuesheet.title,
    airDate: null,
    items: [
      { ...root, parentId: null },
      { ...root, id: "second-root", parentId: null },
    ],
  });
  expect(savedCue.statusCode, savedCue.body).toBe(200);
  const created = await request("POST", "/playout-projects", {
    ...createBody(),
    cuesheet: { id: "cue", expectedRevision: cue.cuesheet.revision + 1 },
  });
  expect(created.statusCode, created.body).toBe(201);
  let p = created.json().project as PlayoutProject;
  const seq = p.sequences[0];
  if (!seq) throw Error("fixture");
  const roots = seq.blocks
    .filter((b) => !b.parentBlockId)
    .sort((a, b) => a.startGu - b.startGu);
  const left = roots[0],
    right = roots[1];
  if (!left || !right) throw Error("roots missing");
  const separated = await edit(p, {
    kind: "blocks.place",
    sequenceId: seq.id,
    placements: [
      {
        blockId: right.id,
        trackId: right.trackId,
        startGu: right.startGu + 8,
        widthGu: right.widthGu,
      },
    ],
  });
  expect(separated.statusCode, separated.body).toBe(200);
  p = separated.json().project;
  const separatedSequence = p.sequences[0];
  const gap = separatedSequence && timelineGaps(separatedSequence)[0];
  if (!separatedSequence || !gap) throw Error("ripple gap missing");
  const key = randomUUID();
  const command = {
    kind: "blocks.place" as const,
    sequenceId: seq.id,
    cutAdjacent: true,
    placements: removeTimelineGap(separatedSequence, gap),
  };
  const joined = await edit(p, command, key);
  expect(joined.statusCode, joined.body).toBe(200);
  expect((await edit(p, command, key)).json()).toEqual(joined.json());
  const changed = joined.json().project as PlayoutProject;
  expect(
    changed.sequences[0]?.blocks.find((b) => b.id === left.id)?.transitions,
  ).toEqual({ in: left.transitions?.in, out: { kind: "cut" } });
  expect(
    changed.sequences[0]?.blocks.find((b) => b.id === right.id)?.transitions,
  ).toEqual({ in: { kind: "cut" }, out: right.transitions?.out });
  const undoKey = randomUUID();
  const undone = await edit(
    changed,
    { kind: "blocks.revert", sequenceId: seq.id, operationKey: key },
    undoKey,
  );
  expect(undone.statusCode, undone.body).toBe(200);
  expect(
    undone
      .json()
      .project.sequences[0].blocks.find(
        (b: { id: string }) => b.id === right.id,
      ),
  ).toMatchObject({
    startGu: right.startGu + 8,
    transitions: right.transitions,
  });
  const redone = await edit(undone.json().project, {
    kind: "blocks.revert",
    sequenceId: seq.id,
    operationKey: undoKey,
  });
  expect(redone.statusCode, redone.body).toBe(200);
  expect(
    redone
      .json()
      .project.sequences[0].blocks.find(
        (b: { id: string }) => b.id === right.id,
      ),
  ).toMatchObject({
    startGu: left.startGu + left.widthGu,
    transitions: { in: { kind: "cut" }, out: right.transitions?.out },
  });
});

it("rejects corrupt stored identity/revision and recovers only the audited historical result", async () => {
  const key = randomUUID(),
    body = createBody();
  const made = await request(
    "POST",
    "/playout-projects",
    body,
    "fixture-editor",
    key,
  );
  expect(made.statusCode).toBe(201);
  const project = made.json().project as PlayoutProject;
  let corruption: Record<string, unknown> = {};
  const proxy = new Proxy(pool, {
    get(target, name) {
      if (name === "connect")
        return async () => {
          const client = await target.connect();
          return new Proxy(client, {
            get(connection, property) {
              if (property === "query")
                return async (sql: string, parameters?: unknown[]) => {
                  const result = await connection.query(sql, parameters);
                  if (
                    sql.startsWith("SELECT document") &&
                    sql.includes("FROM v2_authoring.playout_preparations")
                  )
                    for (const row of result.rows)
                      row.document = { ...row.document, ...corruption };
                  return result;
                };
              const value = Reflect.get(connection, property, connection);
              return typeof value === "function"
                ? value.bind(connection)
                : value;
            },
          });
        };
      const value = Reflect.get(target, name, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const reader = createApi({
    pool: proxy,
    authenticate: fixtureAuthentication,
  });
  try {
    for (const patch of [
      { id: "wrong" },
      { workspaceId: "wrong" },
      { revision: 42 },
      { schemaVersion: 99 },
    ]) {
      corruption = patch;
      for (const path of [
        "/playout-projects",
        `/playout-projects/${project.id}`,
      ]) {
        const response = await reader.inject({
          url: fixture.base + path,
          headers: { authorization: "Bearer fixture-editor" },
        });
        checkContextProjectWire("GET", fixture.base + path, response);
        expect(response.statusCode).toBe(503);
        expect(response.json()).toEqual({
          error: { code: "temporarily_unavailable" },
        });
      }
      expect(
        (
          await reader.inject({
            method: "POST",
            url: `${fixture.base}/playout-projects/${project.id}/commands`,
            headers: {
              authorization: "Bearer fixture-editor",
              "idempotency-key": randomUUID(),
            },
            payload: {
              expectedRevision: project.revision,
              edit: {
                kind: "sequence.rename",
                sequenceId: project.sequences[0]?.id,
                title: "거절",
              },
            },
          })
        ).statusCode,
      ).toBe(503);
    }
  } finally {
    await reader.close();
  }
  for (const patch of [
    { id: "wrong" },
    { workspaceId: "wrong" },
    { revision: 42 },
  ]) {
    await pool.query(
      "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2",
      [
        fixture.workspaceId,
        key,
        JSON.stringify({ project: { ...project, ...patch } }),
      ],
    );
    expect(
      (await request("GET", `/operations/playout.create/${key}`)).statusCode,
    ).toBe(503);
    expect(
      (await request("POST", "/playout-projects", body, "fixture-editor", key))
        .statusCode,
    ).toBe(503);
  }
  await pool.query(
    "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2",
    [fixture.workspaceId, key, JSON.stringify({ project })],
  );
  const archived = await request(
    "POST",
    `/resources/project/${project.id}/archive`,
    { expectedRevision: project.revision, lifecycleRevision: 0 },
  );
  expect(archived.statusCode).toBe(200);
  expect(
    (await request("GET", `/playout-projects/${project.id}`)).statusCode,
  ).toBe(404);
  expect(
    (await request("GET", `/operations/playout.create/${key}`)).json().result,
  ).toEqual({ project });
  expect(
    (
      await request("POST", "/playout-projects", body, "fixture-editor", key)
    ).json(),
  ).toEqual({ project });
  expect(
    (
      await request(
        "GET",
        `/operations/playout.create/${key}`,
        undefined,
        "fixture-viewer",
      )
    ).statusCode,
  ).toBe(403);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read'] WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  expect(
    (await request("GET", `/operations/playout.create/${key}`)).statusCode,
  ).toBe(403);
});

it("preserves a legitimate legacy receipt instead of silently converting historical results", async () => {
  const key = randomUUID(),
    body = createBody();
  const result = await request(
    "POST",
    "/playout-projects",
    body,
    "fixture-editor",
    key,
  );
  const p = result.json().project as PlayoutProject;
  const legacy = {
    ...p,
    schemaVersion: 1,
    source: {
      ...p.source,
      items: p.source.items.map((item) => {
        if (!("note" in item)) return item;
        const { note: _note, ...old } = item;
        return old;
      }),
    },
    sequences: p.sequences.map((s) => ({
      ...s,
      layout: { fps: "30", gapFrames: 15, paddingFrames: 15, blockFrames: 150 },
      blocks: s.blocks.map(
        ({
          startGu,
          widthGu,
          steps: _steps,
          stepBoundariesGu: _boundaries,
          ...b
        }) => ({
          ...b,
          startFrame: startGu * 150,
          durationFrames: widthGu * 150,
        }),
      ),
    })),
  };
  await pool.query(
    "UPDATE v2_authoring.operations SET result=$3::jsonb WHERE workspace_id=$1 AND key=$2",
    [fixture.workspaceId, key, JSON.stringify({ project: legacy })],
  );
  expect(
    (await request("GET", `/operations/playout.create/${key}`)).json().result,
  ).toEqual({ project: legacy });
  expect(
    (
      await request("POST", "/playout-projects", body, "fixture-editor", key)
    ).json(),
  ).toEqual({ project: legacy });
});
