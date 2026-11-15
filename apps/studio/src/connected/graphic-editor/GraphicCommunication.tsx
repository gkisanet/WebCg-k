import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import type {
  CommunicationReceipt,
  CommunicationTarget,
} from "@webcg/contracts";
import { ArrowLeft, MessageSquare, Plus, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { ResourceConversationSurface } from "../../features/communication/ResourceConversationSurface";
import { tr, useLocale } from "../../i18n";
import { messageFor, RequestError } from "../../services/api";
import { pageById } from "../../shell/navigation-catalog";
import { ResourceConversationComposer } from "../communication/ResourceConversationComposer";
import { loadCatalogCommunication } from "../communication/resource-conversation";
import { ThreadConversationDetail } from "../communication/ThreadNewsDetail";
import { useWorkspaceApi } from "../context";
import { connectedSearchParams } from "../shell/route-search";
import {
  type GraphicConversationData,
  loadGraphicCommunication,
} from "./graphic-communication";

/** Preserve the promoted resource conversation layout across all three asset kinds. */
export function ConnectedGraphicCommunication({
  target,
}: {
  target: CommunicationTarget | null;
}) {
  useLocale();
  const api = useWorkspaceApi(),
    auth = useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const params = connectedSearchParams(
      useLocation({ select: (l) => l.searchStr }),
    ),
    navigate = useNavigate(),
    selectedId = params.get("item");
  const opener = useRef<HTMLElement | null>(null),
    region = useRef<HTMLDivElement | null>(null);
  const [load, setLoad] = useState<{
    api: typeof api;
    key: string;
    auth: typeof auth;
    value: GraphicConversationData | null;
    loading: boolean;
    error: string;
  } | null>(null);
  const [attempt, retry] = useState(0),
    [composing, setComposing] = useState<"announcement" | "question" | null>(
      null,
    );
  const readable = api.allowed("draft.read"),
    key = target ? JSON.stringify(target) : "";
  const scoped =
      readable && load?.api === api && load.auth === auth && load.key === key
        ? load
        : null,
    current = scoped?.value;
  useEffect(() => {
    void attempt;
    const actual: CommunicationTarget | null = key ? JSON.parse(key) : null;
    if (!readable || !actual) {
      setLoad(null);
      return;
    }
    const abort = new AbortController();
    setLoad((old) => ({
      api,
      key,
      auth,
      value:
        old?.api === api && old.key === key && old.auth === auth
          ? old.value
          : null,
      loading: true,
      error: "",
    }));
    void (
      actual.kind === "graphic"
        ? loadGraphicCommunication(api, actual, abort.signal)
        : loadCatalogCommunication(api, actual, abort.signal)
    )
      .then((value) => {
        if (
          !abort.signal.aborted &&
          api.session.snapshot() === auth &&
          api.allowed("draft.read")
        )
          setLoad({ api, key, auth, value, loading: false, error: "" });
      })
      .catch((reason) => {
        if (!abort.signal.aborted && api.session.snapshot() === auth) {
          setLoad({
            api,
            key,
            auth,
            value: null,
            loading: false,
            error: messageFor(reason),
          });
          if (reason instanceof RequestError && reason.status === 403)
            void api.session.refreshAccess().catch(() => {});
        }
      });
    return () => abort.abort();
  }, [api, key, readable, auth, attempt]);
  useEffect(() => {
    const refresh = () => retry((n) => n + 1);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  const pageId =
      target?.kind === "grid"
        ? "grids"
        : target?.kind === "html"
          ? "html"
          : "graphics",
    page = pageById(pageId);
  const visit = (item?: string) =>
    void navigate({
      to: "/communication/",
      search: { ...Object.fromEntries(params), workspace: api.workspace, item },
      replace: true,
      resetScroll: false,
    });
  const restoreFocus = () => {
    if (opener.current?.isConnected)
      opener.current.focus({ preventScroll: true });
    else
      region.current
        ?.querySelector<HTMLElement>("h1")
        ?.focus({ preventScroll: true });
  };
  const selected = current?.threads.find((t) => t.id === selectedId);
  const refresh = () => retry((n) => n + 1);
  const created = (result: CommunicationReceipt) => {
    setComposing(null);
    refresh();
    visit(result.threadId);
  };
  return (
    <div ref={region}>
      <ResourceConversationSurface
        context={
          current
            ? {
                icon: <page.icon size={22} />,
                pageTitle: page.title,
                program: current.program,
                title: current.title,
                status: (
                  <Badge
                    variant="outline"
                    className={`status ${current.status === "작성 중" ? "neutral" : "positive"}`}
                  >
                    <span className="status-dot" />
                    {current.status}
                  </Badge>
                ),
              }
            : undefined
        }
        threads={current?.articles ?? []}
        loading={
          readable && !!target && !current && (!scoped || scoped.loading)
        }
        error={
          !readable
            ? "이 자료의 소통을 조회할 권한이 없습니다."
            : !target
              ? "이 자료의 소통 주소를 확인할 수 없습니다."
              : scoped?.error
        }
        backLink={
          <Link
            to={page.path}
            search={
              target?.source === "publication"
                ? {
                    workspace: api.workspace,
                    source: "publication",
                    resource: target.id,
                    revision: String(target.revision),
                  }
                : { workspace: api.workspace, item: current?.draftId }
            }
          >
            <ArrowLeft size={15} />
            {tr("자료로 돌아가기")}
          </Link>
        }
        actions={
          <>
            {current && (
              <>
                {current.context.canManage && (
                  <Button
                    disabled={scoped?.loading}
                    onClick={(event) => {
                      opener.current = event.currentTarget;
                      setComposing("announcement");
                    }}
                  >
                    <Plus size={16} />
                    {tr("새 공지")}
                  </Button>
                )}
                <Button
                  variant="outline"
                  disabled={scoped?.loading}
                  onClick={(event) => {
                    opener.current = event.currentTarget;
                    setComposing("question");
                  }}
                >
                  <MessageSquare size={16} />
                  {tr("새 문의")}
                </Button>
              </>
            )}
            <Button
              variant="outline"
              disabled={scoped?.loading}
              onClick={refresh}
            >
              <RefreshCw size={16} />
              {tr("대화 새로고침")}
            </Button>
          </>
        }
        threadActions={(article) => (
          <Button
            variant="outline"
            size="sm"
            onClick={(event) => {
              opener.current = event.currentTarget;
              visit(article.id);
            }}
          >
            {tr("대화 전체 보기")}
          </Button>
        )}
      />
      {composing && current && (
        <ResourceConversationComposer
          key={`${key}:${composing}`}
          kind={composing}
          context={current.context}
          close={() => setComposing(null)}
          created={created}
          reload={refresh}
          onClosed={restoreFocus}
        />
      )}
      <Dialog
        open={!!selectedId}
        onOpenChange={(open) => {
          if (!open) visit();
        }}
      >
        <DialogContent
          className="comm-detail"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            restoreFocus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{selected?.title ?? tr("대화 확인")}</DialogTitle>
            <DialogDescription>
              {tr(
                "이 자료의 공지·문의·답변을 확인합니다. 읽음과 해결은 별도로 저장됩니다.",
              )}
            </DialogDescription>
          </DialogHeader>
          {selected ? (
            <ThreadConversationDetail
              key={selected.id}
              thread={selected}
              onRead={() => window.dispatchEvent(new Event("focus"))}
              onChanged={refresh}
            />
          ) : (
            <p role={scoped?.loading ? "status" : "alert"}>
              {scoped?.loading
                ? tr("대화를 불러오는 중…")
                : scoped?.error ||
                  tr("현재 자료에서 이 글을 확인할 수 없습니다.")}
            </p>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
