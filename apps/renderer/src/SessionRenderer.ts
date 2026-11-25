import {
  canonicalJson,
  decodePreparedRendererSync,
  type PlayoutCommandFailureDetail,
  type PlayoutExecutionSession,
  type PlayoutOutputSnapshot,
  type PlayoutRendererCredential,
  type PlayoutRendererSync,
  type PlayoutWarmAction,
  PreparedSnapshotMissing,
  playoutExecutionCommandSchema,
  playoutRendererCredentialSchema,
} from "@webcg/contracts";
import { outputFailureDetail } from "./output-failure";
import {
  assertCurrentRendererBootstrap,
  type BootstrapStorage,
  completeRendererBootstrap,
  discardRendererBootstrap,
  RENDERER_CREDENTIAL_KEY,
  type RendererStartup,
} from "./renderer-bootstrap";
import {
  rendererRetryDelay,
  request,
  requestRendererBinding,
  TransportError,
} from "./renderer-transport";
import { SessionCompositeOutput } from "./SessionCompositeOutput";

const base = "/api/v2/playout-renderer";
const storageKey = RENDERER_CREDENTIAL_KEY;
type Applied = {
  kind: "command" | "restore";
  bootId: string;
  generation: number;
  sequence: number;
  snapshotHash: string;
  commandId?: string;
};
/** Carries the preparation diagnostic that the failure report sends to the server. */
class OutputFailure extends Error {
  constructor(
    message: "render_failed" | "commit_failed",
    readonly detail: PlayoutCommandFailureDetail | undefined,
  ) {
    super(message);
  }
}
/** The receive loop remains independent of font/photo preparation, so CUT can fence it. */
export class SessionRenderer {
  private readonly engine: SessionCompositeOutput;
  private generation = 0;
  private disposed = false;
  private taskKey: string | null = null;
  private warmed: {
    preparationId: string;
    digest: string;
    hash: string;
    snapshot: PlayoutOutputSnapshot;
    action: PlayoutWarmAction;
    explicitAction: boolean;
    ready: ReturnType<SessionCompositeOutput["prepare"]>;
    reporting: boolean;
    reported: boolean;
    startedAt: number;
    status: "preparing" | "ready" | "failed";
  } | null = null;
  private lastApplied: Applied | null = null;
  private unreported: Applied | null = null;
  private session: PlayoutExecutionSession;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pollBusy = false;
  private compactEnabled = import.meta.env.VITE_WEBCG_V2_PREPARED_WIRE === "1";
  private readonly fastPath =
    import.meta.env.VITE_WEBCG_V2_RENDERER_FAST_PATH !== "0";
  private readonly postFrameReports =
    import.meta.env.VITE_WEBCG_V2_POST_FRAME_REPORTS === "1";
  private readonly localAssets =
    document
      .querySelector('meta[name="webcg-local-assets"]')
      ?.getAttribute("content") === "1";
  private deferredStart: Applied | null = null;
  private forceFullSync = false;
  private retryAttempt = 0;
  private wakeRequested = false;
  private syncAbort: AbortController | null = null;
  private readonly wake = (event: Event) => {
    if (!this.valid() || (event.type === "visibilitychange" && document.hidden))
      return;
    clearTimeout(this.timer);
    this.wakeRequested = true;
    this.syncAbort?.abort();
    if (!this.pollBusy) void this.poll();
  };
  private readonly stop = new AbortController();
  private heartbeatAt = 0;
  private eventCursor: string | undefined;
  private ackBusy = false;
  private unreportedStart: Applied | null = null;
  private startBusy = false;
  private startPromise: { commandId: string; promise: Promise<void> } | null =
    null;
  private ackAbort: AbortController | null = null;
  private invalid = false;
  private invalidReason: string | null = null;
  constructor(
    private readonly canvas: HTMLCanvasElement,
    private credential: PlayoutRendererCredential,
    private readonly program?: { onReconnect: () => void },
  ) {
    this.session = credential.session;
    if (this.localAssets && !this.session.renderer?.localPrepared)
      throw new Error("local_preparation_contract_missing");
    this.engine = new SessionCompositeOutput(canvas, {
      profile: this.session.identity.profile,
      fetchAsset: async (value, init) => {
        const url = new URL(value, location.origin);
        const prefix = `/api/v2/workspaces/${encodeURIComponent(this.session.identity.workspaceId)}/assets/`;
        const suffix = url.pathname.slice(prefix.length);
        const match =
          /^([a-zA-Z0-9_-]+)\/revisions\/([1-9][0-9]*)\/content$/.exec(suffix);
        if (
          url.origin !== location.origin ||
          url.username ||
          url.password ||
          url.hash ||
          url.search ||
          !url.pathname.startsWith(prefix) ||
          !match
        )
          throw new Error("output_asset_scope_mismatch");
        return fetch(
          `${base}/assets/${encodeURIComponent(match[1] as string)}/${match[2]}`,
          {
            headers: {
              Authorization: `Bearer ${this.credential.rendererToken}`,
            },
            signal: init.signal,
            credentials: "omit",
            redirect: "error",
            cache: "no-store",
          },
        );
      },
      onState: (state) => {
        canvas.dataset.output = state.output.status;
        canvas.dataset.digest = state.output.digest ?? "";
        canvas.dataset.candidate = state.candidate.status;
        if (state.output.status !== "invalid") this.invalidReason = null;
        if (
          state.output.status === "invalid" &&
          state.output.reason !== this.invalidReason
        ) {
          this.invalidReason = state.output.reason ?? "output_invalid";
          this.generation++;
          this.taskKey = null;
          this.warmed = null;
          this.lastApplied = null;
          this.unreported = null;
          this.unreportedStart = null;
          this.ackAbort?.abort();
          this.invalid = true;
        }
      },
    });
    // Display scaling is independent from the engine's native canvas dimensions.
    canvas.style.width = "";
    canvas.style.height = "";
    canvas.dataset.session = this.session.identity.sessionId;
    canvas.dataset.boot = this.session.renderer?.bootId ?? "";
    canvas.dataset.connection = "connecting";
    canvas.dataset.assetMode = this.localAssets ? "local" : "central";
    this.updateMode();
  }
  start() {
    window.addEventListener("online", this.wake);
    document.addEventListener("visibilitychange", this.wake);
    void this.poll();
  }
  dispose() {
    this.disposed = true;
    this.generation++;
    clearTimeout(this.timer);
    window.removeEventListener("online", this.wake);
    document.removeEventListener("visibilitychange", this.wake);
    this.stop.abort();
    this.engine.dispose();
    document.body.dataset.hasOutput = "false";
  }
  private updateMode() {
    const mode = this.session.identity.kind;
    if (this.fastPath && document.body.dataset.outputMode === mode) return;
    document.body.dataset.outputMode = mode;
    document.title = `WebCG · ${mode === "live" ? "본방" : "리허설"} 출력`;
  }
  private valid() {
    return !this.disposed && !this.stop.signal.aborted;
  }
  private report(
    snapshotHash: string,
    sequence: number,
    commandId?: string,
  ): Applied {
    const binding = this.session.renderer;
    if (!binding) throw new Error("output_binding_missing");
    return {
      kind: commandId ? "command" : "restore",
      bootId: binding.bootId,
      generation: binding.generation,
      sequence,
      snapshotHash,
      ...(commandId ? { commandId } : {}),
    };
  }
  private async acknowledgeStart() {
    const receipt = this.unreportedStart;
    if (
      !receipt ||
      receipt === this.deferredStart ||
      this.startBusy ||
      !this.valid()
    )
      return;
    this.startBusy = true;
    const token = this.credential.rendererToken;
    const entry = {
      commandId: receipt.commandId ?? "",
      promise: Promise.resolve(),
    };
    entry.promise = (async () => {
      try {
        const { kind: _kind, ...report } = receipt;
        await request("/started", token, report, this.stop.signal);
        if (this.unreportedStart === receipt) this.unreportedStart = null;
      } catch (error) {
        if (
          this.invalid ||
          token !== this.credential.rendererToken ||
          !this.valid()
        )
          return;
        if (error instanceof TransportError) {
          if (
            [400, 404, 409].includes(error.status) &&
            this.unreportedStart === receipt
          )
            this.unreportedStart = null;
          else if ([401, 403].includes(error.status)) this.fence();
        }
      } finally {
        this.startBusy = false;
        if (this.startPromise === entry) this.startPromise = null;
      }
    })();
    this.startPromise = entry;
    await entry.promise;
  }
  private async acknowledge() {
    // Start is ancillary reporting. Keep dispatch order after a paint opportunity,
    // without waiting indefinitely for its HTTP response or blocking CUT.
    if (this.unreportedStart && this.unreportedStart === this.deferredStart)
      return;
    void this.acknowledgeStart();
    if (!this.unreported || this.ackBusy) return;
    if (
      this.startPromise &&
      this.unreported.commandId &&
      this.startPromise.commandId === this.unreported.commandId
    )
      await Promise.race([
        this.startPromise.promise,
        new Promise<void>((resolve) => setTimeout(resolve, 40)),
      ]);
    if (!this.unreported || this.ackBusy || !this.valid()) return;
    this.ackBusy = true;
    const abort = new AbortController();
    this.ackAbort = abort;
    const receipt = this.unreported;
    const token = this.credential.rendererToken;
    try {
      await request(
        "/applied",
        token,
        { ...receipt, motion: this.engine.motionSamples() },
        AbortSignal.any([this.stop.signal, abort.signal]),
      );
      if (token !== this.credential.rendererToken || !this.valid()) return;
      if (this.unreported === receipt) {
        this.unreported = null;
      }
      this.heartbeatAt = performance.now();
    } catch (e) {
      if (this.invalid || token !== this.credential.rendererToken) return;
      // A newer command/boot may have superseded this ACK. Still receive CUT.
      if (e instanceof TransportError && e.status === 409) {
        if (this.unreported === receipt) {
          this.unreported = null;
        }
      } else if (!abort.signal.aborted && this.valid()) {
        if (e instanceof TransportError && [401, 403].includes(e.status))
          this.fence();
        else this.canvas.dataset.connection = "unconfirmed";
      }
    } finally {
      this.ackBusy = false;
      if (this.ackAbort === abort) this.ackAbort = null;
      if (this.unreported && this.unreported !== receipt && this.valid()) {
        void this.acknowledge();
      }
    }
  }
  private fence() {
    this.generation++;
    this.stop.abort();
    this.engine.cut();
    document.body.dataset.hasOutput = "false";
    this.canvas.dataset.connection = "fenced";
    this.program?.onReconnect();
  }
  private reportStart(receipt: Applied, generation: number, immediate = false) {
    this.unreportedStart = receipt;
    if (!this.fastPath || !this.postFrameReports || immediate) {
      void this.acknowledgeStart();
      return;
    }
    this.deferredStart = receipt;
    let done = false;
    let frame = 0;
    const flush = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      if (this.deferredStart === receipt) this.deferredStart = null;
      if (
        this.valid() &&
        generation === this.generation &&
        this.unreportedStart === receipt
      )
        void (this.unreported ? this.acknowledge() : this.acknowledgeStart());
    };
    // A hidden/throttled document must still report before commit's 2-rAF paint finishes.
    const timer = setTimeout(flush, document.hidden ? 0 : 25);
    frame = requestAnimationFrame(flush);
  }
  private async poll() {
    if (!this.valid() || this.pollBusy) return;
    this.pollBusy = true;
    this.wakeRequested = false;
    let retryMs = 0;
    let negotiatedWire = false;
    try {
      void this.acknowledge();
      if (this.invalid) {
        if (this.program) {
          this.fence();
          return;
        }
        const binding = this.session.renderer;
        if (binding) {
          const value = await requestRendererBinding({
            path: "/invalid",
            token: this.credential.rendererToken,
            body: { bootId: binding.bootId, generation: binding.generation },
            signal: this.stop.signal,
            onRetry: () => {
              this.canvas.dataset.connection = "disconnected";
            },
          });
          if (!this.valid()) return;
          const updated = playoutRendererCredentialSchema.parse(value);
          if (
            Object.entries(this.session.identity).some(
              ([key, value]) =>
                key !== "kind" &&
                Reflect.get(updated.session.identity, key) !== value,
            ) ||
            updated.session.renderer?.bootId !== binding.bootId ||
            (updated.session.renderer?.generation ?? 0) <= binding.generation
          )
            throw new Error("output_binding_changed");
          this.generation++;
          this.credential = updated;
          this.session = updated.session;
          this.updateMode();
          this.unreportedStart = null;
          try {
            if (!this.program)
              sessionStorage.setItem(storageKey, JSON.stringify(updated));
          } catch {}
        }
        this.engine.cut();
        document.body.dataset.hasOutput = "false";
        this.invalid = false;
      }
      const query = new URLSearchParams({
        waitMs: this.engine.motionSamples().some((sample) => sample.playing)
          ? "200"
          : "2000",
        ...(this.eventCursor ? { after: this.eventCursor } : {}),
      });
      const known = [
        ...(this.warmed
          ? [{ hash: this.warmed.hash, snapshot: this.warmed.snapshot }]
          : []),
        this.session.desired,
        this.session.observed,
      ];
      if (this.compactEnabled && !this.forceFullSync) {
        negotiatedWire = true;
        query.set("wire", "prepared-v1");
        query.set(
          "known",
          [...new Set(known.map((item) => item.hash))].slice(0, 3).join(","),
        );
      }
      const syncSentAt = performance.now();
      this.syncAbort = new AbortController();
      const sync = decodePreparedRendererSync(
        await request(
          `/sync?${query}`,
          this.credential.rendererToken,
          undefined,
          AbortSignal.any([this.stop.signal, this.syncAbort.signal]),
        ),
        known,
      );
      this.forceFullSync = false;
      if (!this.valid()) return;
      const next = sync.session;
      const identity = this.credential.session.identity;
      if (
        Object.entries(identity).some(
          ([key, value]) =>
            key !== "kind" && Reflect.get(next.identity, key) !== value,
        ) ||
        next.renderer?.bootId !== this.credential.session.renderer?.bootId ||
        next.renderer?.generation !==
          this.credential.session.renderer?.generation
      )
        throw new Error("output_binding_changed");
      this.session = next;
      this.updateMode();
      if (
        sync.credentialExpiresAtMs !== undefined &&
        sync.credentialExpiresAtMs !== this.credential.expiresAtMs
      ) {
        this.credential.expiresAtMs = sync.credentialExpiresAtMs;
        // A storage restriction must not stop an already authenticated output.
        try {
          if (!this.program)
            sessionStorage.setItem(storageKey, JSON.stringify(this.credential));
        } catch {}
      }
      this.retryAttempt = 0;
      this.canvas.dataset.connection = "connected";
      // Credit only the server's monotonic, rounded-down wait duration. The
      // remaining elapsed time still conservatively includes the entire RTT.
      const transportSentAt =
        syncSentAt +
        Math.min(sync.waitedMs ?? 0, performance.now() - syncSentAt);
      this.receive(sync, transportSentAt);
      void this.acknowledge();
      this.eventCursor = sync.cursor;
      // A pre-wait server still works with bounded polling; upgraded servers
      // keep this next request pending and deliver the actual command directly.
      if (!sync.cursor) retryMs = 250;
    } catch (e) {
      if (
        e instanceof PreparedSnapshotMissing ||
        (negotiatedWire && e instanceof TransportError && e.status === 400)
      ) {
        if (e instanceof PreparedSnapshotMissing) this.forceFullSync = true;
        else this.compactEnabled = false;
        this.eventCursor = undefined;
        this.pollBusy = false;
        this.syncAbort = null;
        if (this.valid()) this.timer = setTimeout(() => void this.poll(), 0);
        return;
      }
      retryMs = rendererRetryDelay(this.retryAttempt++);
      this.eventCursor = undefined;
      if (!this.valid()) return;
      this.canvas.dataset.connection =
        e instanceof TransportError &&
        ([401, 403].includes(e.status) || e.code === "playout_renderer_fenced")
          ? "fenced"
          : "disconnected";
      // The current output remains; a connection failure is not an OUT instruction.
      if (this.canvas.dataset.connection === "fenced") {
        this.fence();
        return;
      }
    } finally {
      this.pollBusy = false;
      this.syncAbort = null;
    }
    if (this.valid())
      this.timer = setTimeout(
        () => void this.poll(),
        this.wakeRequested ? 0 : retryMs,
      );
  }
  /** Local, bounded diagnostics only: no data, asset URLs or credentials.
   * All durations use this renderer's monotonic clock. */
  private preparationTrace(
    phase: string,
    detail: Record<string, string | number | boolean | null>,
  ) {
    const event = { phase, atMs: performance.now(), ...detail };
    this.canvas.dataset.preparationTrace = JSON.stringify(event);
    this.canvas.dispatchEvent(
      new CustomEvent("webcg:preparation", {
        detail: event,
        bubbles: true,
      }),
    );
  }
  private prewarm(stage: PlayoutRendererSync["stage"]) {
    if (this.taskKey) return;
    if (!stage) {
      if (this.warmed)
        this.preparationTrace("withdrawn", {
          preparationId: this.warmed.preparationId,
        });
      if (this.warmed) this.engine.cancelPreparation();
      this.warmed = null;
      return;
    }
    const action: PlayoutWarmAction = stage.action ?? {
      kind: "position",
      preparationId: stage.preparationId,
      digest: stage.digest,
    };
    if (
      this.warmed?.hash === stage.snapshotHash &&
      this.warmed.preparationId === stage.preparationId &&
      this.warmed.digest === stage.digest &&
      canonicalJson(this.warmed.action) === canonicalJson(action)
    ) {
      void this.reportWarm(this.warmed);
      return;
    }
    const startedAt = performance.now();
    this.preparationTrace("prewarm-start", {
      preparationId: stage.preparationId,
    });
    const ready = this.engine.prepare(
      stage.snapshot,
      stage.snapshotHash,
      action,
    );
    // Failure remains speculative; a later explicit TAKE retries normally.
    void ready.catch(() => {});
    this.warmed = {
      preparationId: stage.preparationId,
      digest: stage.digest,
      hash: stage.snapshotHash,
      snapshot: stage.snapshot,
      action,
      explicitAction: stage.action !== undefined,
      ready,
      reporting: false,
      reported: false,
      startedAt,
      status: "preparing",
    };
    const warmed = this.warmed;
    void ready.then(
      (result) => {
        warmed.status = result.status === "ready" ? "ready" : "failed";
        if (this.valid() && this.warmed === warmed)
          this.preparationTrace("prewarm-result", {
            preparationId: warmed.preparationId,
            status: result.status,
            durationMs: performance.now() - startedAt,
          });
      },
      () => {
        warmed.status = "failed";
      },
    );
    void this.reportWarm(warmed);
  }
  private async reportWarm(warmed: NonNullable<SessionRenderer["warmed"]>) {
    if (warmed.reporting || warmed.reported) return;
    warmed.reporting = true;
    try {
      const ready = await warmed.ready;
      const binding = this.session.renderer;
      if (
        !this.valid() ||
        !binding ||
        this.warmed !== warmed ||
        this.taskKey ||
        ready.status !== "ready"
      )
        return;
      await request(
        "/stage-ready",
        this.credential.rendererToken,
        {
          bootId: binding.bootId,
          generation: binding.generation,
          preparationId: warmed.preparationId,
          digest: warmed.digest,
          snapshotHash: warmed.hash,
          ...(warmed.explicitAction ? { action: warmed.action } : {}),
        },
        this.stop.signal,
      );
      warmed.reported = true;
      if (this.valid() && this.warmed === warmed)
        this.preparationTrace("stage-reported", {
          preparationId: warmed.preparationId,
          durationMs: performance.now() - warmed.startedAt,
        });
    } catch {
      // Speculative receipt failure cannot fail a TAKE. Retry on the next idle
      // sync, or use the ordinary ready path if execution arrives first.
    } finally {
      warmed.reporting = false;
    }
  }
  private receive(sync: PlayoutRendererSync, syncSentAt: number) {
    if (sync.serverNowMs !== undefined) this.engine.setClock(sync.serverNowMs);
    const directive = sync.directive;
    if (
      directive.kind === "command" &&
      directive.command.status === "unconfirmed"
    ) {
      if (this.program && !this.lastApplied && !this.taskKey) {
        // A newly opened browser has no evidence of an old commit. Restore the
        // last confirmed state instead of waiting forever for local evidence.
        this.receive(
          {
            ...sync,
            directive: {
              kind: "restore",
              sequence: sync.session.progress,
              snapshotHash: sync.session.observed.hash,
              snapshot: sync.session.observed.snapshot,
            },
          },
          syncSentAt,
        );
        return;
      }
      this.generation++;
      this.taskKey = null;
      const state = this.engine.getState();
      if (
        this.lastApplied?.sequence === directive.command.sequence &&
        this.lastApplied.snapshotHash === directive.command.snapshotHash &&
        state.output.status === "committed" &&
        state.output.digest === directive.command.snapshotHash
      ) {
        this.unreported = this.lastApplied;
      } else if (
        state.output.status === "committed" &&
        state.output.digest === sync.session.observed.hash &&
        this.lastApplied?.sequence === sync.session.progress
      ) {
        this.unreported = this.report(
          sync.session.observed.hash,
          sync.session.progress,
        );
      }
      this.canvas.dataset.connection = "unconfirmed";
      void this.acknowledge();
      return;
    }
    if (directive.kind === "idle") {
      this.prewarm(sync.stage);
      const state = this.engine.getState();
      if (
        !this.unreported &&
        this.lastApplied &&
        state.output.status === "committed" &&
        state.output.digest === sync.session.observed.hash &&
        this.lastApplied.sequence === sync.session.progress &&
        performance.now() - this.heartbeatAt >
          (this.engine.motionSamples().some((sample) => sample.playing)
            ? 200
            : 2000)
      ) {
        this.unreported = this.report(
          sync.session.observed.hash,
          sync.session.progress,
        );
      }
      return;
    }
    const sequence =
      directive.kind === "command"
        ? directive.command.sequence
        : directive.sequence;
    const hash =
      directive.kind === "command"
        ? directive.command.snapshotHash
        : directive.snapshotHash;
    const key =
      directive.kind === "command"
        ? `command:${directive.command.id}`
        : `restore:${sequence}:${hash}`;
    const actual = this.engine.getState().output;
    if (
      this.lastApplied?.sequence === sequence &&
      this.lastApplied.snapshotHash === hash &&
      actual.status === "committed" &&
      actual.digest === hash
    ) {
      this.unreported = this.lastApplied;
      return;
    }
    if (
      !this.program &&
      this.lastApplied &&
      this.lastApplied.sequence > sequence
    ) {
      this.canvas.dataset.connection = "unconfirmed";
      return;
    }
    if (this.taskKey === key) return;
    if (directive.kind === "command" && this.taskKey) {
      this.ackAbort?.abort();
      if (this.unreported && this.unreported.sequence < sequence)
        this.unreported = null;
      if (this.unreportedStart && this.unreportedStart.sequence < sequence) {
        if (this.deferredStart && this.deferredStart.sequence < sequence)
          this.deferredStart = null;
        this.unreportedStart = null;
      }
    }
    this.taskKey = key;
    const generation = ++this.generation;
    if (
      directive.kind === "command" &&
      directive.command.action.kind === "cut"
    ) {
      this.ackAbort?.abort();
      this.warmed = null;
      this.deferredStart = null;
      this.unreportedStart = null;
      if (this.unreported && this.unreported.sequence < sequence) {
        this.unreported = null;
      }
      this.engine.cut();
      document.body.dataset.hasOutput = "false";
    }
    void this.apply(directive, generation, key, syncSentAt);
  }
  private async apply(
    directive: Exclude<PlayoutRendererSync["directive"], { kind: "idle" }>,
    generation: number,
    key: string,
    syncSentAt: number,
  ) {
    const command = directive.kind === "command" ? directive.command : null;
    const snapshot =
      command?.snapshot ??
      (directive.kind === "restore" ? directive.snapshot : null);
    const hash =
      command?.snapshotHash ??
      (directive.kind === "restore" ? directive.snapshotHash : "");
    const sequence =
      command?.sequence ??
      (directive.kind === "restore" ? directive.sequence : 0);
    let reportingDeadline = 0;
    try {
      if (!snapshot) return;
      const warmed = this.warmed;
      this.warmed = null;
      const matches =
        command &&
        warmed &&
        warmed.hash === hash &&
        canonicalJson(warmed.action) === canonicalJson(command.action);
      const prepareStartedAt = performance.now();
      const warmPath = !command
        ? "restore"
        : matches
          ? warmed.status === "ready"
            ? "hit"
            : warmed.status === "failed"
              ? "retry"
              : "in-flight"
          : "miss";
      const warmReason = !command
        ? "restore"
        : !warmed
          ? "no-stage"
          : warmed.hash !== hash
            ? "snapshot-mismatch"
            : !matches
              ? "action-mismatch"
              : warmed.status;
      this.preparationTrace("command-prepare", {
        sequence,
        commandId: command?.id ?? null,
        path: warmPath,
        reason: warmReason,
      });
      let ready = matches ? await warmed.ready.catch(() => null) : null;
      if (!this.valid() || generation !== this.generation) return;
      const reused = ready?.status === "ready";
      // Opt-in local output never turns a cold TAKE into a central download or
      // starts assembling a new scene after acceptance. CUT and updates to the
      // already active control surface retain their existing execution path.
      if (
        this.localAssets &&
        command &&
        !["cut", "whiteboard", "html-control"].includes(command.action.kind) &&
        !reused
      )
        throw new OutputFailure("render_failed", undefined);
      if (ready?.status !== "ready")
        ready = await this.engine.prepare(
          snapshot,
          hash,
          command?.action,
          command ? [] : (this.session.observed.motion ?? []),
        );
      if (!this.valid() || generation !== this.generation) return;
      this.preparationTrace("command-ready", {
        sequence,
        commandId: command?.id ?? null,
        path: warmPath,
        reused,
        status: ready.status,
        durationMs: performance.now() - prepareStartedAt,
      });
      if (ready.status !== "ready")
        throw new OutputFailure(
          "render_failed",
          ready.status === "failed" ? outputFailureDetail(ready) : undefined,
        );
      if (command) {
        const inline =
          directive.kind === "command" &&
          (reused || command.action.kind === "cut") &&
          directive.permit &&
          directive.permit.serverNowMs + (performance.now() - syncSentAt) <
            directive.permit.validUntilMs
            ? { ...directive.permit, command }
            : null;
        const sent = inline ? syncSentAt : performance.now();
        this.preparationTrace("permit", {
          sequence,
          commandId: command.id,
          path: inline ? "inline" : "ready-request",
        });
        const bindingReport = this.report(hash, sequence, command.id);
        const permit =
          inline ??
          ((await request(
            "/ready",
            this.credential.rendererToken,
            {
              bootId: bindingReport.bootId,
              generation: bindingReport.generation,
              commandId: command.id,
              sequence,
              snapshotHash: hash,
            },
            this.stop.signal,
          )) as {
            command: unknown;
            serverNowMs: number;
            validUntilMs: number;
          });
        // Inline commands already passed the complete sync schema. The separate
        // /ready response remains a fresh, untrusted validation boundary.
        const granted =
          inline && this.fastPath
            ? command
            : playoutExecutionCommandSchema.parse(permit.command);
        if (!this.valid() || generation !== this.generation) return;
        if (
          granted.id !== command.id ||
          granted.sequence !== sequence ||
          granted.snapshotHash !== hash ||
          granted.rendererBootId !== this.session.renderer?.bootId ||
          granted.rendererGeneration !== this.session.renderer?.generation ||
          !Number.isSafeInteger(permit.serverNowMs) ||
          !Number.isSafeInteger(permit.validUntilMs) ||
          permit.serverNowMs + (performance.now() - sent) >= permit.validUntilMs
        )
          throw new Error("expired");
        reportingDeadline = sent + permit.validUntilMs - permit.serverNowMs;
      }
      if (!this.valid() || generation !== this.generation) return;
      const hasContent = snapshot.layers.length > 0 || !!snapshot.whiteboard;
      // Put the notice in place before the first rehearsal frame is activated.
      if (hasContent) document.body.dataset.hasOutput = "true";
      const committed = await this.engine.commit(
        hash,
        command
          ? () => {
              if (!this.valid() || generation !== this.generation) return;
              this.preparationTrace("activated", {
                sequence,
                commandId: command.id,
                durationMs: performance.now() - prepareStartedAt,
              });
              this.reportStart(
                this.report(hash, sequence, command.id),
                generation,
                command.action.kind === "cut" ||
                  performance.now() + 75 >= reportingDeadline,
              );
            }
          : undefined,
      );
      if (!this.valid() || generation !== this.generation) return;
      if (committed.status === "blocked")
        throw new OutputFailure(
          "commit_failed",
          outputFailureDetail(committed),
        );
      document.body.dataset.hasOutput = String(hasContent);
      const receipt = this.report(hash, sequence, command?.id);
      this.lastApplied = receipt;
      this.unreported = receipt;
      this.canvas.dataset.sequence = String(sequence);
      void this.acknowledge();
      if (this.taskKey === key) this.taskKey = null;
    } catch (e) {
      if (!this.valid() || generation !== this.generation) return;
      if (
        this.lastApplied?.sequence === sequence &&
        this.lastApplied.snapshotHash === hash
      ) {
        this.canvas.dataset.connection = "unconfirmed";
        return;
      }
      this.canvas.dataset.connection = "unconfirmed";
      if (command) {
        const reason =
          e instanceof Error && ["expired", "commit_failed"].includes(e.message)
            ? e.message
            : "render_failed";
        const detail = e instanceof OutputFailure ? e.detail : undefined;
        const failure = {
          ...this.report(hash, sequence, command.id),
          kind: undefined,
          reason,
        };
        try {
          await request(
            "/failed",
            this.credential.rendererToken,
            detail ? { ...failure, detail } : failure,
            this.stop.signal,
          );
        } catch (error) {
          // An API from before failure details rejects the field; the failure itself must still land.
          if (detail && error instanceof TransportError && error.status === 400)
            await request(
              "/failed",
              this.credential.rendererToken,
              failure,
              this.stop.signal,
            ).catch(() => {});
        }
      }
      if (this.taskKey === key) this.taskKey = null;
    }
  }
}

