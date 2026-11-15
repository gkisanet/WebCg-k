import { randomUUID } from "node:crypto";
import type { Authenticate } from "../../../apps/api/src/auth";
import type { createPool } from "../../../apps/api/src/db";
import { authoringFixture } from "../fixtures/authoring";

/** Refuse generic DATABASE_URL and any non-isolated target. Never truncate/reset a database. */
export function fixtureDatabaseUrl() {
  const value = process.env.WEBCG_V2_TEST_DATABASE_URL;
  if (!value)
    throw new Error(
      "WEBCG_V2_TEST_DATABASE_URL required: start compose.v2-test.yaml; API tests never silently skip",
    );
  const url = new URL(value);
  if (
    url.protocol !== "postgresql:" ||
    url.hostname !== "127.0.0.1" ||
    url.port !== "56437" ||
    url.pathname !== "/webcg_v2_test" ||
    url.username !== "webcg_v2" ||
    url.search ||
    url.hash
  )
    throw new Error(
      "Refusing a database outside the isolated v2 fixture target",
    );
  return value;
}

// Exists in tests only. The server entry point cannot select this adapter.
export const fixtureAuthentication: Authenticate = async (token) => {
  if (token === "fixture-editor") return { id: "editor" };
  if (token === "fixture-viewer") return { id: "viewer" };
  if (token === "fixture-other-editor") return { id: "other-editor" };
  return null;
};

export async function seedWorkspace(pool: ReturnType<typeof createPool>) {
  const workspaceId = `fixture-${randomUUID()}`;
  await pool.query("INSERT INTO v2_authoring.workspaces(id) VALUES ($1)", [
    workspaceId,
  ]);
  await pool.query(
    `INSERT INTO v2_authoring.memberships(workspace_id, actor_id, capabilities)
     VALUES ($1, 'editor', ARRAY['draft.read','draft.edit','graphic.publish','cuesheet.edit','asset.use','asset.upload','font.register']),
     ($1, 'other-editor', ARRAY['draft.read','draft.edit','graphic.publish','cuesheet.edit','asset.use','asset.upload','font.register']),
     ($1, 'viewer', ARRAY['draft.read','asset.use'])`,
    [workspaceId],
  );
  const draft = authoringFixture().draft;
  draft.workspaceId = workspaceId;
  await pool.query(
    `INSERT INTO v2_authoring.programs(workspace_id, id, title)
     VALUES ($1, 'weekend', '주말 프로그램')`,
    [workspaceId],
  );
  return { workspaceId, draft, base: `/api/v2/workspaces/${workspaceId}` };
}

/** Deterministic worker double for API permission/transaction tests, not browser execution evidence. */
export const fixtureHtmlValidator: import("../../../apps/api/src/html-validations").HtmlValidator =
  async () => ({ passed: true, diagnostics: [] });
