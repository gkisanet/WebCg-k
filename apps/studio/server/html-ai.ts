import { randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import {
  cueDraftMessages,
  cueDraftSchema,
  validateCueDraftRequest,
  validateCueDraftResult,
} from "../src/features/ai/ai-cuesheet.ts";
import {
  type AiExecution,
  type AiUsage,
  emptyAiUsage,
} from "../src/features/ai/ai-execution.ts";
import {
  proofreadMessages,
  proofreadSchema,
  validateProofreadRequest,
  validateProofreadResult,
} from "../src/features/ai/ai-proofread.ts";
import {
  applyHtmlAiResponse,
  type HtmlAiRequest,
  htmlAiMessages,
  htmlAiResponseSchema,
} from "../src/features/html-editor/html-ai.ts";
import {
  AiError,
  createAiGateway,
  type Environment,
  isRecord,
} from "./ai-gateway.ts";
import { AiSettingsError, createAiSettingsStore } from "./ai-settings.ts";

export function createHtmlAiGateway(
  env: Environment,
  fetcher: typeof fetch = fetch,
  onUsage?: (usage: AiUsage) => void,
) {
  const gateway = createAiGateway(env, fetcher, onUsage);
  return {
    config: gateway.config,
    async generate(
      input: HtmlAiRequest,
      signal: AbortSignal,
      maxOutputTokens = 16000,
    ) {
      const result = await gateway.generate(
        {
          modelId: input.modelId,
          messages: htmlAiMessages(input),
          schema: htmlAiResponseSchema,
          schemaName: "html_graphic_patch",
        },
        signal,
        maxOutputTokens,
      );
      applyHtmlAiResponse(input.document, result.proposal, input.requestId);
      return result;
    },
  };
}

function localRequest(req: IncomingMessage) {
  const address = req.socket.remoteAddress ?? "";
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address)) return false;
  const host = req.headers.host ?? "";
  if (!/^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host)) return false;
  if (req.headers["x-webcg-html-ai"] !== "1") return false;
  if (req.headers.origin && req.headers.origin !== `http://${host}`)
    return false;
  return (
    !req.headers["sec-fetch-site"] ||
    ["same-origin", "none"].includes(String(req.headers["sec-fetch-site"]))
  );
}
async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2_000_000) throw new AiError("AI 요청이 너무 큽니다.", 413);
    chunks.push(Buffer.from(chunk));
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as HtmlAiRequest;
  } catch {
    throw new AiError("요청 JSON을 확인하세요.");
  }
}

