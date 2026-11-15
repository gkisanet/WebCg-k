import { once } from "node:events";
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { saveCredential } from "../../apps/mcp/src/credentials";
import {
  checkSetupConnection,
  existingEntry,
  makeSetupEntry,
  readSetupFile,
  saveSetupFile,
} from "../../apps/mcp/src/setup";

const directories: string[] = [];
async function temporary() {
  const directory = await mkdtemp(join(tmpdir(), "webcg setup test "));
  directories.push(directory);
  return directory;
}
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});
function entry(credential: string, origin = "https://api.example.test") {
  return makeSetupEntry(resolve("."), {
    WEBCG_MCP_API_ORIGIN: origin,
    WEBCG_MCP_CREDENTIAL_FILE: credential,
    WEBCG_MCP_WORKSPACE_IDS: "workspace-a,workspace-b",
    WEBCG_MCP_ALLOW_LOCAL_HTTP: "1",
  });
}

it.each([
  "{",
  "[]",
  "null",
  '{"mcpServers":[]}',
  '{"mcpServers":null}',
  '{"mcpServers":"bad"}',
])(
  "rejects malformed settings without changing original bytes (%s)",
  async (original) => {
    const file = join(await temporary(), "mcp_config.json");
    await writeFile(file, original);
    await expect(readSetupFile(file)).rejects.toThrow("invalid_setup_file");
    expect(await readFile(file, "utf8")).toBe(original);
  },
);

it("preserves other servers, WebCG restrictions and env, backs up exact bytes, and is idempotent", async () => {
  const directory = await temporary();
  const file = join(directory, "mcp_config.json");
  const originalEntry = {
    ...entry(join(directory, "credential.json")),
    disabled: true,
    disabledTools: ["webcg_save_html_draft"],
  };
  originalEntry.env.WEBCG_MCP_REHEARSAL_PROJECTS = JSON.stringify([
    { workspaceId: "workspace-a", projectId: "test-project" },
  ]);
  const original = JSON.stringify({
    extra: { keep: true },
    mcpServers: { other: { command: "untouched" }, webcg: originalEntry },
  });
  await writeFile(file, original);
  const snapshot = await readSetupFile(file);
  const updated = makeSetupEntry(
    resolve("."),
    { WEBCG_MCP_API_ORIGIN: "https://new.example.test" },
    existingEntry(snapshot.config),
  );
  const backup = await saveSetupFile(file, snapshot, updated);
  expect(backup).toBeTruthy();
  expect(await readFile(backup as string, "utf8")).toBe(original);
  expect((await stat(backup as string)).mode & 0o777).toBe(0o600);
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  const saved = JSON.parse(await readFile(file, "utf8"));
  expect(saved.extra).toEqual({ keep: true });
  expect(saved.mcpServers.other).toEqual({ command: "untouched" });
  expect(saved.mcpServers.webcg.disabledTools).toEqual(
    originalEntry.disabledTools,
  );
  expect(saved.mcpServers.webcg.env.WEBCG_MCP_REHEARSAL_PROJECTS).toBe(
    originalEntry.env.WEBCG_MCP_REHEARSAL_PROJECTS,
  );
  expect(
    await saveSetupFile(file, await readSetupFile(file), updated),
  ).toBeUndefined();
  expect(
    (await readdir(directory)).filter((name) => name.endsWith(".bak")),
  ).toHaveLength(1);
  expect(
    (await readdir(directory)).some((name) => /\.(tmp|lock)$/.test(name)),
  ).toBe(false);
});

it("rejects concurrent changes, a competing lock, and symlink settings", async () => {
  const directory = await temporary();
  const file = join(directory, "config.json");
  await writeFile(file, "{}");
  const snapshot = await readSetupFile(file);
  await writeFile(file, '{"changed":true}');
  await expect(
    saveSetupFile(file, snapshot, entry(join(directory, "credential.json"))),
  ).rejects.toThrow("setup_file_changed");
  expect(await readFile(file, "utf8")).toBe('{"changed":true}');
  await writeFile(`${file}.lock`, "held");
  await expect(
    saveSetupFile(
      file,
      await readSetupFile(file),
      entry(join(directory, "credential.json")),
    ),
  ).rejects.toThrow("setup_file_locked");
  const link = join(directory, "link.json");
  await symlink(file, link);
  await expect(readSetupFile(link)).rejects.toThrow("invalid_setup_file");
});

it.each(["success", "forbidden", "expired"])(
  "checks real stdio and workspace access with a temporary HTTP fixture: %s",
  async (mode) => {
    const directory = await temporary();
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(`${request.method} ${request.url}`);
      response.setHeader("content-type", "application/json");
      if (request.url === "/api/v2/session") {
        response.end(
          JSON.stringify({
            actorId: "setup-test",
            workspaces: [
              { id: "workspace-a", capabilities: ["draft.read"] },
              { id: "workspace-b", capabilities: ["draft.read"] },
            ],
            nextCursor: null,
          }),
        );
      } else if (mode === "forbidden") {
        response.statusCode = 403;
        response.end(
          JSON.stringify({ error: { code: "never-print-upstream-body" } }),
        );
      } else response.end(JSON.stringify({ items: [], nextCursor: null }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("missing address");
    const apiOrigin = `http://127.0.0.1:${address.port}`;
    const credentialFile = join(directory, "session.json");
    await saveCredential(credentialFile, {
      version: 1,
      apiOrigin,
      actorId: "setup-test",
      accessToken: "never-print-token",
      expiresAt: mode === "expired" ? 1 : Date.now() + 60000,
    });
    const configured = entry(credentialFile, apiOrigin);
    // Exercise cwd paths containing spaces without copying or mutating the repository.
    const cwd = join(directory, "mcp with spaces");
    await symlink(resolve("apps/mcp"), cwd);
    configured.cwd = cwd;
    try {
      if (mode === "success") {
        expect(await checkSetupConnection(configured)).toEqual({
          toolCount: 6,
          workspaceCount: 2,
        });
        expect(
          requests.filter((path) => path.includes("/catalog/grid?limit=1")),
        ).toHaveLength(2);
        expect(requests.every((path) => path.startsWith("GET "))).toBe(true);
      } else {
        await expect(checkSetupConnection(configured)).rejects.toThrow(
          mode === "expired" ? "login_required" : "forbidden",
        );
        if (mode === "expired") expect(requests).toHaveLength(0);
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  },
  15000,
);

it("times out and terminates a non-responsive MCP subprocess", async () => {
  const directory = await temporary();
  const configured = entry(join(directory, "session.json"));
  configured.args = ["-e", "setInterval(() => {}, 1000)"];
  const start = Date.now();
  await expect(checkSetupConnection(configured, 100)).rejects.toThrow(
    "mcp_check_timeout",
  );
  expect(Date.now() - start).toBeLessThan(6000);
}, 10000);
