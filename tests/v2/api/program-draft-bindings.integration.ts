import { randomUUID } from "node:crypto";
import type { ProgramDesignVersion } from "@webcg/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool, migrate } from "../../../apps/api/src/db";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
const app = createApi({ pool, authenticate: fixtureAuthentication });
let fixture: Awaited<ReturnType<typeof seedWorkspace>>;
function request(
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: object,
  key = randomUUID(),
  token = "fixture-editor",
) {
  return app.inject({
    method,
    url: fixture.base + path,
    headers: { authorization: `Bearer ${token}`, "idempotency-key": key },
    ...(payload ? { payload } : {}),
  });
}
const slots = [
  { id: "primary", name: "주요 화면" },
  { id: "secondary", name: "보조 화면" },
];
const base = "/programs/weekend";
async function theme() {
  const id = randomUUID();
  const response = await request("POST", `${base}/designs`, {
    id,
    title: "방송 디자인",
  });
  expect(response.statusCode).toBe(201);
  return id;
}
async function graphic(designId?: string, expectedRevision = 1) {
  const draft = {
    ...structuredClone(fixture.draft),
    id: randomUUID(),
    graphicId: randomUUID(),
  };
  const body = {
    draft,
    ...(designId
      ? {
          designBinding: {
            programId: "weekend",
            designId,
            expectedRevision,
            slotId: "primary",
          },
        }
      : {}),
  };
  const response = await request("POST", "/drafts", body);
  expect(response.statusCode).toBe(201);
  return { draft, body, record: response.json() };
}
async function catalog(): Promise<{
  versions: ProgramDesignVersion[];
  defaultDesign: unknown;
}> {
  const response = await request("GET", `${base}/designs`);
  expect(response.statusCode).toBe(200);
  return response.json();
}
beforeAll(() => migrate(pool));
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
  const response = await request("PUT", base, {
    expectedRevision: 1,
    title: "주말 프로그램",
    slots,
  });
  expect(response.statusCode).toBe(200);
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

