import { randomUUID } from "node:crypto";
import {
  compileStaticEditor,
  type GraphicDraft,
  type GraphicPublication,
  staticEditorSourceSchema,
} from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import {
  createGraphicDocument,
  newGraphicElement,
} from "../../../apps/studio/src/features/graphic-editor/graphic-document";
import {
  emptyMotion,
  newMotionTrack,
} from "../../../apps/studio/src/features/graphic-editor/graphic-motion";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({ pool, authenticate: fixtureAuthentication });
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;

function required<T>(value: T | null | undefined): T {
  if (value == null) throw Error("Motion fixture missing");
  return value;
}

const headers = (key = randomUUID(), token = "fixture-editor") => ({
  authorization: `Bearer ${token}`,
  "idempotency-key": key,
});
function create(draft: GraphicDraft) {
  return app.inject({
    method: "POST",
    url: `${fixture.base}/drafts`,
    headers: headers(),
    payload: { draft },
  });
}
function publish(
  draftId: string,
  expectedRevision: number,
  key = randomUUID(),
  token = "fixture-editor",
) {
  return app.inject({
    method: "POST",
    url: `${fixture.base}/drafts/${draftId}/publish`,
    headers: headers(key, token),
    payload: { expectedRevision },
  });
}
function get(url: string, token = "fixture-editor") {
  return app.inject({
    method: "GET",
    url: `${fixture.base}${url}`,
    headers: { authorization: `Bearer ${token}` },
  });
}
/** A published draft: created, then published once so a baseline exists. */
async function published() {
  const draft = { ...fixture.draft, id: randomUUID(), graphicId: randomUUID() };
  await create(draft);
  const response = await publish(draft.id, 1);
  expect(response.statusCode).toBe(201);
  return {
    draft: draft as GraphicDraft,
    record: response.json() as {
      publication: GraphicPublication;
      draft: GraphicDraft;
    },
  };
}

beforeAll(async () => {
  await migrate(pool);
});
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  await pool.end();
});

