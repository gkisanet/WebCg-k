import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

const entry = {
  command: "/path with spaces/node",
  args: ["--import", "tsx", "/repo/apps/mcp/src/stdio.ts"],
  cwd: "/repo/apps/mcp",
  env: {
    WEBCG_MCP_API_ORIGIN: "https://api.example.test",
    WEBCG_MCP_WORKSPACE_IDS: "automation",
    WEBCG_MCP_CREDENTIAL_FILE: "/repo/.local/mcp/automation.json",
    WEBCG_MCP_DEFAULT_WORKSPACE_ID: "automation",
    WEBCG_MCP_EXPECTED_ACTOR_ID: "automation-actor",
    WEBCG_MCP_WORKFLOW_RENDERER_ORIGIN: "http://127.0.0.1:5277",
    WEBCG_MCP_AUTH_PUBLIC_KEY: "must-not-copy-auth-settings",
    UNRELATED_PASSWORD: "must-not-copy-password",
  },
};

function run(code: string, input: unknown = entry) {
  return JSON.parse(
    execFileSync(
      "python3",
      [
        "-c",
        `
import importlib.util,json,sys,tempfile,pathlib,os
spec=importlib.util.spec_from_file_location("setup", "scripts/setup-codex-mcp.py")
module=importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
tomllib=module.tomllib
entry=json.load(sys.stdin)
${code}
`,
      ],
      { input: JSON.stringify(input), encoding: "utf8" },
    ),
  );
}

it("preserves other Codex settings and servers while copying only runtime configuration", () => {
  const result = run(`
original='model = "existing-model"\\n[mcp_servers.other]\\ncommand = "other-command"\\n'
next_text=module.plan_config(original,entry)
print(json.dumps({"parsed":tomllib.loads(next_text),"text":next_text}))
`);
  expect(result.parsed.model).toBe("existing-model");
  expect(result.parsed.mcp_servers.other.command).toBe("other-command");
  expect(result.parsed.mcp_servers.webcg.cwd).toBe(entry.cwd);
  expect(result.parsed.mcp_servers.webcg.env.WEBCG_MCP_TOOLSET).toBe("basic");
  expect(result.parsed.mcp_servers.webcg.env.WEBCG_MCP_EXPECTED_ACTOR_ID).toBe(
    "automation-actor",
  );
  expect(result.text).not.toContain("must-not-copy");
  expect(
    result.parsed.mcp_servers.webcg.env.WEBCG_MCP_WORKFLOW_RENDERER_ORIGIN,
  ).toBe("http://127.0.0.1:5277");
});

it("intersects profile and Codex allow lists, preserves empty restrictions, and selects toolsets explicitly", () => {
  const result = run(`
entry['enabledTools']=['webcg_list_grids','webcg_list_graphics']
text=module.plan_config('',entry,'read')
initial=tomllib.loads(text)['mcp_servers']['webcg']
entry['enabledTools']=['webcg_list_grids','webcg_get_context']
next_text=module.plan_config(text,entry,'full')
narrowed=tomllib.loads(next_text)['mcp_servers']['webcg']
entry['enabledTools']=[]
empty=tomllib.loads(module.plan_config(next_text,entry))['mcp_servers']['webcg']
print(json.dumps({'initial':initial,'narrowed':narrowed,'empty':empty}))
`);
  expect(result.initial.enabled_tools).toEqual([
    "webcg_list_grids",
    "webcg_list_graphics",
  ]);
  expect(result.initial.env.WEBCG_MCP_TOOLSET).toBe("read");
  expect(result.narrowed.enabled_tools).toEqual(["webcg_list_grids"]);
  expect(result.narrowed.env.WEBCG_MCP_TOOLSET).toBe("full");
  expect(result.empty.enabled_tools).toEqual([]);
});

it("is idempotent and keeps Codex and profile tool restrictions when switching accounts", () => {
  const result = run(`
entry['disabledTools']=['first','second']
entry['disabled']=True
text=module.plan_config('',entry)
same=module.plan_config(text,entry)==text
entry['disabledTools']=['third']
entry['disabled']=False
entry['env']['WEBCG_MCP_CREDENTIAL_FILE']='/new/credential'
parsed=tomllib.loads(module.plan_config(text,entry))['mcp_servers']['webcg']
print(json.dumps({"same":same,"server":parsed}))
`);
  expect(result.same).toBe(true);
  expect(result.server.disabled_tools).toEqual(["first", "second", "third"]);
  expect(result.server.enabled).toBe(false);
  expect(result.server.env.WEBCG_MCP_CREDENTIAL_FILE).toBe("/new/credential");
});

it("refuses malformed TOML or unmanaged WebCG configuration without changing the file", () => {
  const result = run(`
cases=['model = [', '[mcp_servers.webcg]\\ncommand="existing"\\n', module.BEGIN+'\\n']
results=[]
with tempfile.TemporaryDirectory() as directory:
 path=pathlib.Path(directory)/'config.toml'
 for original in cases:
  path.write_text(original)
  try:module.install(path,entry);results.append(False)
  except ValueError:results.append(path.read_text()==original and not list(path.parent.glob('*.lock')))
print(json.dumps(results))
`);
  expect(result).toEqual([true, true, true]);
});

it("writes owner-only config, backs up exact original bytes, and refuses symlink destinations", () => {
  const result = run(`
with tempfile.TemporaryDirectory() as directory:
 path=pathlib.Path(directory)/'config.toml'
 original='model="existing"\\n'
 path.write_text(original)
 changed=module.install(path,entry)
 backups=list(path.parent.glob('*.bak'))
 target=pathlib.Path(directory)/'target'
 target.write_text('preserve')
 link=pathlib.Path(directory)/'link.toml'
 link.symlink_to(target)
 refused=False
 try:module.install(link,entry)
 except OSError:refused=target.read_text()=='preserve'
 print(json.dumps({"changed":changed,"mode":os.stat(path).st_mode&0o777,"backup":backups[0].read_text()==original,"backupMode":os.stat(backups[0]).st_mode&0o777,"symlinkRefused":refused}))
`);
  expect(result).toEqual({
    changed: true,
    mode: 0o600,
    backup: true,
    backupMode: 0o600,
    symlinkRefused: true,
  });
});
