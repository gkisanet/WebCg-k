import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { Bell, CheckCheck, Plus } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "../../components/ui/button";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../../components/ui/tabs";
import { tr, useLocale } from "../../i18n";
import { RequestError } from "../../services/api";
import { useWorkspaceApi } from "../context";
import { ConnectedGraphicCommunication } from "../graphic-editor/GraphicCommunication";
import { PlayoutNews } from "../playout/PlayoutNews";
import { connectedSearchParams } from "../shell/route-search";
import { DesignTaskList } from "./DesignTaskList";
import { resourceCommunicationTarget } from "./resource-conversation";
import "./handoff.css";
import "../../features/communication/communication.css";

export function HandoffBell({
  onCount,
}: {
  onCount?: (count: number | null) => void;
}) {
  useLocale();
  const api = useWorkspaceApi();
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const allowed = api.allowed();
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    onCount?.(allowed ? count : null);
  }, [onCount, count, allowed]);
  useEffect(() => {
    if (!allowed) return;
    const abort = new AbortController();
    let busy = false;
    let denied = false;
    const refresh = async () => {
      if (busy || denied) return;
      busy = true;
      try {
        const value = await api.request<{
          unread: number;
          designUnread: number;
          sourceUnread: number;
        }>("/communication/unread", { signal: abort.signal });
        if (!abort.signal.aborted && api.session.snapshot() === auth) {
          if (
            ![value.unread, value.designUnread, value.sourceUnread].every(
              (n) => Number.isSafeInteger(n) && n >= 0,
            )
          )
            throw Error("알림 개수를 확인하지 못했습니다.");
          if (value.unread < value.designUnread + value.sourceUnread)
            throw Error("알림 개수를 확인하지 못했습니다.");
          setCount(value.unread);
        }
      } catch (e) {
        if (!abort.signal.aborted) {
          setCount(null);
          if (e instanceof RequestError && e.status === 403) {
            denied = true;
            void api.session.refreshAccess().catch(() => {});
          }
        }
      } finally {
        busy = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 30000);
    const resume = () => {
      denied = false;
      void refresh();
    };
    window.addEventListener("focus", resume);
    return () => {
      abort.abort();
      clearInterval(timer);
      window.removeEventListener("focus", resume);
    };
  }, [api, allowed, auth]);
  return (
    <Button variant="ghost" className="header-notification" asChild>
      <Link
        to="/communication/"
        search={{
          workspace: api.workspace,
          tab: "news",
        }}
        aria-label={tr("알림 열기 · 의뢰·소식{{value0}}", {
          value0: count === null ? tr(" · 확인 필요") : ` · 미확인 ${count}건`,
        })}
      >
        <Bell size={19} />
        {count !== null && count > 0 && (
          <span className="header-notification-count" aria-hidden="true">
            {count > 99 ? "99+" : count}
          </span>
        )}
      </Link>
    </Button>
  );
}
export function ConnectedCommunicationPage() {
  useLocale();
  const api = useWorkspaceApi();
  const identity = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const [compose, setCompose] = useState(false);
  const composerButton = useRef<HTMLButtonElement>(null);
  const inboxKey = JSON.stringify([identity.ownerId, api.workspace]);
  useEffect(() => {
    void inboxKey;
    setCompose(false);
  }, [inboxKey]);
  const search = useLocation({ select: (location) => location.searchStr });
  const tab = ["news", "announcements"].includes(
    connectedSearchParams(search).get("tab") ?? "",
  )
    ? "news"
    : "tasks";
  const navigate = useNavigate();
  const params = connectedSearchParams(search);
  if (
    ["graphics", "grids", "html", "html-graphics"].includes(
      params.get("resourcePage") ?? "",
    )
  ) {
    return (
      <ConnectedGraphicCommunication
        key={`${inboxKey}:${params.get("resourcePage")}:${params.get("resource")}:${params.get("source")}:${params.get("revision")}`}
        target={resourceCommunicationTarget(params)}
      />
    );
  }
  return (
    <section className="page communication-page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">{tr("워크스페이스")}</div>
          <h1>{tr("알림·소통")}</h1>
          <p>
            {tab === "tasks"
              ? tr("처리할 요청과 결과를 확인합니다.")
              : tr("고정 공지와 내 작업의 새 소식을 확인합니다.")}
          </p>
        </div>
        {tab === "news" &&
          api.allowed("draft.read") &&
          (api.allowed("draft.edit") || api.allowed("cuesheet.edit")) && (
            <Button ref={composerButton} onClick={() => setCompose(true)}>
              <Plus size={16} />
              {tr("새 공지")}
            </Button>
          )}
      </div>
      <Tabs
        value={tab}
        onValueChange={(value) =>
          void navigate({
            to: "/communication/",
            search: { workspace: api.workspace, tab: value },
          })
        }
      >
        <TabsList variant="line" asChild>
          <nav className="comm-tabs" aria-label={tr("소통 메뉴")}>
            {(
              [
                ["tasks", "내 할 일"],
                ["news", "소식"],
              ] as const
            ).map(([value, label]) => (
              <TabsTrigger value={value} key={value}>
                {value === "tasks" ? (
                  <CheckCheck size={14} aria-hidden="true" />
                ) : (
                  <Bell size={14} aria-hidden="true" />
                )}
                {label}
              </TabsTrigger>
            ))}
          </nav>
        </TabsList>
        <TabsContent forceMount value="tasks" hidden={tab !== "tasks"}>
          <HandoffInbox
            key={`${inboxKey}:${params.get("resourcePage")}:${params.get("resource")}`}
          />
        </TabsContent>
        {tab === "news" && (
          <TabsContent value="news">
            <PlayoutNews
              key={inboxKey}
              compose={compose}
              closeComposer={() => setCompose(false)}
              onComposerClosed={() =>
                composerButton.current?.focus({ preventScroll: true })
              }
            />
          </TabsContent>
        )}
      </Tabs>
    </section>
  );
}
function HandoffInbox() {
  useLocale();
  return <DesignTaskList />;
}
