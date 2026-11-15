import { useLocation } from "@tanstack/react-router";
import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { GraphicArtworkExample } from "../features/graphic-editor/GraphicArtwork";
import { HtmlAssetSource } from "../features/html-editor/HtmlAssetSource";
import { tr, useLocale } from "../i18n";
import { GraphicApi } from "../services/api";
import type { SessionState } from "../services/session";
import { Login } from "./auth/Login";
import { ProductSession, WorkspaceApi } from "./context";
import { ConnectedShell } from "./shell/Shell";

const empty: SessionState = {
  phase: "signed-out",
  ownerId: null,
  access: null,
};
const emptySubscribe = () => () => {};
function SessionVerification() {
  useLocale();
  return (
    <main className="connected-verification" aria-busy="true">
      <p role="status">{tr("계정과 작업공간을 확인하고 있습니다.")}</p>
    </main>
  );
}
export function ConnectedRoot() {
  useLocale();
  const { session, configError } = useContext(ProductSession);
  const state = useSyncExternalStore(
    session?.subscribe ?? emptySubscribe,
    session?.snapshot ?? (() => empty),
  );
  const loc = useLocation();
  const workspace = new URLSearchParams(loc.searchStr).get("workspace");
  const api = useMemo(
    () =>
      session && state.ownerId && workspace
        ? new GraphicApi(session, state.ownerId, workspace)
        : null,
    [session, state.ownerId, workspace],
  );
  const active = !!api?.allowed(),
    retain = !!api && (active || state.phase !== "ready");
  const surface = useRef<HTMLDivElement>(null);
  const dialogs = useRef<HTMLDialogElement[]>([]);
  useEffect(() => {
    if (!active) {
      dialogs.current = Array.from(
        surface.current?.querySelectorAll<HTMLDialogElement>("dialog[open]") ??
          [],
      );
      for (const d of dialogs.current) d.close();
    } else {
      for (const d of dialogs.current)
        if (surface.current?.contains(d)) d.showModal();
      dialogs.current = [];
    }
  }, [active]);
  const pending = state.phase === "checking";
  if (loc.pathname === "/login/")
    return pending ? (
      <SessionVerification />
    ) : (
      <Login session={session} state={state} configError={configError} />
    );
  return (
    <>
      {!active &&
        (pending ? (
          <SessionVerification />
        ) : (
          <Login session={session} state={state} configError={configError} />
        ))}{" "}
      {state.phase === "ready" && !active && workspace && (
        <p role="alert" className="connected-denied">
          {tr("이 작업공간에 접근할 권한을 확인하지 못했습니다.")}
        </p>
      )}
      {retain && api && (
        <div
          ref={surface}
          hidden={!active}
          inert={!active}
          aria-hidden={!active}
        >
          <WorkspaceApi.Provider value={api}>
            <HtmlAssetSource api={api}>
              <GraphicArtworkExample.Provider value={false}>
                <ConnectedShell key={`${api.owner}:${api.workspace}`} />
              </GraphicArtworkExample.Provider>
            </HtmlAssetSource>
          </WorkspaceApi.Provider>
        </div>
      )}
    </>
  );
}
