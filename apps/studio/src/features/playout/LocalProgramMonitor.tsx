import {
  type PlayoutExecutionSession,
  playoutOutputSnapshotKey,
} from "@webcg/contracts";
import { SessionCompositeOutput } from "@webcg/scene/playout";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { tr, useLocale } from "../../i18n";
import type { GraphicApi } from "../../services/api";
import { workspaceAssetFetcher } from "../../services/workspace-assets";
import type { LocalPgm } from "./local-pgm";
import { MonitorViewport } from "./MonitorViewport";

/** This compositor is a personal reconstruction, never an execution authority. */
export function LocalProgramMonitor({
  api,
  session,
  local,
  serverNow,
}: {
  api: GraphicApi;
  session: PlayoutExecutionSession;
  local: LocalPgm;
  serverNow?: () => number;
}) {
  useLocale();
  const canvas = useRef<HTMLCanvasElement>(null);
  const clockRef = useRef(serverNow);
  clockRef.current = serverNow;
  const latest = useRef(session);
  latest.current = session;
  const intent = useSyncExternalStore(local.subscribe, local.snapshot);
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const [failure, setFailure] = useState("");
  const [ready, setReady] = useState(false);
  const [showPendingLabel, setShowPendingLabel] = useState(false);
  useEffect(() => {
    if (intent.status !== "pending") {
      setShowPendingLabel(false);
      return;
    }
    const timer = setTimeout(() => setShowPendingLabel(true), 200);
    return () => clearTimeout(timer);
  }, [intent.status]);
  const engineRef = useRef<SessionCompositeOutput | null>(null);
  useEffect(() => {
    if (serverNow) engineRef.current?.setClock(serverNow());
  }, [serverNow]);
  const refreshRef = useRef<() => void>(() => {});
  const sessionId = session.identity.sessionId;
  const profile = session.identity.profile;
  useEffect(() => {
    const node = canvas.current;
    if (!node || !api.allowed() || !api.allowed("asset.use")) return;
    let disposed = false;
    let running = false;
    let rerun = false;
    let displayed = "";
    let prepared = "";
    const hashes = new Map<string, string>();
    const authorized = () =>
      !disposed &&
      api.session.snapshot() === auth &&
      api.allowed() &&
      api.allowed("asset.use");
    const engine = new SessionCompositeOutput(node, {
      profile,
      onState: (state) => {
        if (authorized()) node.dataset.candidate = state.candidate.status;
      },
      fetchAsset: workspaceAssetFetcher({
        apiOrigin: location.origin,
        workspaceId: api.workspace,
        accessToken: () =>
          authorized() ? api.session.accessToken() : Promise.resolve(null),
      }),
    });
    engineRef.current = engine;
    const digest = async (key: string) => {
      const cached = hashes.get(key);
      if (cached) return cached;
      const bytes = new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)),
      );
      const value = Array.from(bytes, (n) =>
        n.toString(16).padStart(2, "0"),
      ).join("");
      hashes.set(key, value);
      return value;
    };
    const pump = async () => {
      if (!authorized()) return;
      if (running) {
        rerun = true;
        return;
      }
      running = true;
      try {
        do {
          rerun = false;
          const state = local.snapshot();
          const active =
            state.active?.sessionId === sessionId ? state.active : null;
          const snapshot = latest.current.forcedStop
            ? latest.current.desired.snapshot
            : (active?.snapshot ?? latest.current.observed.snapshot);
          const key = active?.key ?? playoutOutputSnapshotKey(snapshot);
          if (displayed !== key) {
            const hash = hashes.get(key) ?? (await digest(key));
            if (!authorized()) return;
            if (prepared !== key) {
              if (clockRef.current) engine.setClock(clockRef.current());
              const result = await engine.prepare(
                snapshot,
                hash,
                active
                  ? {
                      kind: "position",
                      preparationId: "local-pgm",
                      digest: hash,
                    }
                  : undefined,
              );
              if (result.status !== "ready")
                throw new Error("PGM 화면 준비 실패");
              prepared = key;
            }
            // Selection or rejection may change while cold assets are loading.
            const now = local.snapshot();
            const wanted =
              !latest.current.forcedStop && now.active?.sessionId === sessionId
                ? now.active.key
                : playoutOutputSnapshotKey(
                    latest.current.forcedStop
                      ? latest.current.desired.snapshot
                      : latest.current.observed.snapshot,
                  );
            if (wanted !== key) {
              rerun = true;
              continue;
            }
            const result = await engine.commit(hash, () => {
              if (authorized()) {
                node.dataset.localStartedAt = String(Date.now());
                setReady(true);
                setFailure("");
              }
            });
            if (!authorized()) return;
            if (result.status !== "committed") throw new Error("PGM 전환 실패");
            displayed = key;
            prepared = "";
          }
          const next = local.snapshot();
          const candidate = next.candidate;
          if (
            candidate &&
            candidate.sessionId === sessionId &&
            candidate.key !== displayed &&
            candidate.key !== prepared &&
            (next.status === "idle" ||
              next.status === "confirmed" ||
              next.status === "rejected")
          ) {
            const hash = await digest(candidate.key);
            if (!authorized()) return;
            const result = await engine.prepare(candidate.snapshot, hash, {
              kind: "position",
              preparationId: "local-pgm",
              digest: hash,
            });
            if (result.status === "ready") prepared = candidate.key;
          }
        } while (rerun && authorized());
      } catch (error) {
        if (authorized())
          setFailure(error instanceof Error ? error.message : "PGM 재현 실패");
      } finally {
        running = false;
      }
    };
    refreshRef.current = () => {
      void pump();
    };
    const unsubscribe = local.subscribe(refreshRef.current);
    void pump();
    return () => {
      disposed = true;
      unsubscribe();
      engine.dispose();
      engineRef.current = null;
      refreshRef.current = () => {};
    };
  }, [api, auth, local, sessionId, profile]);
  useEffect(() => {
    void session;
    refreshRef.current();
  }, [session]);
  const label = session.forcedStop
    ? "강제 종료됨"
    : failure ||
      (intent.status === "uncertain"
        ? "출력 미확인 · 결과 확인 필요"
        : intent.status === "pending"
          ? showPendingLabel
            ? "출력 확인 중"
            : ""
          : intent.status === "rejected"
            ? "출력 불일치 · 확인된 화면"
            : "");
  const snapshot = session.forcedStop
    ? session.desired.snapshot
    : (intent.active?.snapshot ?? session.observed.snapshot);
  return (
    <MonitorViewport
      rehearsal={
        ready &&
        session.identity.kind === "rehearsal" &&
        (snapshot.layers.length > 0 || !!snapshot.whiteboard)
      }
    >
      <div
        className="playout-preview playout-local-pgm"
        data-status={ready ? "ready" : "waiting"}
        data-local-pgm={intent.status}
        data-force-stopped={!!session.forcedStop}
      >
        <canvas ref={canvas} aria-label={tr("PGM 조작 화면 재현")} role="img" />
        {label && (
          <div className="playout-local-pgm-status" role="status">
            {label}
          </div>
        )}
      </div>
    </MonitorViewport>
  );
}
