import {
  createPlayoutSchema,
  type PlayoutProject,
  playoutProjectSchema,
} from "@webcg/contracts";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import { type GraphicApi, messageFor, RequestError } from "../../services/api";
import { clearCreation, readCreation, saveCreation } from "./creation-recovery";

type Pending = {
  path: string;
  action:
    | "playout.create"
    | "playout.edit"
    | "playout.convert"
    | "playout.source.apply"
    | "playout.urgent.add"
    | "playout.waiting.place";
  body: unknown;
  key: string;
  uncertain?: boolean;
};
export function usePlayoutCommand(
  api: GraphicApi,
  complete: (project: PlayoutProject, body: unknown, key: string) => void,
  recoverCreation = false,
) {
  useLocale();
  const [initial] = useState(() => {
    try {
      return {
        pending: recoverCreation
          ? readCreation(api.owner, api.workspace)
          : null,
        error: "",
      };
    } catch {
      return {
        pending: null,
        error:
          "브라우저의 복구 정보를 읽지 못했습니다. 저장소 설정을 확인한 뒤 새로고침하세요.",
      };
    }
  });
  const [storageError, setStorageError] = useState(initial.error);
  const [pending, setPending] = useState<Pending | null>(initial.pending),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const lock = useRef(false),
    uncertain = useRef<Pending | null>(initial.pending),
    lifetime = useRef(new AbortController()),
    done = useRef(complete);
  done.current = complete;
  useEffect(() => {
    const c = new AbortController();
    lifetime.current = c;
    return () => c.abort();
  }, []);
  const accept = (project: PlayoutProject, request: Pending) => {
    if (lifetime.current.signal.aborted) return;
    if (!api.allowed()) throw new RequestError(403, "forbidden");
    const parsed = playoutProjectSchema.parse(project);
    if (parsed.workspaceId !== api.workspace)
      throw new Error("invalid_playout_project_scope");
    if (
      request.action === "playout.create"
        ? createPlayoutSchema.parse(request.body).id !== parsed.id
        : request.path.split("/")[2] !== encodeURIComponent(parsed.id)
    )
      throw new Error("invalid_playout_project_identity");
    if (recoverCreation) clearCreation(api.owner, api.workspace, request.key);
    uncertain.current = null;
    setPending(null);
    setError("");
    done.current(parsed, request.body, request.key);
  };
  const send = async (request: Pending) => {
    if (lock.current || storageError || !api.allowed("playout.edit")) return;
    if (recoverCreation) {
      try {
        const existing = readCreation(api.owner, api.workspace);
        if (existing && existing.key !== request.key) {
          uncertain.current = existing;
          setPending(existing);
          setError("이전 생성 요청의 결과를 먼저 확인하세요.");
          return;
        }
        saveCreation(api.owner, api.workspace, {
          path: "/playout-projects",
          action: "playout.create",
          key: request.key,
          body: createPlayoutSchema.parse(request.body),
        });
      } catch {
        setStorageError(
          "브라우저에 복구 정보를 보관하지 못해 생성을 시작하지 않았습니다. 저장소 설정을 확인한 뒤 새로고침하세요.",
        );
        return;
      }
    }
    lock.current = true;
    uncertain.current = request;
    setBusy(true);
    setPending(request);
    setError("");
    try {
      const result = await api.json<{ project: PlayoutProject }>(
        request.path,
        "POST",
        request.body,
        request.key,
        lifetime.current.signal,
      );
      accept(result.project, request);
    } catch (e) {
      if (lifetime.current.signal.aborted) return;
      if (e instanceof RequestError && e.status === 403)
        void api.session.refreshAccess().catch(() => {});
      const certain =
        e instanceof RequestError &&
        [400, 403, 404, 409, 413, 422].includes(e.status) &&
        !(request.uncertain && [403, 404].includes(e.status));
      if (certain) {
        if (recoverCreation) {
          try {
            clearCreation(api.owner, api.workspace, request.key);
          } catch {
            setStorageError(
              "복구 정보를 정리하지 못했습니다. 저장소 설정을 확인한 뒤 새로고침하세요.",
            );
          }
        }
        uncertain.current = null;
        setPending(null);
      } else {
        uncertain.current = { ...request, uncertain: true };
        setPending(uncertain.current);
      }
      setError(
        e instanceof RequestError && e.code === "timeline_track_locked"
          ? "잠긴 트랙의 그래픽은 편집할 수 없습니다. 트랙 이름 옆 잠금을 먼저 해제하세요."
          : e instanceof RequestError && e.code === "timeline_invalid"
            ? "배치를 적용할 수 없습니다. 같은 트랙의 겹침과 부모 유지 범위를 확인하세요. 다른 블록은 이동하지 않았습니다."
            : e instanceof RequestError &&
                e.code === "playout_conversion_required"
              ? "이전 형식의 프로젝트입니다. 최신본에서 그리드 배치 변환 미리보기를 확인해 주세요."
              : e instanceof RequestError &&
                  [
                    "playout_source_review_stale",
                    "playout_urgent_review_stale",
                    "playout_urgent_source_duplicate",
                  ].includes(e.code)
                ? messageFor(e)
                : e instanceof RequestError && e.status === 409
                  ? "다른 변경이 있습니다. 입력은 유지됩니다. 최신본을 확인한 뒤 다시 적용하세요."
                  : certain
                    ? messageFor(e)
                    : "저장 결과를 확인하지 못했습니다. 결과 확인 또는 동일 요청 재시도를 사용하세요.",
      );
    } finally {
      lock.current = false;
      if (!lifetime.current.signal.aborted) setBusy(false);
    }
  };
  const recover = async () => {
    if (!pending || lock.current || !api.allowed()) return;
    lock.current = true;
    setBusy(true);
    try {
      const result = await api.request<{
        status: string;
        result?: { project: PlayoutProject };
      }>(`/operations/${pending.action}/${pending.key}`, {
        signal: lifetime.current.signal,
      });
      if (result.status === "committed" && result.result)
        accept(result.result.project, pending);
      else if (!lifetime.current.signal.aborted)
        setError("완료 결과가 아직 없습니다. 동일 요청으로 재시도하세요.");
    } catch (e) {
      if (!lifetime.current.signal.aborted) setError(messageFor(e));
    } finally {
      lock.current = false;
      if (!lifetime.current.signal.aborted) setBusy(false);
    }
  };
  const resume = useRef(!!initial.pending);
  const recoverRef = useRef(recover);
  recoverRef.current = recover;
  const allowed = api.allowed();
  useEffect(() => {
    if (resume.current && allowed) {
      resume.current = false;
      void recoverRef.current();
    }
  }, [allowed]);
  return {
    busy,
    pending,
    error,
    storageError,
    hasPending: () => !!uncertain.current,
    recover,
    retry: () => pending && send(pending),
    run: (path: string, action: Pending["action"], body: unknown) => {
      if (!uncertain.current && !lock.current)
        void send({
          path,
          action,
          body: structuredClone(body),
          key: crypto.randomUUID(),
        });
    },
    feedback: (
      <div className="playout-feedback" aria-live="polite">
        {(storageError || error) && <p role="alert">{storageError || error}</p>}
        {pending && (
          <div className="playout-tools">
            <Button
              variant="outline"
              type="button"
              disabled={busy}
              onClick={() => void recover()}
            >
              {tr("저장 결과 확인")}
            </Button>
            <Button
              variant="outline"
              type="button"
              disabled={busy}
              onClick={() => void send(pending)}
            >
              {tr("동일 요청 재시도")}
            </Button>
          </div>
        )}
      </div>
    ),
  };
}
