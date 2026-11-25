import {
  canonicalJson,
  cutPlayoutOutputSnapshot,
  isHtmlPlayoutInput,
  isIndependentHtmlPlayoutChange,
  isNativeMotionPlayoutInput,
  type PlayoutExecutionCommand,
  type PlayoutExecutionLeaseRequest,
  type PlayoutExecutionSession,
  type PlayoutOutputPreparation,
  type PlayoutOutputProfile,
  type PlayoutProject,
  type PlayoutTimePlan,
  type PlayoutWarmAction,
  parsePlayoutOutputPreparation,
  playoutExecutionCommandSchema,
  playoutExecutionSessionSchema,
  playoutOutputSnapshotKey,
  programOutputConnectionSchema,
  programOutputLinkSchema,
  type RehearsalOperator,
  rehearsalOperatorDirectorySchema,
  rehearsalQualificationReceiptSchema,
  takePlayoutOutputSnapshot,
  updatePlayoutOutputSnapshot,
} from "@webcg/contracts";
import {
  startTransition,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type GraphicApi, messageFor, RequestError } from "../../services/api";
import { LocalPgm, type LocalPgmFrame } from "./local-pgm";
import { LocalTakeClient, localTakeEndpoint } from "./local-take-client";
import { PositionPreparationCache } from "./position-preparation-cache";
import { programOutputUrl } from "./program-output-url";
import { rehearsalResetConfirmed } from "./rehearsal-reset";
import { usePlayoutPresence } from "./usePlayoutPresence";

