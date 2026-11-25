import {
  deletePlayoutHtmlCardStateResponseSchema,
  type PlayoutHtmlCardStateRecord,
  type PlayoutHtmlCardStateValue,
  playoutHtmlCardStatesResponseSchema,
  upsertPlayoutHtmlCardStateResponseSchema,
} from "@webcg/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { GraphicApi } from "../../services/api";

/**
 * Project-scoped standby state for HTML control cards.
 * Keeps operator edits and step positions across PGM OUT/hide without
 * modifying the project source revision.
 */
export function usePlayoutHtmlCardStates(
  api: GraphicApi,
  projectId: string | undefined,
) {
  const [states, setStates] = useState<
    Record<string, PlayoutHtmlCardStateRecord>
  >({});
  const allowedRead = api.allowed("draft.read");
  const allowedRehearse = api.allowed("playout.rehearse");
  const revisionRef = useRef<Record<string, number>>({});
  const projectRef = useRef(projectId);
  projectRef.current = projectId;

  useEffect(() => {
    setStates({});
    revisionRef.current = {};
    if (!projectId || !allowedRead) return;
    const abort = new AbortController();
    const path = `/playout-projects/${encodeURIComponent(projectId)}/html-card-states`;
    void api
      .request<unknown>(path, { signal: abort.signal })
      .then((raw) => {
        if (abort.signal.aborted || projectRef.current !== projectId) return;
        const parsed = playoutHtmlCardStatesResponseSchema.parse(raw);
        setStates(
          Object.fromEntries(parsed.items.map((item) => [item.blockId, item])),
        );
      })
      .catch(() => {
        // Fixture/offline workspaces without this route fall back gracefully
        // to in-memory standby state for the active window.
      });
    return () => abort.abort();
  }, [api, projectId, allowedRead]);

  const saveStandby = useCallback(
    (blockId: string, state: PlayoutHtmlCardStateValue) => {
      const seq = (revisionRef.current[blockId] ?? 0) + 1;
      revisionRef.current[blockId] = seq;
      const targetProjectId = projectRef.current;
      // 1. 로컬 대기 상태를 즉시 낙관적 갱신해 OUT/숨김 직후 깜빡임과 초기화를 막는다.
      setStates((old) => ({
        ...old,
        [blockId]: {
          blockId,
          state,
          updatedBy: api.owner,
          updatedAtMs: Date.now(),
        },
      }));
      if (!targetProjectId || !allowedRehearse) return;
      // 2. 타임라인 revision과 무관한 전용 JSONB 엔드포인트로 비차단 저장한다.
      const path = `/playout-projects/${encodeURIComponent(targetProjectId)}/html-card-states/${encodeURIComponent(blockId)}`;
      void api
        .json<unknown>(path, "PUT", { state })
        .then((raw) => {
          if (
            projectRef.current !== targetProjectId ||
            revisionRef.current[blockId] !== seq
          )
            return;
          const parsed = upsertPlayoutHtmlCardStateResponseSchema.parse(raw);
          setStates((old) => ({ ...old, [blockId]: parsed.item }));
        })
        .catch(() => {
          // Keep local standby state when offline or running against mock fixtures.
        });
    },
    [api, allowedRehearse],
  );

  const resetStandby = useCallback(
    (blockId: string) => {
      const seq = (revisionRef.current[blockId] ?? 0) + 1;
      revisionRef.current[blockId] = seq;
      const targetProjectId = projectRef.current;
      // 1. 로컬 대기 상태를 제거해 프로젝트 기준 초기값으로 즉시 복원한다.
      setStates((old) => {
        if (!Object.hasOwn(old, blockId)) return old;
        const next = { ...old };
        delete next[blockId];
        return next;
      });
      if (!targetProjectId || !allowedRehearse) return;
      // 2. 서버 JSONB 대기 상태도 함께 정리한다.
      const path = `/playout-projects/${encodeURIComponent(targetProjectId)}/html-card-states/${encodeURIComponent(blockId)}`;
      void api
        .request<unknown>(path, { method: "DELETE" })
        .then((raw) => {
          deletePlayoutHtmlCardStateResponseSchema.parse(raw);
        })
        .catch(() => {});
    },
    [api, allowedRehearse],
  );

  return { states, saveStandby, resetStandby };
}
