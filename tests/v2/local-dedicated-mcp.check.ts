/** Read-only acceptance of explicitly provisioned local accounts, never output commands. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { configFromEnvironment } from "../../apps/mcp/src/config";
import { readCredential } from "../../apps/mcp/src/credentials";
import { existingEntry, readSetupFile } from "../../apps/mcp/src/setup";

const root = resolve(import.meta.dirname, "../..");
const origin = "http://127.0.0.1:4280";
const targets = ["webcg-disaster", "webcg-automation"];
let checks = 0;
async function get(token: string, path: string, expected: number) {
  const response = await fetch(`${origin}/api/v2${path}`, {
    headers: { authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, expected, `Unexpected status for ${path}`);
  checks++;
  return response.json();
}
let publicKey: string | undefined;
for (const profile of ["disaster", "automation"]) {
  const entry = existingEntry(
    (await readSetupFile(`${root}/.local/mcp/profiles/${profile}.json`)).config,
  );
  const config = configFromEnvironment(entry.env);
  assert.equal(config.apiOrigin, origin);
  const token = (await readCredential(config)).accessToken;
  publicKey = entry.env.WEBCG_MCP_AUTH_PUBLIC_KEY;
  const own = `webcg-${profile}`;
  const context = await get(token, "/session", 200);
  assert.deepEqual(
    context.workspaces.map((w: { id: string }) => w.id),
    [own],
  );
  assert.equal(context.workspaces[0].canManage, undefined);
  assert.equal(
    context.workspaces[0].capabilities.includes("playout.rehearse"),
    profile === "automation" && !!entry.env.WEBCG_MCP_WORKFLOW_RENDERER_ORIGIN,
  );
  assert(context.workspaces[0].capabilities.includes("graphic.publish"));
  assert(context.workspaces[0].capabilities.includes("playout.edit"));
  for (const target of [...targets, "webcg-v2-local"])
    await get(
      token,
      `/workspaces/${target}/catalog/grid?limit=1`,
      target === own ? 200 : 403,
    );
  // Even the dedicated account cannot invite other members into its operator-managed space.
  await get(token, `/workspaces/${own}/invitations`, 403);
  const transport = new StdioClientTransport({
    command: entry.command,
    args: entry.args,
    cwd: entry.cwd,
    env: entry.env,
    stderr: "pipe",
  });
  transport.stderr?.on("data", () => undefined);
  const client = new Client({
    name: "dedicated-account-acceptance",
    version: "1",
  });
  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "webcg_list_grids",
      arguments: { limit: 1 },
    });
    assert(!result.isError, "MCP default workspace lookup failed");
    checks++;
    const denied = await client.callTool({
      name: "webcg_list_grids",
      arguments: {
        workspaceId:
          profile === "disaster" ? "webcg-automation" : "webcg-disaster",
      },
    });
    assert.equal(denied.isError, true);
    checks++;
  } finally {
    await client.close();
    await transport.close();
  }
}
const secrets = JSON.parse(
  await readFile(`${root}/.local/v2/secrets.json`, "utf8"),
);
assert.equal(secrets.marker, "webcg-v2-local-v1");
assert(publicKey);
for (const account of ["editor", "viewer"]) {
  const response: Response = await fetch(
    "http://127.0.0.1:56441/auth/v1/token?grant_type=password",
    {
      method: "POST",
      headers: { apikey: publicKey, "content-type": "application/json" },
      body: JSON.stringify({
        email: `${account}@webcg.local`,
        password: secrets[account],
      }),
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    },
  );
  assert.equal(
    response.status,
    200,
    "Existing account test login failed; no password reset attempted",
  );
  const { access_token: token } = await response.json();
  const context = await get(token, "/session", 200);
  assert(
    !context.workspaces.some((w: { id: string }) => targets.includes(w.id)),
  );
  for (const target of targets)
    await get(token, `/workspaces/${target}/catalog/grid?limit=1`, 403);
}
console.info(
  JSON.stringify({
    status: "passed",
    checks,
    profiles: ["disaster", "automation"],
    outputCommands: 0,
  }),
);