export async function startSessionOutput(
  startup: Exclude<RendererStartup, { kind: "blocked" }>,
  options: { storage: BootstrapStorage; signal: AbortSignal },
) {
  const canvas = document.querySelector<HTMLCanvasElement>("#scene");
  const status = document.querySelector<HTMLParagraphElement>("#status");
  if (!canvas || !status) throw new Error("output_canvas_missing");
  status.hidden = true;
  status.textContent = "";
  document.body.dataset.outputMode = "unconfirmed";
  document.body.dataset.hasOutput = "false";
  let output: SessionRenderer | null = null;
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, options.signal]);
  const dispose = () => {
    stop.abort();
    output?.dispose();
  };
  // Register before redeem/reboot: a departed document must never persist a response.
  window.addEventListener("pagehide", dispose, { once: true });
  try {
    if (signal.aborted) return;
    const bootId =
      startup.kind === "bootstrap"
        ? startup.pending.bootId
        : crypto.randomUUID();
    let value: unknown;
    let previous: PlayoutRendererCredential | null = null;
    if (startup.kind === "bootstrap") {
      value = await requestRendererBinding({
        path: "/redeem",
        token: null,
        body: {
          bootstrapToken: startup.pending.token,
          bootId,
          nativeMotion: true,
        },
        signal,
        beforeAttempt: () =>
          assertCurrentRendererBootstrap(
            options.storage,
            startup.pending,
            Date.now(),
          ),
        onRetry: () => {
          canvas.dataset.connection = "disconnected";
        },
      });
    } else {
      previous = playoutRendererCredentialSchema.parse(
        JSON.parse(options.storage.getItem(storageKey) ?? "null"),
      );
      value = await requestRendererBinding({
        path: "/reboot",
        token: previous.rendererToken,
        body: { bootId, nativeMotion: true },
        signal,
        onRetry: () => {
          canvas.dataset.connection = "disconnected";
        },
      });
    }
    if (signal.aborted) return;
    const credential = playoutRendererCredentialSchema.parse(value);
    document.title = `WebCG · ${credential.session.identity.kind === "live" ? "본방" : "리허설"} 출력`;
    if (credential.session.renderer?.bootId !== bootId)
      throw new Error("output_binding_changed");
    if (
      previous &&
      Object.entries(previous.session.identity).some(
        ([key, value]) =>
          key !== "kind" &&
          Reflect.get(credential.session.identity, key) !== value,
      )
    )
      throw new Error("output_binding_changed");
    const serialized = JSON.stringify(credential);
    if (startup.kind === "bootstrap")
      completeRendererBootstrap({
        storage: options.storage,
        history,
        address: location.pathname + location.search,
        pending: startup.pending,
        credential: serialized,
        nowMs: Date.now(),
      });
    else options.storage.setItem(storageKey, serialized);
    output = new SessionRenderer(canvas, credential);
    output.start();
  } catch (error) {
    if (signal.aborted) return;
    if (
      startup.kind === "bootstrap" &&
      error instanceof TransportError &&
      [400, 401, 403, 404, 409].includes(error.status)
    ) {
      try {
        discardRendererBootstrap(options.storage, startup.pending, history);
      } catch {}
    }
    canvas.dataset.connection = "unconfirmed";
  }
}