describe("program roles and next-publication draft bindings", () => {
  it("saves roles with CAS and recovers the exact receipt without inventing default roles", async () => {
    const created = await request("POST", "/programs", {
      id: "empty",
      title: "새 프로그램",
    });
    expect(created.json().program.slots).toEqual([]);
    const key = randomUUID();
    const body = {
      expectedRevision: 2,
      title: "주말 뉴스",
      slots: [...slots, { id: "urgent", name: "긴급 정보" }],
    };
    const saved = await request("PUT", base, body, key);
    expect(saved.statusCode).toBe(200);
    expect((await request("PUT", base, body, key)).json()).toEqual(
      saved.json(),
    );
    expect(
      (await request("GET", `/operations/program.save/${key}`)).json().result,
    ).toEqual(saved.json());
    expect(
      (await request("PUT", base, { ...body, title: "늦은 변경" })).statusCode,
    ).toBe(409);
    expect(
      (
        await request(
          "PUT",
          base,
          { ...body, expectedRevision: 3 },
          randomUUID(),
          "fixture-viewer",
        )
      ).statusCode,
    ).toBe(403);
  });
  it("atomically creates a graphic and pending slot, then resolves it once to the exact publication", async () => {
    const designId = await theme();
    const { draft } = await graphic(designId);
    expect((await catalog()).versions[0]).toMatchObject({
      revision: 2,
      mappings: [],
      pendingMappings: [
        { key: "primary", graphicId: draft.graphicId, revision: null },
      ],
    });
    expect(
      (
        await request("POST", `${base}/designs/${designId}/releases`, {
          expectedRevision: 2,
        })
      ).statusCode,
    ).toBe(400);
    const key = randomUUID();
    const body = { expectedRevision: 1 };
    const published = await request(
      "POST",
      `/drafts/${draft.id}/publish`,
      body,
      key,
    );
    expect(published.statusCode).toBe(201);
    expect((await catalog()).versions[0]).toMatchObject({
      revision: 3,
      pendingMappings: [],
      mappings: [{ key: "primary", graphicId: draft.graphicId, revision: 1 }],
    });
    expect(
      (await request("POST", `/drafts/${draft.id}/publish`, body, key)).json(),
    ).toEqual(published.json());
    expect((await catalog()).versions[0]?.revision).toBe(3);
  });
  it("rolls creation back on a stale theme and keeps the fixed IDs on an identical retry", async () => {
    const designId = await theme();
    await graphic(designId);
    const draft = {
      ...structuredClone(fixture.draft),
      id: randomUUID(),
      graphicId: randomUUID(),
    };
    const bad = {
      draft,
      designBinding: {
        programId: "weekend",
        designId,
        expectedRevision: 1,
        slotId: "primary",
      },
    };
    expect((await request("POST", "/drafts", bad)).statusCode).toBe(409);
    expect((await request("GET", `/drafts/${draft.id}`)).statusCode).toBe(404);
    const key = randomUUID();
    const corrected = {
      ...bad,
      designBinding: { ...bad.designBinding, expectedRevision: 2 },
    };
    const result = await request("POST", "/drafts", corrected, key);
    expect(result.statusCode).toBe(201);
    expect((await request("POST", "/drafts", corrected, key)).json()).toEqual(
      result.json(),
    );
    expect((await catalog()).versions[0]?.revision).toBe(3);
  });
  it("updates only the theme draft while preserving its release and program default", async () => {
    const designId = await theme();
    const first = await graphic(designId);
    expect(
      (
        await request("POST", `/drafts/${first.draft.id}/publish`, {
          expectedRevision: 1,
        })
      ).statusCode,
    ).toBe(201);
    const release = await request(
      "POST",
      `${base}/designs/${designId}/releases`,
      { expectedRevision: 3 },
    );
    expect(release.statusCode).toBe(201);
    const choice = { id: designId, revision: 1 };
    expect(
      (
        await request("PUT", `${base}/design-default`, {
          expectedRevision: 2,
          design: choice,
        })
      ).statusCode,
    ).toBe(200);
    const frozen = (
      await request("GET", `${base}/designs/${designId}/releases/1`)
    ).json();
    const next = await graphic(designId, 4);
    expect(
      (
        await request("POST", `/drafts/${next.draft.id}/publish`, {
          expectedRevision: 1,
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (await request("GET", `${base}/designs/${designId}/releases/1`)).json(),
    ).toEqual(frozen);
    expect((await catalog()).defaultDesign).toEqual(choice);
    expect((await catalog()).versions[0]?.mappings[0]?.graphicId).toBe(
      next.draft.graphicId,
    );
  });
  it("retains pending mappings for an old client and rejects duplicate or inaccessible bindings", async () => {
    const designId = await theme();
    const { draft } = await graphic(designId);
    const saved = await request("PUT", `${base}/designs/${designId}`, {
      expectedRevision: 2,
      title: "이름만 변경",
      mappings: [],
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().design.pendingMappings[0].graphicId).toBe(
      draft.graphicId,
    );
    const duplicate = {
      expectedRevision: 3,
      title: "중복",
      mappings: [],
      pendingMappings: [
        {
          key: "secondary",
          title: "보조",
          graphicId: draft.graphicId,
          revision: null,
        },
        {
          key: "secondary",
          title: "다른 보조",
          graphicId: draft.graphicId,
          revision: null,
        },
      ],
    };
    expect(
      (await request("PUT", `${base}/designs/${designId}`, duplicate))
        .statusCode,
    ).toBe(400);
    const personal = {
      ...structuredClone(fixture.draft),
      id: randomUUID(),
      graphicId: randomUUID(),
    };
    expect(
      (
        await request("POST", "/drafts", {
          draft: personal,
          access: { scope: "private" },
        })
      ).statusCode,
    ).toBe(201);
    const inaccessible = {
      expectedRevision: 3,
      title: "다른 개인 원본",
      mappings: [],
      pendingMappings: [
        {
          key: "secondary",
          title: "보조",
          graphicId: personal.graphicId,
          revision: null,
        },
      ],
    };
    expect(
      (
        await request(
          "PUT",
          `${base}/designs/${designId}`,
          inaccessible,
          randomUUID(),
          "fixture-other-editor",
        )
      ).statusCode,
    ).toBe(404);
    expect((await catalog()).versions[0]?.revision).toBe(3);
  });
  it("prevents deleting a role that is used by a pending or immutable binding", async () => {
    const designId = await theme();
    const { draft } = await graphic(designId);
    const removal = {
      expectedRevision: 2,
      title: "주말 프로그램",
      slots: [slots[1]],
    };
    expect((await request("PUT", base, removal)).json().error.code).toBe(
      "program_slot_in_use",
    );
    expect(
      (
        await request("POST", `/drafts/${draft.id}/publish`, {
          expectedRevision: 1,
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await request("POST", `${base}/designs/${designId}/releases`, {
          expectedRevision: 3,
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await request("PUT", `${base}/designs/${designId}`, {
          expectedRevision: 4,
          title: "초안 연결 해제",
          mappings: [],
          pendingMappings: [],
        })
      ).statusCode,
    ).toBe(200);
    expect((await request("PUT", base, removal)).json().error.code).toBe(
      "program_slot_in_use",
    );
    expect((await request("GET", base)).json().program.revision).toBe(2);
  });
  it("orders concurrent graphic publication and pending edits without replaying a late binding", async () => {
    const designId = await theme();
    const { draft } = await graphic(designId);
    const [published, changed] = await Promise.all([
      request("POST", `/drafts/${draft.id}/publish`, { expectedRevision: 1 }),
      request("PUT", `${base}/designs/${designId}`, {
        expectedRevision: 2,
        title: "다음 게시 선택",
        mappings: [],
        pendingMappings: [
          {
            key: "secondary",
            title: "보조",
            graphicId: draft.graphicId,
            revision: null,
          },
        ],
      }),
    ]);
    expect(published.statusCode).toBe(201);
    expect([200, 409]).toContain(changed.statusCode);
    const current = (await catalog()).versions[0];
    expect(current?.revision).toBeGreaterThanOrEqual(3);
    expect(current?.pendingMappings?.length ?? 0).toBe(0);
    expect(current?.mappings).toHaveLength(1);
    expect(current?.mappings[0]?.revision).toBe(1);
  });
  it("fulfills two explicitly pending themes in one transaction with distinct audit receipts", async () => {
    const first = await theme();
    const second = await theme();
    const { draft } = await graphic(first);
    expect(
      (
        await request("PUT", `${base}/designs/${second}`, {
          expectedRevision: 1,
          title: "다른 방송 디자인",
          mappings: [],
          pendingMappings: [
            {
              key: "secondary",
              title: "보조",
              graphicId: draft.graphicId,
              revision: null,
            },
          ],
        })
      ).statusCode,
    ).toBe(200);
    const key = randomUUID();
    const published = await request(
      "POST",
      `/drafts/${draft.id}/publish`,
      { expectedRevision: 1 },
      key,
    );
    expect(published.statusCode).toBe(201);
    for (const design of (await catalog()).versions) {
      expect(design).toMatchObject({ revision: 3, pendingMappings: [] });
      expect(design.mappings[0]).toMatchObject({
        graphicId: draft.graphicId,
        revision: 1,
      });
    }
    expect(
      (
        await request(
          "POST",
          `/drafts/${draft.id}/publish`,
          { expectedRevision: 1 },
          key,
        )
      ).json(),
    ).toEqual(published.json());
    const audits = await pool.query<{ count: string }>(
      `SELECT count(*) FROM v2_authoring.audit WHERE workspace_id=$1 AND action='program.design.resolve'`,
      [fixture.workspaceId],
    );
    expect(audits.rows[0]?.count).toBe("2");
  });
});
