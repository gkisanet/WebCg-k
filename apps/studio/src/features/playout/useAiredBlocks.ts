import {
  type PlayoutExecutionSession,
  playoutExecutionHistoryPageSchema,
} from "@webcg/contracts";
import { useEffect, useRef, useState } from "react";
import { type GraphicApi, messageFor } from "../../services/api";
import { collectAiredBlocks } from "./aired-blocks";

/** Load persisted, paginated receipts off the TAKE path. Cache only fully read
 * progress ranges, so interrupted pagination cannot turn a skipped block into aired. */
export function useAiredBlocks(
  api: GraphicApi,
  session: PlayoutExecutionSession | null,
) {
  const sessionId = session?.identity.sessionId;
  const projectId = session?.identity.projectId;
  const progress = session?.progress ?? 0;
  const startSequence =
    session?.identity.kind === "rehearsal"
      ? (session.rehearsalStartSequence ?? 0)
      : 0;
  const allowed = api.allowed();
  const scope = `${api.owner}:${api.workspace}:${projectId}:${sessionId}:${startSequence}`;
  const cache = useRef({
    scope: "",
    progress: 0,
    ids: new Set<string>(),
    loaded: false,
  });
  const [state, setState] = useState({
    scope: "",
    ids: new Set<string>(),
    known: false,
    error: "",
  });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!sessionId || !projectId || !allowed) return;
    if (cache.current.scope !== scope)
      cache.current = { scope, progress: 0, ids: new Set(), loaded: false };
    const prior = cache.current;
    if (progress === startSequence) {
      const ids = new Set<string>();
      cache.current = { scope, progress, ids, loaded: true };
      setState({ scope, ids, known: true, error: "" });
      return;
    }
    if (prior.loaded && prior.progress === progress) return;
    setState({ scope, ids: prior.ids, known: false, error: "" });
    void (async () => {
      const ids = new Set(prior.ids);
      let before: number | null = null;
      do {
        const query = new URLSearchParams({
          limit: "25",
          throughSequence: String(progress),
        });
        if (before !== null) query.set("beforeSequence", String(before));
        const page = playoutExecutionHistoryPageSchema.parse(
          await api.request(
            `/playout-projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}/commands?${query}`,
            { signal: abort.signal },
          ),
        );
        if (abort.signal.aborted) return;
        if (
          page.identity.sessionId !== sessionId ||
          page.identity.projectId !== projectId ||
          page.identity.workspaceId !== api.workspace ||
          page.throughSequence !== progress
        )
          throw new Error("playout_history_identity_mismatch");
        collectAiredBlocks(ids, page.commands, startSequence);
        const next = page.nextBeforeSequence;
        if (next !== null && before !== null && next >= before)
          throw new Error("playout_history_cursor_mismatch");
        before = next;
      } while (
        before !== null &&
        before > Math.max(startSequence, prior.loaded ? prior.progress : 0)
      );
      cache.current = { scope, ids, progress, loaded: true };
      setState({ scope, ids, known: true, error: "" });
    })().catch((error: unknown) => {
      if (abort.signal.aborted) return;
      setState({
        scope,
        ids: prior.ids,
        known: false,
        error: messageFor(error),
      });
      timer = setTimeout(() => setRetry(retry + 1), 3000);
    });
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [
    api,
    scope,
    sessionId,
    projectId,
    progress,
    retry,
    allowed,
    startSequence,
  ]);
  return allowed && state.scope === scope
    ? state
    : {
        ids: new Set<string>(),
        known: !session || (allowed && progress === startSequence),
        error: "",
      };
}
