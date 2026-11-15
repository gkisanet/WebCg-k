import { Link } from "@tanstack/react-router";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Eye,
  EyeOff,
  Moon,
  Search,
  SearchX,
  Star,
  Sun,
} from "lucide-react";
import { useState } from "react";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { tr, useLocale } from "../i18n";
import { LanguageSelect } from "../i18n/LanguageSelect";
import {
  laterPages,
  type MenuPreferences,
  moveNavigationPreference,
  type PageDef,
} from "./navigation-catalog";

export type NavigationHref = (path: string) => {
  to: string;
  search?: Record<string, string>;
};
export type NavigationPageProps = {
  name: string;
  roleLabel: string;
  available: PageDef[];
  defaultIds: string[];
  menu: MenuPreferences;
  setMenu: (menu: MenuPreferences) => void;
  href: NavigationHref;
};
export type NavigationPreferencesProps = NavigationPageProps & {
  theme: "light" | "dark";
  setTheme: (theme: "light" | "dark") => void;
  /** Identity color fixed by the person's role; shown, not chosen. */
  identity: string;
  reset: () => void;
  embedded?: boolean;
};

/** Reviewed directory and preferences layouts. Their adapter owns identity,
 * authorization, persistence and route context. */
export function NavigationPageMap({
  name,
  roleLabel,
  available: permitted,
  defaultIds,
  menu,
  setMenu,
  href,
}: NavigationPageProps) {
  useLocale();
  const [query, setQuery] = useState("");
  const available = permitted.filter((p) => p.id !== "all-pages");
  const normalizedQuery = query.trim().toLowerCase();
  const filtered = available.filter((p) =>
    `${p.title} ${p.group} ${tr(p.group)}`
      .toLowerCase()
      .includes(normalizedQuery),
  );
  const futureParents = [
    "cuesheets",
    "newsroom",
    "graphics",
    "html",
    "grids",
    "bundles",
    "whiteboards",
    "playout",
    "playout",
    "marketplace",
    "data-products",
    "installations",
    "mobile",
    "workspaces",
  ];
  const toggle = (id: string) =>
    setMenu({
      ...menu,
      favorites: menu.favorites.includes(id)
        ? menu.favorites.filter((v) => v !== id)
        : [...menu.favorites, id],
      hidden: menu.hidden.filter((v) => v !== id),
    });
  return (
    <div className="page page-map">
      <div className="page-heading">
        <div>
          <div className="eyebrow">{tr("워크스페이스")}</div>
          <h1>
            {tr("전체 메뉴")}
            <span className="title-count">{available.length}</span>
          </h1>
          <p>
            {tr("{{value0}}님의 {{value1}} 업무에 연결된 페이지입니다.", {
              value0: name,
              value1: roleLabel,
            })}
          </p>
        </div>
        <Button asChild variant="outline">
          <Link {...href("/preferences/")}>
            {tr("메뉴 설정")}
            <SettingsIcon />
          </Link>
        </Button>
      </div>
      <div className="directory-search search-field">
        <Search size={16} />
        <Input
          aria-label={tr("전체 메뉴 검색")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={tr("이름이나 업무로 메뉴 찾기")}
        />
      </div>
      {[
        "워크스페이스",
        "제작",
        "라이브러리",
        "제작 도구",
        "운영 관리",
        "확장",
      ].map((group) => {
        const entries = filtered.filter((p) => p.group === group);
        return (
          entries.length > 0 && (
            <section className="directory-section" key={group}>
              <h2>
                {tr(group)}
                <span>{entries.length}</span>
              </h2>
              <div className="directory-grid">
                {entries.map((p) => (
                  <div className="directory-card" key={p.id}>
                    <Link {...href(p.path)}>
                      <span className="directory-icon">
                        <p.icon size={21} />
                      </span>
                      <div>
                        <strong>{p.title}</strong>
                        <p>{p.description}</p>
                        <small>
                          {defaultIds.includes(p.id) &&
                          !menu.hidden.includes(p.id)
                            ? tr("기본 메뉴")
                            : tr("전체 메뉴에서 접근")}
                        </small>
                      </div>
                      <ArrowUpRight size={15} />
                    </Link>
                    {![
                      "preferences",
                      "workspaces",
                      "dashboard",
                      "communication",
                    ].includes(p.id) && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={tr("{{value0}} 즐겨찾기", {
                          value0: p.title,
                        })}
                        aria-pressed={menu.favorites.includes(p.id)}
                        onClick={() => toggle(p.id)}
                      >
                        <Star
                          size={15}
                          fill={
                            menu.favorites.includes(p.id)
                              ? "currentColor"
                              : "none"
                          }
                        />
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )
        );
      })}
      {filtered.length === 0 && <NavigationEmpty reset={() => setQuery("")} />}
      <details className="later-pages">
        <summary>{tr("다음 단계의 상세·편집 화면")}</summary>
        <div>
          {laterPages
            .filter((_, i) =>
              available.some(
                (page) => page.id === (futureParents[i] ?? "dashboard"),
              ),
            )
            .map(([id, name]) => (
              <span key={id}>
                <small>{id}</small>
                {name}
              </span>
            ))}
        </div>
      </details>
    </div>
  );
}
function SettingsIcon() {
  useLocale();
  return <ArrowUpRight size={15} />;
}

export function NavigationPreferences({
  name,
  roleLabel,
  available,
  defaultIds,
  menu,
  setMenu,
  href,
  theme,
  setTheme,
  identity,
  reset,
  embedded = false,
}: NavigationPreferencesProps) {
  useLocale();
  const candidates = available.filter(
    (p) =>
      ![
        "dashboard",
        "communication",
        "preferences",
        "workspaces",
        "all-pages",
      ].includes(p.id),
  );
  const groups = ["제작", "라이브러리", "제작 도구", "운영 관리", "확장"];
  const ordered = [...candidates].sort(
    (a, b) =>
      groups.indexOf(a.group) - groups.indexOf(b.group) ||
      (menu.order.indexOf(a.id) < 0 ? 999 : menu.order.indexOf(a.id)) -
        (menu.order.indexOf(b.id) < 0 ? 999 : menu.order.indexOf(b.id)),
  );
  const toggle = (kind: "hidden" | "favorites", id: string) =>
    setMenu({
      ...menu,
      [kind]: menu[kind].includes(id)
        ? menu[kind].filter((v) => v !== id)
        : [...menu[kind], id],
      ...(kind === "favorites"
        ? { hidden: menu.hidden.filter((v) => v !== id) }
        : {}),
    });
  function move(index: number, direction: 1 | -1) {
    const next = moveNavigationPreference(menu, ordered, index, direction);
    if (next !== menu) setMenu(next);
  }
  return (
    <div
      className={embedded ? "preferences-embedded" : "page preferences-page"}
    >
      {!embedded && (
        <div className="page-heading">
          <div>
            <div className="eyebrow">{tr("워크스페이스")}</div>
            <h1>{tr("개인 설정")}</h1>
            <p>
              {tr("{{value0}}님의 화면과 메뉴를 구성합니다.", { value0: name })}
            </p>
          </div>
          <Button variant="outline" onClick={reset}>
            {tr("기본값 복원")}
          </Button>
        </div>
      )}
      {embedded && (
        <div>
          <Button variant="ghost" size="sm" onClick={reset}>
            {tr("화면·메뉴 기본값 복원")}
          </Button>
        </div>
      )}
      <section className="panel settings-section">
        <div>
          <h2>{tr("표시 언어")}</h2>
          <p>{tr("메뉴와 안내에 사용할 언어를 선택합니다.")}</p>
        </div>
        <LanguageSelect />
      </section>
      <section className="panel settings-section">
        <div>
          <h2>{tr("화면 테마")}</h2>
          <p>{tr("화면 밝기를 선택합니다.")}</p>
        </div>
        <div className="theme-options">
          <Button
            variant="outline"
            aria-pressed={theme === "light"}
            onClick={() => setTheme("light")}
          >
            <Sun size={17} />
            {tr("밝게")}
          </Button>
          <Button
            variant="outline"
            aria-pressed={theme === "dark"}
            onClick={() => setTheme("dark")}
          >
            <Moon size={17} />
            {tr("어둡게")}
          </Button>
        </div>
        <p className="identity-note">
          <span
            className="identity-swatch"
            style={{ background: identity }}
            aria-hidden="true"
          />
          {tr("사용자 식별색은 ")}
          {tr(roleLabel)}
          {tr(" 직종에 맞춰 정해집니다.")}
        </p>
      </section>
      <section className="panel menu-settings">
        <div className="section-heading">
          <div>
            <h2>{tr("나의 사이드바")}</h2>
            <p>
              {tr(
                "즐겨찾기는 메뉴 위쪽에 표시됩니다. 같은 그룹 안에서 순서를 바꾸고, 숨긴 메뉴는 전체 메뉴에서 다시 열 수 있습니다.",
              )}
            </p>
          </div>
          <Link {...href("/pages/")} className="quiet-link">
            {tr("전체 메뉴")}
            <ArrowUpRight size={14} />
          </Link>
        </div>
        {ordered.map((p, i) => {
          const shown =
            !menu.hidden.includes(p.id) &&
            (defaultIds.includes(p.id) || menu.favorites.includes(p.id));
          return (
            <div className="menu-setting-row" key={p.id}>
              <p.icon size={18} />
              <div>
                <strong>{p.title}</strong>
                <small>
                  {tr(p.group)} ·{" "}
                  {shown ? tr("사이드바 표시") : tr("전체 메뉴에서 접근")}
                </small>
              </div>
              <Button
                variant="ghost"
                size="icon"
                aria-label={tr("{{value0}} 즐겨찾기", { value0: p.title })}
                aria-pressed={menu.favorites.includes(p.id)}
                onClick={() => toggle("favorites", p.id)}
              >
                <Star
                  size={16}
                  fill={menu.favorites.includes(p.id) ? "currentColor" : "none"}
                />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`${p.title} ${shown ? "숨기기" : "표시하기"}`}
                onClick={() => {
                  if (shown) toggle("hidden", p.id);
                  else
                    setMenu({
                      ...menu,
                      hidden: menu.hidden.filter((v) => v !== p.id),
                      favorites:
                        defaultIds.includes(p.id) ||
                        menu.favorites.includes(p.id)
                          ? menu.favorites
                          : [...menu.favorites, p.id],
                    });
                }}
              >
                {shown ? <Eye size={16} /> : <EyeOff size={16} />}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={tr("{{value0}} 위로", { value0: p.title })}
                disabled={ordered[i - 1]?.group !== p.group}
                onClick={() => move(i, -1)}
              >
                <ArrowUp size={15} />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={tr("{{value0}} 아래로", { value0: p.title })}
                disabled={ordered[i + 1]?.group !== p.group}
                onClick={() => move(i, 1)}
              >
                <ArrowDown size={15} />
              </Button>
            </div>
          );
        })}
      </section>
      {!embedded && (
        <p className="settings-footnote">
          {tr(
            "이 브라우저에 자동으로 기억합니다. 테마는 사용자별, 메뉴는 사용자·작업공간별로 적용됩니다.",
          )}
        </p>
      )}
    </div>
  );
}

function NavigationEmpty({ reset }: { reset: () => void }) {
  useLocale();
  return (
    <div className="empty-state">
      <SearchX size={28} strokeWidth={1.3} />
      <h3>{tr("검색 결과가 없습니다")}</h3>
      <p>{tr("다른 검색어나 필터를 사용해 보세요.")}</p>
      <Button variant="outline" onClick={reset}>
        {tr("필터 초기화")}
      </Button>
    </div>
  );
}
