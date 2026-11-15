/** Manual fresh-environment check; only the disposable 56452/56451 stack is accepted. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type CuesheetDesignPlan,
  isCuesheetGraphic,
  parseGraphicPublication,
} from "@webcg/contracts";
import { createApi } from "../../apps/api/src/app";
import { LocalAssetFiles } from "../../apps/api/src/asset-files";
import type { CuesheetRecord } from "../../apps/api/src/cuesheets";
import { createPool } from "../../apps/api/src/db";
import {
  readStartSeed,
  remapSeed,
  seedTables,
} from "../../apps/api/src/start-seed-data";

const root = fileURLToPath(new URL("../../", import.meta.url));
process.chdir(root);
const local = resolve(
  process.env.WEBCG_SEED_VERIFICATION_LOCAL ??
    resolve(root, ".local/seed-verification/run"),
);
const secrets = JSON.parse(await readFile(join(local, "secrets.json"), "utf8"));
const database = `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56452/webcg_v2_dev`;
const origin = "http://127.0.0.1:56451";
const env = {
  ...process.env,
  WEBCG_START_SEED_LOCAL_DIR: local,
  WEBCG_START_SEED_DATABASE_URL: database,
  WEBCG_START_SEED_AUTH_ORIGIN: origin,
};
function apply(extra = {}) {
  return spawnSync(
    "corepack",
    [
      "pnpm",
      "--filter",
      "@webcg/api",
      "exec",
      "node",
      "--import",
      "tsx",
      "src/start-seed.ts",
      "apply",
    ],
    { cwd: root, env: { ...env, ...extra }, encoding: "utf8", timeout: 60000 },
  );
}
const applied = apply();
assert.equal(applied.status, 0, applied.stderr);
const receipt = JSON.parse(
  await readFile(join(local, "start-seed-accounts.json"), "utf8"),
) as {
  accounts: { actorId: string; id: string; email: string; password: string }[];
};
const { seed } = await readStartSeed(join(root, "infra/start-seed"));
const identities = new Map(receipt.accounts.map((a) => [a.actorId, a.id]));
const tables = remapSeed(seed.tables, identities);
const pool = createPool(database);
const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const body = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ role: "anon", iss: "supabase", exp: Math.floor(Date.now() / 1000) + 600 })}`;
const anon = `${body}.${createHmac("sha256", secrets.jwt).update(body).digest("base64url")}`;
const tokens = new Map<string, string>();
for (const account of receipt.accounts) {
  const response = await fetch(`${origin}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: anon, "content-type": "application/json" },
    body: JSON.stringify({ email: account.email, password: account.password }),
  });
  assert.equal(response.status, 200, `New Auth login failed: ${account.email}`);
  const login = await response.json();
  assert.equal(login.user.id, account.id);
  assert.notEqual(account.id, account.actorId);
  tokens.set(account.id, login.access_token);
}
// Real GoTrue /user validation on a separate transport port; no fixture identities.
const app = createApi({
  pool,
  assetFiles: new LocalAssetFiles(join(local, "assets")),
  authenticate: async (token) => {
    const response = await fetch(`${origin}/auth/v1/user`, {
      headers: { apikey: anon, authorization: `Bearer ${token}` },
    });
    if (!response.ok) return null;
    const user = await response.json();
    return { id: user.id, label: user.email };
  },
});
let requests = 0;
async function request(actor: string, url: string, payload?: object) {
  requests++;
  const response = await app.inject({
    method: payload ? "POST" : "GET",
    url,
    headers: {
      authorization: `Bearer ${tokens.get(actor)}`,
      "idempotency-key": randomUUID(),
    },
    ...(payload ? { payload } : {}),
  });
  assert.equal(
    response.statusCode,
    200,
    `${url}: ${response.body.slice(0, 500)}`,
  );
  return response;
}
try {
  // Full row comparison verifies release/default pointers, private ownership and provenance.
  for (const table of seedTables) {
    const rows = (await pool.query(`SELECT * FROM v2_authoring.${table}`)).rows;
    const normalize = (value: unknown) =>
      JSON.stringify(JSON.parse(JSON.stringify(value)), (_key, item) =>
        item && typeof item === "object" && !Array.isArray(item)
          ? Object.fromEntries(
              Object.entries(item).sort(([a], [b]) => a.localeCompare(b)),
            )
          : item,
      );
    assert.deepEqual(
      rows.map(normalize).sort(),
      tables[table].map(normalize).sort(),
      table,
    );
  }
  for (const a of receipt.accounts) await request(a.id, "/api/v2/session");
  for (const workspace of tables.workspaces) {
    const actor = String(workspace.owner_actor_id);
    const base = `/api/v2/workspaces/${workspace.id}`;
    for (const endpoint of [
      "programs",
      "drafts",
      "publications",
      "catalog/grid",
      "catalog/html",
      "html-publications",
      "assets",
      "cuesheets",
    ])
      await request(actor, `${base}/${endpoint}`);
  }
  for (const p of tables.programs) {
    const owner = tables.workspaces.find(
      (w) => w.id === p.workspace_id,
    )?.owner_actor_id;
    await request(
      String(owner),
      `/api/v2/workspaces/${p.workspace_id}/programs/${p.id}/designs`,
    );
  }
  for (const release of tables.program_design_releases) {
    const owner = tables.workspaces.find(
      (w) => w.id === release.workspace_id,
    )?.owner_actor_id;
    await request(
      String(owner),
      `/api/v2/workspaces/${release.workspace_id}/programs/${release.program_id}/designs/${release.design_id}/releases/${release.revision}`,
    );
  }
  for (const cue of tables.cuesheets) {
    const owner = tables.workspaces.find(
      (w) => w.id === cue.workspace_id,
    )?.owner_actor_id;
    await request(
      String(owner),
      `/api/v2/workspaces/${cue.workspace_id}/cuesheets/${cue.id}`,
    );
  }
  for (const asset of tables.assets) {
    const doc = asset.document as { descriptor: { url: string } };
    await request(String(asset.owner_actor_id), doc.descriptor.url);
  }
  for (const row of tables.html_catalog_publications) {
    const owner = tables.workspaces.find(
      (w) => w.id === row.workspace_id,
    )?.owner_actor_id;
    await request(
      String(owner),
      `/api/v2/workspaces/${row.workspace_id}/html-publications/${row.id}/revisions/${row.revision}`,
    );
  }
  const exampleSpace = tables.workspaces.find((w) => w.name === "KBS[본사]");
  assert(exampleSpace);
  const exampleUrl = `/api/v2/workspaces/${exampleSpace.id}/cuesheets/starter-broadcast-cuesheet`;
  const example = (
    await request(String(exampleSpace.owner_actor_id), exampleUrl)
  ).json<CuesheetRecord>();
  requests++;
  const savedExample = await app.inject({
    method: "PUT",
    url: exampleUrl,
    headers: {
      authorization: `Bearer ${tokens.get(String(exampleSpace.owner_actor_id))}`,
      "idempotency-key": randomUUID(),
    },
    payload: {
      expectedRevision: example.cuesheet.revision,
      title: example.cuesheet.title,
      airDate: example.cuesheet.airDate,
      programId: example.cuesheet.programId,
      items: example.items,
    },
  });
  assert.equal(
    savedExample.statusCode,
    200,
    "Example cue must remain editable",
  );
  assert.deepEqual(
    savedExample.json<CuesheetRecord>().items.map((i) => i.id),
    example.items.map((i) => i.id),
  );
  const seoul = tables.workspaces.find((w) => w.name === "KBS[본사]");
  assert(seoul);
  const outsider = receipt.accounts.find(
    (a) =>
      !tables.memberships.some(
        (m) =>
          m.workspace_id === seoul.id &&
          m.actor_id === a.id &&
          m.revoked_at === null,
      ),
  );
  assert(
    outsider,
    "The snapshot must contain an account outside the headquarters workspace",
  );
  const denied = await app.inject({
    url: `/api/v2/workspaces/${seoul.id}/drafts`,
    headers: { authorization: `Bearer ${tokens.get(outsider.id)}` },
  });
  assert.equal(denied.statusCode, 403);
  const cueId = "news7-autumn-compare-20261029";
  const cueUrl = `/api/v2/workspaces/${seoul.id}/cuesheets/${cueId}`;
  const actor = String(seoul.owner_actor_id);
  let current = (await request(actor, cueUrl)).json<CuesheetRecord>();
  const publications = tables.publications.map((row) =>
    parseGraphicPublication(row.document),
  );
  const content = (record: CuesheetRecord) =>
    record.items.map((item) => {
      let values: Record<string, unknown> | undefined;
      if (isCuesheetGraphic(item)) {
        const publication = publications.find(
          (p) =>
            p.workspaceId === item.workspaceId &&
            p.definition.id === item.instance.definitionRef.id &&
            p.definition.revision === item.instance.definitionRef.revision,
        );
        assert(publication);
        values = {
          ...Object.fromEntries(
            publication.definition.base.fields
              .filter((f) => f.default !== undefined)
              .map((f) => [f.id, f.default]),
          ),
          ...item.data.values,
        };
      }
      return { id: item.id, parentId: item.parentId, values };
    });
  const originalContent = content(current);
  for (const design of tables.program_designs) {
    const ref = {
      id: design.id,
      revision: Number(design.published_revision),
    };
    const plan = (
      await request(actor, `${cueUrl}/design-plan`, {
        expectedRevision: current.cuesheet.revision,
        design: ref,
      })
    ).json<CuesheetDesignPlan>();
    assert.equal(plan.rows.filter((r) => r.reason !== "matched").length, 0);
    const choices = plan.rows.map((row) => ({
      itemId: row.itemId,
      mappingKey: row.selectedMappingKey,
      keepOverrides: true,
    }));
    current = (
      await request(actor, `${cueUrl}/design-apply`, {
        expectedRevision: current.cuesheet.revision,
        design: ref,
        choices,
      })
    ).json<CuesheetRecord>();
    assert.deepEqual(content(current), originalContent);
    assert.deepEqual(current.cuesheet.designRef, ref);
  }
  const revision = current.cuesheet.revision;
  assert.equal(apply().status, 0, "Reapplying should preserve edits");
  assert.equal(
    (await request(actor, cueUrl)).json<CuesheetRecord>().cuesheet.revision,
    revision,
  );
  const conflict = join(local, "no-receipt");
  await mkdir(conflict, { recursive: true });
  await writeFile(join(conflict, "secrets.json"), JSON.stringify(secrets), {
    mode: 0o600,
  });
  const refused = apply({ WEBCG_START_SEED_LOCAL_DIR: conflict });
  assert.notEqual(
    refused.status,
    0,
    "A pre-existing workspace must not be overwritten",
  );
  assert.match(refused.stderr, /existing data and passwords were preserved/);
  for (const table of [
    "playout_sessions",
    "program_output_links",
    "output_clients",
    "automation_jobs",
    "ai_settings",
  ])
    assert.equal(
      Number(
        (await pool.query(`SELECT count(*) count FROM v2_authoring.${table}`))
          .rows[0].count,
      ),
      0,
      table,
    );
  const report = {
    passed: true,
    seedId: seed.id,
    freshAuthLogins: receipt.accounts.length,
    comparedTables: seedTables.length,
    apiRequests: requests,
    files: seed.files.length,
    themeChanges: tables.program_designs.length,
    editsPreservedOnReapply: true,
    existingWorkspaceRefused: true,
    runtimeConnectionsRestored: 0,
  };
  await mkdir(local, { recursive: true });
  await writeFile(
    join(local, "verification.json"),
    `${JSON.stringify(report, null, 2)}\n`,
  );
  console.info(JSON.stringify(report));
} finally {
  await app.close();
  await pool.end();
}
