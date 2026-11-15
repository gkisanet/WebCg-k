import { MessageSquare } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";

export type ResourceConversationArticle = {
  id: string;
  kind: string;
  author: string;
  time: string;
  title: string;
  body: string;
};
export function ResourceConversationSurface({
  context,
  threads,
  backLink,
  loading = false,
  error = "",
  actions,
  threadActions,
}: {
  context?: {
    icon: ReactNode;
    pageTitle: string;
    program: string;
    title: string;
    status: ReactNode;
  };
  threads: readonly ResourceConversationArticle[];
  backLink: ReactNode;
  loading?: boolean;
  error?: string;
  actions?: ReactNode;
  threadActions?: (thread: ResourceConversationArticle) => ReactNode;
}) {
  useLocale();
  return (
    <div className="page resource-conversation-page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">{tr("워크스페이스")}</div>
          <h1 tabIndex={-1}>{tr("알림·소통")}</h1>
          <p>{tr("선택한 자료에 연결된 공지와 문의를 확인합니다.")}</p>
        </div>
        <Button asChild variant="outline">
          {backLink}
        </Button>
      </div>
      {context && (
        <div className="panel resource-conversation-context">
          {context.icon}
          <div>
            <span>
              {context.pageTitle} · {context.program}
            </span>
            <h2>{context.title}</h2>
          </div>
          {context.status}
        </div>
      )}
      {actions && <div className="handoff-toolbar">{actions}</div>}
      <div className="resource-threads">
        {loading || error ? (
          <div className="panel empty-state">
            <MessageSquare size={28} />
            <h3 role={error ? "alert" : "status"}>
              {error || tr("연결된 소통을 불러오는 중입니다.")}
            </h3>
          </div>
        ) : threads.length ? (
          threads.map((thread) => (
            <article className="panel resource-thread" key={thread.id}>
              <div>
                <span>{thread.kind}</span>
                <small>
                  {thread.author} · {thread.time}
                </small>
              </div>
              <h2>{thread.title}</h2>
              <p>{thread.body}</p>
              {threadActions?.(thread)}
            </article>
          ))
        ) : (
          <div className="panel empty-state">
            <MessageSquare size={28} />
            <h3>{tr("아직 연결된 대화가 없습니다")}</h3>
            <p>{tr("이 자료의 공지와 문의가 이곳에 표시됩니다.")}</p>
          </div>
        )}
      </div>
    </div>
  );
}
