import { Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import {
  Bell,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  CircleHelp,
  LayoutGrid,
  PanelLeft,
  Settings2,
  Star,
  Users,
} from "lucide-react";
import {
  type CSSProperties,
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useRef,
  useState,
} from "react";
import { UsageGuideButton } from "../components/UsageGuide";
import { PageLink } from "../components/ui";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../components/ui/sheet";
import { TooltipProvider } from "../components/ui/tooltip";
import { usageGuideFor } from "../connected/shell/usage-guides";
import { useCommunication } from "../features/communication/communication";
import { tr, useLocale } from "../i18n";
import {
  allowed,
  defaultMenu,
  pages,
  people,
  roleNames,
  workspaces,
} from "../model";
import { useMock } from "../state";
import {
  PageBreadcrumb,
  PageBreadcrumbContext,
  type PageBreadcrumbDetail,
} from "./PageBreadcrumb";
import { RoleMark, referenceRoleThemes, useRoleTheme } from "./role-theme";
import { WorkHeaderTarget } from "./WorkHeader";
import { WorkSettingsDialog, WorkSettingsTarget } from "./WorkSettings";
import {
  useWorkSettingsSections,
  WorkNotificationTarget,
} from "./work-context";

const ResourceCreationDialog = lazy(() =>
  import("../features/library/ResourceCreationDialog").then((module) => ({
    default: module.ResourceCreationDialog,
  })),
);

export function ManagementLayout() {
  useLocale();
  return <Shell />;
}

export function WorkLayout() {
  useLocale();
  return <Shell layout="work" />;
}

export function Shell({
  layout = "management",
  children,
}: {
  layout?: "management" | "work";
  children?: ReactNode;
}) {
  useLocale();
  const working = layout === "work";
  const {
    person,
    workspace,
    selectPerson,
    selectWorkspace,
    color,
    menu,
    sidebarHidden,
    setSidebarHidden,
    storageUnavailable,
  } = useMock();
  const roleTheme = referenceRoleThemes[person.roles[0] ?? "production"];
  useRoleTheme(roleTheme);
  const { unread: unreadCount } = useCommunication();
  const creation = useLocation({
    select: (l) => new URLSearchParams(l.searchStr).get("create"),
  });
  const pathname = useLocation({ select: (l) => l.pathname });
  const playoutWorking = working && /^\/playout\/[^/]+\/?$/.test(pathname);
  const [notificationTarget, setNotificationTarget] =
    useState<HTMLDivElement | null>(null);
  const guide = usageGuideFor(pathname);
  const navigate = useNavigate();
  const page = pages.find(
    (p) =>
      p.path === pathname ||
      p.path.slice(0, -1) === pathname ||
      (["programs", "graphics", "cuesheets", "grids", "html"].includes(p.id) &&
        pathname.startsWith(p.path)),
  );
  const [drawer, setDrawer] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [workHeader, setWorkHeader] = useState<HTMLDivElement | null>(null);
  const [breadcrumb, setBreadcrumb] = useState<PageBreadcrumbDetail | null>(
    null,
  );
  const [workSettingsOpen, setWorkSettingsOpen] = useState(false);
  const settingsNavigation = useWorkSettingsSections();
  const [workSettingsTarget, setWorkSettingsTarget] =
    useState<HTMLDivElement | null>(null);
  const mobileButton = useRef<HTMLButtonElement>(null);
  const edgeButton = useRef<HTMLButtonElement>(null);
  const drawerOpener = useRef<HTMLButtonElement | null>(null);
  const drawerPath = useRef(pathname);
  const helpOpener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    document.title = `${breadcrumb?.title ?? page?.title ?? "페이지 없음"} · WebCG 목업`;
  }, [breadcrumb?.title, page?.title]);
  useEffect(() => {
    if (drawerPath.current !== pathname) {
      drawerPath.current = pathname;
      setDrawer(false);
      setWorkSettingsOpen(false);
    }
  }, [pathname]);
  useEffect(() => {
    const media = matchMedia("(min-width: 901px)");
    const close = () => {
      if (media.matches && !working) setDrawer(false);
    };
    media.addEventListener("change", close);
    return () => media.removeEventListener("change", close);
  }, [working]);
  const visible = pages.filter(
    (p) =>
      !["preferences", "workspaces", "all-pages"].includes(p.id) &&
      allowed(p, person) &&
      !menu.hidden.includes(p.id) &&
      (defaultMenu(p, person) || menu.favorites.includes(p.id)),
  );
  const ordered = [...visible].sort((a, b) => {
    const ai = menu.order.indexOf(a.id);
    const bi = menu.order.indexOf(b.id);
    return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
  });
  const favorites = ordered.filter((p) => menu.favorites.includes(p.id));
  function navItem(p: (typeof pages)[number]) {
    const active = page?.id === p.id;
    return (
      <Link
        key={p.id}
        to={p.path}
        className="nav-item"
        aria-label={p.title}
        aria-current={active ? "page" : undefined}
        onClick={() => setDrawer(false)}
      >
        <p.icon size={18} />
        <span>{p.title}</span>
        {p.id === "communication" && unreadCount > 0 && (
          <b className="nav-count">{unreadCount}</b>
        )}
        {active && <span className="nav-active" />}
      </Link>
    );
  }
  function workspacePicker() {
    return (
      <div className="workspace-switch">
        <DropdownMenu>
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
                <b>{workspace.name}</b>
                <small>{workspace.short}</small>
              </span>
              <ChevronsUpDown size={14} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-60">
            <DropdownMenuLabel>{tr("예시 작업공간")}</DropdownMenuLabel>
            {workspaces.map((w) => (
              <DropdownMenuItem
                key={w.id}
                onSelect={() => {
                  selectWorkspace(w.id);
                  setDrawer(false);
                }}
              >
                <span>{w.name}</span>
                {w.id === workspace.id && (
                  <Check size={14} className="ml-auto" />
                )}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  }
  function navigation() {
    return (
      <>
        {!working && workspacePicker()}
        <nav aria-label={tr("업무 메뉴")} className="sidebar-nav">
          {ordered
            .filter((p) => p.group === "워크스페이스")
            .map((p) => navItem(p))}
          {favorites.length > 0 && (
            <div className="nav-group">
              <div className="nav-label">{tr("즐겨찾기")}</div>
              {favorites
                .filter((p) => p.group !== "워크스페이스")
                .map((p) => navItem(p))}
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
                    {entries.map((p) => navItem(p))}
                  </div>
                )
              );
            },
          )}
        </nav>
        <div className="sidebar-bottom">
          <PageLink id="all-pages" className="nav-item">
            <LayoutGrid size={18} />
            <span>{tr("전체 메뉴")}</span>
            <ChevronRight size={14} />
          </PageLink>
          <PageLink id="preferences" className="nav-item">
            <Settings2 size={18} />
            <span>{tr("개인 설정")}</span>
          </PageLink>
          <div className="sidebar-user">
            <span className="avatar" style={{ background: color }}>
              {person.initials}
            </span>
            <div>
              <b>{person.name}</b>
              <span>
                {person.roles.map((r) => tr(roleNames[r])).join(" · ")}
              </span>
            </div>
            <span className="presence-dot" />
          </div>
        </div>
      </>
    );
  }
  return (
    <TooltipProvider delayDuration={250}>
      <div
        className="app-shell"
        style={{ "--identity": color } as CSSProperties}
        data-layout={layout}
        data-sidebar-hidden={working || sidebarHidden}
      >
        <a href="#main-content" className="skip-link">
          {tr("본문으로 건너뛰기")}
        </a>
        <Button
          ref={edgeButton}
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
          title={
            working
              ? tr("전체 메뉴 열기")
              : sidebarHidden
                ? tr("사이드바 펼치기")
                : tr("사이드바 접기")
          }
          aria-expanded={working ? drawer : !sidebarHidden}
          aria-controls={working ? "workspace-menu" : "desktop-sidebar"}
          aria-haspopup={working ? "dialog" : undefined}
          onClick={() => {
            if (working) {
              drawerOpener.current = edgeButton.current;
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
            id="desktop-sidebar"
            className="sidebar"
            aria-label={tr("사이드바")}
            hidden={sidebarHidden}
          >
            <Link
              to="/dashboard/"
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
            {navigation()}
          </aside>
        )}
        <div className="app-column">
          <header className="app-header">
            <Button
              ref={mobileButton}
              variant="ghost"
              size="icon"
              className="mobile-menu"
              aria-label={tr("메뉴 열기")}
              aria-expanded={drawer}
              aria-controls="workspace-menu"
              aria-haspopup="dialog"
              onClick={() => {
                drawerOpener.current = mobileButton.current;
                setDrawer(true);
              }}
            >
              <PanelLeft size={18} />
            </Button>
            {working ? (
              <div className="work-header-slot" ref={setWorkHeader}>
                <Link className="work-header-home" to="/dashboard/">
                  {tr("대시보드")}
                </Link>
              </div>
            ) : (
              <PageBreadcrumb
                workspace={workspace.name}
                page={page?.title ?? "페이지 없음"}
                detail={breadcrumb}
              />
            )}
            <div className="header-tools">
              <span className="mock-badge">{tr("목업")}</span>
              {working && (
                <WorkSettingsDialog
                  open={workSettingsOpen}
                  onOpenChange={setWorkSettingsOpen}
                  onTarget={setWorkSettingsTarget}
                  navigation={settingsNavigation}
                />
              )}
              {guide ? (
                <UsageGuideButton key={guide.id} guide={guide} />
              ) : working ? (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={tr("화면 검토 안내")}
                  title={tr("화면 검토 안내")}
                  onClick={(event) => {
                    helpOpener.current = event.currentTarget;
                    setHelpOpen(true);
                  }}
                >
                  <CircleHelp size={17} />
                </Button>
              ) : null}
              {playoutWorking ? (
                <div
                  className="work-notification-slot"
                  ref={setNotificationTarget}
                />
              ) : (
                <Link
                  to="/communication/"
                  search={{ tab: "news" }}
                  className="header-bell"
                >
                  <Bell size={19} />
                  <span className="sr-only">{tr("알림 열기")}</span>
                  {unreadCount > 0 && <i />}
                </Link>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    className="person-switch"
                    aria-label={tr("예시 사용자 전환")}
                  >
                    <span
                      className="avatar small"
                      style={{ background: color }}
                    >
                      {person.initials.slice(0, 1)}
                    </span>
                    <span>
                      <b>{person.name}</b>
                      <small>
                        {person.roles.map((r) => tr(roleNames[r])).join(" · ")}
                      </small>
                    </span>
                    <ChevronDown size={14} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                  <DropdownMenuLabel>
                    {tr("예시 사용자 전환")}
                  </DropdownMenuLabel>
                  <div className="menu-caption">
                    {tr("역할에 따른 홈과 메뉴를 비교합니다.")}
                  </div>
                  <DropdownMenuSeparator />
                  {people.map((p) => (
                    <DropdownMenuItem
                      key={p.id}
                      onSelect={() => {
                        selectPerson(p.id);
                        void navigate({ to: "/dashboard/" });
                      }}
                    >
                      <span
                        className="avatar small"
                        style={{ background: p.color }}
                      >
                        {p.initials.slice(0, 1)}
                      </span>
                      <span className="person-option">
                        <b>{p.name}</b>
                        <small>
                          {p.roles.map((r) => tr(roleNames[r])).join(" · ")}
                        </small>
                      </span>
                      {p.id === person.id && <Check size={14} />}
                    </DropdownMenuItem>
                  ))}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => void navigate({ to: "/preferences/" })}
                  >
                    <Settings2 size={16} />
                    {tr("개인 설정")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </header>
          {storageUnavailable && (
            <div className="storage-note" role="status">
              {tr(
                "브라우저 저장을 사용할 수 없어 설정은 현재 화면에서만 유지됩니다.",
              )}
            </div>
          )}
          <main id="main-content" className="main-content" tabIndex={-1}>
            <PageBreadcrumbContext.Provider value={setBreadcrumb}>
              <WorkHeaderTarget.Provider value={workHeader}>
                <WorkNotificationTarget.Provider value={notificationTarget}>
                  <WorkSettingsTarget.Provider
                    value={{
                      target: workSettingsTarget,
                      open: workSettingsOpen,
                      ...settingsNavigation,
                    }}
                  >
                    {children ?? <Outlet />}
                  </WorkSettingsTarget.Provider>
                </WorkNotificationTarget.Provider>
              </WorkHeaderTarget.Provider>
            </PageBreadcrumbContext.Provider>
            {creation && (
              <Suspense fallback={null}>
                <ResourceCreationDialog />
              </Suspense>
            )}
          </main>
          {!working && (
            <footer className="app-footer">
              <span>
                <span className="footer-dot" />
                {workspace.name}
                <span className="footer-divider">/</span>
                {person.roles.map((r) => tr(roleNames[r])).join(" · ")}
                {tr(" 화면")}
              </span>
              <button
                type="button"
                onClick={(event) => {
                  helpOpener.current = event.currentTarget;
                  setHelpOpen(true);
                }}
              >
                <CircleHelp size={13} />
                {tr("화면 검토 안내")}
              </button>
            </footer>
          )}
        </div>
        <Sheet open={drawer} onOpenChange={setDrawer}>
          <SheetContent
            side="left"
            id="workspace-menu"
            className="mobile-sidebar"
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              const opener = drawerOpener.current;
              if (opener?.getClientRects().length) opener.focus();
              else if (mobileButton.current?.getClientRects().length)
                mobileButton.current.focus();
              else edgeButton.current?.focus();
            }}
          >
            <SheetHeader>
              <SheetTitle>WebCG</SheetTitle>
              <SheetDescription>{tr("작업공간 메뉴")}</SheetDescription>
            </SheetHeader>
            {navigation()}
          </SheetContent>
        </Sheet>
        <Dialog open={helpOpen} onOpenChange={setHelpOpen}>
          <DialogContent
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (
                helpOpener.current?.isConnected &&
                helpOpener.current.getClientRects().length
              )
                helpOpener.current.focus();
            }}
          >
            <DialogHeader>
              <DialogTitle>{tr("사용자별 화면 검토")}</DialogTitle>
              <DialogDescription>
                {tr("대시보드·목록·작업 화면")}
              </DialogDescription>
            </DialogHeader>
            <div className="help-copy">
              <p>
                <Users size={18} />
                {tr("오른쪽 위에서 예시 사용자를 바꿔 홈과 메뉴를 비교하세요.")}
              </p>
              <p>
                <LayoutGrid size={18} />
                {tr("전체 메뉴에서 목록·관리 페이지를 살펴볼 수 있습니다.")}
              </p>
              <p>
                <Star size={18} />
                {tr("개인 설정에서 즐겨찾기·메뉴 숨김·순서를 변경하세요.")}
              </p>
              <p>
                {tr(
                  "화면에 표시된 인물·방송·장비·알림은 예시입니다. 실제 인증·저장·송출은 연결하지 않았습니다. 프로그램의 디자인 테마와 그래픽 연결, 큐시트 섹션·문구, 그리드 편집을 검토할 수 있습니다. 작성한 내용은 현재 목업 세션에만 보관됩니다.",
                )}
              </p>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </TooltipProvider>
  );
}
