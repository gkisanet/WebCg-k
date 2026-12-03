import "./style.css";
import {
  type BootstrapStorage,
  discardRendererBootstrap,
  prepareRendererStartup,
  RENDERER_CREDENTIAL_KEY,
  RENDERER_PENDING_BOOTSTRAP_KEY,
} from "./renderer-bootstrap";

if (
  new URLSearchParams(location.search).get("output") === "live-studio" &&
  new URLSearchParams(location.search).has("channel")
) {
  const { startLiveStudioOutput } = await import("./LiveStudioOutput");
  startLiveStudioOutput();
} else if (
  new URLSearchParams(location.search).get("output") === "program" &&
  new URLSearchParams(location.search).has("projectId")
) {
  const { startProgramOutput } = await import("./ProgramOutput");
  startProgramOutput();
} else if (
  new URLSearchParams(location.search).get("output") === "program" ||
  ["rehearsal", "live"].includes(
    new URLSearchParams(location.search).get("mode") ?? "",
  )
) {
  const fragment = new URLSearchParams(location.hash.slice(1));
  let storage: BootstrapStorage | null = null;
  try {
    storage = sessionStorage;
  } catch {}
  // pagehide disposes the old engine, including when a document enters BFCache.
  // A persisted page must establish a fresh boot instead of keeping a dead loop.
  window.addEventListener("pageshow", async (event) => {
    if (!event.persisted || !storage) return;
    try {
      if (!storage.getItem(RENDERER_CREDENTIAL_KEY)) return;
      const { startSessionOutput } = await import("./SessionRenderer");
      await startSessionOutput(
        { kind: "credential" },
        {
          storage,
          signal: new AbortController().signal,
        },
      );
    } catch {}
  });
  const startup = prepareRendererStartup({
    storage,
    history,
    fragment,
    scope: location.origin + location.pathname + location.search,
    address: location.pathname + location.search,
    navigationType: performance
      .getEntriesByType("navigation")
      .map((entry) => ("type" in entry ? String(entry.type) : undefined))[0],
    nowMs: Date.now(),
    createBootId: () => crypto.randomUUID(),
  });
  const abort = new AbortController();
  let expiry: ReturnType<typeof setTimeout> | undefined;
  const unconfirmed = () => {
    const canvas = document.querySelector<HTMLCanvasElement>("#scene");
    const status = document.querySelector<HTMLParagraphElement>("#status");
    if (canvas) canvas.dataset.connection = "unconfirmed";
    if (status) {
      status.hidden = true;
      status.textContent = "";
    }
    document.body.dataset.outputMode = "unconfirmed";
  };
  window.addEventListener(
    "pagehide",
    () => {
      abort.abort();
      clearTimeout(expiry);
    },
    { once: true },
  );
  if (startup.kind === "blocked" || !storage) unconfirmed();
  else {
    if (startup.kind === "bootstrap") {
      const pending = startup.pending;
      expiry = setTimeout(
        () => {
          abort.abort();
          try {
            discardRendererBootstrap(storage, pending, history);
          } catch {}
          unconfirmed();
        },
        Math.max(0, pending.expiresAtMs - Date.now()),
      );
    }
    try {
      const { startSessionOutput } = await import("./SessionRenderer");
      if (!abort.signal.aborted)
        await startSessionOutput(startup, { storage, signal: abort.signal });
    } catch {
      if (!abort.signal.aborted) unconfirmed();
    } finally {
      // Network/import failure keeps only the original, expiring pending token.
      try {
        if (storage.getItem(RENDERER_PENDING_BOOTSTRAP_KEY) === null)
          clearTimeout(expiry);
      } catch {}
    }
  }
} else {
  await import("./development");
}
