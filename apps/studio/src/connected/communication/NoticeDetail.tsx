import {
  type CommunicationNoticeDetail,
  communicationNoticeDetailSchema,
} from "@webcg/contracts";
import { Pin, PinOff } from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../../components/ui/button";
import { formatLocale, tr, useLocale } from "../../i18n";
import { messageFor, RequestError } from "../../services/api";
import { useWorkspaceApi } from "../context";
import { noticeWriter } from "./notice-write";

export function NoticeDetail({
  id,
  changed,
}: {
  id: string;
  changed: () => void;
}) {
  useLocale();
  const api = useWorkspaceApi(),
    auth = useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const [detail, setDetail] = useState<CommunicationNoticeDetail | null>(null),
    [error, setError] = useState(""),
    [attempt, retry] = useState(0),
    [loading, setLoading] = useState(false);
  const writer = useMemo(() => noticeWriter(api, `notice:${id}`), [api, id]),
    state = useSyncExternalStore(writer.subscribe, writer.snapshot),
    life = useRef(true),
    callback = useRef(changed);
  callback.current = changed;
  useEffect(() => {
    life.current = true;
    return () => {
      life.current = false;
    };
  }, []);
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setLoading(true);
    setError("");
    void api
      .request(`/communication/notices/${id}`, { signal: abort.signal })
      .then(async (raw) => {
        const value = communicationNoticeDetailSchema.parse(raw);
        if (
          value.workspaceId !== api.workspace ||
          value.actorId !== api.owner ||
          value.notice.id !== id
        )
          throw Error("공지의 작업공간과 대상을 확인하지 못했습니다.");
        if (abort.signal.aborted || api.session.snapshot() !== auth) return;
        setDetail(value);
        if (!value.read) {
          const r = await api.json<{ read: boolean }>(
            `/communication/notices/${id}/read`,
            "PUT",
            {},
          );
          if (abort.signal.aborted || api.session.snapshot() !== auth) return;
          if (r.read !== true)
            throw Error("읽음 표시 결과를 확인하지 못했습니다.");
          setDetail({ ...value, read: true });
          callback.current();
          window.dispatchEvent(new Event("focus"));
        }
      })
      .catch((e) => {
        if (abort.signal.aborted || api.session.snapshot() !== auth) return;
        setError(messageFor(e));
        if (
          e instanceof RequestError &&
          (e.status === 403 || e.status === 404)
        ) {
          setDetail(null);
          if (e.status === 403)
            void api.session.refreshAccess().catch(() => {});
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [api, auth, id, attempt]);
  const pin = async () => {
    if (!detail?.notice.canManage) return;
    const result = await (state.pending
      ? state.recovery === "retry"
        ? writer.retry()
        : writer.recover()
      : writer.execute(
          "communication.notice.write",
          "/communication/notices/commands",
          "POST",
          {
            command: "pin",
            noticeId: id,
            expectedRevision: detail.notice.revision,
            pinned: !detail.notice.pinned,
          },
        ));
    if (!life.current || api.session.snapshot() !== auth) return;
    if (result || writer.snapshot().conflict) {
      retry((n) => n + 1);
      callback.current();
      if (result) window.dispatchEvent(new Event("focus"));
    }
  };
  return (
    <article>
      {loading && <p role="status">{tr("공지를 확인하는 중…")}</p>}
      {detail && (
        <>
          <div className="comm-context">
            <span>{detail.notice.programTitle ?? tr("작업공간 전체")}</span>
            {detail.notice.pinned && (
              <span>
                <Pin size={14} />
                {tr("상단 고정")}
              </span>
            )}
          </div>
          <h3>{detail.notice.title}</h3>
          <p className="comm-meta">
            {detail.notice.authorLabel} ·{" "}
            {new Date(detail.notice.createdAt).toLocaleString(formatLocale())} ·{" "}
            {detail.read ? tr("읽음") : tr("안 읽음")}
          </p>
          <p className="comm-body">{detail.body}</p>
          {detail.notice.canManage && (
            <Button
              variant="outline"
              disabled={state.busy || loading}
              onClick={() => void pin()}
            >
              {state.pending ? (
                state.recovery === "retry" ? (
                  tr("같은 요청 재시도")
                ) : (
                  tr("결과 확인")
                )
              ) : detail.notice.pinned ? (
                <>
                  <PinOff size={15} />
                  {tr("고정 해제")}
                </>
              ) : (
                <>
                  <Pin size={15} />
                  {tr("상단에 고정")}
                </>
              )}
            </Button>
          )}
        </>
      )}
      {error && <p role="alert">{tr(error)}</p>}
      {state.error && <p role="alert">{state.error}</p>}
      <Button
        variant="ghost"
        disabled={loading || state.busy || !!state.pending}
        onClick={() => retry((n) => n + 1)}
      >
        {tr("최신 공지 확인")}
      </Button>
    </article>
  );
}
