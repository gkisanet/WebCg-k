import { Link } from "@tanstack/react-router";
import {
  type CommunicationContext,
  type CommunicationNewsItem,
  canonicalJson,
  communicationThreadDetailSchema,
  type ThreadDetail,
  type ThreadSummary,
} from "@webcg/contracts";
import { ExternalLink } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "../../components/ui/button";
import { formatLocale, tr, useLocale } from "../../i18n";
import { messageFor, RequestError } from "../../services/api";
import { useWorkspaceApi } from "../context";
import { ThreadConversationActions } from "./ThreadConversationActions";

/** Only product routes supplied by the authorized target context may be opened. */
export function communicationTargetLink(
  detail: {
    thread: Pick<ThreadSummary, "target">;
    context: CommunicationContext;
  },
  workspace: string,
) {
  const target = detail.thread.target;
  const current = detail.context.target;
  if (
    target.kind !== current.kind ||
    target.id !== current.id ||
    target.source !== current.source ||
    (target.source === "publication" && target.revision !== current.revision)
  )
    throw Error("소통 대상이 일치하지 않습니다.");
  const href = new URL(detail.context.href, "https://webcg.invalid");
  const path =
    target.kind === "html"
      ? "/html-graphics/"
      : target.kind === "grid"
        ? "/grids/"
        : "/graphics/";
  if (
    href.origin !== "https://webcg.invalid" ||
    href.pathname !== path ||
    href.hash ||
    href.searchParams.getAll("workspace").length !== 1 ||
    href.searchParams.get("workspace") !== workspace
  )
    throw Error("자료 주소를 확인하지 못했습니다.");
  const search = Object.fromEntries(href.searchParams);
  if (target.source === "publication") {
    if (
      href.searchParams.getAll("resource").length !== 1 ||
      search.resource !== target.id ||
      search.source !== "publication" ||
      search.revision !== String(target.revision)
    )
      throw Error("게시본 버전을 확인하지 못했습니다.");
    return {
      to: path,
      search: {
        workspace,
        resource: target.id,
        source: "publication",
        revision: String(target.revision),
      },
    };
  }
  if (
    href.searchParams.getAll("item").length !== 1 ||
    !search.item ||
    search.item.length > 160 ||
    (target.source === "catalog" && search.item !== target.id)
  )
    throw Error("자료 주소를 확인하지 못했습니다.");
  return { to: path, search: { workspace, item: search.item } };
}

