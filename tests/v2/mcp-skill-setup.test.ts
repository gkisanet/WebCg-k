import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it } from "vitest";
import { installSkills } from "../../apps/mcp/src/skill-setup";

const execute = promisify(execFile);
const names = ["webcg-query", "webcg-author", "webcg-rehearse"];
const directories: string[] = [];
async function temporary() {
  const directory = await mkdtemp(join(tmpdir(), "webcg skills "));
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

it("installs all bundled skills in another workspace and repeats without changes", async () => {
  const target = await temporary();
  expect(await installSkills(resolve("."), target)).toMatchObject({
    count: 3,
    changed: 3,
  });
  for (const name of names)
    expect(
      await readFile(join(target, ".agents/skills", name, "SKILL.md"), "utf8"),
    ).toBe(await readFile(join(".agents/skills", name, "SKILL.md"), "utf8"));
  expect(await installSkills(resolve("."), target)).toMatchObject({
    count: 3,
    changed: 0,
  });
  expect(await readdir(join(target, ".agents/skills/webcg-query"))).toEqual([
    "SKILL.md",
  ]);
});

it("backs up exact local edits and refuses destination symlinks before copying anything", async () => {
  const target = await temporary();
  await installSkills(resolve("."), target);
  const directory = join(target, ".agents/skills/webcg-query");
  const original = "local customization\n";
  await writeFile(join(directory, "SKILL.md"), original);
  expect(await installSkills(resolve("."), target)).toMatchObject({
    changed: 1,
  });
  const backup = (await readdir(directory)).find((name) =>
    name.endsWith(".bak"),
  );
  expect(backup).toBeTruthy();
  expect(await readFile(join(directory, backup as string), "utf8")).toBe(
    original,
  );
  expect((await stat(join(directory, backup as string))).mode & 0o777).toBe(
    0o600,
  );
  const unsafe = await temporary();
  const other = await temporary();
  await symlink(other, join(unsafe, ".agents"));
  await expect(installSkills(resolve("."), unsafe)).rejects.toThrow(
    "unsafe_skill_directory",
  );
  expect(await readdir(other)).toEqual([]);
});

it("the Codex installer installs config and all skills together with Python 3.10 compatibility", async () => {
  const source = await temporary();
  const target = await temporary();
  await mkdir(join(source, "scripts"));
  await cp(
    "scripts/setup-codex-mcp.py",
    join(source, "scripts/setup-codex-mcp.py"),
  );
  await mkdir(join(source, "apps"));
  await symlink(resolve("apps/mcp"), join(source, "apps/mcp"));
  await mkdir(join(source, ".local/mcp/profiles"), { recursive: true });
  const entry = {
    command: process.execPath,
    args: ["--import", "tsx", resolve("apps/mcp/src/stdio.ts")],
    cwd: resolve("apps/mcp"),
    enabledTools: ["webcg_list_grids"],
    env: {
      WEBCG_MCP_API_ORIGIN: "https://fixture.test",
      WEBCG_MCP_CREDENTIAL_FILE: join(source, "credential.json"),
      WEBCG_MCP_WORKSPACE_IDS: "fixture-workspace",
      WEBCG_MCP_DEFAULT_WORKSPACE_ID: "fixture-workspace",
      WEBCG_MCP_EXPECTED_ACTOR_ID: "fixture-actor",
    },
  };
  await writeFile(
    join(source, ".local/mcp/profiles/fixture.json"),
    JSON.stringify({ mcpServers: { webcg: entry } }),
  );
  const args = [
    join(source, "scripts/setup-codex-mcp.py"),
    "--profile",
    "fixture",
    "--workspace",
    target,
    "--toolset",
    "read",
  ];
  const first = JSON.parse((await execute("python3", args)).stdout);
  expect(first.skills).toMatchObject({ count: 3, changed: 3 });
  expect(first.toolset).toBe("read");
  const config = await readFile(join(target, ".codex/config.toml"), "utf8");
  expect(config).toContain('"enabled_tools" = ["webcg_list_grids"]');
  expect(config).toContain('"WEBCG_MCP_EXPECTED_ACTOR_ID" = "fixture-actor"');
  const second = JSON.parse((await execute("python3", args)).stdout);
  expect(second.changed).toBe(false);
  expect(second.skills.changed).toBe(0);
  expect(await readdir(join(target, ".codex"))).toEqual(["config.toml"]);
}, 15000);

it("the agy activation installs both config and skills and preserves existing workspace restrictions", async () => {
  const target = await temporary();
  const profile = `fixture-${randomUUID().slice(0, 24)}`;
  const profileDirectory = resolve(".local/mcp/profiles");
  const file = join(profileDirectory, `${profile}.json`);
  // No server/account is contacted: this fixture speaks just enough stdio for a read-only connection check.
  const serverModule = resolve("apps/mcp/src/server.ts");
  const apiModule = resolve("apps/mcp/src/api-client.ts");
  const configModule = resolve("apps/mcp/src/config.ts");
  const script = `
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createWebCgMcp } from ${JSON.stringify(serverModule)};
import { WebCgApi } from ${JSON.stringify(apiModule)};
import { configFromEnvironment } from ${JSON.stringify(configModule)};
const config = configFromEnvironment();
const api = new WebCgApi(config, async (input) => Response.json(new URL(String(input)).pathname === '/api/v2/session' ? {actorId:'fixture',workspaces:[{id:'fixture',capabilities:['draft.read']}],nextCursor:null} : {items:[],nextCursor:null}), async () => ({version:1,apiOrigin:config.apiOrigin,actorId:'fixture',accessToken:'fixture',expiresAt:Date.now()+60000}));
serveStdio(() => createWebCgMcp(api));
`;
  const entry = {
    command: process.execPath,
    args: ["--import", "tsx", "--input-type=module", "-e", script],
    cwd: resolve("apps/mcp"),
    enabledTools: ["webcg_list_grids", "webcg_list_graphics"],
    env: {
      WEBCG_MCP_API_ORIGIN: "https://fixture.test",
      WEBCG_MCP_CREDENTIAL_FILE: "/unused",
      WEBCG_MCP_WORKSPACE_IDS: "fixture",
      WEBCG_MCP_DEFAULT_WORKSPACE_ID: "fixture",
      WEBCG_MCP_EXPECTED_ACTOR_ID: "fixture",
    },
  };
  await mkdir(profileDirectory, { recursive: true });
  await writeFile(file, JSON.stringify({ mcpServers: { webcg: entry } }));
  await mkdir(join(target, ".agents"));
  await writeFile(
    join(target, ".agents/mcp_config.json"),
    JSON.stringify({
      mcpServers: {
        other: { command: "preserve" },
        webcg: {
          ...entry,
          enabledTools: ["webcg_list_grids", "webcg_get_context"],
          disabledTools: ["webcg_get_context"],
        },
      },
    }),
  );
  try {
    const { stderr } = await execute(
      process.execPath,
      [
        "--import",
        "tsx",
        "src/setup-cli.ts",
        "--profile",
        profile,
        "--activate",
        "--workspace",
        target,
        "--toolset",
        "basic",
      ],
      { cwd: resolve("apps/mcp") },
    );
    expect(stderr).toContain("스킬 3개 준비 완료");
    const configured = JSON.parse(
      await readFile(join(target, ".agents/mcp_config.json"), "utf8"),
    );
    expect(configured.mcpServers.webcg.env.WEBCG_MCP_TOOLSET).toBe("basic");
    expect(configured.mcpServers.webcg.enabledTools).toEqual([
      "webcg_list_grids",
    ]);
    expect(configured.mcpServers.webcg.disabledTools).toEqual([
      "webcg_get_context",
    ]);
    expect(configured.mcpServers.other).toEqual({ command: "preserve" });
    for (const name of names)
      expect(
        (
          await readFile(
            join(target, ".agents/skills", name, "SKILL.md"),
            "utf8",
          )
        ).length,
      ).toBeGreaterThan(0);
  } finally {
    await rm(file, { force: true });
  }
}, 15000);
