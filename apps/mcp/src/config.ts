import { isAbsolute } from "node:path";
import { z } from "zod";
import { McpFailure } from "./errors";
import { toolsetSchema } from "./toolsets";

export const resourceId = z
  .string()
  .min(1)
  .max(160)
  .refine(
    (value) =>
      value !== "." &&
      value !== ".." &&
      Array.from(value).every((char) => char.charCodeAt(0) >= 32),
  );
export const configSchema = z.strictObject({
  apiOrigin: z.string().url(),
  credentialFile: z.string().refine(isAbsolute),
  workspaceIds: z.array(resourceId).min(1).max(100),
  defaultWorkspaceId: resourceId.optional(),
  expectedActorId: resourceId.optional(),
  allowLocalHttp: z.boolean().default(false),
  // Preserve existing direct stdio integrations; new setup entries choose basic.
  toolset: toolsetSchema.default("full"),
  workflowRendererOrigin: z.string().url().optional(),
  rehearsalProjects: z
    .array(z.strictObject({ workspaceId: resourceId, projectId: resourceId }))
    .max(100)
    .optional(),
});
// Existing API callers may omit the new discovery setting.
export type McpConfig = Omit<z.infer<typeof configSchema>, "toolset"> & {
  toolset?: z.infer<typeof toolsetSchema>;
};

export function parseConfig(value: unknown): McpConfig {
  try {
    const config = configSchema.parse(value);
    if (
      config.defaultWorkspaceId &&
      !config.workspaceIds.includes(config.defaultWorkspaceId)
    )
      throw new Error();
    if (
      config.rehearsalProjects?.some(
        (p) => !config.workspaceIds.includes(p.workspaceId),
      )
    )
      throw new Error();
    const url = new URL(config.apiOrigin);
    if (config.workflowRendererOrigin) {
      const renderer = new URL(config.workflowRendererOrigin);
      if (
        !config.allowLocalHttp ||
        url.protocol !== "http:" ||
        !["127.0.0.1", "[::1]"].includes(url.hostname) ||
        renderer.protocol !== "http:" ||
        !["127.0.0.1", "[::1]"].includes(renderer.hostname) ||
        renderer.username ||
        renderer.password ||
        renderer.pathname !== "/" ||
        renderer.search ||
        renderer.hash
      )
        throw new Error();
      config.workflowRendererOrigin = renderer.origin;
    }
    const local =
      config.allowLocalHttp &&
      url.protocol === "http:" &&
      ["127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      (url.protocol !== "https:" && !local) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      throw new Error();
    return { ...config, apiOrigin: url.origin };
  } catch {
    throw new McpFailure("invalid_config");
  }
}

export function configFromEnvironment(env = process.env): McpConfig {
  let rehearsalProjects: unknown;
  try {
    rehearsalProjects = env.WEBCG_MCP_REHEARSAL_PROJECTS
      ? JSON.parse(env.WEBCG_MCP_REHEARSAL_PROJECTS)
      : undefined;
  } catch {
    throw new McpFailure("invalid_config");
  }
  return parseConfig({
    toolset: env.WEBCG_MCP_TOOLSET,
    rehearsalProjects,
    workflowRendererOrigin: env.WEBCG_MCP_WORKFLOW_RENDERER_ORIGIN,
    apiOrigin: env.WEBCG_MCP_API_ORIGIN,
    credentialFile: env.WEBCG_MCP_CREDENTIAL_FILE,
    defaultWorkspaceId: env.WEBCG_MCP_DEFAULT_WORKSPACE_ID,
    expectedActorId: env.WEBCG_MCP_EXPECTED_ACTOR_ID,
    workspaceIds: env.WEBCG_MCP_WORKSPACE_IDS?.split(",").map((id) =>
      id.trim(),
    ),
    allowLocalHttp: env.WEBCG_MCP_ALLOW_LOCAL_HTTP === "1",
  });
}