export function htmlAiPlugin(
  env: Environment,
  fetcher: typeof fetch = fetch,
): Plugin {
  const token = randomUUID();
  const settings = createAiSettingsStore(env);
  const executions: AiExecution[] = [];
  let busy = false;
  let lastStarted = 0;
  const middleware = async (
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void,
  ) => {
    const path = req.url?.split("?")[0];
    if (
      !path?.startsWith("/api/html-ai/") &&
      !path?.startsWith("/api/ai-admin/") &&
      !path?.startsWith("/api/ai/")
    )
      return next();
    const reply = (status: number, data: unknown) => {
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(JSON.stringify(data));
    };
    if (!localRequest(req))
      return reply(403, {
        error: "로컬 편집기에서만 AI를 호출할 수 있습니다.",
      });
    const workspaceId = String(req.headers["x-webcg-workspace"] ?? "news");
    const actor = String(req.headers["x-webcg-person"] ?? "");
    if (path.startsWith("/api/ai-admin/")) {
      if (!["admin", "engineer"].includes(actor))
        return reply(403, {
          error: "관리자·기술 운영 담당자만 사용할 수 있습니다.",
        });
      try {
        settings.read(workspaceId);
        if (path === "/api/ai-admin/usage" && req.method === "GET")
          return reply(200, {
            executions: executions
              .filter((e) => e.workspaceId === workspaceId)
              .slice(-100)
              .reverse(),
          });
        if (path === "/api/ai-admin/state" && req.method === "GET")
          return reply(200, { token, settings: settings.read(workspaceId) });
        if (path !== "/api/ai-admin/command" || req.method !== "POST")
          return reply(405, { error: "지원하지 않는 요청입니다." });
        if (req.headers["x-webcg-ai-token"] !== token)
          return reply(403, {
            error: "설정을 새로 불러온 뒤 다시 저장하세요.",
          });
        if (!req.headers["content-type"]?.startsWith("application/json"))
          return reply(415, { error: "JSON 요청만 지원합니다." });
        const body: unknown = await readBody(req);
        if (!isRecord(body))
          throw new AiSettingsError("변경 요청을 확인하세요.");
        return reply(200, {
          token,
          settings: settings.change(
            workspaceId,
            actor,
            body.revision,
            body.command,
          ),
        });
      } catch (error) {
        return reply(error instanceof AiSettingsError ? error.status : 400, {
          error:
            error instanceof AiSettingsError
              ? error.message
              : "설정을 처리하지 못했습니다. 입력을 확인하세요.",
        });
      }
    }
    const taskApi = path.startsWith("/api/ai/");
    const draft = path.startsWith("/api/ai/cuesheet/");
    const feature = draft ? "cuesheet" : taskApi ? "proofread" : "html";
    const proofread = feature === "proofread";
    if (taskApi && !["producer", "reviewer", "hybrid", "admin"].includes(actor))
      return reply(403, {
        error: "큐시트 AI 작업은 제작·PD·기자·관리자만 사용할 수 있습니다.",
      });
    if (
      ["/api/ai/config", "/api/ai/cuesheet/config"].includes(path) &&
      req.method === "GET"
    ) {
      try {
        return reply(200, {
          token,
          ...settings.config(workspaceId, feature),
        });
      } catch {
        return reply(400, { error: "작업공간을 확인하세요." });
      }
    }
    if (path === "/api/html-ai/config" && req.method === "GET") {
      try {
        return reply(200, { token, ...settings.config(workspaceId) });
      } catch {
        return reply(400, { error: "작업공간을 확인하세요." });
      }
    }
    if (
      ![
        "/api/html-ai/generate",
        "/api/ai/run",
        "/api/ai/cuesheet/run",
      ].includes(path) ||
      req.method !== "POST"
    )
      return reply(404, { error: "지원하지 않는 AI 요청입니다." });
    const sent = Buffer.from(String(req.headers["x-webcg-ai-token"] ?? ""));
    if (
      sent.length !== Buffer.byteLength(token) ||
      !timingSafeEqual(sent, Buffer.from(token))
    )
      return reply(403, { error: "AI 연결을 새로 확인해 주세요." });
    if (!req.headers["content-type"]?.startsWith("application/json"))
      return reply(415, { error: "JSON 요청만 지원합니다." });
    if (busy || Date.now() - lastStarted < 3000)
      return reply(429, {
        error: "앞선 AI 요청을 마친 뒤 잠시 후 다시 요청하세요.",
      });
    busy = true;
    lastStarted = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120_000);
    const disconnect = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on("close", disconnect);
    req.on("aborted", disconnect);
    let execution: AiExecution | null = null;
    try {
      const input = await readBody(req);
      if (proofread) validateProofreadRequest(input);
      if (draft) validateCueDraftRequest(input);
      const selected = settings.resolve(workspaceId, feature, input?.modelId);
      execution = {
        id: randomUUID(),
        workspaceId,
        feature,
        actor: [
          "producer",
          "reviewer",
          "hybrid",
          "admin",
          "designer",
          "engineer",
          "operator",
        ].includes(actor)
          ? actor
          : "",
        model: selected.runtime.model,
        startedAt: new Date().toISOString(),
        durationMs: 0,
        status: "error",
        usage: emptyAiUsage(),
      };
      const recordUsage = (usage: AiUsage) => {
        if (execution) execution.usage = usage;
      };
      const environment = { ...env, [selected.envName]: selected.secret };
      let result: Awaited<
        ReturnType<ReturnType<typeof createAiGateway>["generate"]>
      >;
      if (draft) {
        validateCueDraftRequest(input);
        result = await createAiGateway(
          environment,
          fetcher,
          recordUsage,
        ).generate(
          {
            modelId: selected.runtime.id,
            messages: cueDraftMessages(input),
            schema: cueDraftSchema,
            schemaName: "cuesheet_draft",
          },
          controller.signal,
          selected.maxOutputTokens,
        );
        result.proposal = validateCueDraftResult(input, result.proposal);
      } else if (proofread) {
        validateProofreadRequest(input);
        result = await createAiGateway(
          environment,
          fetcher,
          recordUsage,
        ).generate(
          {
            modelId: selected.runtime.id,
            messages: proofreadMessages(input),
            schema: proofreadSchema,
            schemaName: "broadcast_proofread",
          },
          controller.signal,
          selected.maxOutputTokens,
        );
        result.proposal = validateProofreadResult(input, result.proposal);
      } else {
        result = await createHtmlAiGateway(
          environment,
          fetcher,
          recordUsage,
        ).generate(
          { ...input, modelId: selected.runtime.id },
          controller.signal,
          selected.maxOutputTokens,
        );
      }
      controller.signal.throwIfAborted();
      execution.status = "success";
      execution.durationMs = Date.now() - Date.parse(execution.startedAt);
      reply(200, { ...result, execution });
    } catch (error) {
      if (execution) {
        execution.status = controller.signal.aborted ? "cancelled" : "error";
        execution.durationMs = Date.now() - Date.parse(execution.startedAt);
      }
      if (controller.signal.aborted)
        reply(504, {
          error:
            "AI 응답 시간이 초과되었거나 요청이 취소되었습니다. 현재 작업본을 유지합니다.",
          execution,
        });
      else if (error instanceof AiSettingsError)
        reply(error.status, { error: error.message, execution });
      else if (error instanceof AiError) {
        if (error.retryAfter && /^\d{1,6}$/.test(error.retryAfter))
          res.setHeader("Retry-After", error.retryAfter);
        reply(error.status, { error: error.message, execution });
      } else
        reply(400, {
          execution,
          error:
            error instanceof TypeError
              ? "AI 연결 또는 응답을 확인할 수 없습니다."
              : error instanceof Error
                ? error.message.slice(0, 1000)
                : "AI 요청을 처리하지 못했습니다.",
        });
    } finally {
      if (execution) {
        execution.durationMs = Date.now() - Date.parse(execution.startedAt);
        executions.push(execution);
        if (
          executions.filter((e) => e.workspaceId === workspaceId).length > 100
        )
          executions.splice(
            executions.findIndex((e) => e.workspaceId === workspaceId),
            1,
          );
      }
      clearTimeout(timeout);
      res.off("close", disconnect);
      req.off("aborted", disconnect);
      busy = false;
    }
  };
  return {
    name: "webcg-local-html-ai",
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}