type RetryWrite = {
  path: string;
  body: unknown;
  key: string;
  kind: "session" | "preparation" | "command" | "qualification";
  method?: "POST" | "PUT";
  joinAfter?: boolean;
  targetMode?: "rehearsal" | "live";
};
/** Only this hook sends execution commands. Editor/PVW selection never does. */
export function usePlayoutExecution(
  api: GraphicApi,
  project: PlayoutProject | null,
) {
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const [localPgm] = useState(() => new LocalPgm());
  const [localTake] = useState(
    () =>
      new LocalTakeClient(
        localTakeEndpoint(
          import.meta.env.VITE_WEBCG_V2_OUTPUT_CLIENT_URL ||
            document.querySelector<HTMLMetaElement>(
              'meta[name="webcg-output-client-url"]',
            )?.content,
        ),
      ),
  );
  useSyncExternalStore(localTake.subscribe, localTake.snapshot);
  function commandPending(state: PlayoutExecutionSession | null | undefined) {
    return !!state?.pendingCommandId && !localTake.owns(state.pendingCommandId);
  }
  function cutPending(state: PlayoutExecutionSession | null | undefined) {
    return (
      !!state?.pendingCommandId &&
      commandRef.current?.id === state.pendingCommandId &&
      commandRef.current.action.kind === "cut"
    );
  }
  function canSupersedePending(
    state: PlayoutExecutionSession | null | undefined,
  ) {
    return (
      !!state?.pendingCommandId &&
      !localTake.owns(state.pendingCommandId) &&
      !cutPending(state) &&
      commandRef.current?.status !== "unconfirmed" &&
      !state.reconciliationRequired &&
      !resetAttempt.current
    );
  }
  function preparationSequence(state: PlayoutExecutionSession) {
    return localTake.owns(state.pendingCommandId)
      ? (localTake.held?.baseSequence ?? state.sequence)
      : localTake.preparing?.key === localBinding(state)
        ? localTake.preparing.baseSequence
        : state.sequence;
  }
  function localBinding(state: PlayoutExecutionSession) {
    return canonicalJson([
      state.identity,
      state.lease.epoch,
      state.progress,
      state.observed.hash,
      state.renderer?.bootId,
      state.renderer?.generation,
      projectRef.current?.revision,
    ]);
  }
  const [outputProfile, setOutputProfile] =
    useState<PlayoutOutputProfile>("hd");
  const [mode, setMode] = useState<"rehearsal" | "live">("rehearsal");
  const modeRef = useRef(mode);
  const [session, setSession] = useState<PlayoutExecutionSession | null>(null);
  const [command, setCommand] = useState<PlayoutExecutionCommand | null>(null);
  const [prepared, setPrepared] = useState<PlayoutOutputPreparation | null>(
    null,
  );
  const [operators, setOperators] = useState<RehearsalOperator[]>([]);
  const [controllers, setControllers] = useState<
    Array<{
      controllerId: string;
      actorId: string;
      label: string;
      qualified: boolean;
      lastSeenAtMs: number;
      role: "main" | "backup";
    }>
  >([]);
  const [outputConnections, setOutputConnections] = useState<
    Array<{
      id: string;
      lastSeenAtMs: number;
      sequence: number | null;
      hash: string | null;
    }>
  >([]);
  const [busy, setBusy] = useState(false),
    [uncertain, setUncertain] = useState(false),
    [error, setError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [localError, setLocalError] = useState("");
  const [controllerId, setControllerId] = useState(() => crypto.randomUUID());
  const [cutBusy, setCutBusy] = useState(false);
  const [resetState, setResetState] = useState<
    "idle" | "requesting" | "waiting" | "failed" | "complete"
  >("idle");
  const [resetCount, setResetCount] = useState(0);
  const resetAttempt = useRef<{
    request: RetryWrite;
    sessionId: string;
    commandId: string | null;
  } | null>(null);
  const resetLock = useRef(false);
  const [autoRunning, setAutoRunning] = useState(false),
    [autoStatus, setAutoStatus] = useState("수동 진행");
  const autoRun = useRef<AbortController | null>(null);
  const projectRef = useRef(project);
  projectRef.current = project;
  const preparedRef = useRef(prepared);
  preparedRef.current = prepared;
  const positionLock = useRef(false);
  const positionCache = useRef(
    new PositionPreparationCache<PlayoutOutputPreparation>(),
  );
  const htmlPreparationCache = useRef(
    new PositionPreparationCache<PlayoutOutputPreparation>(),
  );
  const lastWarmPosition = useRef<{
    sequenceId: string;
    positionGu: number;
  } | null>(null);
  const lastStage = useRef<{ key: string; abort: AbortController } | null>(
    null,
  );
  const [positionBusy, setPositionBusy] = useState(false);
  const cutLock = useRef(false),
    mutationTicket = useRef(0);
  const outputWindows = useRef(new Set<Window>());
  const current = useRef(session),
    mounted = useRef(true),
    generation = useRef(0);
  const pending = useRef<RetryWrite | null>(null),
    lock = useRef(false);
  const queuedIntent = useRef<
    | { kind: "position"; sequenceId: string; positionGu: number }
    | { kind: "next"; blockId: string; remaining: number }
    | null
  >(null);
  const drainQueueRef = useRef<() => void>(() => {});
  const abort = useRef<AbortController | null>(null);
  const refreshTask = useRef<{
    generation: number;
    again: boolean;
    controllers: boolean;
    readingControllers: boolean;
    promise: Promise<PlayoutExecutionSession | null>;
  } | null>(null);
  current.current = session;
  const commandRef = useRef(command);
  commandRef.current = command;
  const serverClock = useRef({ wall: Date.now(), at: performance.now() });
  function serverNow() {
    return (
      serverClock.current.wall + performance.now() - serverClock.current.at
    );
  }
  function captureClock(value: unknown, elapsedMs = 0) {
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0)
      serverClock.current = { wall: value + elapsedMs, at: performance.now() };
  }
  const projectId = project?.id;
  const presence = usePlayoutPresence(api, projectId, controllerId);
  const base = `/playout-projects/${encodeURIComponent(projectId ?? "")}/sessions`;
  const eligible = api.allowed("playout.rehearse");
  const canManage = !!api.session
    .snapshot()
    .access?.workspaces.find((w) => w.id === api.workspace)?.canManage;
  const isMain =
    !!session?.lease.holder &&
    session.lease.holder.actorId === api.owner &&
    session.lease.holder.controllerId === controllerId &&
    (session.lease.expiresAtMs ?? 0) > serverNow() &&
    controllers.find((c) => c.controllerId === controllerId)?.qualified !==
      false;
  const role = isMain
    ? "main"
    : eligible && controllers.some((c) => c.controllerId === controllerId)
      ? "backup"
      : "viewer";
  function accept(value: unknown, _targetMode?: RetryWrite["targetMode"]) {
    const next = playoutExecutionSessionSchema.parse(value);
    if (
      next.identity.workspaceId !== api.workspace ||
      next.identity.projectId !== projectId
    )
      throw new Error("execution_identity_mismatch");
    const previous = current.current;
    if (previous && previous.identity.sessionId !== next.identity.sessionId)
      throw new Error("execution_identity_mismatch");
    if (
      previous?.identity.sessionId === next.identity.sessionId &&
      previous.revision > next.revision
    )
      return previous;
    // The persisted boundary is the shared completion receipt. A reset from
    // another window must clear this window's preparation and preview as well.
    if (
      previous?.identity.kind === "rehearsal" &&
      next.identity.kind === "rehearsal" &&
      (next.rehearsalStartSequence ?? 0) >
        (previous.rehearsalStartSequence ?? 0)
    ) {
      autoRun.current?.abort();
      autoRun.current = null;
      setAutoRunning(false);
      setAutoStatus("수동 진행");
      positionCache.current.clear();
      preparedRef.current = null;
      setPrepared(null);
      localPgm.reset();
      setResetCount((count) => count + 1);
      if (!resetAttempt.current)
        setResetState(
          next.progress === next.rehearsalStartSequence ? "complete" : "idle",
        );
    }
    const reservation = localTake.held;
    if (
      reservation &&
      next.sequence > reservation.baseSequence &&
      next.pendingCommandId !== reservation.commandId
    ) {
      localTake.settled(reservation.commandId);
      setUncertain(false);
    }
    const targetMode = next.identity.kind;
    if (next.forcedStop && !previous?.forcedStop) {
      localPgm.reset();
      positionCache.current.clear();
      autoRun.current?.abort();
      setAutoRunning(false);
      preparedRef.current = null;
      setPrepared(null);
      commandRef.current = null;
      setCommand(null);
      setUncertain(false);
      setResetCount((count) => count + 1);
    }
    if (targetMode !== modeRef.current) {
      // Keep the old output controllable until the destination is validated.
      // Fence its in-flight reads and preparations only when switching succeeds.
      generation.current++;
      modeRef.current = targetMode;
      setMode(targetMode);
      queuedIntent.current = null;
      positionCache.current.clear();
      localPgm.reset();
      preparedRef.current = null;
      setPrepared(null);
      commandRef.current = null;
      setCommand(null);
      setRefreshError("");
    }
    current.current = next;
    localPgm.observe(next);
    setSession(next);
    return next;
  }
  function receive(
    body: unknown,
    kind: RetryWrite["kind"],
    elapsedMs: number,
    targetMode?: RetryWrite["targetMode"],
  ) {
    const value = body as {
      session?: unknown;
      command?: unknown;
      preparation?: unknown;
      serverNowMs?: number;
    };
    captureClock(value.serverNowMs, elapsedMs);
    if (kind === "qualification") {
      const receipt = rehearsalQualificationReceiptSchema.parse(body);
      if (receipt.qualification.workspaceId !== api.workspace)
        throw new Error("execution_identity_mismatch");
    } else if (kind === "preparation") {
      const next = parsePlayoutOutputPreparation(value.preparation);
      if (
        next.candidate.workspaceId !== api.workspace ||
        next.candidate.project.id !== projectId
      )
        throw new Error("execution_identity_mismatch");
      setPrepared(next);
      preparedRef.current = next;
    } else {
      const next = value.command
        ? playoutExecutionCommandSchema.parse(value.command)
        : null;
      accept(value.session, targetMode);
      if (next && !current.current?.forcedStop) {
        commandRef.current = next;
        setCommand((old) => (old && old.sequence > next.sequence ? old : next));
      }
    }
  }
  async function refreshSnapshot(readControllers: boolean) {
    if (!projectId || !api.allowed()) return null;
    const serial = generation.current;
    const known = current.current;
    const started = performance.now();
    const result = await api.request<{
      session?: unknown;
      sessions?: unknown[];
      serverNowMs?: number;
    }>(
      known ? `${base}/${encodeURIComponent(known.identity.sessionId)}` : base,
    );
    if (!mounted.current || serial !== generation.current) return null;
    captureClock(result.serverNowMs, performance.now() - started);
    const value = result.session ?? result.sessions?.[0];
    if (!value) {
      setRefreshError("");
      return null;
    }
    const next = accept(value);
    if (readControllers) {
      const participants = await api.request<{
        controllers: typeof controllers;
      }>(`${base}/${encodeURIComponent(next.identity.sessionId)}/controllers`);
      if (!mounted.current || serial !== generation.current) return null;
      setControllers(participants.controllers);
      try {
        const status = await api.request<{ connections: unknown[] }>(
          `/playout-projects/${encodeURIComponent(projectId)}/program-output`,
        );
        if (mounted.current && serial === generation.current)
          setOutputConnections(
            status.connections.map((c) =>
              programOutputConnectionSchema.parse(c),
            ),
          );
      } catch {
        if (mounted.current && serial === generation.current)
          setOutputConnections([]);
      }
    }
    if (
      next.pendingCommandId ||
      (commandRef.current &&
        commandRef.current.status !== "applied" &&
        commandRef.current.status !== "failed")
    ) {
      const id = next.pendingCommandId ?? commandRef.current?.id;
      if (id) {
        const r = await api.request<{ command: unknown }>(
          `${base}/${encodeURIComponent(next.identity.sessionId)}/commands/${encodeURIComponent(id)}`,
        );
        if (mounted.current && serial === generation.current) {
          const c = playoutExecutionCommandSchema.parse(r.command);
          commandRef.current = c;
          if (c.status === "applied" || c.status === "failed") {
            const ours = localTake.held?.commandId === c.id;
            localTake.settled(c.id);
            if (ours) setUncertain(false);
          }
          if (!localTake.owns(c.id)) localPgm.command(c);
          setCommand((old) => (old && old.sequence > c.sequence ? old : c));
        }
      }
    }
    if (mounted.current && serial === generation.current) setRefreshError("");
    return next;
  }
  function refresh(readControllers = true, afterCurrent = false) {
    const active = refreshTask.current;
    if (active && active.generation === generation.current) {
      // A change received while reading needs one more pass; callers merely
      // requesting the same state can join the current read.
      if (afterCurrent) active.again = true;
      if (readControllers && (afterCurrent || !active.readingControllers)) {
        active.controllers = true;
        active.again = true;
      }
      return active.promise;
    }
    const entry = {
      generation: generation.current,
      again: false,
      controllers: readControllers,
      readingControllers: false,
      promise: Promise.resolve<PlayoutExecutionSession | null>(null),
    };
    refreshTask.current = entry;
    entry.promise = (async () => {
      let result: PlayoutExecutionSession | null = null;
      do {
        const includeControllers = entry.controllers;
        entry.readingControllers = includeControllers;
        entry.controllers = false;
        entry.again = false;
        result = await refreshSnapshot(includeControllers);
      } while (
        entry.again &&
        mounted.current &&
        entry.generation === generation.current
      );
      return result;
    })().finally(() => {
      if (refreshTask.current === entry) refreshTask.current = null;
    });
    return entry.promise;
  }
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    mounted.current = true;
    generation.current++;
    current.current = null;
    modeRef.current = "rehearsal";
    setMode("rehearsal");
    setSession(null);
    setCommand(null);
    setPrepared(null);
    setControllers([]);
    pending.current = null;
    resetAttempt.current = null;
    resetLock.current = false;
    setResetState("idle");
    setUncertain(false);
    setError("");
    setRefreshError("");
    setLocalError("");
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const watch = new AbortController();
    let polling = false;
    let again = false;
    async function poll(readControllers = true) {
      if (stopped) return;
      if (polling) {
        again = true;
        return;
      }
      clearTimeout(timer);
      polling = true;
      try {
        await refreshRef.current(readControllers, true);
      } catch (e) {
        if (!stopped) setRefreshError(messageFor(e));
      }
      polling = false;
      if (!stopped) timer = setTimeout(poll, again ? 0 : 1500);
      again = false;
    }
    if (projectId && api.allowed()) {
      void poll();
      void api.watchPlayout(watch.signal, (changes) => {
        if (!changes || changes.execution || changes.controllers)
          return poll(changes?.controllers ?? true);
      });
    }
    return () => {
      stopped = true;
      queuedIntent.current = null;
      watch.abort();
      positionCache.current.dispose();
      htmlPreparationCache.current.dispose();
      void localTake.cancel().catch(() => {});
      lastStage.current?.abort.abort();
      localPgm.reset();
      mounted.current = false;
      generation.current++;
      clearTimeout(timer);
      abort.current?.abort();
      for (const output of outputWindows.current) output.close();
      outputWindows.current.clear();
      autoRun.current?.abort();
      autoRun.current = null;
    };
  }, [api, projectId, localPgm, localTake]);
  async function write(request: RetryWrite, priority = false) {
    if (
      resetAttempt.current &&
      request.key !== resetAttempt.current.request.key
    )
      return;
    if ((!priority && lock.current) || !projectId || !api.allowed()) return;
    if (!resetAttempt.current) setResetState("idle");
    const ticket = ++mutationTicket.current;
    if (priority) {
      abort.current?.abort();
      localTake.fence();
    }
    lock.current = true;
    startTransition(() => {
      setBusy(true);
      setError("");
    });
    let serial = generation.current;
    const signal = new AbortController();
    abort.current = signal;
    pending.current = request;
    let committed = false;
    const started = performance.now();
    try {
      if (!priority) await localTake.cancel();
      const body = await api.json<unknown>(
        request.path,
        request.method ?? "POST",
        request.body,
        request.key,
        signal.signal,
      );
      if (
        !mounted.current ||
        serial !== generation.current ||
        ticket !== mutationTicket.current
      )
        return;
      receive(
        body,
        request.kind,
        performance.now() - started,
        request.targetMode,
      );
      serial = generation.current;
      if (request.kind === "command" && commandRef.current)
        localPgm.bind(request.key, commandRef.current);
      if (resetAttempt.current?.request.key === request.key) {
        resetAttempt.current.commandId = commandRef.current?.id ?? null;
        setResetState("waiting");
      }
      committed = true;
      pending.current = null;
      setUncertain(false);
    } catch (e) {
      queuedIntent.current = null;
      if (
        !mounted.current ||
        serial !== generation.current ||
        ticket !== mutationTicket.current
      )
        return;
      const definitive =
        e instanceof RequestError &&
        [400, 401, 403, 404, 409, 422].includes(e.status);
      if (request.kind === "command") localPgm.result(request.key, definitive);
      if (definitive) {
        pending.current = null;
        setUncertain(false);
      } else setUncertain(true);
      if (resetAttempt.current?.request.key === request.key) {
        if (definitive) resetAttempt.current = null;
        setResetState("failed");
      }
      setError(
        definitive
          ? messageFor(e)
          : "명령 결과를 확인하지 못했습니다. 같은 요청의 결과를 확인하세요.",
      );
    } finally {
      if (ticket === mutationTicket.current) {
        lock.current = false;
        if (mounted.current && serial === generation.current) setBusy(false);
      }
    }
    if (committed && request.joinAfter) await join();
    if (committed && request.kind === "qualification") {
      try {
        await loadOperators();
        await api.session.refreshAccess();
      } catch (e) {
        if (mounted.current) setError(messageFor(e));
      }
    }
    if (committed && (priority || request.kind === "command")) {
      // A slow participant/ledger read must not keep rapid commands or CUT locked.
      // PG event stream delivers confirmation updates; drain any coalesced burst now.
      if (!priority && queuedIntent.current) drainQueueRef.current();
      return committed;
    }
    if (committed) {
      try {
        await refresh(true, true);
      } catch (e) {
        if (mounted.current) setError(messageFor(e));
      }
    }
    return committed;
  }
  function actionPath(s = current.current) {
    if (!s) throw new Error("실행 세션을 먼저 연결하세요.");
    return `${base}/${encodeURIComponent(s.identity.sessionId)}`;
  }
  async function start(profile: PlayoutOutputProfile) {
    if (!project || !eligible || uncertain) return;
    await write({
      path: base,
      body: {
        profile,
        kind: modeRef.current,
        expectedRevision: project.revision,
      },
      key: crypto.randomUUID(),
      kind: "session",
    });
  }
  const claiming = useRef(false);
  async function claim(profile: PlayoutOutputProfile = "hd") {
    if (!eligible || busy || uncertain) return;
    claiming.current = true;
    try {
      if (current.current?.forcedStop) {
        generation.current++;
        current.current = null;
        setSession(null);
        localPgm.reset();
        setControllers([]);
      }
      if (!current.current) await start(profile);
      if (!current.current || pending.current) return;
      await lease("claim");
      await refreshSafe();
      if (mounted.current)
        document
          .querySelector<HTMLElement>(".playout-timeline")
          ?.focus({ preventScroll: true });
    } finally {
      claiming.current = false;
    }
  }
  async function switchMode(next: "rehearsal" | "live") {
    if (
      next === modeRef.current ||
      !project ||
      !eligible ||
      !isMain ||
      lock.current ||
      positionLock.current ||
      pending.current ||
      busy ||
      uncertain ||
      autoRunning ||
      commandPending(session)
    )
      return;
    await write({
      path: `${actionPath()}/mode`,
      body: {
        controllerId,
        epoch: session?.lease.epoch,
        expectedMode: modeRef.current,
        expectedProgress: session?.progress,
        expectedObservedHash: session?.observed.hash,
        kind: next,
      },
      key: crypto.randomUUID(),
      kind: "session",
      targetMode: next,
    });
  }
  async function join() {
    if (!eligible || uncertain || !current.current) return;
    const id =
      controllers.find((c) => c.controllerId === controllerId)?.qualified ===
      false
        ? crypto.randomUUID()
        : controllerId;
    if (id !== controllerId) setControllerId(id);
    await write({
      path: `${actionPath()}/lease`,
      body: { kind: "join", controllerId: id },
      key: crypto.randomUUID(),
      kind: "session",
    });
  }
  async function lease(
    kind: PlayoutExecutionLeaseRequest["kind"],
    targetControllerId?: string,
  ) {
    if (!eligible || uncertain || !current.current) return;
    return await write({
      path: `${actionPath()}/lease`,
      body: {
        kind,
        controllerId,
        expectedEpoch: current.current.lease.epoch,
        ...(targetControllerId ? { targetControllerId } : {}),
      },
      key: crypto.randomUUID(),
      kind: "session",
    });
  }
  async function prepare(
    sequenceId: string,
    blockId: string,
    htmlPreview?: import("@webcg/contracts").PreparePlayoutOutput["htmlPreview"],
  ) {
    if (
      autoRun.current ||
      !project ||
      !eligible ||
      !isMain ||
      uncertain ||
      !session ||
      session.pendingCommandId
    )
      return;
    const accepted = await write({
      path: `${actionPath()}/output-preparations`,
      body: {
        expectedRevision: project.revision,
        sequenceId,
        blockId,
        ...(htmlPreview ? { htmlPreview } : {}),
        profile: session.identity.profile,
      },
      key: crypto.randomUUID(),
      kind: "preparation",
    });
    const candidate = preparedRef.current;
    return accepted &&
      candidate?.candidate.targetBlockId === blockId &&
      candidate.candidate.sequence.id === sequenceId
      ? candidate
      : null;
  }
  async function execute(
    action: unknown,
    basis?: { progress: number; hash: string; epoch: number },
    localFrame?: LocalPgmFrame | (() => LocalPgmFrame),
    independentHtml = false,
    supersedeId?: string,
  ) {
    const s = current.current;
    if (
      !eligible ||
      !s ||
      s.forcedStop ||
      (!isMain && !independentHtml) ||
      resetAttempt.current
    )
      return;
    const isPending = commandPending(s);
    if (isPending && !canSupersedePending(s)) return false;
    const pendingId = isPending
      ? (s.pendingCommandId ?? supersedeId)
      : supersedeId;
    const key = crypto.randomUUID();
    if (
      !isPending &&
      !supersedeId &&
      localTake.matches(localBinding(s), action)
    ) {
      if (lock.current) return false;
      lock.current = true;
      startTransition(() => setBusy(true));
      setError("");
      const serial = generation.current;
      const ticket = mutationTicket.current;
      const issued = localTake.held?.commandId;
      try {
        await localTake.trigger(localBinding(s), action);
        if (
          !mounted.current ||
          serial !== generation.current ||
          ticket !== mutationTicket.current
        )
          return false;
        // The local service has already released the renderer. UI preview work
        // must not block the browser from transmitting the loopback request.
        if (localFrame)
          localPgm.start(
            typeof localFrame === "function" ? localFrame() : localFrame,
            key,
          );
        // Output was already released. Observation/reporting follows the trigger.
        if (issued && commandRef.current?.id === issued)
          localPgm.bind(key, commandRef.current);
        setUncertain(false);
        void refreshSafe();
        return true;
      } catch {
        if (
          mounted.current &&
          serial === generation.current &&
          ticket === mutationTicket.current
        ) {
          const unknown = localTake.held?.phase === "uncertain";
          localPgm.result(key, !unknown);
          setUncertain(unknown);
          setError(
            unknown
              ? "로컬 TAKE 결과를 확인하지 못했습니다. 같은 요청의 결과를 확인하세요."
              : "로컬 재생 준비가 만료되었습니다. 다시 준비한 뒤 TAKE하세요.",
          );
          if (!unknown)
            void localTake
              .cancel()
              .then(() => refreshSafe())
              .catch(() => {});
        }
        return false;
      } finally {
        if (ticket === mutationTicket.current) {
          lock.current = false;
          if (mounted.current && serial === generation.current) setBusy(false);
        }
      }
    }
    if (localFrame && !lock.current)
      localPgm.start(
        typeof localFrame === "function" ? localFrame() : localFrame,
        key,
      );
    return await write({
      path: `${actionPath(s)}/commands`,
      body: {
        controllerId,
        epoch: basis?.epoch ?? s.lease.epoch,
        expectedProgress: basis?.progress ?? s.progress,
        expectedObservedHash: basis?.hash ?? s.observed.hash,
        expiresAtMs: Math.floor(serverNow()) + 15000,
        ...(pendingId
          ? { supersedePending: true as const, supersedeCommandId: pendingId }
          : {}),
        command: action,
      },
      key,
      kind: "command",
    });
  }
  async function take(retireBlockIds?: string[]) {
    if (
      autoRun.current ||
      !prepared ||
      !project ||
      uncertain ||
      (commandPending(session) && !canSupersedePending(session)) ||
      prepared.candidate.project.revision !== project.revision
    )
      return;
    await execute({
      kind: "take",
      preparationId: prepared.id,
      digest: prepared.digest,
      ...(retireBlockIds?.length ? { retireBlockIds } : {}),
    });
  }
  /** A reviewed PVW may only execute against the output basis on which it started. */
  async function takePrepared(
    candidate: PlayoutOutputPreparation,
    binding: {
      sessionId: string;
      epoch: number;
      progress: number;
      hash: string;
    },
  ) {
    const state = current.current;
    const source = projectRef.current;
    const targetBlockId = candidate.candidate.targetBlockId;
    if (!targetBlockId) return false;
    const action = {
      kind: "take" as const,
      preparationId: candidate.id,
      digest: candidate.digest,
      targetBlockId,
    };
    const independentHtml = independentHtmlPreparation(candidate, action);
    if (
      (autoRun.current && !independentHtml) ||
      !state ||
      state.forcedStop ||
      state.identity.sessionId !== binding.sessionId ||
      (!independentHtml && state.lease.epoch !== binding.epoch) ||
      state.progress !== binding.progress ||
      state.observed.hash !== binding.hash ||
      !source ||
      uncertain ||
      (commandPending(state) && !canSupersedePending(state)) ||
      candidate.candidate.project.id !== source.id ||
      candidate.candidate.project.revision !== source.revision ||
      candidate.candidate.profile !== state.identity.profile ||
      candidate.candidate.positionGu !== undefined
    )
      return false;
    return execute(action, undefined, undefined, independentHtml);
  }
  function independentHtmlPreparation(
    candidate: PlayoutOutputPreparation,
    action: Extract<
      import("@webcg/contracts").PlayoutExecute["command"],
      { kind: "take" | "update" }
    >,
  ) {
    const state = current.current;
    if (!state) return false;
    try {
      const before = commandPending(state)
        ? state.desired.snapshot
        : state.observed.snapshot;
      const after =
        action.kind === "take"
          ? takePlayoutOutputSnapshot(before, candidate)
          : updatePlayoutOutputSnapshot(before, candidate, {
              applyHtmlStep: action.applyHtmlStep,
            });
      return isIndependentHtmlPlayoutChange(before, after, action);
    } catch {
      return false;
    }
  }
  function activeHtml(blockId: string) {
    return !!current.current?.observed.snapshot.layers.some(
      (layer) => layer.blockId === blockId && isHtmlPlayoutInput(layer.input),
    );
  }
  const stageSelection = useRef(0);
  function warmBasis(state: PlayoutExecutionSession) {
    return canonicalJson([
      state.identity,
      state.lease.epoch,
      state.progress,
      state.observed.hash,
      preparationSequence(state),
      state.renderer?.bootId,
      state.renderer?.generation,
    ]);
  }
  async function stageAction(
    action: PlayoutWarmAction,
    state: PlayoutExecutionSession,
    selection: number,
  ) {
    const active = current.current;
    if (
      selection !== stageSelection.current ||
      !active ||
      warmBasis(active) !== warmBasis(state) ||
      resetAttempt.current ||
      !eligible ||
      !isMain ||
      uncertain ||
      autoRun.current ||
      commandPending(active) ||
      active.reconciliationRequired ||
      !active.renderer?.restored
    )
      return;
    const key = canonicalJson([
      warmBasis(state),
      projectRef.current?.revision,
      action,
    ]);
    if (lastStage.current?.key === key) return;
    lastStage.current?.abort.abort();
    const abort = new AbortController();
    lastStage.current = { key, abort };
    try {
      if (localTake.held) {
        await localTake.cancel();
        const fresh = await refresh(false, true);
        if (
          !fresh ||
          selection !== stageSelection.current ||
          abort.signal.aborted
        )
          return;
        state = fresh;
      }
      await api.json(
        `${actionPath(state)}/stage`,
        "POST",
        {
          controllerId,
          epoch: state.lease.epoch,
          selection,
          expectedProgress: state.progress,
          expectedObservedHash: state.observed.hash,
          preparationId:
            "preparationId" in action ? action.preparationId : action.blockId,
          digest: "digest" in action ? action.digest : state.observed.hash,
          ...(action.kind === "position" ? {} : { action }),
        },
        undefined,
        abort.signal,
      );
      if (
        action.kind === "position" &&
        state.identity.kind === "rehearsal" &&
        state.renderer?.localPrepared &&
        localTake.endpoint &&
        !abort.signal.aborted
      ) {
        const binding = localBinding(state);
        await localTake.prepare(
          binding,
          action,
          state.sequence,
          () => ({
            controllerId,
            epoch: state.lease.epoch,
            expectedProgress: state.progress,
            expectedObservedHash: state.observed.hash,
            expiresAtMs: Math.floor(serverNow()) + 15000,
            command: action,
          }),
          async () => (await api.session.accessToken()) ?? "",
          () =>
            mounted.current &&
            !document.hidden &&
            !abort.signal.aborted &&
            selection === stageSelection.current &&
            !!current.current &&
            localBinding(current.current) === binding,
        );
        if (!abort.signal.aborted) {
          setLocalError("");
          void refreshSafe();
        }
      }
    } catch {
      if (
        !abort.signal.aborted &&
        localTake.endpoint &&
        state.renderer?.localPrepared
      )
        setLocalError(
          "로컬 재생 준비에 연결하지 못했습니다. 클라이언트 실행 상태와 브라우저의 로컬 네트워크 접근 권한을 확인하세요.",
        );
      if (lastStage.current?.abort === abort) lastStage.current = null;
      // Preparation is speculative. The explicit command retains its full ready path.
    }
  }
  function warmAction(action: PlayoutWarmAction) {
    const state = current.current;
    if (state) void stageAction(action, state, ++stageSelection.current);
  }
  function restoreWarmPosition() {
    if (lastWarmPosition.current) warmPosition(lastWarmPosition.current);
  }
  function htmlPreparationCandidate(
    sequenceId: string,
    blockId: string,
    htmlPreview: NonNullable<
      import("@webcg/contracts").PreparePlayoutOutput["htmlPreview"]
    >,
  ) {
    const state = current.current,
      source = projectRef.current;
    if (
      !state ||
      !source ||
      resetAttempt.current ||
      !eligible ||
      uncertain ||
      (commandPending(state) && !canSupersedePending(state)) ||
      state.reconciliationRequired
    )
      return null;
    const key = canonicalJson([
      warmBasis(state),
      source.id,
      source.revision,
      sequenceId,
      blockId,
      htmlPreview,
    ]);
    const selection = ++stageSelection.current;
    return {
      state,
      selection,
      key,
      load: async (signal: AbortSignal) => {
        const value = await api.json<{ preparation: unknown }>(
          `${actionPath(state)}/output-preparations`,
          "POST",
          {
            expectedRevision: source.revision,
            sequenceId,
            blockId,
            htmlPreview,
            profile: state.identity.profile,
          },
          crypto.randomUUID(),
          signal,
        );
        const preparation = parsePlayoutOutputPreparation(value.preparation);
        const candidate = preparation.candidate;
        if (
          candidate.workspaceId !== api.workspace ||
          candidate.project.id !== source.id ||
          candidate.project.revision !== source.revision ||
          candidate.sequence.id !== sequenceId ||
          candidate.targetBlockId !== blockId ||
          candidate.profile !== state.identity.profile ||
          candidate.positionGu !== undefined
        )
          throw Error("execution_preparation_mismatch");
        return preparation;
      },
    };
  }
  /** A single private PVW preparation; no busy state, output mutation or permission is cached. */
  function warmHtmlPreparation(
    sequenceId: string,
    blockId: string,
    htmlPreview: NonNullable<
      import("@webcg/contracts").PreparePlayoutOutput["htmlPreview"]
    >,
  ) {
    const entry = htmlPreparationCandidate(sequenceId, blockId, htmlPreview);
    if (!entry) return;
    void htmlPreparationCache.current.warm(entry.key, entry.load).then(
      (preparation) => {
        if (
          entry.state.observed.snapshot.layers.some(
            (layer) => layer.blockId === blockId,
          )
        )
          return stageAction(
            {
              kind: "update",
              preparationId: preparation.id,
              digest: preparation.digest,
              targetBlockId: blockId,
              applyHtmlStep: true,
            },
            entry.state,
            entry.selection,
          );
        return stageAction(
          {
            kind: "take",
            preparationId: preparation.id,
            digest: preparation.digest,
            targetBlockId: blockId,
          },
          entry.state,
          entry.selection,
        );
      },
      () => {},
    );
  }
  async function prepareHtml(
    sequenceId: string,
    blockId: string,
    htmlPreview: NonNullable<
      import("@webcg/contracts").PreparePlayoutOutput["htmlPreview"]
    >,
  ) {
    const entry = htmlPreparationCandidate(sequenceId, blockId, htmlPreview);
    if (!entry) return null;
    const acquired = htmlPreparationCache.current.acquire(
      entry.key,
      entry.load,
    );
    try {
      const preparation = await acquired.promise;
      return current.current &&
        warmBasis(current.current) === warmBasis(entry.state) &&
        projectRef.current?.id === preparation.candidate.project.id &&
        projectRef.current?.revision === preparation.candidate.project.revision
        ? preparation
        : null;
    } catch {
      return null;
    } finally {
      acquired.release();
    }
  }
  function positionCandidate(sequenceId: string, positionGu: number) {
    const state = current.current;
    const basisProject = projectRef.current;
    if (!state || !basisProject) return null;
    const body = {
      expectedRevision: basisProject.revision,
      sequenceId,
      positionGu,
      profile: state.identity.profile,
    };
    return {
      key: JSON.stringify([
        basisProject.id,
        basisProject.revision,
        state.identity.sessionId,
        state.identity.profile,
        state.lease.epoch,
        state.progress,
        state.observed.hash,
        state.renderer?.bootId,
        state.renderer?.generation,
        state.renderer?.restored,
        sequenceId,
        positionGu,
      ]),
      load: async (signal: AbortSignal) => {
        const value = await api.json<{ preparation: unknown }>(
          `${actionPath(state)}/output-preparations`,
          "POST",
          body,
          crypto.randomUUID(),
          signal,
        );
        const preparation = parsePlayoutOutputPreparation(value.preparation);
        const candidate = preparation.candidate;
        if (
          candidate.workspaceId !== api.workspace ||
          candidate.project.id !== basisProject.id ||
          candidate.project.revision !== basisProject.revision ||
          candidate.sequence.id !== sequenceId ||
          candidate.positionGu !== positionGu ||
          candidate.profile !== state.identity.profile
        )
          throw new Error("execution_preparation_mismatch");
        if (
          !signal.aborted &&
          current.current?.identity.sessionId === state.identity.sessionId &&
          current.current?.progress === state.progress
        )
          localPgm.stage(
            { ...state, sequence: preparationSequence(state) },
            preparation,
          );
        return preparation;
      },
    };
  }
  function warmPosition(
    position: { sequenceId: string; positionGu: number } | null,
  ) {
    lastWarmPosition.current = position;
    if (!position) {
      lastStage.current?.abort.abort();
      lastStage.current = null;
      void localTake.cancel().catch(() => {});
    }
    const selection = ++stageSelection.current;
    const state = current.current;
    if (
      !position ||
      !state ||
      resetAttempt.current ||
      !eligible ||
      !isMain ||
      uncertain ||
      autoRun.current ||
      (commandPending(current.current) &&
        !canSupersedePending(current.current)) ||
      current.current?.reconciliationRequired
    ) {
      positionCache.current.clear();
      return;
    }
    const candidate = positionCandidate(
      position.sequenceId,
      position.positionGu,
    );
    if (candidate)
      void positionCache.current.warm(candidate.key, candidate.load).then(
        (preparation) =>
          commandPending(current.current)
            ? undefined
            : stageAction(
                {
                  kind: "position",
                  preparationId: preparation.id,
                  digest: preparation.digest,
                },
                state,
                selection,
              ),
        () => {},
      );
  }
  async function takePosition(sequenceId: string, positionGu: number) {
    const state = current.current;
    const basisProject = projectRef.current;
    if (
      autoRun.current ||
      !basisProject ||
      !state ||
      !eligible ||
      !isMain ||
      uncertain ||
      cutBusy ||
      cutPending(state) ||
      (commandPending(state) && !canSupersedePending(state)) ||
      state.reconciliationRequired
    ) {
      setError(
        !state || !isMain
          ? "조작하기로 조작권을 가져오세요."
          : "현재 명령과 출력 연결 상태를 확인한 뒤 다시 TAKE하세요.",
      );
      return;
    }
    if (positionLock.current || lock.current || pending.current) {
      queuedIntent.current = { kind: "position", sequenceId, positionGu };
      return;
    }
    positionLock.current = true;
    startTransition(() => setPositionBusy(true));
    const serial = generation.current;
    const ticket = mutationTicket.current;
    const hadPendingId = commandPending(state) ? state.pendingCommandId : null;
    const basis = {
      progress: state.progress,
      hash: state.observed.hash,
      epoch: state.lease.epoch,
    };
    const candidate = positionCandidate(sequenceId, positionGu);
    if (!candidate) {
      positionLock.current = false;
      setPositionBusy(false);
      return;
    }
    const acquired = positionCache.current.acquire(
      candidate.key,
      candidate.load,
    );
    try {
      const preparation = acquired.ready
        ? acquired.ready.value
        : await acquired.promise;
      const latest = current.current;
      const causalOk =
        !!latest &&
        latest.identity.sessionId === state.identity.sessionId &&
        latest.lease.epoch === basis.epoch &&
        !latest.reconciliationRequired &&
        ((latest.progress === basis.progress &&
          latest.observed.hash === basis.hash &&
          (!commandPending(latest) || canSupersedePending(latest))) ||
          (!!hadPendingId &&
            !latest.pendingCommandId &&
            latest.progress > basis.progress &&
            commandRef.current?.id === hadPendingId &&
            commandRef.current.status === "applied"));
      if (
        !mounted.current ||
        serial !== generation.current ||
        ticket !== mutationTicket.current ||
        projectRef.current?.id !== basisProject.id ||
        projectRef.current?.revision !== basisProject.revision ||
        !causalOk ||
        !preparation ||
        preparation.candidate.positionGu !== positionGu ||
        preparation.candidate.sequence.id !== sequenceId
      ) {
        if (mounted.current)
          setError("준비 중 조작 상태가 변경되었습니다. 다시 TAKE하세요.");
        return;
      }
      preparedRef.current = preparation;
      startTransition(() => setPrepared(preparation));
      // Build/publish the operator preview after dispatch on the local path.
      // Use the captured base sequence even when trigger changes the ticket phase.
      const previewSequence = preparationSequence(latest);
      const localBasis =
        commandPending(latest) && canSupersedePending(latest)
          ? {
              ...latest,
              sequence: previewSequence,
              observed: {
                ...latest.observed,
                snapshot: latest.desired.snapshot,
              },
            }
          : { ...latest, sequence: previewSequence };
      const localFrame = () => localPgm.stage(localBasis, preparation);
      const accepted = await execute(
        {
          kind: "position",
          preparationId: preparation.id,
          digest: preparation.digest,
        },
        basis,
        localFrame,
        false,
        hadPendingId ?? undefined,
      );
      if (!accepted) positionCache.current.clear();
    } catch (error) {
      queuedIntent.current = null;
      if (mounted.current && serial === generation.current)
        setError(messageFor(error));
    } finally {
      acquired.release();
      positionLock.current = false;
      if (mounted.current && serial === generation.current)
        setPositionBusy(false);
      if (queuedIntent.current) drainQueueRef.current();
    }
  }
  async function out(blockId: string) {
    const html = activeHtml(blockId);
    const s = current.current;
    if (
      (!autoRun.current || html) &&
      !uncertain &&
      !cutBusy &&
      (!commandPending(s) || canSupersedePending(s))
    )
      await execute({ kind: "out", blockId }, undefined, undefined, html);
  }
  async function update(
    candidate: PlayoutOutputPreparation,
    basis: { progress: number; hash: string; epoch: number },
    applyHtmlStep = false,
  ) {
    const targetBlockId = candidate.candidate.targetBlockId;
    if (!targetBlockId) return;
    const action = {
      kind: "update" as const,
      ...(applyHtmlStep ? { applyHtmlStep: true as const } : {}),
      preparationId: candidate.id,
      targetBlockId,
      digest: candidate.digest,
    };
    const independentHtml = independentHtmlPreparation(candidate, action);
    if (
      (autoRun.current && !independentHtml) ||
      !project ||
      uncertain ||
      (commandPending(current.current) &&
        !canSupersedePending(current.current)) ||
      candidate.candidate.project.revision !== project.revision
    )
      return;
    return execute(action, basis, undefined, independentHtml);
  }
  async function controlWhiteboard(
    change: Extract<
      import("@webcg/contracts").PlayoutExecute["command"],
      { kind: "whiteboard" }
    >["change"],
    target?: { sessionId: string; epoch: number },
  ) {
    const state = current.current;
    if (
      !state ||
      (target &&
        (state.identity.sessionId !== target.sessionId ||
          state.lease.epoch !== target.epoch))
    )
      return false;
    return execute({ kind: "whiteboard", change });
  }
  async function controlHtml(
    target: {
      sessionId: string;
      epoch: number;
      executionId: string;
      blockId: string;
    },
    operation: Extract<
      import("@webcg/contracts").PlayoutExecute["command"],
      { kind: "html-control" }
    >["operation"],
  ) {
    const state = current.current;
    if (lock.current || pending.current || state?.pendingCommandId) return null;
    if (
      !state ||
      state.identity.sessionId !== target.sessionId ||
      state.observed.snapshot.layers.find(
        (layer) => layer.blockId === target.blockId,
      )?.executionId !== target.executionId
    )
      return false;
    return execute(
      {
        kind: "html-control",
        blockId: target.blockId,
        executionId: target.executionId,
        operation,
      },
      undefined,
      undefined,
      activeHtml(target.blockId),
    );
  }
  async function next(blockId: string) {
    const s = current.current;
    if (
      !s ||
      uncertain ||
      cutBusy ||
      cutPending(s) ||
      s.reconciliationRequired ||
      resetAttempt.current
    )
      return;
    const pendingNow = commandPending(s);
    if (pendingNow && !canSupersedePending(s)) return;
    if (lock.current || positionLock.current || pending.current) {
      const prev = queuedIntent.current;
      queuedIntent.current = {
        kind: "next",
        blockId,
        remaining:
          prev?.kind === "next" && prev.blockId === blockId
            ? Math.min(8, prev.remaining + 1)
            : 1,
      };
      return;
    }
    const snapshot = pendingNow ? s.desired.snapshot : s.observed.snapshot;
    const layer = snapshot.layers.find((l) => l.blockId === blockId);
    const html = !!layer && isHtmlPlayoutInput(layer.input);
    if (autoRun.current && !html) return;
    if (
      layer &&
      (isHtmlPlayoutInput(layer.input) ||
        isNativeMotionPlayoutInput(layer.input))
    )
      await execute(
        {
          kind: "next",
          blockId,
          expectedStep: layer.input.step,
          ...(isNativeMotionPlayoutInput(layer.input)
            ? { interruptPlaying: true as const }
            : {}),
        },
        undefined,
        undefined,
        html,
      );
  }
  drainQueueRef.current = () => {
    const queued = queuedIntent.current;
    if (!queued || lock.current || positionLock.current || pending.current)
      return;
    if (queued.kind === "position") {
      queuedIntent.current = null;
      void takePosition(queued.sequenceId, queued.positionGu);
      return;
    }
    queuedIntent.current =
      queued.remaining > 1
        ? { ...queued, remaining: queued.remaining - 1 }
        : null;
    void next(queued.blockId);
  };
  async function cut() {
    queuedIntent.current = null;
    stopAuto("자동 진행 중단 · 현재 출력 종료 요청");
    const s = current.current;
    if (cutLock.current || !eligible || !isMain || !s) return;
    cutLock.current = true;
    setCutBusy(true);
    try {
      // 1. 진행 중인 사전 준비 요청과 로컬 준비 캐시를 즉시 무효화한다.
      lastStage.current?.abort.abort();
      lastStage.current = null;
      positionCache.current.clear();
      htmlPreparationCache.current.clear();
      // 2. 동일한 멱등성 키로 로컬 PGM 모니터를 즉시 빈 화면(CUT)으로 낙관적 전환한다.
      const key = crypto.randomUUID();
      const blank = cutPlayoutOutputSnapshot(s.observed.snapshot);
      localPgm.start(
        {
          key: playoutOutputSnapshotKey(blank),
          snapshot: blank,
          sessionId: s.identity.sessionId,
          epoch: s.lease.epoch,
          progress: s.progress,
        },
        key,
      );
      // 3. 서버로 우선(priority) CUT 명령을 전송하고, 202 응답 시 해당 commandId를 바인딩한다.
      await write(
        {
          path: `${actionPath(s)}/commands`,
          body: {
            controllerId,
            epoch: s.lease.epoch,
            expectedProgress: s.progress,
            expectedObservedHash: s.observed.hash,
            expiresAtMs: Math.floor(serverNow()) + 15000,
            command: { kind: "cut" },
          },
          key,
          kind: "command",
        },
        true,
      );
    } catch (e) {
      setError(messageFor(e));
    } finally {
      cutLock.current = false;
      if (mounted.current) setCutBusy(false);
    }
  }
  async function forceStop() {
    queuedIntent.current = null;
    stopAuto("강제 종료 · 모든 진행 중지");
    const state = current.current;
    if (cutLock.current || !eligible || !state || state.forcedStop) return;
    cutLock.current = true;
    setCutBusy(true);
    try {
      await write(
        {
          path: `${actionPath(state)}/force-stop`,
          body: { controllerId, expectedEpoch: state.lease.epoch },
          key: crypto.randomUUID(),
          kind: "session",
        },
        true,
      );
    } finally {
      cutLock.current = false;
      if (mounted.current) setCutBusy(false);
    }
  }
  async function resetRehearsal() {
    if (resetLock.current || !eligible || modeRef.current !== "rehearsal")
      return;
    // Retry the exact request after a lost reply; never replay the old TAKE.
    const previous = resetAttempt.current;
    const holder = current.current?.lease.holder;
    if (
      !previous &&
      (holder?.actorId !== api.owner || holder?.controllerId !== controllerId)
    )
      return;
    resetLock.current = true;
    queuedIntent.current = null;
    let resetGeneration = generation.current;
    stopAuto("리허설 초기화 · 자동 진행 중단");
    setResetState("requesting");
    try {
      if (previous?.commandId) {
        await refresh();
        if (
          !mounted.current ||
          generation.current !== resetGeneration ||
          resetAttempt.current !== previous
        )
          return;
        const result = commandRef.current;
        if (
          result?.id === previous.commandId &&
          (result.status === "failed" || result.status === "unconfirmed")
        ) {
          resetAttempt.current = null;
          setResetState("failed");
          setError(
            "리허설 출력 종료를 확인하지 못했습니다. 출력 창과 조작권을 확인한 뒤 초기화를 다시 시도하세요.",
          );
        } else setResetState("waiting");
        return;
      }
      if (!previous) {
        const s = current.current;
        if (s?.identity.kind !== "rehearsal") return;
        // Fence old preparation/read callbacks before superseding an uncertain TAKE.
        generation.current++;
        resetGeneration = generation.current;
        mutationTicket.current++;
        abort.current?.abort();
        positionCache.current.clear();
        positionLock.current = false;
        setPositionBusy(false);
        preparedRef.current = null;
        setPrepared(null);
        resetAttempt.current = {
          sessionId: s.identity.sessionId,
          commandId: null,
          request: {
            path: `${actionPath(s)}/commands`,
            body: {
              controllerId,
              epoch: s.lease.epoch,
              expectedProgress: s.progress,
              expectedObservedHash: s.observed.hash,
              expiresAtMs: Math.floor(serverNow()) + 15000,
              command: { kind: "cut", resetRehearsal: true },
            },
            key: crypto.randomUUID(),
            kind: "command",
          },
        };
      }
      const attempt = resetAttempt.current;
      if (attempt) await write(attempt.request, true);
    } catch (e) {
      if (
        mounted.current &&
        generation.current === resetGeneration &&
        resetAttempt.current
      ) {
        setResetState("failed");
        setError(messageFor(e));
      }
    } finally {
      if (generation.current === resetGeneration) resetLock.current = false;
    }
  }
  useEffect(() => {
    if (resetState === "idle" || resetState === "complete") return;
    const attempt = resetAttempt.current;
    if (!attempt?.commandId) return;
    if (
      rehearsalResetConfirmed(
        session,
        command,
        attempt.sessionId,
        attempt.commandId,
        serverClock.current.wall + performance.now() - serverClock.current.at,
      )
    ) {
      resetAttempt.current = null;
      pending.current = null;
      positionCache.current.clear();
      preparedRef.current = null;
      setPrepared(null);
      localPgm.reset();
      setUncertain(false);
      setError("");
      setResetState("complete");
      setAutoStatus("수동 진행");
    } else if (
      command?.id === attempt.commandId &&
      (command.status === "failed" ||
        command.status === "unconfirmed" ||
        (session?.observed.sequence ?? 0) > command.sequence ||
        (!!session?.pendingCommandId &&
          session.pendingCommandId !== command.id))
    ) {
      resetAttempt.current = null;
      setResetState("failed");
      setError(
        "리허설 출력 종료를 확인하지 못했습니다. 출력 창과 조작권을 확인한 뒤 초기화를 다시 시도하세요.",
      );
    }
  }, [session, command, localPgm, resetState]);
  async function arm(sequenceId: string) {
    if (
      autoRun.current ||
      !project ||
      !session ||
      uncertain ||
      !isMain ||
      !eligible
    )
      return;
    await write({
      path: `${actionPath()}/arm`,
      body: {
        controllerId,
        epoch: session.lease.epoch,
        expectedProgress: session.progress,
        expectedRevision: project.revision,
        sequenceId,
      },
      key: crypto.randomUUID(),
      kind: "session",
    });
  }
  async function shareCursor(sequenceId: string, gu: number) {
    const s = current.current;
    if (!project || !s || !isMain || !eligible || uncertain) return;
    await write({
      path: `${actionPath(s)}/cursor`,
      body: {
        controllerId,
        epoch: s.lease.epoch,
        expectedCursorRevision: s.sharedCursor?.revision ?? 0,
        expectedRevision: project.revision,
        sequenceId,
        gu,
      },
      key: crypto.randomUUID(),
      kind: "session",
    });
  }
  function stopAuto(message = "자동 진행 중단 · 후속 단계 중지") {
    autoRun.current?.abort();
    autoRun.current = null;
    setAutoRunning(false);
    setAutoStatus(message);
  }
  async function startAuto(sequenceId: string, events: PlayoutTimePlan) {
    const s = current.current,
      source = projectRef.current;
    if (
      autoRun.current ||
      lock.current ||
      pending.current ||
      !s ||
      !source ||
      !isMain ||
      !eligible ||
      uncertain ||
      s.pendingCommandId ||
      s.reconciliationRequired ||
      document.hidden ||
      s.armedSequence.id !== sequenceId ||
      !events.length
    )
      return;
    const saved = source.sequences.find(
      (sequence) => sequence.id === sequenceId,
    )?.timePlan;
    if (JSON.stringify(saved) !== JSON.stringify(events)) {
      setAutoStatus("시간 계획을 저장한 뒤 시작하세요.");
      return;
    }
    const cancellation = new AbortController();
    autoRun.current = cancellation;
    setAutoRunning(true);
    const identity = s.identity.sessionId,
      epoch = s.lease.epoch,
      expectedRevision = source.revision;
    const guard = () => {
      const state = current.current;
      if (cancellation.signal.aborted || !mounted.current || document.hidden)
        throw new Error("자동 진행 중단 · 후속 단계 중지");
      if (projectRef.current?.revision !== expectedRevision)
        throw new Error("저장본이 변경되어 자동 진행을 중단했습니다.");
      if (
        !api.allowed("playout.rehearse") ||
        state?.identity.sessionId !== identity ||
        state.lease.epoch !== epoch ||
        state.lease.holder?.controllerId !== controllerId ||
        state.lease.holder.actorId !== api.owner ||
        (state.lease.expiresAtMs ?? 0) <= serverNow() ||
        state.armedSequence.id !== sequenceId ||
        state.reconciliationRequired ||
        (pending.current && !lock.current)
      )
        throw new Error(
          "권한·저장본·연결 상태 변경으로 자동 진행을 중단했습니다.",
        );
      if (
        !state.renderer?.restored ||
        state.observed.bootId !== state.renderer.bootId ||
        state.observed.confirmedAtMs === null ||
        serverNow() - state.observed.confirmedAtMs > 10000
      )
        throw new Error("최신 출력 확인이 중단되어 자동 진행을 멈췄습니다.");
      return state;
    };
    const wait = (ms: number) =>
      new Promise<void>((resolve, reject) => {
        if (cancellation.signal.aborted) {
          reject(new Error("자동 진행 중단 · 후속 단계 중지"));
          return;
        }
        const stop = () => {
          clearTimeout(timer);
          cancellation.signal.removeEventListener("abort", stop);
          reject(new Error("자동 진행 중단 · 후속 단계 중지"));
        };
        const timer = setTimeout(() => {
          cancellation.signal.removeEventListener("abort", stop);
          resolve();
        }, ms);
        cancellation.signal.addEventListener("abort", stop, { once: true });
      });
    const idle = async () => {
      const deadline = performance.now() + 10000;
      while (lock.current) {
        guard();
        if (performance.now() > deadline)
          throw new Error(
            "요청 완료를 확인하지 못해 자동 진행을 중단했습니다.",
          );
        await wait(100);
      }
    };
    try {
      for (const [index, event] of events.entries()) {
        guard();
        setAutoStatus(
          `${index + 1}/${events.length} · ${event.delayMs / 1000}초 대기 · ${event.action.toUpperCase()}`,
        );
        const started = performance.now();
        while (performance.now() - started < event.delayMs) {
          await wait(
            Math.min(250, event.delayMs - (performance.now() - started)),
          );
          guard();
        }
        await idle();
        let state = guard();
        const latestProject = await api.request<{ project: PlayoutProject }>(
          `/playout-projects/${encodeURIComponent(source.id)}`,
        );
        guard();
        if (latestProject.project.revision !== expectedRevision)
          throw new Error("저장본이 변경되어 자동 진행을 중단했습니다.");
        if (
          commandPending(state) ||
          state.observed.confirmedAtMs === null ||
          serverNow() - state.observed.confirmedAtMs > 10000 ||
          !state.renderer?.restored ||
          state.observed.bootId !== state.renderer.bootId
        )
          throw new Error(
            "최신 출력 적용을 확인하지 못해 자동 진행을 중단했습니다.",
          );
        let action: unknown;
        if (event.action === "take") {
          setAutoStatus(`${index + 1}/${events.length} · 송출 후보 준비`);
          if (
            !(await write({
              path: `${actionPath(state)}/output-preparations`,
              body: {
                expectedRevision,
                sequenceId,
                blockId: event.blockId,
                profile: state.identity.profile,
              },
              key: crypto.randomUUID(),
              kind: "preparation",
            }))
          )
            throw new Error("송출 후보 준비 실패 · 자동 진행 중단");
          await idle();
          state = guard();
          const candidate = preparedRef.current;
          if (
            !candidate ||
            candidate.candidate.project.revision !== expectedRevision ||
            candidate.candidate.targetBlockId !== event.blockId ||
            candidate.candidate.sequence.id !== sequenceId
          )
            throw new Error("송출 후보가 시간 계획과 다릅니다.");
          action = {
            kind: "take",
            preparationId: candidate.id,
            digest: candidate.digest,
          };
        } else if (event.action === "next") {
          const layer = state.observed.snapshot.layers.find(
            (layer) => layer.blockId === event.blockId,
          );
          if (!layer || !isHtmlPlayoutInput(layer.input))
            throw new Error(
              "NEXT 대상이 현재 출력 중인 HTML 그래픽이 아닙니다.",
            );
          action = {
            kind: "next",
            blockId: event.blockId,
            expectedStep: layer.input.step,
          };
        } else {
          if (
            !state.observed.snapshot.layers.some(
              (layer) => layer.blockId === event.blockId,
            )
          )
            throw new Error("OUT 대상이 현재 출력 중이 아닙니다.");
          action = { kind: "out", blockId: event.blockId };
        }
        guard();
        setAutoStatus(
          `${index + 1}/${events.length} · ${event.action.toUpperCase()} 적용 확인 중`,
        );
        if (
          !(await write({
            path: `${actionPath(state)}/commands`,
            body: {
              controllerId,
              epoch,
              expectedProgress: state.progress,
              expectedObservedHash: state.observed.hash,
              expectedProjectRevision: expectedRevision,
              expiresAtMs: Math.floor(serverNow()) + 15000,
              command: action,
            },
            key: crypto.randomUUID(),
            kind: "command",
          }))
        )
          throw new Error("명령 실패 · 자동 진행 중단");
        const issued = commandRef.current;
        if (!issued || issued.sequence <= state.progress)
          throw new Error("명령 접수를 확인하지 못했습니다.");
        const deadline = performance.now() + 30000;
        while (true) {
          guard();
          const result = commandRef.current;
          if (result?.id !== issued.id)
            throw new Error("다른 명령이 접수되어 자동 진행을 중단했습니다.");
          if (result.status === "failed" || result.status === "unconfirmed")
            throw new Error("출력 적용 실패 또는 확인 불가 · 자동 진행 중단");
          if (
            result.status === "applied" &&
            current.current?.progress === issued.sequence
          )
            break;
          if (performance.now() > deadline)
            throw new Error("출력 적용 확인 시간 초과 · 자동 진행 중단");
          await wait(500);
          await refresh();
        }
      }
      if (!cancellation.signal.aborted)
        setAutoStatus("시간 계획 완료 · 마지막 출력 유지");
    } catch (error) {
      if (!cancellation.signal.aborted && mounted.current)
        setAutoStatus(
          error instanceof Error ? error.message : "자동 진행 실패",
        );
    } finally {
      if (autoRun.current === cancellation) {
        autoRun.current = null;
        if (mounted.current) setAutoRunning(false);
      }
    }
  }
  const stopAutoRef = useRef(stopAuto);
  stopAutoRef.current = stopAuto;
  const restoreWarmRef = useRef(restoreWarmPosition);
  restoreWarmRef.current = restoreWarmPosition;
  useEffect(() => {
    const stop = () => {
      if (document.hidden) void localTake.cancel().catch(() => {});
      else if (localTake.endpoint) {
        lastStage.current?.abort.abort();
        lastStage.current = null;
        restoreWarmRef.current();
      }
      if (autoRun.current && document.hidden)
        stopAutoRef.current("화면 비활성화 · 자동 진행 중단");
    };
    document.addEventListener("visibilitychange", stop);
    return () => document.removeEventListener("visibilitychange", stop);
  }, [localTake]);
  async function resolve() {
    if (localTake.held?.phase === "uncertain") {
      try {
        await refresh(false, true);
        if (localTake.held?.phase === "uncertain") await localTake.retry();
        setUncertain(false);
        await refresh(false, true);
      } catch {
        setError(
          "로컬 TAKE 결과를 아직 확인하지 못했습니다. 출력 연결을 확인하세요.",
        );
      }
      return;
    }
    if (resetAttempt.current) {
      await resetRehearsal();
      return;
    }
    if (pending.current) await write(pending.current);
    else {
      try {
        await refresh();
      } catch (e) {
        setError(messageFor(e));
      }
    }
  }
  async function outputUrl(profile?: PlayoutOutputProfile) {
    if (!project || !eligible) throw Error("출력 조작 권한이 필요합니다.");
    const link = programOutputLinkSchema.parse(
      await api.json(
        `/playout-projects/${encodeURIComponent(project.id)}/program-output`,
        "POST",
        {
          profile:
            profile ?? current.current?.identity.profile ?? outputProfile,
        },
        crypto.randomUUID(),
      ),
    );
    const configured =
      import.meta.env.VITE_WEBCG_V2_RENDERER_URL ||
      document.querySelector<HTMLMetaElement>('meta[name="webcg-renderer-url"]')
        ?.content ||
      "http://127.0.0.1:5277/";
    return programOutputUrl(configured, location.origin, link);
  }
  async function copyOutputUrl(profile?: PlayoutOutputProfile) {
    try {
      await navigator.clipboard.writeText(await outputUrl(profile));
      return true;
    } catch (e) {
      if (mounted.current) setError(messageFor(e));
      return false;
    }
  }
  async function openOutput(profile?: PlayoutOutputProfile) {
    if (!project || !eligible) return;
    const output = window.open("about:blank", "_blank");
    if (!output) {
      setError("출력 창을 열 수 있도록 팝업을 허용하세요.");
      return;
    }
    output.opener = null;
    outputWindows.current.add(output);
    try {
      const url = await outputUrl(profile);
      if (!mounted.current || !api.allowed()) {
        output.close();
        return;
      }
      output.location.replace(url);
    } catch (e) {
      output.close();
      if (mounted.current) setError(messageFor(e));
    } finally {
      outputWindows.current.delete(output);
    }
  }
  async function loadOperators() {
    if (!canManage) return;
    try {
      const items: RehearsalOperator[] = [];
      let after: string | null = null;
      do {
        const page = rehearsalOperatorDirectorySchema.parse(
          await api.request(
            `/rehearsal-operators${after ? `?after=${encodeURIComponent(after)}` : ""}`,
          ),
        );
        items.push(...page.items);
        after = page.nextCursor;
      } while (after);
      if (mounted.current) setOperators(items);
    } catch (e) {
      setError(messageFor(e));
    }
  }
  async function qualify(operator: RehearsalOperator, allowed: boolean) {
    if (!canManage || busy || uncertain) return;
    await write({
      path: `/rehearsal-operators/${encodeURIComponent(operator.actorId)}`,
      method: "PUT",
      body: { allowed, expectedRevision: operator.authorityRevision },
      key: crypto.randomUUID(),
      kind: "qualification",
    });
  }
  async function refreshSafe() {
    try {
      return await refresh();
    } catch (e) {
      if (mounted.current) setRefreshError(messageFor(e));
      return null;
    }
  }
  const registerRef = useRef(lease);
  registerRef.current = lease;
  const sessionId = session?.identity.sessionId;
  const registered = controllers.some(
    (c) => c.controllerId === controllerId && c.qualified,
  );
  const registrationAttempt = useRef("");
  useEffect(() => {
    const key = `${sessionId}:${controllerId}`;
    if (
      sessionId &&
      eligible &&
      !registered &&
      !busy &&
      !claiming.current &&
      registrationAttempt.current !== key
    ) {
      registrationAttempt.current = key;
      void registerRef.current("register");
    }
  }, [sessionId, eligible, registered, busy, controllerId]);
  // Lease liveness must not queue behind TAKE preparation or an uncertain
  // command. Renewal cannot execute output or acquire a different epoch.
  const renewRef = useRef<(signal: AbortSignal) => Promise<void>>(
    async () => {},
  );
  renewRef.current = async (signal) => {
    const state = current.current;
    if (!state || !eligible || !isMain) return;
    const serial = generation.current;
    const started = performance.now();
    try {
      const body = await api.json<unknown>(
        `${actionPath(state)}/lease`,
        "POST",
        { kind: "renew", controllerId, expectedEpoch: state.lease.epoch },
        crypto.randomUUID(),
        signal,
      );
      const latest = current.current;
      if (
        signal.aborted ||
        !mounted.current ||
        serial !== generation.current ||
        latest?.identity.sessionId !== state.identity.sessionId ||
        latest.lease.epoch !== state.lease.epoch
      )
        return;
      receive(body, "session", performance.now() - started);
    } catch {
      // Preserve TAKE's retry key/uncertain state. A failed renewal grants no
      // extra time; normal session observation exposes expiry or revocation.
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: Changing the API, project or controller must cancel an old lease request even if isMain stays true.
  useEffect(() => {
    if (!isMain || !eligible) return;
    const cancellation = new AbortController();
    let renewing = false;
    const timer = setInterval(() => {
      if (renewing) return;
      renewing = true;
      void renewRef.current(cancellation.signal).finally(() => {
        renewing = false;
      });
    }, 5000);
    return () => {
      clearInterval(timer);
      cancellation.abort();
    };
  }, [isMain, eligible, api, projectId, controllerId]);
  return {
    controlWhiteboard,
    controlHtml,
    resetRehearsal,
    resetState,
    resetCount,
    localPgm,
    commandPending: commandPending(session),
    cutPending: cutPending(session),
    canSupersedePending: canSupersedePending(session),
    preparingLocalTake:
      !!session && localTake.preparing?.key === localBinding(session),
    reservedCommandId: localTake.owns(session?.pendingCommandId)
      ? session?.pendingCommandId
      : null,
    preparationSequence: session ? preparationSequence(session) : 0,
    session,
    command,
    prepared,
    operators,
    controllers,
    outputConnections,
    presence,
    busy:
      busy ||
      autoRunning ||
      positionBusy ||
      resetState === "requesting" ||
      resetState === "waiting" ||
      !!resetAttempt.current,
    autoRunning,
    autoStatus,
    startAuto,
    stopAuto,
    cutBusy,
    uncertain,
    error: error || refreshError || localError,
    refreshError,
    eligible,
    canManage,
    role,
    controllerId,
    refresh: async () => {
      const result = await refreshSafe();
      if (
        localTake.endpoint &&
        !localTake.held &&
        !localTake.preparing &&
        !lastStage.current
      )
        restoreWarmPosition();
      return result;
    },
    serverNow,
    start,
    claim,
    switchMode,
    mode,
    owner: api.owner,
    join,
    lease,
    prepare,
    take,
    takePrepared,
    takePosition,
    warmPosition,
    warmAction,
    restoreWarmPosition,
    warmHtmlPreparation,
    prepareHtml,
    update,
    out,
    next,
    cut,
    forceStop,
    arm,
    shareCursor,
    resolve,
    openOutput,
    copyOutputUrl,
    outputProfile,
    setOutputProfile,
    loadOperators,
    qualify,
  };
}
export type PlayoutExecution = ReturnType<typeof usePlayoutExecution>;
