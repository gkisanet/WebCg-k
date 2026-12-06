import {
  type LiveOutputCard,
  type LiveOutputState,
  liveOutputChannelIdSchema,
  liveOutputReadKeySchema,
  liveOutputStateSchema,
  resolveLiveCameraLayout,
} from "@webcg/contracts";

function extractActiveCards(state: LiveOutputState): LiveOutputCard[] {
  if (state.layers) {
    const ordered: LiveOutputCard[] = [];
    for (const zone of ["top", "side", "lower"] as const) {
      const entry = state.layers[zone];
      if (entry) ordered.push(entry);
    }
    if (ordered.length > 0) return ordered;
  }
  return state.card ? [state.card] : [];
}

/**
 * Independent 1920x1080 transparent alpha output engine for Live Quick Studio.
 * - Zero React dependency (adheres to renderer-dependency-boundary).
 * - Strict DOM textContent rendering only (zero innerHTML, immune to XSS).
 * - Supports simultaneous multi-layer rendering (`top`, `side`, `lower`) via plain plates
 *   or sandboxed @webcg/scene/html-runtime iframes.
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

  const stage = document.createElement("div");
  stage.id = "live-studio-stage";
  stage.className = "lso-stage";
  stage.setAttribute("aria-live", "polite");
  document.body.append(stage);

  let outTimer: ReturnType<typeof setTimeout> | undefined;
  let lastRevision = -1;
  let renderGeneration = 0;

  type HtmlClientHandle = {
    client: {
      command: (
        op: "show" | "out" | "cut" | "settle",
        payload?: unknown,
      ) => Promise<unknown>;
      destroy: () => void;
    };
    host: HTMLDivElement;
    width: number;
  };
  const activeHtmlClients: HtmlClientHandle[] = [];

  const syncHtmlScales = () => {
    const width = stage.clientWidth;
    if (width <= 0) return;
    for (const handle of activeHtmlClients) {
      handle.host.style.transform = `scale(${width / handle.width})`;
    }
  };
  const resizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(syncHtmlScales)
      : null;
  resizeObserver?.observe(stage);

  function teardownAllHtml() {
    for (const handle of activeHtmlClients.splice(0)) {
      try {
        handle.client.destroy();
      } catch {}
    }
  }

  function buildPlainSlot(state: LiveOutputState, card: LiveOutputCard) {
    const spec = resolveLiveCameraLayout(
      state.cameraPreset,
      state.customLayout,
    );
    const zoneRect =
      spec.zones.find((z) => z.zone === card.zone) ?? spec.zones[0];
    if (!zoneRect) return null;

    const slot = document.createElement("div");
    slot.className = "lso-slot";
    slot.dataset.zone = card.zone;
    slot.style.left = `${zoneRect.x * 100}%`;
    slot.style.top = `${zoneRect.y * 100}%`;
    slot.style.width = `${zoneRect.width * 100}%`;
    slot.style.height = `${zoneRect.height * 100}%`;

    const el = document.createElement("div");
    el.className = "lso-card";
    el.dataset.theme = state.styleTheme;
    el.dataset.kind = card.kind;

    if (card.badge || card.author) {
      const top = document.createElement("div");
      top.className = "lso-top";
      if (card.badge) {
        const badge = document.createElement("span");
        badge.className = "lso-badge";
        badge.textContent = card.badge;
        top.append(badge);
      }
      if (card.author) {
        const author = document.createElement("span");
        author.className = "lso-author";
        author.textContent = card.author;
        top.append(author);
      }
      el.append(top);
    }

    const headline = document.createElement("strong");
    headline.className = "lso-headline";
    headline.textContent = card.headline;
    el.append(headline);

    if (card.subtext) {
      const subtext = document.createElement("p");
      subtext.className = "lso-subtext";
      subtext.textContent = card.subtext;
      el.append(subtext);
    }

    slot.append(el);
    return slot;
  }

  async function renderLayers(
    state: LiveOutputState,
    cards: LiveOutputCard[],
    gen: number,
  ) {
    teardownAllHtml();
    const nodes: HTMLElement[] = [];
    const hasAnyHtml = cards.some((c) => Boolean(c.htmlGraphic));

    if (!hasAnyHtml) {
      for (const card of cards) {
        const slot = buildPlainSlot(state, card);
        if (slot) nodes.push(slot);
      }
      stage.replaceChildren(...nodes);
      document.body.dataset.hasOutput = nodes.length > 0 ? "true" : "false";
      document.body.dataset.renderEngine = "plain-card";
      return;
    }

    try {
      const { buildHtmlRuntime, HtmlRuntimeClient } = await import(
        "@webcg/scene/html-runtime"
      );
      if (gen !== renderGeneration) return;

      const stageNodes: HTMLElement[] = [];
      const pendingHtml: Array<{
        doc: NonNullable<LiveOutputCard["htmlGraphic"]>;
        host: HTMLDivElement;
        card: LiveOutputCard;
      }> = [];

      for (const card of cards) {
        if (!card.htmlGraphic) {
          const slot = buildPlainSlot(state, card);
          if (slot) stageNodes.push(slot);
          continue;
        }
        const layer = document.createElement("div");
        layer.className = "lso-html-layer";
        layer.dataset.zone = card.zone;
        const scaleHost = document.createElement("div");
        scaleHost.className = "lso-html-scale";
        scaleHost.style.width = `${card.htmlGraphic.layout.grid.width}px`;
        scaleHost.style.height = `${card.htmlGraphic.layout.grid.height}px`;
        layer.append(scaleHost);
        stageNodes.push(layer);
        pendingHtml.push({ doc: card.htmlGraphic, host: scaleHost, card });
      }

      stage.replaceChildren(...stageNodes);

      for (const entry of pendingHtml) {
        const build = await buildHtmlRuntime(entry.doc);
        if (gen !== renderGeneration) return;

        const client = new HtmlRuntimeClient(build, () => {
          if (gen !== renderGeneration) return;
          const fallbackSlot = buildPlainSlot(state, entry.card);
          if (fallbackSlot) {
            entry.host.replaceWith(fallbackSlot);
          }
        });
        client.frame.style.border = "0";
        client.frame.style.display = "block";
        client.frame.style.pointerEvents = "none";

        const handle: HtmlClientHandle = {
          client,
          host: entry.host,
          width: entry.doc.layout.grid.width,
        };
        activeHtmlClients.push(handle);
        syncHtmlScales();

        const step = entry.doc.steps[0]?.id ?? "main";
        await client.mount(entry.host, entry.doc.values, {
          step,
          visible: false,
        });
        if (gen !== renderGeneration) {
          client.destroy();
          return;
        }
        await client.command("show", { step });
        if (gen !== renderGeneration) return;
      }

      document.body.dataset.hasOutput = "true";
      document.body.dataset.renderEngine = "html-sandbox";
    } catch {
      if (gen !== renderGeneration) return;
      teardownAllHtml();
      const fallbackNodes = cards
        .map((c) => buildPlainSlot(state, c))
        .filter((x): x is HTMLDivElement => Boolean(x));
      stage.replaceChildren(...fallbackNodes);
      document.body.dataset.hasOutput =
        fallbackNodes.length > 0 ? "true" : "false";
      document.body.dataset.renderEngine = "plain-card";
    }
  }

  function renderState(state: LiveOutputState) {
    clearTimeout(outTimer);
    if (state.revision < lastRevision && state.revision !== 0) return;
    lastRevision = state.revision;
    const gen = ++renderGeneration;

    const cards = extractActiveCards(state);
    if (
      state.action === "cut" ||
      state.action === "idle" ||
      cards.length === 0
    ) {
      teardownAllHtml();
      stage.replaceChildren();
      document.body.dataset.hasOutput = "false";
      return;
    }

    if (state.action === "out") {
      if (activeHtmlClients.length > 0) {
        const snapshot = [...activeHtmlClients];
        void Promise.race([
          Promise.all(
            snapshot.map((h) => h.client.command("out").catch(() => {})),
          ),
          new Promise((r) => setTimeout(r, 1200)),
        ]).then(() => {
          if (gen !== renderGeneration) return;
          teardownAllHtml();
          stage.replaceChildren();
          document.body.dataset.hasOutput = "false";
        });
        return;
      }
      const existing = stage.querySelectorAll<HTMLElement>(".lso-card");
      if (existing.length > 0) {
        for (const el of existing) el.dataset.exiting = "true";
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

    void renderLayers(state, cards, gen);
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
        teardownAllHtml();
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
      teardownAllHtml();
    },
    { once: true },
  );

  void pollLoop();
}
