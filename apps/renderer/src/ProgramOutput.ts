import {
  programOutputBindingSchema,
  programOutputConnectSchema,
} from "@webcg/contracts";
import { SessionRenderer } from "./SessionRenderer";

/** The complete URL is the only persistent input. A tab owns no authority. */
export function startProgramOutput() {
  const query = new URLSearchParams(location.search);
  const key = new URLSearchParams(location.hash.slice(1)).get("key");
  const scene = document.querySelector<HTMLCanvasElement>("#scene");
  const status = document.querySelector<HTMLParagraphElement>("#status");
  if (!scene || !status) throw Error("output_canvas_missing");
  const canvas = scene;
  status.hidden = true;
  status.textContent = "";
  const parsed = programOutputConnectSchema.safeParse({
    projectId: query.get("projectId"),
    profile: query.get("profile"),
    connectionId: crypto.randomUUID(),
  });
  if (!parsed.success || !key || key.length < 32 || key.length > 256) {
    canvas.dataset.connection = "invalid-url";
    return;
  }
  const body = parsed.data;
  let output: SessionRenderer | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort = new AbortController();
  let connecting = false;
  let attempt = 0;
  const retry = () => {
    clearTimeout(timer);
    output?.dispose();
    output = null;
    canvas.dataset.connection = "reconnecting";
    if (!abort.signal.aborted) timer = setTimeout(() => void connect(), 500);
  };
  async function connect() {
    if (connecting || abort.signal.aborted || output) return;
    connecting = true;
    const signal = abort.signal;
    try {
      const response = await fetch("/api/v2/program-output/connect", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      });
      if (signal.aborted) return;
      if ([400, 401, 403, 404].includes(response.status)) {
        canvas.dataset.connection = "access-denied";
        return;
      }
      if (!response.ok) throw Error("output_connect_failed");
      const { credential } = programOutputBindingSchema.parse(
        await response.json(),
      );
      if (signal.aborted) return;
      attempt = 0;
      if (!credential) {
        canvas.dataset.connection = "waiting";
        document.body.dataset.hasOutput = "false";
        document.body.dataset.outputMode = "unconfirmed";
        timer = setTimeout(() => void connect(), 1000);
        return;
      }
      output = new SessionRenderer(canvas, credential, { onReconnect: retry });
      output.start();
    } catch {
      if (!signal.aborted) {
        canvas.dataset.connection = "disconnected";
        timer = setTimeout(
          () => void connect(),
          Math.min(5000, 250 * 2 ** Math.min(attempt++, 5)),
        );
      }
    } finally {
      connecting = false;
    }
  }
  const hide = () => {
    abort.abort();
    clearTimeout(timer);
    output?.dispose();
    output = null;
  };
  const show = (event: PageTransitionEvent) => {
    if (event.persisted) {
      abort = new AbortController();
      connecting = false;
      void connect();
    }
  };
  const online = () => {
    clearTimeout(timer);
    void connect();
  };
  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", show);
  window.addEventListener("online", online);
  void connect();
}
