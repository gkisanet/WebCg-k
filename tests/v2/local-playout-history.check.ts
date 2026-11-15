/** Real Auth and HTTP acceptance for the readonly ledger, after the urgent fixture. */
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type PlayoutExecutionHistoryPage,
  type PlayoutExecutionSession,
  playoutExecutionHistoryPageSchema,
} from "@webcg/contracts";
import { createApi } from "../../apps/api/src/app";
import { LocalAssetFiles } from "../../apps/api/src/asset-files";
import { supabaseAuthentication } from "../../apps/api/src/auth";
import { createPool } from "../../apps/api/src/db";
import { RegisteredFonts } from "../../apps/api/src/registered-fonts";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/playout-execution-history";
await mkdir(out, { recursive: true });
const fixture = JSON.parse(
  await readFile(".local/v2/playout-urgent/browser/fixture.json", "utf8"),
) as {
  workspace: string;
  accounts: Record<"A" | "B", { id: string; email: string; password: string }>;
};
assert(/^urgent-team-[a-f0-9]+$/.test(fixture.workspace));
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as { marker: string; jwt: string; apiDb: string };
assert.equal(secrets.marker, "webcg-v2-local-v1");
const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const jwtBody = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role: "anon", exp: Math.floor(Date.now() / 1000) + 3600 })}`;
const anon = `${jwtBody}.${createHmac("sha256", secrets.jwt).update(jwtBody).digest("base64url")}`;
const credentials = { A: "", B: "" };
const privateValues = [
  anon,
  fixture.accounts.A.password,
  fixture.accounts.B.password,
];
const clean = (value: unknown) => {
  let text = String(value);
  for (const secret of privateValues)
    text = text.replaceAll(secret, "[redacted]");
  return text;
};
const pool = createPool(
  `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
);
const app = createApi({
  pool,
  authenticate: supabaseAuthentication(
    "http://127.0.0.1:56441",
    anon,
    undefined,
    true,
  ),
  assetFiles: new LocalAssetFiles(path.join(process.cwd(), ".local/v2/assets")),
  registeredFonts: await RegisteredFonts.fromFile(
    path.join(process.cwd(), ".local/v2/registered-fonts.json"),
  ),
});
const checks: string[] = [];
const existingApi = process.env.WEBCG_V2_HISTORY_API;
assert(
  existingApi === undefined || existingApi === "http://127.0.0.1:4280",
  "Only the explicitly selected ordinary local API is permitted",
);
const requests: Array<{ method: string; path: string; status: number }> = [];
let origin = "";
let historyPath = "";
const cleanup = { api: false, pool: false };
const record = (value: string) => {
  checks.push(value);
  console.log(value);
};
async function request(relative: string, actor: "A" | "B" | null = "A") {
  const response = await fetch(origin + relative, {
    ...(actor
      ? { headers: { authorization: `Bearer ${credentials[actor]}` } }
      : {}),
    signal: AbortSignal.timeout(10000),
  });
  requests.push({ method: "GET", path: relative, status: response.status });
  return response;
}
async function history(
  query = "",
  actor: "A" | "B" = "A",
): Promise<PlayoutExecutionHistoryPage> {
  const response = await request(historyPath + query, actor);
  assert.equal(response.status, 200, "Actual history HTTP request failed");
  return playoutExecutionHistoryPageSchema.parse(await response.json());
}
async function databaseDigest() {
  const data: unknown[] = [];
  for (const table of [
    "playout_sessions",
    "playout_controllers",
    "playout_execution_commands",
    "playout_renderer_credentials",
    "playout_renderer_bootstraps",
    "operations",
    "audit",
  ])
    data.push(
      (
        await pool.query(
          `SELECT to_jsonb(row) AS value FROM v2_authoring.${table} row WHERE workspace_id=$1 ORDER BY to_jsonb(row)::text`,
          [fixture.workspace],
        )
      ).rows,
    );
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}
try {
  for (const actor of ["A", "B"] as const) {
    const response = await fetch(
      "http://127.0.0.1:56441/auth/v1/token?grant_type=password",
      {
        method: "POST",
        headers: { apikey: anon, "content-type": "application/json" },
        body: JSON.stringify({
          email: fixture.accounts[actor].email,
          password: fixture.accounts[actor].password,
        }),
        signal: AbortSignal.timeout(10000),
      },
    );
    assert.equal(response.status, 200, "Disposable local account login failed");
    const signedIn = (await response.json()) as {
      access_token: string;
      user: { id: string };
    };
    assert.equal(signedIn.user.id, fixture.accounts[actor].id);
    credentials[actor] = signedIn.access_token;
    assert(credentials[actor]);
    privateValues.push(credentials[actor]);
  }
  origin = existingApi ?? (await app.listen({ host: "127.0.0.1", port: 0 }));
  const base = `/api/v2/workspaces/${fixture.workspace}/playout-projects/project/sessions`;
  const sessionsResponse = await request(base);
  assert.equal(sessionsResponse.status, 200);
  const session = (
    (await sessionsResponse.json()) as { sessions: PlayoutExecutionSession[] }
  ).sessions[0];
  assert(session && session.sequence >= 2 && session.identity.profile === "hd");
  historyPath = `${base}/${session.identity.sessionId}/commands`;
  const before = await databaseDigest();

  const first = await history("?limit=1");
  assert.equal(first.commands.length, 1);
  assert.equal(first.nextBeforeSequence, first.commands.at(-1)?.sequence);
  assert.equal(first.identity.sessionId, session.identity.sessionId);
  assert.equal(first.latestCommandSequence, session.sequence);
  assert.equal(first.lastConfirmedCommandSequence, session.progress);
  record(
    "Real local Auth and HTTP return an exact session's bounded command ledger with accepted/applied progress separate",
  );

  const collected = [...first.commands];
  let page = first;
  let pages = 1;
  while (page.nextBeforeSequence !== null) {
    assert(pages++ < 1000, "History cursor did not terminate");
    page = await history(
      `?limit=1&throughSequence=${first.throughSequence}&beforeSequence=${page.nextBeforeSequence}`,
    );
    assert.equal(page.throughSequence, first.throughSequence);
    collected.push(...page.commands);
  }
  const expected = (
    await pool.query<{ id: string; sequence: string }>(
      "SELECT id,sequence FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1 AND session_id=$2 AND sequence<=$3 ORDER BY sequence DESC",
      [fixture.workspace, session.identity.sessionId, first.throughSequence],
    )
  ).rows;
  assert.deepEqual(
    collected.map((command) => [command.id, command.sequence]),
    expected.map((row) => [row.id, Number(row.sequence)]),
  );
  assert.equal(
    new Set(collected.map((command) => command.id)).size,
    collected.length,
  );
  assert.equal(
    new Set(collected.map((command) => command.sequence)).size,
    collected.length,
  );
  assert(
    collected.some(
      (command) =>
        command.action.kind === "take" && command.status === "applied",
    ),
  );
  record(
    "Keyset pages preserve every real command identity and sequence without duplication or omission",
  );

  const readerPage = await history("?limit=1", "B");
  assert.deepEqual(readerPage.commands, first.commands);
  const readerMembership = (
    await pool.query<{ capabilities: string[] }>(
      "SELECT capabilities FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
      [fixture.workspace, fixture.accounts.B.id],
    )
  ).rows[0];
  assert(readerMembership);
  assert(readerMembership.capabilities.includes("draft.read"));
  assert(!readerMembership.capabilities.includes("playout.rehearse"));
  record(
    "A real reader account can read the existing command DTO without acquiring rehearsal or controller authority",
  );

  assert.equal((await request(historyPath, null)).status, 401);
  assert.equal(
    (
      await request(
        historyPath.replace(fixture.workspace, `${fixture.workspace}-missing`),
      )
    ).status,
    403,
  );
  assert.equal(
    (await request(historyPath.replace("/project/", "/missing-project/")))
      .status,
    404,
  );
  assert.equal(
    (
      await request(
        historyPath.replace(session.identity.sessionId, "missing-session"),
      )
    ).status,
    404,
  );
  record(
    "Missing authentication and foreign workspace/project/session boundaries reject the actual HTTP request",
  );

  for (const query of [
    "?limit=26",
    "?limit=1e2",
    "?limit=1&limit=2",
    "?beforeSequence=0",
    "?throughSequence=9007199254740992",
    "?throughSequence=01",
    "?after=unexpected",
    `?throughSequence=${first.latestCommandSequence + 1}`,
  ])
    assert.equal(
      (await request(historyPath + query)).status,
      400,
      `Invalid query was accepted: ${query}`,
    );
  record(
    "Actual query parsing rejects excessive, duplicate, ambiguous, unsafe and future cursors",
  );

  assert.equal(await databaseDigest(), before);
  const finalResponse = await request(`${base}/${session.identity.sessionId}`);
  assert.equal(finalResponse.status, 200);
  assert.deepEqual(
    ((await finalResponse.json()) as { session: PlayoutExecutionSession })
      .session,
    session,
  );
  assert(requests.every((entry) => entry.method === "GET"));
  record(
    "All history reads preserve the execution tables, command statuses, desired/observed output, current lease and operation/audit records",
  );
  await writeFile(
    `${out}/http-result.json`,
    JSON.stringify(
      {
        passed: checks.length,
        checks,
        requests,
        pages,
        commands: collected.length,
        stateUnchanged: true,
        actualAuth: true,
        fakeSuccessResponses: false,
        outputCommandsIssued: 0,
        sharedApiUsed: existingApi !== undefined,
      },
      null,
      2,
    ),
  );
} catch (error) {
  await writeFile(
    `${out}/http-result.json`,
    JSON.stringify(
      { passed: checks.length, checks, requests, failure: clean(error) },
      null,
      2,
    ),
  );
  throw new Error(clean(error));
} finally {
  await app.close();
  cleanup.api = true;
  await pool.end();
  cleanup.pool = true;
  await writeFile(`${out}/http-cleanup.json`, JSON.stringify(cleanup, null, 2));
}
console.log(
  `Passed ${checks.length} actual Auth/HTTP readonly history checks.`,
);