describe("publication storage", () => {
  it("publishes private and shared motion with exact source pins, disclosure, immutable revisions and retry receipts", async () => {
    const document = createGraphicDocument("empty");
    document.elements = [
      { ...newGraphicElement("rect"), id: "motion-shape", name: "모션 도형" },
    ];
    document.motion = {
      ...emptyMotion(),
      steps: [
        {
          id: "intro",
          name: "소개",
          tracks: [{ ...newMotionTrack("motion-shape"), id: "enter" }],
        },
      ],
    };
    const source = staticEditorSourceSchema.parse({
      schemaVersion: 1,
      document,
      fonts: [],
    });
    const draft: GraphicDraft = {
      ...fixture.draft,
      scene: compileStaticEditor(source, {
        ...fixture.draft.scene,
        fonts: [],
        assets: [],
        assetFamilies: [],
      }),
      editorSource: source,
      elementMetadata: [
        { nodeId: "motion-shape", label: "모션 도형", locked: false },
      ],
      form: [],
      exposedProperties: [],
      editorExposedProperties: [],
    };
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${fixture.base}/drafts`,
          headers: headers(),
          payload: { draft, access: { scope: "private" } },
        })
      ).statusCode,
    ).toBe(201);
    required(
      required(required(source.document.motion).steps[0]).tracks[0],
    ).durationMs = 900;
    const saved = await app.inject({
      method: "PUT",
      url: `${fixture.base}/drafts/${draft.id}`,
      headers: headers(),
      payload: { draft, expectedRevision: 1 },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const reopened = (await get(`/drafts/${draft.id}`)).json().draft;
    expect(reopened.editorSource.document.motion).toEqual(
      source.document.motion,
    );
    const prepare = (token = "fixture-editor", revision = reopened.revision) =>
      app.inject({
        method: "POST",
        url: `${fixture.base}/drafts/${draft.id}/publish/prepare`,
        headers: headers(randomUUID(), token),
        payload: { expectedRevision: revision },
      });
    const prepared = await prepare();
    expect(prepared.statusCode, prepared.body).toBe(200);
    expect(prepared.json().motionCandidate.sourceDraft).toEqual({
      id: draft.id,
      revision: reopened.revision,
    });
    expect(
      prepared.json().motionCandidate.definition.editorSource.document.motion,
    ).toEqual(source.document.motion);
    expect((await prepare("fixture-other-editor")).statusCode).toBe(404);
    expect((await prepare("fixture-viewer")).statusCode).toBe(403);
    expect((await prepare("invalid")).statusCode).toBe(401);
    expect((await prepare("fixture-editor", 1)).statusCode).toBe(409);
    const undisclosedKey = randomUUID();
    const undisclosed = await publish(
      draft.id,
      reopened.revision,
      undisclosedKey,
    );
    expect(undisclosed.statusCode).toBe(409);
    expect(undisclosed.json().error.code).toBe(
      "publication_confirmation_required",
    );
    expect(
      (await get(`/operations/publication.create/${undisclosedKey}`)).json()
        .status,
    ).toBe("unknown");
    const disclosed = await app.inject({
      method: "POST",
      url: `${fixture.base}/drafts/${draft.id}/publish`,
      headers: headers(),
      payload: {
        expectedRevision: reopened.revision,
        disclosure: { candidateDigest: prepared.json().candidateDigest },
      },
    });
    expect(disclosed.statusCode, disclosed.body).toBe(201);
    expect(disclosed.json().publication).toEqual(
      prepared.json().motionCandidate,
    );
    expect(
      (
        await get(
          `/publications/${draft.graphicId}/revisions/1`,
          "fixture-viewer",
        )
      ).json(),
    ).toEqual(disclosed.json().publication);
    const shared = { ...draft, id: randomUUID(), graphicId: randomUUID() };
    expect((await create(shared)).statusCode).toBe(201);
    const sharedPrepared = await app.inject({
      method: "POST",
      url: `${fixture.base}/drafts/${shared.id}/publish/prepare`,
      headers: headers(),
      payload: { expectedRevision: shared.revision },
    });
    expect(sharedPrepared.statusCode, sharedPrepared.body).toBe(200);
    expect(sharedPrepared.json().motionCandidate.sourceDraft.id).toBe(
      shared.id,
    );
    const key = randomUUID();
    const result = await publish(shared.id, shared.revision, key);
    expect(result.statusCode, result.body).toBe(201);
    expect(result.json().publication).toEqual(
      sharedPrepared.json().motionCandidate,
    );
    expect((await publish(shared.id, shared.revision, key)).json()).toEqual(
      result.json(),
    );
    expect(
      (await get(`/operations/publication.create/${key}`)).json().status,
    ).toBe("committed");
    expect((await get(`/drafts/${draft.id}`)).json().draft.revision).toBe(
      reopened.revision + 1,
    );
    const audit = await pool.query(
      "SELECT count(*) FROM v2_authoring.audit WHERE workspace_id=$1 AND action='publication.create'",
      [fixture.workspaceId],
    );
    expect(Number(audit.rows[0].count)).toBe(2);
  });
  it("preserves schema 6 static appearance through create, save, publish, reopen and retry", async () => {
    const draft = structuredClone(fixture.draft);
    draft.scene.schemaVersion = 6;
    draft.scene.elements = [
      {
        type: "rect",
        id: "styled",
        x: 20,
        y: 30,
        width: 500,
        height: 120,
        rotationDeg: 15,
        origin: { x: 0.5, y: 0.5 },
        clip: null,
        opacity: 0.75,
        blendMode: "normal",
        mask: null,
        effects: [],
        layoutItem: null,
        fill: "#ffffff",
        appearance: {
          gradient: {
            type: "radial",
            start: { x: 0.5, y: 0.5 },
            end: { x: 1, y: 0.5 },
            stops: [
              { offset: 0, color: "#ff0000", opacity: 1 },
              { offset: 1, color: "#0000ff", opacity: 0.5 },
            ],
          },
          stroke: { color: "#000000", width: 5, opacity: 0.8 },
          radius: 18,
        },
      },
    ];
    draft.scene.fields = [];
    draft.scene.fonts = [];
    draft.scene.assets = [];
    draft.scene.assetFamilies = [];
    draft.form = [];
    draft.exposedProperties = [];
    draft.elementMetadata = [
      { nodeId: "styled", label: "정적 자막판", locked: false },
    ];
    expect((await create(draft)).statusCode).toBe(201);
    draft.metadata.title = "정적 표현 저장";
    const saved = await app.inject({
      method: "PUT",
      url: `${fixture.base}/drafts/${draft.id}`,
      headers: headers(),
      payload: { draft, expectedRevision: 1 },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().draft.scene).toEqual(draft.scene);
    const key = randomUUID();
    const result = await publish(draft.id, 2, key);
    expect(result.statusCode).toBe(201);
    expect(result.json().publication.definition.base).toEqual(draft.scene);
    expect((await publish(draft.id, 2, key)).json()).toEqual(result.json());
    expect(
      (
        await get(
          `/publications/${draft.graphicId}/revisions/1`,
          "fixture-viewer",
        )
      ).json().definition.base,
    ).toEqual(draft.scene);
    expect((await get(`/drafts/${draft.id}`)).json().draft.scene).toEqual(
      draft.scene,
    );
  });

  it("publishes revision 1 from a draft and moves that draft's baseline", async () => {
    const { draft, record } = await published();
    expect(record.publication.schemaVersion).toBe(1);
    expect(record.publication.workspaceId).toBe(fixture.workspaceId);
    expect(record.publication.sourceDraft).toEqual({
      id: draft.id,
      revision: 1,
    });
    expect(record.publication.definition.id).toBe(draft.graphicId);
    expect(record.publication.definition.revision).toBe(1);
    expect(record.publication.definition.variants).toEqual([]);
    // The stored draft document changed, so its revision must advance with it.
    expect(record.draft.revision).toBe(2);
    expect(record.draft.basePublication).toEqual({
      id: draft.graphicId,
      revision: 1,
    });
    const reopened = await get(`/drafts/${draft.id}`);
    expect(reopened.json().draft.basePublication).toEqual({
      id: draft.graphicId,
      revision: 1,
    });
  });

  it("appends a second revision and leaves the first byte-identical", async () => {
    const { draft, record } = await published();
    const first = await get(`/publications/${draft.graphicId}/revisions/1`);
    const second = await publish(draft.id, record.draft.revision);
    expect(second.statusCode).toBe(201);
    expect(second.json().publication.definition.revision).toBe(2);
    expect(second.json().draft.basePublication.revision).toBe(2);
    const firstAgain = await get(
      `/publications/${draft.graphicId}/revisions/1`,
    );
    expect(firstAgain.json()).toEqual(first.json());
    // Resolving without a revision follows the newest.
    const latest = await get(`/publications/${draft.graphicId}`);
    expect(latest.json().definition.revision).toBe(2);
    const revisions = await get(`/publications/${draft.graphicId}/revisions`);
    expect(
      revisions.json().items.map((item: { revision: number }) => item.revision),
    ).toEqual([2, 1]);
  });

  it("refuses to change or remove a stored publication row", async () => {
    const { draft } = await published();
    await expect(
      pool.query(
        `UPDATE v2_authoring.publications SET document = '{}'::jsonb
         WHERE workspace_id = $1 AND graphic_id = $2`,
        [fixture.workspaceId, draft.graphicId],
      ),
    ).rejects.toThrow(/append-only/);
    await expect(
      pool.query(
        `DELETE FROM v2_authoring.publications
         WHERE workspace_id = $1 AND graphic_id = $2`,
        [fixture.workspaceId, draft.graphicId],
      ),
    ).rejects.toThrow(/append-only/);
  });

  it("rejects a stale expected revision and reports the current one", async () => {
    const { draft, record } = await published();
    const stale = await publish(draft.id, 1);
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toEqual({
      code: "revision_conflict",
      currentRevision: record.draft.revision,
    });
    const rows = await pool.query(
      "SELECT count(*)::int AS n FROM v2_authoring.publications WHERE workspace_id = $1",
      [fixture.workspaceId],
    );
    expect(rows.rows[0]?.n).toBe(1);
  });

  it("returns the original result for a repeated key and conflicts on a changed payload", async () => {
    const draft = {
      ...fixture.draft,
      id: randomUUID(),
      graphicId: randomUUID(),
    };
    await create(draft);
    const key = randomUUID();
    const first = await publish(draft.id, 1, key);
    const repeat = await publish(draft.id, 1, key);
    expect(repeat.statusCode).toBe(201);
    expect(repeat.json()).toEqual(first.json());
    const rows = await pool.query(
      "SELECT count(*)::int AS n FROM v2_authoring.publications WHERE workspace_id = $1",
      [fixture.workspaceId],
    );
    expect(rows.rows[0]?.n).toBe(1);
    const changed = await publish(draft.id, 2, key);
    expect(changed.statusCode).toBe(409);
    expect(changed.json().error.code).toBe("idempotency_conflict");
    const lookup = await get(`/operations/publication.create/${key}`);
    expect(lookup.json().status).toBe("committed");
    expect(lookup.json().result.publication.definition.revision).toBe(1);
  });

  it("reports an unknown publish key without claiming failure", async () => {
    const lookup = await get(`/operations/publication.create/${randomUUID()}`);
    expect(lookup.statusCode).toBe(200);
    expect(lookup.json()).toEqual({ status: "unknown" });
  });

  it("blocks publishing a draft that is not structurally ready", async () => {
    const draft = {
      ...fixture.draft,
      id: randomUUID(),
      graphicId: randomUUID(),
      // Shape-valid form row pointing at a field the scene does not define.
      form: [
        {
          fieldId: "not-in-this-scene",
          help: "검사에서 막혀야 한다",
          semanticId: null,
        },
      ],
    };
    const created = await create(draft);
    expect(created.statusCode).toBe(201);
    const response = await publish(draft.id, 1);
    expect(response.statusCode).toBe(422);
    expect(response.json().error.code).toBe("publication_blocked");
    const rows = await pool.query(
      "SELECT count(*)::int AS n FROM v2_authoring.publications WHERE workspace_id = $1",
      [fixture.workspaceId],
    );
    expect(rows.rows[0]?.n).toBe(0);
    // The existing inspect route stays the place that explains what to fix.
    const inspect = await app.inject({
      method: "POST",
      url: `${fixture.base}/drafts/${draft.id}/inspect`,
      headers: headers(),
      payload: { revision: 1 },
    });
    expect(
      inspect
        .json()
        .diagnostics.some((d: { severity: string }) => d.severity === "error"),
    ).toBe(true);
  });

  it("requires the publish capability and keeps reads open to a viewer", async () => {
    const { draft } = await published();
    const forbidden = await publish(
      draft.id,
      2,
      randomUUID(),
      "fixture-viewer",
    );
    expect(forbidden.statusCode).toBe(403);
    const readable = await get(
      `/publications/${draft.graphicId}`,
      "fixture-viewer",
    );
    expect(readable.statusCode).toBe(200);
    expect(readable.json().definition.revision).toBe(1);
  });

  it("does not publish an archived or missing draft", async () => {
    const { draft, record } = await published();
    await app.inject({
      method: "POST",
      url: `${fixture.base}/drafts/${draft.id}/archive`,
      headers: headers(),
      payload: { expectedRevision: record.draft.revision },
    });
    const archived = await publish(draft.id, record.draft.revision + 1);
    expect(archived.statusCode).toBe(404);
    const missing = await publish(randomUUID(), 1);
    expect(missing.statusCode).toBe(404);
  });

  it("isolates publications per workspace and lists the newest revision per graphic", async () => {
    const first = await published();
    const second = await published();
    await publish(second.draft.id, second.record.draft.revision);
    const list = await get("/publications?limit=100");
    expect(list.statusCode).toBe(200);
    const items = list.json().items as {
      graphicId: string;
      revision: number;
    }[];
    expect(items).toHaveLength(2);
    expect(
      items.find((item) => item.graphicId === second.draft.graphicId)?.revision,
    ).toBe(2);
    expect(
      items.find((item) => item.graphicId === first.draft.graphicId)?.revision,
    ).toBe(1);
    const other = await seedWorkspace(pool);
    const foreign = await app.inject({
      method: "GET",
      url: `/api/v2/workspaces/${other.workspaceId}/publications/${first.draft.graphicId}`,
      headers: { authorization: "Bearer fixture-editor" },
    });
    expect(foreign.statusCode).toBe(404);
  });

  it("records publication history without polluting draft history", async () => {
    const { draft } = await published();
    const audit = await pool.query<{
      action: string;
      target_id: string;
      before_revision: string | null;
      after_revision: string;
      changed_sections: string[];
    }>(
      `SELECT action, target_id, before_revision, after_revision, changed_sections
       FROM v2_authoring.audit WHERE workspace_id = $1 AND action = 'publication.create'`,
      [fixture.workspaceId],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]?.target_id).toBe(draft.graphicId);
    expect(audit.rows[0]?.before_revision).toBeNull();
    expect(Number(audit.rows[0]?.after_revision)).toBe(1);
    expect(audit.rows[0]?.changed_sections).toEqual(["published"]);
    const history = await get(`/drafts/${draft.id}/history`);
    expect(
      (history.json().items as { action: string }[]).every((item) =>
        item.action.startsWith("draft."),
      ),
    ).toBe(true);
  });
});
