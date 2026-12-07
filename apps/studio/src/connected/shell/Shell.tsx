import { Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { jobRoleLabels } from "@webcg/contracts";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  LayoutGrid,
  LogOut,
  PanelLeft,
  RefreshCw,
  Settings2,
} from "lucide-react";
import {
  type CSSProperties,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { UsageGuideButton } from "../../components/UsageGuide";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../../components/ui/sheet";
import { TooltipProvider } from "../../components/ui/tooltip";
import { tr, useLocale } from "../../i18n";
import { type PageDef, pages } from "../../shell/navigation-catalog";
import {
  PageBreadcrumb,
  PageBreadcrumbContext,
  type PageBreadcrumbDetail,
} from "../../shell/PageBreadcrumb";
import { RoleMark, useRoleTheme } from "../../shell/role-theme";
import { WorkSettingsFrame } from "../../shell/WorkSettingsFrame";
import {
  useWorkSettingsSections,
  WorkHeaderTarget,
  WorkNotificationTarget,
  WorkSettingsTarget,
} from "../../shell/work-context";
import { HandoffBell } from "../communication/HandoffInbox";
import { useWorkspaceApi } from "../context";
import { availablePages, defaultPageIds, identityColor } from "./navigation";
import {
  PersonalPreferencesContext,
  usePreferencesState,
} from "./personal-preferences";
import { usageGuideFor } from "./usage-guides";
export function ConnectedShell() {
  useLocale();
  const api = useWorkspaceApi();
  const settingsNavigation = useWorkSettingsSections();
  const settingsOpener = useRef<HTMLButtonElement>(null);
  const state = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const active = api.allowed();
  const membership = state.access?.workspaces.find(
    (w) => w.id === api.workspace,
  );
  const workspaceName = membership?.name ?? api.workspace;
  const roleLabel = jobRoleLabels[membership?.jobRole ?? "other"];
  const available = availablePages(membership);
  const defaults = defaultPageIds(membership);
  const navigate = useNavigate();
  const path = useLocation({ select: (l) => l.pathname });
  const playoutWorking = /^\/playout\/[^/]+\/?$/.test(path);
  const working =
    /^\/live-studio\/?$/.test(path) ||
    /^\/show-builder\/?$/.test(path) ||
    /^\/tools\/ai-cuesheets\/?$/.test(path) ||
    /^\/(?:playout|cuesheets)\/[^/]+\/?$/.test(path) ||
    /^\/(?:graphics|grids|html-graphics)\/[^/]+\/edit\/?$/.test(path);
  const guide = usageGuideFor(path);
  const page = [...pages]
    .sort((a, b) => b.path.length - a.path.length)
    .find((p) => path === p.path.slice(0, -1) || path.startsWith(p.path));
  const preferences = usePreferencesState(api.owner, api.workspace);
  const color = identityColor(membership?.jobRole);
  const roleTheme = membership?.jobRole ?? "other";
  useRoleTheme(roleTheme);
  const {
    theme,
    setTheme,
    menu,
    sidebarHidden,
    setSidebarHidden,
    storageUnavailable,
  } = preferences;
  const [drawer, setDrawer] = useState(false),
    [settings, setSettings] = useState(false);
  const [headerTarget, setHeaderTarget] = useState<HTMLDivElement | null>(null),
    [settingsTarget, setSettingsTarget] = useState<HTMLDivElement | null>(null);
  const [notificationTarget, setNotificationTarget] =
    useState<HTMLDivElement | null>(null);
  const [breadcrumb, setBreadcrumb] = useState<PageBreadcrumbDetail | null>(
    null,
  );
  const [notice, setNotice] = useState("");
  const [accountMenu, setAccountMenu] = useState(false);
  const [workspaceMenu, setWorkspaceMenu] = useState<
    "desktop" | "drawer" | null
  >(null);
  const [unreadCount, setUnreadCount] = useState<number | null>(null);
  const edge = useRef<HTMLButtonElement>(null),
    mobile = useRef<HTMLButtonElement>(null),
    opener = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);
  useEffect(() => () => document.documentElement.classList.remove("dark"), []);
  useEffect(() => {
    document.title = `${breadcrumb?.title ?? page?.title ?? "페이지 없음"} · WebCG Studio`;
  }, [breadcrumb?.title, page?.title]);
  useEffect(() => {
    void path;
    setDrawer(false);
    setSettings(false);
  }, [path]);
  useEffect(() => {
    if (!active) {
      setAccountMenu(false);
      setWorkspaceMenu(null);
      setDrawer(false);
      setSettings(false);
    }
  }, [active]);
  useEffect(() => {
    const media = matchMedia("(min-width: 901px)");
    const close = () => {
      if (media.matches && !working) setDrawer(false);
    };
    media.addEventListener("change", close);
    return () => media.removeEventListener("change", close);
  }, [working]);
  const label = state.accountLabel ?? api.owner;
  const searchParams = { workspace: api.workspace };
  const ordered = available
    .filter(
      (p) =>
        !["preferences", "workspaces", "all-pages"].includes(p.id) &&
        !menu.hidden.includes(p.id) &&
        (defaults.includes(p.id) || menu.favorites.includes(p.id)),
    )
    .sort((a, b) => {
      const ai = menu.order.indexOf(a.id),
        bi = menu.order.indexOf(b.id);
      return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
    });
  const navItem = (p: PageDef) => (
    <Link
      to={p.path}
      search={searchParams}
      key={p.id}
      className="nav-item"
      aria-label={p.title}
      aria-current={page?.id === p.id ? "page" : undefined}
      onClick={() => setDrawer(false)}
    >
      <p.icon size={18} />
      <span>{p.title}</span>
      {p.id === "communication" && unreadCount !== null && unreadCount > 0 && (
        <b className="nav-count">{unreadCount}</b>
      )}
      {page?.id === p.id && <span className="nav-active" />}
    </Link>
  );
  const items = (surface: "desktop" | "drawer") => (
    <>
      {!working && (
        <div className="workspace-switch">
          <DropdownMenu
            open={workspaceMenu === surface && active}
            onOpenChange={(open) => setWorkspaceMenu(open ? surface : null)}
          >
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                className="workspace-button"
                aria-label={tr("작업공간 선택")}
              >
                <span className="workspace-mark">
                  <RoleMark role={roleTheme} />
                </span>
                <span className="workspace-name">
                  <b>{workspaceName}</b>
                  <small>{tr("작업공간")}</small>
                </span>
                <ChevronsUpDown size={14} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-60">
              <DropdownMenuLabel>{tr("작업공간")}</DropdownMenuLabel>
              {state.access?.workspaces
                .filter((w) => w.capabilities.includes("draft.read"))
                .map((w) => (
                  <DropdownMenuItem
                    key={w.id}
                    onSelect={() => {
                      void navigate({
                        to: "/dashboard/",
                        search: { workspace: w.id },
                      });
                      setDrawer(false);
                    }}
                  >
                    <span>{w.name}</span>
                    {w.id === api.workspace && (
                      <Check size={14} className="ml-auto" />
                    )}
                  </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
      <nav aria-label={tr("업무 메뉴")} className="sidebar-nav">
        {ordered.filter((p) => p.group === "워크스페이스").map(navItem)}
        {ordered.some(
          (p) => menu.favorites.includes(p.id) && p.group !== "워크스페이스",
        ) && (
          <div className="nav-group">
            <div className="nav-label">{tr("즐겨찾기")}</div>
            {ordered
              .filter(
                (p) =>
                  menu.favorites.includes(p.id) && p.group !== "워크스페이스",
              )
              .map(navItem)}
          </div>
        )}
        {["제작", "라이브러리", "제작 도구", "운영 관리", "확장"].map(
          (group) => {
            const entries = ordered.filter(
              (p) => p.group === group && !menu.favorites.includes(p.id),
            );
            return (
              entries.length > 0 && (
                <div className="nav-group" key={group}>
                  <div className="nav-label">{tr(group)}</div>
                  {entries.map(navItem)}
                </div>
              )
            );
          },
        )}
      </nav>
      <div className="sidebar-bottom">
        <Link to="/pages/" search={searchParams} className="nav-item">
          <LayoutGrid size={18} />
          <span>{tr("전체 메뉴")}</span>
          <ChevronRight size={14} />
        </Link>
        <Link to="/preferences/" search={searchParams} className="nav-item">
          <Settings2 size={18} />
          <span>{tr("개인 설정")}</span>
        </Link>
        <div className="sidebar-user">
          <span className="avatar" style={{ background: color }}>
            {label.slice(0, 1).toUpperCase()}
          </span>
          <div>
            <b>{label}</b>
            <span>{tr(roleLabel)}</span>
          </div>
        </div>
      </div>
    </>
  );
  return (
    <PersonalPreferencesContext.Provider value={preferences}>
      <TooltipProvider delayDuration={250}>
        <div
          className="app-shell"
          data-layout={working ? "work" : "management"}
          data-sidebar-hidden={working || sidebarHidden}
          style={{ "--identity": color } as CSSProperties}
        >
          <a href="#main-content" className="skip-link">
            {tr("본문으로 건너뛰기")}
          </a>
          <Button
            ref={edge}
            variant="outline"
            size="icon-sm"
            className="desktop-menu sidebar-edge-toggle"
            aria-label={
              working
                ? tr("전체 메뉴 열기")
                : sidebarHidden
                  ? tr("사이드바 펼치기")
                  : tr("사이드바 접기")
            }
            onClick={() => {
              if (working) {
                opener.current = edge.current;
                setDrawer(true);
              } else setSidebarHidden(!sidebarHidden);
            }}
          >
            {working || sidebarHidden ? (
              <ChevronRight size={16} />
            ) : (
              <ChevronLeft size={16} />
            )}
          </Button>
          {!working && (
            <aside
              className="sidebar"
              hidden={sidebarHidden}
              aria-label={tr("사이드바")}
            >
              <Link
                to="/dashboard/"
                search={searchParams}
                className="brand"
                aria-label={tr("WebCG 대시보드")}
              >
                <span className="brand-mark">
                  <span />
                  <span />
                  <span />
                </span>
                <strong>
                  WebCG<span className="brand-version">STUDIO</span>
                </strong>
              </Link>
              {items("desktop")}
            </aside>
          )}
          <div className="app-column">
            <header className="app-header">
              <Button
                ref={mobile}
                variant="ghost"
                size="icon"
                className="mobile-menu"
                aria-label={tr("메뉴 열기")}
                onClick={() => {
                  opener.current = mobile.current;
                  setDrawer(true);
                }}
              >
                <PanelLeft size={18} />
              </Button>
              {working ? (
                <div className="work-header-slot" ref={setHeaderTarget} />
              ) : (
                <PageBreadcrumb
                  workspace={workspaceName}
                  page={page?.title ?? "작업공간"}
                  detail={breadcrumb}
                />
              )}
              <div className="header-tools">
                {working && (
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={tr("작업 설정")}
                    ref={settingsOpener}
                    title={tr("작업 설정")}
                    onClick={() => setSettings(true)}
                  >
                    <Settings2 size={18} />
                  </Button>
                )}
                {guide && (
                  <UsageGuideButton
                    key={guide.id}
                    guide={guide}
                    active={active}
                  />
                )}
                {playoutWorking ? (
                  <div
                    className="work-notification-slot"
                    ref={setNotificationTarget}
                  />
                ) : (
                  <HandoffBell onCount={setUnreadCount} />
                )}
                {!playoutWorking && (
                  <DropdownMenu
                    open={accountMenu && active}
                    onOpenChange={setAccountMenu}
                  >
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="outline"
                        className="person-switch"
                        aria-label={tr("계정 메뉴")}
                      >
                        <span
                          className="avatar small"
                          style={{ background: color }}
                        >
                          {label.slice(0, 1).toUpperCase()}
                        </span>
                        <span>
                          <b>{label}</b>
                          <small>{tr(roleLabel)}</small>
                        </span>
                        <ChevronDown size={14} />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuLabel>{label}</DropdownMenuLabel>
                      <DropdownMenuItem asChild>
                        <Link to="/preferences/" search={searchParams}>
                          <Settings2 size={16} />
                          {tr("개인 설정")}
                        </Link>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onSelect={() => void api.session.retry()}
                      >
                        <RefreshCw size={16} />
                        {tr("권한 새로 확인")}
                      </DropdownMenuItem>
                      <DropdownMenuItem asChild>
                        <Link to="/workspaces/" search={searchParams}>
                          <LayoutGrid size={16} />
                          {tr("작업공간 선택")}
                        </Link>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() =>
                          void api.session
                            .signOut()
                            .catch(() =>
                              setNotice("로그아웃을 다시 시도해 주세요."),
                            )
                        }
                      >
                        <LogOut size={16} />
                        {tr("로그아웃")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            </header>
            {(notice || storageUnavailable) && (
              <p role="status" className="storage-note">
                {notice ||
                  tr(
                    "브라우저 저장을 사용할 수 없어 설정은 현재 화면에서만 유지됩니다.",
                  )}
              </p>
            )}
            <main id="main-content" className="main-content" tabIndex={-1}>
              <PageBreadcrumbContext.Provider value={setBreadcrumb}>
                <WorkHeaderTarget.Provider value={headerTarget}>
                  <WorkNotificationTarget.Provider value={notificationTarget}>
                    <WorkSettingsTarget.Provider
                      value={{
                        target: settingsTarget,
                        open: settings,
                        ...settingsNavigation,
                      }}
                    >
                      {!active ||
                      !page ||
                      available.some((p) => p.id === page.id) ? (
                        <Outlet />
                      ) : (
                        <section className="page">
                          <div className="page-heading">
                            <h1>{page.title}</h1>
                          </div>
                          <p role="alert">
                            {tr("이 페이지에 접근할 권한이 없습니다.")}
                          </p>
                          <Link to="/dashboard/" search={searchParams}>
                            {tr("대시보드로 돌아가기")}
                          </Link>
                        </section>
                      )}
                    </WorkSettingsTarget.Provider>
                  </WorkNotificationTarget.Provider>
                </WorkHeaderTarget.Provider>
              </PageBreadcrumbContext.Provider>
            </main>
            {!working && (
              <footer className="app-footer">
                <span>
                  <span className="footer-dot" />
                  {workspaceName}
                  <span className="footer-divider">/</span>
                  {tr(roleLabel)}
                  {tr(" 화면")}
                </span>
                <span>{tr("서버 연결")}</span>
              </footer>
            )}
          </div>
          <Sheet open={drawer && active} onOpenChange={setDrawer}>
            <SheetContent
              side="left"
              className="mobile-sidebar"
              onCloseAutoFocus={(e) => {
                e.preventDefault();
                if (opener.current?.getClientRects().length)
                  opener.current.focus();
                else if (mobile.current?.getClientRects().length)
                  mobile.current.focus();
                else edge.current?.focus();
              }}
            >
              <SheetHeader>
                <SheetTitle>WebCG</SheetTitle>
                <SheetDescription>{tr("작업공간 메뉴")}</SheetDescription>
              </SheetHeader>
              {items("drawer")}
            </SheetContent>
          </Sheet>
          <Dialog
            open={settings && working && active}
            onOpenChange={setSettings}
          >
            <DialogContent
              className="work-settings-dialog"
              onCloseAutoFocus={(event) => {
                if (settingsOpener.current?.isConnected) {
                  event.preventDefault();
                  settingsOpener.current.focus();
                }
              }}
            >
              <DialogHeader>
                <DialogTitle>
                  {working ? tr("작업 설정") : tr("화면 설정")}
                </DialogTitle>
                <DialogDescription>
                  {tr(
                    "분류를 선택해 현재 작업을 설정합니다. 변경하면 바로 반영됩니다.",
                  )}
                </DialogDescription>
              </DialogHeader>
              <WorkSettingsFrame
                {...settingsNavigation}
                onTarget={setSettingsTarget}
                theme={theme}
                setTheme={setTheme}
                personalPreferences={
                  <>
                    <p>
                      {tr("화면과 편집기의 기본값은 개인설정에서 관리합니다.")}
                    </p>
                    <Button asChild variant="outline">
                      <Link
                        to="/preferences"
                        search={{
                          workspace: api.workspace,
                          section: playoutWorking ? "playout" : "display",
                        }}
                        onClick={() => setSettings(false)}
                      >
                        {tr("개인설정 열기")}
                      </Link>
                    </Button>
                  </>
                }
              />
            </DialogContent>
          </Dialog>
        </div>
      </TooltipProvider>
    </PersonalPreferencesContext.Provider>
  );
}
