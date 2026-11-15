import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { expect, it } from "vitest";
import { saveCredential } from "../../apps/mcp/src/credentials";

it.each(["legacy", "auto"] as const)(
  "spawns the real stdio entry, discovers tools and rejects expired credentials (%s)",
  async (mode) => {
    const dir = await mkdtemp(join(tmpdir(), "webcg-mcp-stdio-"));
    const file = join(dir, "credential.json");
    await saveCredential(file, {
      version: 1,
      apiOrigin: "https://api.example.test",
      actorId: "editor",
      accessToken: "never-printed-token",
      expiresAt: 1,
    });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", "src/stdio.ts"],
      cwd: resolve("apps/mcp"),
      stderr: "pipe",
      env: {
        WEBCG_MCP_API_ORIGIN: "https://api.example.test",
        WEBCG_MCP_CREDENTIAL_FILE: file,
        WEBCG_MCP_WORKSPACE_IDS: "workspace-a",
      },
    });
    let stderr = "";
    transport.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    const client = new Client(
      { name: "webcg-stdio-test", version: "1" },
      { versionNegotiation: { mode } },
    );
    try {
      await client.connect(transport).catch((error: unknown) => {
        throw new Error(stderr || String(error));
      });
      expect(client.getNegotiatedProtocolVersion()).toBe(
        mode === "auto" ? "2026-07-28" : "2025-11-25",
      );
      expect((await client.listTools()).tools).toHaveLength(33);
      const result = await client.callTool({
        name: "webcg_get_context",
        arguments: {},
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain("login_required");
      expect(JSON.stringify(result) + stderr).not.toContain(
        "never-printed-token",
      );
      expect(stderr).toBe("");
    } finally {
      await client.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
  15000,
);
