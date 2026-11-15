/** Explicit local operator provisioning. Rehearsal upgrade requires --enable-rehearsal. */
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Capability } from "@webcg/contracts";
import { z } from "zod";
import { configFromEnvironment } from "../../mcp/src/config";
import { login } from "../../mcp/src/login";
import {
  checkSetupConnection,
  existingEntry,
  makeSetupEntry,
  readSetupFile,
  saveSetupFile,
} from "../../mcp/src/setup";
import { bootstrapWorkspace } from "./bootstrap-workspace";
import { createPool } from "./db";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const secrets = JSON.parse(
  await readFile(`${root}.local/v2/secrets.json`, "utf8"),
);
assert.equal(secrets.marker, "webcg-v2-local-v1");
const authOrigin = "http://127.0.0.1:56441";
const apiOrigin = "http://127.0.0.1:4280";
const marker = "webcg-dedicated-automation-v1";
const enableRehearsal = process.argv.includes("--enable-rehearsal");
const definitions = [
  {
    profile: "disaster",
    name: "재난자막 전용",
    workspaceId: "webcg-disaster",
    email: "disaster@webcg.local",
  },
  {
    profile: "automation",
    name: "자동화 전용",
    workspaceId: "webcg-automation",
    email: "automation@webcg.local",
  },
];
const grants: Capability[] = [
  "draft.read",
  "draft.edit",
  "graphic.publish",
  "graphic.fork",
  "cuesheet.edit",
  "playout.edit",
  "asset.use",
  "asset.upload",
];
const accountSchema = z.strictObject({
  profile: z.string(),
  email: z.string(),
  password: z.string().min(24),
});
const accountsFile = `${root}.local/mcp/dedicated-accounts.json`;
await mkdir(`${root}.local/mcp`, { recursive: true, mode: 0o700 });
try {
  const file = await open(accountsFile, "wx", 0o600);
  try {
    await file.writeFile(
      JSON.stringify(
        {
          marker,
          accounts: definitions.map((d) => ({
            profile: d.profile,
            email: d.email,
            password: randomBytes(24).toString("base64url"),
          })),
        },
        null,
        2,
      ),
    );
    await file.sync();
  } finally {
    await file.close();
  }
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
}
const file = await open(
  accountsFile,
  constants.O_RDONLY | constants.O_NOFOLLOW,
);
let accounts: z.infer<typeof accountSchema>[];
try {
  const stat = await file.stat();
  assert(stat.isFile() && stat.size < 20000 && (stat.mode & 0o777) === 0o600);
  assert(!process.getuid || stat.uid === process.getuid());
  const saved = z
    .strictObject({
      marker: z.literal(marker),
      accounts: z.array(accountSchema).length(2),
    })
    .parse(JSON.parse(await file.readFile("utf8")));
  accounts = saved.accounts;
} finally {
  await file.close();
}
const jwt = (role: string) => {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const payload = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role, exp: 2208988800 })}`;
  return `${payload}.${createHmac("sha256", secrets.jwt).update(payload).digest("base64url")}`;
};
const publicKey = jwt("anon");
const headers = {
  apikey: publicKey,
  authorization: `Bearer ${jwt("service_role")}`,
  "content-type": "application/json",
};
const users: {
  id: string;
  email: string;
  app_metadata?: { webcgProvisioner?: string };
}[] = [];
for (let page = 1; ; page++) {
  assert(page <= 100, "Local user listing exceeded limit");
  const response = await fetch(
    `${authOrigin}/auth/v1/admin/users?page=${page}&per_page=100`,
    {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    },
  );
  assert.equal(response.status, 200, "Local Auth unavailable");
  const batch = (await response.json()).users as typeof users;
  users.push(...batch);
  if (batch.length < 100) break;
}
const pool = createPool(
  `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
);
try {
  for (const definition of definitions) {
    const account = accounts.find((a) => a.profile === definition.profile);
    assert(
      account?.email === definition.email,
      "Dedicated account file mismatch",
    );
    let user = users.find((u) => u.email === definition.email);
    if (user)
      assert.equal(
        user.app_metadata?.webcgProvisioner,
        marker,
        "Refusing to adopt an existing unrelated account",
      );
    else {
      // Refuse to create an account against a workspace that already belongs to someone else.
      const existing = await pool.query(
        "SELECT 1 FROM v2_authoring.workspaces WHERE id=$1",
        [definition.workspaceId],
      );
      assert.equal(
        existing.rowCount,
        0,
        "Dedicated workspace ID already exists",
      );
      const response = await fetch(`${authOrigin}/auth/v1/admin/users`, {
        method: "POST",
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify({
          email: account.email,
          password: account.password,
          email_confirm: true,
          app_metadata: { webcgProvisioner: marker },
          user_metadata: { name: definition.name },
        }),
      });
      assert.equal(response.status, 200, "Dedicated account creation failed");
      user = (await response.json()) as (typeof users)[number];
    }
    assert(user?.id, "Missing account identity");
    const capabilities = [
      ...grants,
      ...(definition.profile === "automation"
        ? ["font.register" as const]
        : []),
    ];
    const existing = await pool.query(
      "SELECT owner_actor_id FROM v2_authoring.workspaces WHERE id=$1",
      [definition.workspaceId],
    );
    if (!existing.rowCount) {
      const memberships = await pool.query(
        "SELECT 1 FROM v2_authoring.memberships WHERE actor_id=$1",
        [user.id],
      );
      assert.equal(
        memberships.rowCount,
        0,
        "Refusing to expand an account with existing memberships",
      );
      await bootstrapWorkspace(pool, {
        workspaceId: definition.workspaceId,
        actorId: user.id,
        capabilities,
        jobRole: "other",
      });
    } else
      assert.equal(
        existing.rows[0].owner_actor_id,
        null,
        "Dedicated workspace must remain operator-managed",
      );
    const memberships = await pool.query<{
      actor_id: string;
      workspace_id: string;
      capabilities: string[];
    }>(
      "SELECT actor_id,workspace_id,capabilities FROM v2_authoring.memberships WHERE workspace_id=$1 OR actor_id=$2",
      [definition.workspaceId, user.id],
    );
    assert.equal(
      memberships.rowCount,
      1,
      "Dedicated workspace/account isolation changed; no grants overwritten",
    );
    const membership = memberships.rows[0];
    assert(membership, "Dedicated membership missing");
    assert.equal(membership.actor_id, user.id);
    assert.equal(membership.workspace_id, definition.workspaceId);
    if (
      definition.profile === "automation" &&
      (enableRehearsal || membership.capabilities.includes("playout.rehearse"))
    ) {
      if (!membership.capabilities.includes("playout.rehearse")) {
        assert.deepEqual(
          [...membership.capabilities].sort(),
          [...capabilities].sort(),
          "Refusing to upgrade changed grants",
        );
        const updated = await pool.query(
          "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.rehearse'),authority_revision=authority_revision+1 WHERE actor_id=$1 AND workspace_id=$2 AND capabilities=$3::text[] AND authority_revision<9007199254740991",
          [user.id, definition.workspaceId, membership.capabilities],
        );
        assert.equal(
          updated.rowCount,
          1,
          "Dedicated grant changed concurrently",
        );
        membership.capabilities.push("playout.rehearse");
      }
      capabilities.push("playout.rehearse");
    }
    assert.deepEqual(
      [...membership.capabilities].sort(),
      [...capabilities].sort(),
      "Dedicated grants changed; no grants overwritten",
    );
    await pool.query(
      "UPDATE v2_authoring.workspaces SET name=$2 WHERE id=$1 AND name IS NULL",
      [definition.workspaceId, definition.name],
    );
    const profileFile = `${root}.local/mcp/profiles/${definition.profile}.json`;
    const previous = await readSetupFile(profileFile);
    const previousEntry = Object.hasOwn(
      previous.config.mcpServers ?? {},
      "webcg",
    )
      ? existingEntry(previous.config)
      : undefined;
    if (previousEntry) {
      assert.equal(
        previousEntry.env.WEBCG_MCP_EXPECTED_ACTOR_ID,
        user.id,
        "Refusing to replace another account profile",
      );
      assert.equal(
        previousEntry.env.WEBCG_MCP_CREDENTIAL_FILE,
        `${root}.local/mcp/${definition.profile}.json`,
      );
    }
    const entry = makeSetupEntry(
      root,
      {
        WEBCG_MCP_API_ORIGIN: apiOrigin,
        WEBCG_MCP_AUTH_ORIGIN: authOrigin,
        WEBCG_MCP_AUTH_PUBLIC_KEY: publicKey,
        WEBCG_MCP_ALLOW_LOCAL_HTTP: "1",
        WEBCG_MCP_WORKSPACE_IDS: definition.workspaceId,
        WEBCG_MCP_DEFAULT_WORKSPACE_ID: definition.workspaceId,
        WEBCG_MCP_EXPECTED_ACTOR_ID: user.id,
        WEBCG_MCP_CREDENTIAL_FILE: `${root}.local/mcp/${definition.profile}.json`,
        ...(definition.profile === "automation" && enableRehearsal
          ? { WEBCG_MCP_WORKFLOW_RENDERER_ORIGIN: "http://127.0.0.1:5277" }
          : {}),
      },
      previousEntry,
    );
    await login(configFromEnvironment(entry.env), {
      authOrigin,
      publicKey,
      email: account.email,
      password: account.password,
    });
    const check = await checkSetupConnection(entry);
    await saveSetupFile(profileFile, previous, entry);
    console.info(
      JSON.stringify({
        profile: definition.profile,
        email: definition.email,
        workspaceId: definition.workspaceId,
        capabilities,
        members: 1,
        tools: check.toolCount,
        profileFile,
      }),
    );
  }
} finally {
  await pool.end();
}
console.info(
  "Dedicated accounts ready. Passwords remain in the local 0600 file. Rehearsal upgrades require --enable-rehearsal; no invitations granted.",
);
