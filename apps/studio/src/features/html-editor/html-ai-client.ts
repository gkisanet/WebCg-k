import { htmlInputIssues } from "../../../../../packages/contracts/src/html-inputs";
import type { HtmlAiConfig, HtmlAiRequest } from "./html-ai";
import {
  type HtmlDocument,
  type HtmlSession,
  htmlTestData,
} from "./html-graphic-document";
import { buildHtmlRuntime, HtmlRuntimeClient } from "./html-runtime";

export async function getHtmlAiConfig(
  signal?: AbortSignal,
  workspaceId = "news",
): Promise<HtmlAiConfig> {
  const response = await fetch("/api/html-ai/config", {
    headers: { "X-WebCG-HTML-AI": "1", "X-WebCG-Workspace": workspaceId },
    signal,
  });
  if (!response.ok) throw new Error("AI 서버 연결을 확인하지 못했습니다.");
  const data = await response.json();
  if (typeof data.token !== "string" || !Array.isArray(data.models))
    throw new Error("AI 연결 설정을 확인하지 못했습니다.");
  return { ...data, workspaceId };
}

export async function generateHtmlAi(
  config: HtmlAiConfig,
  input: HtmlAiRequest,
  signal: AbortSignal,
) {
  const response = await fetch("/api/html-ai/generate", {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      "X-WebCG-HTML-AI": "1",
      "X-WebCG-AI-Token": config.token,
      "X-WebCG-Workspace": config.workspaceId ?? "news",
    },
    body: JSON.stringify(input),
  });
  const result = await response.json();
  if (!response.ok)
    throw new Error(
      typeof result.error === "string"
        ? result.error
        : "AI 요청에 실패했습니다.",
    );
  return result as { proposal: unknown; model: string; provider: string };
}

/** Validate candidates before committing document history. This is a smoke
 * test of lifecycle contracts, not visual quality or process isolation. */
export async function validateHtmlAiPreview(
  doc: HtmlDocument,
  testValues: HtmlSession["testValues"],
  signal: AbortSignal,
  fetchAsset?: import("@webcg/scene/html-runtime").HtmlAssetFetcher,
) {
  signal.throwIfAborted();
  const checked = Object.fromEntries(
    doc.fields.map((f) => [
      f.key,
      Object.hasOwn(testValues, f.id) ? testValues[f.id] : doc.values[f.key],
    ]),
  );
  const issues = htmlInputIssues(doc, checked);
  if (issues.length) throw new Error(issues.join(" "));
  const build = await buildHtmlRuntime(doc, { fetchAsset, signal });
  signal.throwIfAborted();
  let fault = "";
  const client = new HtmlRuntimeClient(build, (message) => {
    fault = message;
  });
  client.frame.title = "AI 변경안 실행 검사";
  const host = document.createElement("div");
  // Keep the execution frame in the viewport. Chromium can suspend animation
  // timelines in offscreen iframes, turning valid WAAPI hooks into timeouts.
  host.style.cssText =
    "position:fixed;left:0;top:0;pointer-events:none;visibility:hidden;contain:strict;width:8192px;height:8192px";
  host.setAttribute("aria-hidden", "true");
  document.body.append(host);
  const abort = () => client.destroy();
  signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, 25000);
  try {
    await client.mount(host, doc.values, {
      step: doc.steps[0]?.id ?? "",
      visible: false,
    });
    await client.command("show", { step: doc.steps[0]?.id });
    await client.command("update", { data: htmlTestData(doc, testValues) });
    for (const step of doc.steps.slice(1))
      await client.command("goto", { step: step.id });
    await client.command("out");
    if (doc.playoutMotion) {
      for (const step of doc.steps) {
        const state = await client.command("settle", { step: step.id });
        if (!state.visible || state.step !== step.id)
          throw new Error("즉시 상태 표현을 확인하세요.");
      }
      await client.command("cut");
    }
    await client.command("dispose");
    signal.throwIfAborted();
    if (fault) throw new Error(fault);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    client.destroy();
    host.remove();
  }
}
