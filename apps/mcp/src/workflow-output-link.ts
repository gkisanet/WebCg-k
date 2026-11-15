import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { McpFailure } from "./errors";

/** A scoped loopback launch link creates the short-lived bootstrap only when opened. */
export async function createWorkflowOutputLink(options: {
  rendererOrigin: string;
  waiting: () => Promise<boolean>;
  bootstrap: () => Promise<{ bootstrapToken: string; expiresAtMs?: number }>;
}) {
  const path = `/output/${randomBytes(32).toString("base64url")}`;
  let cached: { bootstrapToken: string; expiresAtMs: number } | undefined;
  let pending: Promise<typeof cached> | undefined;
  const server = createServer(async (request, response) => {
    response.setHeader("cache-control", "no-store");
    response.setHeader("referrer-policy", "no-referrer");
    response.setHeader("x-content-type-options", "nosniff");
    const address = server.address();
    if (
      !address ||
      typeof address === "string" ||
      request.headers.host !== `127.0.0.1:${address.port}` ||
      request.url !== path
    ) {
      response.writeHead(404).end();
      return;
    }
    if (request.method !== "GET") {
      response.writeHead(405, { allow: "GET" }).end();
      return;
    }
    try {
      if (!(await options.waiting())) {
        response.writeHead(410).end("출력 연결 대기가 끝났습니다.");
        return;
      }
      if (!cached || cached.expiresAtMs <= Date.now() + 5000) {
        pending ??= options
          .bootstrap()
          .then((result) => {
            cached = {
              ...result,
              expiresAtMs: result.expiresAtMs ?? Date.now() + 60000,
            };
            return cached;
          })
          .finally(() => {
            pending = undefined;
          });
        await pending;
      }
      if (!cached) throw new McpFailure("invalid_response");
      const location = `${options.rendererOrigin}/?mode=rehearsal#bootstrap=${encodeURIComponent(cached.bootstrapToken)}`;
      response.writeHead(303, { location }).end();
    } catch {
      response
        .writeHead(503)
        .end("출력 연결을 확인할 수 없습니다. 작업 상태를 확인하세요.");
    }
  });
  server.requestTimeout = 15000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new McpFailure("workflow_link_unavailable");
  let closing: Promise<void> | undefined;
  return {
    url: `http://127.0.0.1:${address.port}${path}`,
    close: () =>
      (closing ??= new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      })),
  };
}
