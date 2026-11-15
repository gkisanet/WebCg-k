import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { z } from "zod";
import { configFromEnvironment } from "./config";
import { McpFailure } from "./errors";
import type { Toolset } from "./toolsets";

const object = z.record(z.string(), z.unknown());
const entrySchema = z
  .object({
    command: z.string().min(1),
    args: z.array(z.string()),
    cwd: z.string().min(1),
    env: z.record(z.string(), z.string()),
  })
  .passthrough();
export type SetupEntry = z.infer<typeof entrySchema>;

export async function readSetupFile(path: string) {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 1024 * 1024)
        throw new McpFailure("unsafe_setup_file");
      const text = await file.readFile("utf8");
      const config = object.parse(JSON.parse(text));
      if (config.mcpServers !== undefined) object.parse(config.mcpServers);
      return { text, config };
    } finally {
      await file.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { text: undefined, config: {} as Record<string, unknown> };
    throw new McpFailure("invalid_setup_file");
  }
}

export function existingEntry(config: Record<string, unknown>): SetupEntry {
  const servers = object.parse(config.mcpServers ?? {});
  const entry = entrySchema.safeParse(servers.webcg);
  if (!entry.success) throw new McpFailure("webcg_setup_missing_or_invalid");
  configFromEnvironment(entry.data.env);
  return entry.data;
}

export function makeSetupEntry(
  root: string,
  env: Record<string, string>,
  previous?: SetupEntry,
): SetupEntry {
  const merged = {
    WEBCG_MCP_TOOLSET: previous ? "full" : "basic",
    ...previous?.env,
    ...env,
  };
  const config = configFromEnvironment(merged);
  return {
    ...previous,
    command: process.execPath,
    args: ["--import", "tsx", join(root, "apps/mcp/src/stdio.ts")],
    cwd: join(root, "apps/mcp"),
    env: { ...merged, WEBCG_MCP_API_ORIGIN: config.apiOrigin },
  };
}

export function withToolset(entry: SetupEntry, toolset: Toolset): SetupEntry {
  const env = { ...entry.env, WEBCG_MCP_TOOLSET: toolset };
  configFromEnvironment(env);
  return { ...entry, env };
}

/** Swap identity without weakening either profile or project tool restrictions. */
export function activateSetupEntry(
  entry: SetupEntry,
  previous?: SetupEntry,
): SetupEntry {
  const disabledTools = z.array(z.string()).parse(entry.disabledTools ?? []);
  const previousTools = z
    .array(z.string())
    .parse(previous?.disabledTools ?? []);
  const allow = z.array(z.string()).optional();
  const profileAllow = allow.parse(entry.enabledTools);
  const previousAllow = allow.parse(previous?.enabledTools);
  const enabledTools =
    profileAllow === undefined
      ? previousAllow
      : previousAllow === undefined
        ? profileAllow
        : previousAllow.filter((name) => profileAllow.includes(name));
  return {
    ...previous,
    ...entry,
    disabled: entry.disabled === true || previous?.disabled === true,
    disabledTools: [...new Set([...previousTools, ...disabledTools])],
    ...(enabledTools === undefined ? {} : { enabledTools }),
  };
}

// Fail on malformed input, preserve unrelated entries, and never truncate the live file.
export async function saveSetupFile(
  path: string,
  snapshot: Awaited<ReturnType<typeof readSetupFile>>,
  entry: SetupEntry,
) {
  entrySchema.parse(entry);
  await mkdir(dirname(path), { recursive: true });
  const lockPath = `${path}.lock`;
  const lock = await open(lockPath, "wx", 0o600).catch(() => {
    throw new McpFailure("setup_file_locked");
  });
  const temporary = `${path}.${randomUUID()}.tmp`;
  let backup: string | undefined;
  try {
    const current = await readSetupFile(path);
    if (current.text !== snapshot.text)
      throw new McpFailure("setup_file_changed");
    const config = {
      ...current.config,
      mcpServers: {
        ...object.parse(current.config.mcpServers ?? {}),
        webcg: entry,
      },
    };
    const next = `${JSON.stringify(config, null, 2)}\n`;
    if (current.text === next) return undefined;
    if (current.text !== undefined) {
      backup = `${path}.${randomUUID()}.bak`;
      const file = await open(backup, "wx", 0o600);
      try {
        await file.writeFile(current.text);
        await file.sync();
      } finally {
        await file.close();
      }
    }
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(next);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
    return backup;
  } finally {
    await unlink(temporary).catch(() => undefined);
    await lock.close();
    await unlink(lockPath);
  }
}

export async function checkSetupConnection(entry: SetupEntry, timeout = 30000) {
  const config = configFromEnvironment(entry.env);
  const transport = new StdioClientTransport({
    command: entry.command,
    args: entry.args,
    cwd: entry.cwd,
    env: entry.env,
    stderr: "pipe",
  });
  // Drain child diagnostics without forwarding potentially sensitive output.
  transport.stderr?.on("data", () => undefined);
  const client = new Client({ name: "webcg-setup-check", version: "1" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const probe = async () => {
    await client.connect(transport);
    const { tools } = await client.listTools();
    if (!tools.some((tool) => tool.name === "webcg_list_grids"))
      throw new McpFailure("mcp_read_tool_missing");
    for (const workspaceId of config.workspaceIds) {
      const result = await client.callTool({
        name: "webcg_list_grids",
        arguments: { workspaceId, limit: 1 },
      });
      if (result.isError) {
        const text = result.content.find((item) => item.type === "text");
        let code: unknown;
        try {
          code = JSON.parse(text?.type === "text" ? text.text : "{}").error
            ?.code;
        } catch {}
        const safe = [
          "login_required",
          "workspace_forbidden",
          "forbidden",
          "api_unavailable",
          "account_changed_restart_required",
          "account_mismatch",
          "unsafe_credential_file",
        ];
        throw new McpFailure(
          typeof code === "string" && safe.includes(code)
            ? code
            : "mcp_workspace_check_failed",
        );
      }
    }
    return {
      toolCount: tools.length,
      workspaceCount: config.workspaceIds.length,
    };
  };
  try {
    return await Promise.race([
      probe(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new McpFailure("mcp_check_timeout")),
          timeout,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
    await client.close();
    await transport.close();
  }
}
