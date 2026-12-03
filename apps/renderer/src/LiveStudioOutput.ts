import {
  LIVE_CAMERA_PRESETS,
  type LiveOutputState,
  liveOutputChannelIdSchema,
  liveOutputReadKeySchema,
  liveOutputStateSchema,
} from "@webcg/contracts";

/**
 * Independent 1920x1080 transparent alpha output engine for Live Quick Studio.
 * - Zero React dependency (adheres to renderer-dependency-boundary).
 * - Strict DOM textContent rendering only (zero innerHTML, immune to XSS).
 * - Supports both authenticated cross-process OBS HTTP long-poll (#key=...)
 *   and same-browser BroadcastChannel local preview (#local=1).
 */
export function startLiveStudioOutput() {
  const query = new URLSearchParams(location.search);
  const hash = new URLSearchParams(location.hash.slice(1));
  const rawChannel = query.get("channel") ?? "";
  const rawKey = hash.get("key") ?? "";
  const isLocal = hash.get("local") === "1";

  const scene = document.querySelector<HTMLCanvasElement>("#scene");
  const status = document.querySelector<HTMLParagraphElement>("#status");
  if (scene) scene.hidden = true;
  if (status) {
    status.hidden = true;
    status.textContent = "";
  }
  document.body.dataset.outputMode = "live-studio";

  const parsedChannel = liveOutputChannelIdSchema.safeParse(rawChannel);
  if (!parsedChannel.success) {
    document.body.dataset.connection = "invalid-url";
    return;
  }
  const channelId = parsedChannel.data;

  // Build pure transparent 16:9 stage container
  const stage = document.createElement("div");
  stage.id = "live-studio-stage";
  stage.className = "lso-stage";
  stage.setAttribute("aria-live", "polite");
  document.body.append(stage);

  let outTimer: ReturnType<typeof setTimeout> | undefined;
  let lastRevision = -1;
  let renderGeneration = 0;
  let activeHtmlClient: {
    command: (
      op: "show" | "out" | "cut" | "settle",
      payload?: unknown,
    ) => Promise<unknown>;
    destroy: () => void;
  } | null = null;
  let activeHtmlHost: HTMLDivElement | null = null;
  let activeHtmlWidth = 1920;

  const syncHtmlScale = () => {
    if (!activeHtmlHost) return;
    const width = stage.clientWidth;
    if (width > 0) {
      activeHtmlHost.style.transform = `scale(${width / activeHtmlWidth})`;
    }
  };
  const resizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(syncHtmlScale)
      : null;
  resizeObserver?.observe(stage);

  function teardownHtml() {
    if (activeHtmlClient) {
      try {
        activeHtmlClient.destroy();
      } catch {}
      activeHtmlClient = null;
    }
    activeHtmlHost = null;
  }

  function renderPlainCard(state: LiveOutputState) {
    if (!state.card) return;
    const spec = LIVE_CAMERA_PRESETS[state.cameraPreset];
    const zoneRect =
      spec.zones.find((z) => z.zone === state.card?.zone) ?? spec.zones[0];
    if (!zoneRect) return;

    const slot = document.createElement("div");
    slot.className = "lso-slot";
    slot.dataset.zone = state.card.zone;
    slot.style.left = `${zoneRect.x * 100}%`;
    slot.style.top = `${zoneRect.y * 100}%`;
    slot.style.width = `${zoneRect.width * 100}%`;
    slot.style.height = `${zoneRect.height * 100}%`;

    const card = document.createElement("div");
    card.className = "lso-card";
    card.dataset.theme = state.styleTheme;
    card.dataset.kind = state.card.kind;

    if (state.card.badge || state.card.author) {
      const top = document.createElement("div");
      top.className = "lso-top";
      if (state.card.badge) {
        const badge = document.createElement("span");
        badge.className = "lso-badge";
        badge.textContent = state.card.badge;
        top.append(badge);
      }
      if (state.card.author) {
        const author = document.createElement("span");
        author.className = "lso-author";
        author.textContent = state.card.author;
        top.append(author);
      }
      card.append(top);
    }

    const headline = document.createElement("strong");
    headline.className = "lso-headline";
    headline.textContent = state.card.headline;
    card.append(headline);

    if (state.card.subtext) {
      const subtext = document.createElement("p");
      subtext.className = "lso-subtext";
      subtext.textContent = state.card.subtext;
      card.append(subtext);
    }

    slot.append(card);
    stage.replaceChildren(slot);
    document.body.dataset.hasOutput = "true";
    document.body.dataset.renderEngine = "plain-card";
  }

  async function renderSandboxedHtml(state: LiveOutputState, gen: number) {
    const doc = state.card?.htmlGraphic;
    if (!doc) return;
    try {
      const { buildHtmlRuntime, HtmlRuntimeClient } = await import(
        "@webcg/scene/html-runtime"
      );
      if (gen !== renderGeneration) return;
      const build = await buildHtmlRuntime(doc);
      if (gen !== renderGeneration) return;

      teardownHtml();
      const layer = document.createElement("div");
      layer.className = "lso-html-layer";
      const scaleHost = document.createElement("div");
      scaleHost.className = "lso-html-scale";
      activeHtmlWidth = doc.layout.grid.width;
      scaleHost.style.width = `${doc.layout.grid.width}px`;
      scaleHost.style.height = `${doc.layout.grid.height}px`;
      layer.append(scaleHost);
      stage.replaceChildren(layer);
      activeHtmlHost = scaleHost;
      syncHtmlScale();

      const client = new HtmlRuntimeClient(build, () => {
        if (gen !== renderGeneration) return;
        teardownHtml();
        renderPlainCard(state);
      });
      client.frame.style.border = "0";
      client.frame.style.display = "block";
      client.frame.style.pointerEvents = "none";
      activeHtmlClient = client;

      const step = doc.steps[0]?.id ?? "main";
      await client.mount(scaleHost, doc.values, { step, visible: false });
      if (gen !== renderGeneration) {
        client.destroy();
        return;
      }
      await client.command("show", { step });
      if (gen !== renderGeneration) return;
      document.body.dataset.hasOutput = "true";
      document.body.dataset.renderEngine = "html-sandbox";
    } catch {
      if (gen !== renderGeneration) return;
      teardownHtml();
      renderPlainCard(state);
    }
  }

  function renderState(state: LiveOutputState) {
    clearTimeout(outTimer);
    if (state.revision < lastRevision && state.revision !== 0) return;
    lastRevision = state.revision;
    const gen = ++renderGeneration;

    if (state.action === "cut" || state.action === "idle" || !state.card) {
      teardownHtml();
      stage.replaceChildren();
      document.body.dataset.hasOutput = "false";
      return;
    }

    if (state.action === "out") {
      if (activeHtmlClient) {
        const currentClient = activeHtmlClient;
        void Promise.race([
          currentClient.command("out").catch(() => {}),
          new Promise((r) => setTimeout(r, 1200)),
        ]).then(() => {
          if (gen !== renderGeneration) return;
          teardownHtml();
          stage.replaceChildren();
          document.body.dataset.hasOutput = "false";
        });
        return;
      }
      const existing = stage.querySelector<HTMLElement>(".lso-card");
      if (existing) {
        existing.dataset.exiting = "true";
        outTimer = setTimeout(() => {
          if (gen !== renderGeneration) return;
          stage.replaceChildren();
          document.body.dataset.hasOutput = "false";
        }, 240);
      } else {
        stage.replaceChildren();
        document.body.dataset.hasOutput = "false";
      }
      return;
    }

    // action === "take": run sandboxed HTML motion graphic if attached, else fast plain card
    if (state.card.htmlGraphic) {
      void renderSandboxedHtml(state, gen);
      return;
    }
    teardownHtml();
    renderPlainCard(state);
  }

  // Transport A: Same-browser BroadcastChannel local preview (#local=1)
  if (isLocal && typeof BroadcastChannel !== "undefined") {
    document.body.dataset.connection = "local";
    const bc = new BroadcastChannel(`webcg-live-studio:${channelId}`);
    bc.onmessage = (event) => {
      const parsed = liveOutputStateSchema.safeParse(event.data);
      if (parsed.success && parsed.data.channelId === channelId) {
        renderState(parsed.data);
      }
    };
    bc.postMessage({ type: "hello", channelId });
    window.addEventListener(
      "pagehide",
      () => {
        clearTimeout(outTimer);
        resizeObserver?.disconnect();
        teardownHtml();
        bc.close();
      },
      { once: true },
    );
    return;
  }

  // Transport B: Cross-process OBS HTTP Long-Poll (#key=<readKey>)
  const parsedKey = liveOutputReadKeySchema.safeParse(rawKey);
  if (!parsedKey.success) {
    document.body.dataset.connection = "invalid-url";
    return;
  }
  const readKey = parsedKey.data;
  const abort = new AbortController();
  let attempt = 0;

  async function pollLoop() {
    while (!abort.signal.aborted) {
      try {
        const qs = new URLSearchParams({ waitMs: "8000" });
        if (lastRevision >= 0) qs.set("after", String(lastRevision));
        const res = await fetch(
          `/api/v2/live-studio-output/${encodeURIComponent(channelId)}/state?${qs}`,
          {
            method: "GET",
            headers: { Authorization: `Bearer ${readKey}` },
            credentials: "omit",
            redirect: "error",
            cache: "no-store",
            signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]),
          },
        );
        if (abort.signal.aborted) return;
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          document.body.dataset.connection = "access-denied";
          return;
        }
        if (!res.ok) throw Error("relay_poll_failed");
        const next = liveOutputStateSchema.parse(await res.json());
        attempt = 0;
        document.body.dataset.connection = "connected";
        renderState(next);
      } catch {
        if (abort.signal.aborted) return;
        document.body.dataset.connection = "reconnecting";
        const delay = Math.min(5000, 300 * 2 ** Math.min(attempt++, 5));
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }

  window.addEventListener(
    "pagehide",
    () => {
      abort.abort();
      clearTimeout(outTimer);
      resizeObserver?.disconnect();
      teardownHtml();
    },
    { once: true },
  );

  void pollLoop();
}
