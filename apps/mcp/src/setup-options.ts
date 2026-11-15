import { join, resolve } from "node:path";
import { McpFailure } from "./errors";
import { type Toolset, toolsetSchema } from "./toolsets";

export function setupOptions(root: string, args: string[]) {
  let profile: string | undefined;
  let toolset: Toolset | undefined;
  let workspace: string | undefined;
  let mode = "setup";
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--profile" && !profile) {
      profile = args[++index];
      if (!profile || !/^[a-z][a-z0-9-]{0,39}$/.test(profile))
        throw new McpFailure("invalid_setup_arguments");
    } else if (arg === "--workspace" && workspace === undefined) {
      workspace = args[++index];
      if (!workspace || workspace.startsWith("--"))
        throw new McpFailure("invalid_setup_arguments");
    } else if (arg === "--toolset" && toolset === undefined) {
      const parsed = toolsetSchema.safeParse(args[++index]);
      if (!parsed.success) throw new McpFailure("invalid_setup_arguments");
      toolset = parsed.data;
    } else if (
      arg !== undefined &&
      ["--local-dev", "--login", "--check", "--activate"].includes(arg) &&
      mode === "setup"
    ) {
      mode = arg;
    } else throw new McpFailure("invalid_setup_arguments");
  }
  if (mode === "--activate" && !profile)
    throw new McpFailure("profile_required");
  const workspaceRoot = resolve(workspace ?? root);
  return {
    mode,
    profile,
    toolset,
    workspaceRoot,
    configFile: profile
      ? join(root, ".local/mcp/profiles", `${profile}.json`)
      : join(workspaceRoot, ".agents/mcp_config.json"),
    credentialFile: join(root, ".local/mcp", `${profile ?? "session"}.json`),
  };
}