export function ThreadNewsDetail({
  notification,
  onRead,
}: {
  notification: Extract<CommunicationNewsItem, { type: "thread" }>;
  onRead: () => void;
}) {
  useLocale();
  return (
    <ThreadConversationDetail
      thread={notification.thread}
      minimumRevision={notification.notificationRevision}
      onRead={onRead}
    />
  );
}
export function ThreadConversationDetail({
  thread: expected,
  minimumRevision = 1,
  onRead = () => {},
  onChanged = () => {},
}: {
  thread: ThreadSummary;
  minimumRevision?: number;
  onRead?: () => void;
  onChanged?: () => void;
}) {
  useLocale();
  const api = useWorkspaceApi();
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const [detail, setDetail] = useState<ThreadDetail | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [readRevision, setReadRevision] = useState(0),
    [attempt, retry] = useState(0),
    [writeLocked, setWriteLocked] = useState(false);
  const lifetime = useRef(true);
  useEffect(() => {
    lifetime.current = true;
    return () => {
      lifetime.current = false;
    };
  }, []);
  const targetKey = canonicalJson(expected.target);
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setDetail(null);
    setError("");
    void api
      .request(`/communication/threads/${expected.id}`, {
        signal: abort.signal,
      })
      .then((value) => {
        if (abort.signal.aborted || api.session.snapshot() !== auth) return;
        const result = communicationThreadDetailSchema.parse(value);
        if (
          result.thread.id !== expected.id ||
          canonicalJson(result.thread.target) !== targetKey ||
          result.thread.revision < minimumRevision
        )
          throw Error("소식의 대화를 확인하지 못했습니다.");
        communicationTargetLink(result, api.workspace);
        setDetail(result);
      })
      .catch((e) => {
        if (!abort.signal.aborted && api.session.snapshot() === auth) {
          setError(messageFor(e));
          if (e instanceof RequestError && e.status === 403)
            void api.session.refreshAccess().catch(() => {});
        }
      });
    return () => abort.abort();
  }, [api, auth, expected.id, targetKey, minimumRevision, attempt]);
  const more = async () => {
    if (!detail?.nextCursor || busy) return;
    const captured = detail;
    setBusy(true);
    setError("");
    try {
      const value = communicationThreadDetailSchema.parse(
        await api.request(
          `/communication/threads/${captured.thread.id}?after=${encodeURIComponent(captured.nextCursor ?? "")}`,
        ),
      );
      if (!lifetime.current || api.session.snapshot() !== auth) return;
      if (
        value.thread.id !== captured.thread.id ||
        canonicalJson(value.thread.target) !== targetKey ||
        value.thread.revision !== captured.thread.revision
      )
        throw Error(
          "새 대화가 도착했습니다. ‘최신 대화 확인’으로 다시 읽어 주세요.",
        );
      communicationTargetLink(value, api.workspace);
      if (
        value.messages.some((m) =>
          captured.messages.some((old) => old.id === m.id),
        ) ||
        (value.nextCursor &&
          BigInt(value.nextCursor) <= BigInt(captured.nextCursor ?? "0"))
      )
        throw Error("대화 순서를 확인하지 못했습니다.");
      setDetail({
        ...captured,
        messages: [...captured.messages, ...value.messages],
        nextCursor: value.nextCursor,
      });
    } catch (e) {
      if (lifetime.current && api.session.snapshot() === auth) {
        setError(messageFor(e));
        if (e instanceof RequestError && [403, 404].includes(e.status)) {
          setDetail(null);
          if (e.status === 403)
            void api.session.refreshAccess().catch(() => {});
        }
      }
    } finally {
      if (lifetime.current) setBusy(false);
    }
  };
  const mark = async () => {
    if (!detail || detail.nextCursor || busy) return;
    const captured = detail;
    setBusy(true);
    setError("");
    try {
      const result = await api.json<{ read: boolean }>(
        `/communication/threads/${captured.thread.id}/read`,
        "PUT",
        { revision: captured.thread.revision },
      );
      if (!lifetime.current || api.session.snapshot() !== auth) return;
      if (result.read !== true)
        throw Error("읽음 표시 결과를 확인하지 못했습니다.");
      setReadRevision(captured.thread.revision);
      onRead();
    } catch (e) {
      if (lifetime.current && api.session.snapshot() === auth) {
        setError(messageFor(e));
        if (e instanceof RequestError && [403, 404].includes(e.status)) {
          setDetail(null);
          if (e.status === 403)
            void api.session.refreshAccess().catch(() => {});
        }
      }
    } finally {
      if (lifetime.current) setBusy(false);
    }
  };
  if (!detail)
    return (
      <div>
        <p role={error ? "alert" : "status"}>
          {error || tr("대화를 불러오는 중…")}
        </p>
        <Button variant="outline" onClick={() => retry((n) => n + 1)}>
          {tr("최신 대화 확인")}
        </Button>
      </div>
    );
  const link = communicationTargetLink(detail, api.workspace);
  return (
    <article>
      <p className="comm-context">
        {detail.thread.targetTitle} ·{" "}
        {detail.thread.target.source === "publication"
          ? tr("게시본")
          : detail.thread.target.source === "draft"
            ? tr("원본")
            : tr("자료")}{" "}
        r{detail.thread.target.revision}
        {detail.context.target.revision !== detail.thread.target.revision &&
          tr(" · 현재 자료 r{{value0}}", {
            value0: detail.context.target.revision,
          })}
      </p>
      <p className="comm-meta">
        {tr("{{value0}}{{value1}}· 대화 r{{value2}}{{value3}}", {
          value0:
            detail.thread.kind === "announcement"
              ? tr("공지")
              : {
                  waiting: "답변 대기",
                  answered: "답변 완료",
                  resolved: "해결",
                }[detail.thread.status],
          value1: " ",
          value2: detail.thread.revision,
          value3: detail.thread.effectiveDate
            ? ` · 적용 예정 ${detail.thread.effectiveDate}`
            : "",
        })}
      </p>
      {detail.messages.map((m) => (
        <section className="resource-detail-section" key={m.id}>
          <p className="comm-meta">
            {m.author === "self"
              ? tr("내 글")
              : m.author === "manager"
                ? tr("담당자")
                : tr("문의 작성자")}{" "}
            · {new Date(m.createdAt).toLocaleString(formatLocale())}
          </p>
          <p className="comm-body">{m.body}</p>
        </section>
      ))}
      {error && <p role="alert">{tr(error)}</p>}
      <div className="handoff-toolbar">
        {detail.nextCursor && (
          <Button
            variant="outline"
            disabled={busy || writeLocked}
            onClick={() => void more()}
          >
            {tr("대화 더 보기")}
          </Button>
        )}
        <Button
          variant="outline"
          disabled={busy || writeLocked}
          onClick={() => retry((n) => n + 1)}
        >
          {tr("최신 대화 확인")}
        </Button>
        <Button
          variant="outline"
          disabled={
            busy ||
            writeLocked ||
            !!detail.nextCursor ||
            readRevision >= detail.thread.revision
          }
          onClick={() => void mark()}
        >
          {tr("읽음 표시")}
        </Button>
        <Button asChild>
          <Link to={link.to} search={link.search}>
            <ExternalLink size={16} />
            {detail.thread.target.source === "publication"
              ? tr("게시본 보기")
              : tr("자료에서 확인")}
          </Link>
        </Button>
      </div>
      <ThreadConversationActions
        detail={detail}
        onLockChange={setWriteLocked}
        onSaved={() => {
          retry((n) => n + 1);
          onChanged();
          window.dispatchEvent(new Event("focus"));
        }}
      />
      <p className="comm-hint">
        {tr(
          "표시한 대화 버전까지 읽음으로 기록합니다. 이후 답변은 새 소식으로 남습니다.",
        )}
      </p>
    </article>
  );
}
