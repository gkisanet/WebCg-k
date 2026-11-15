import {
  Link,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { ArrowUpRight, RotateCcw } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { useTranslator } from "../../i18n";
import { usePageBreadcrumb } from "../../shell/PageBreadcrumb";
import {
  cssFamily,
  faceName,
  fontFile,
  type SpecimenFamily,
} from "./font-library-data";
import "./font-library.css";

type Settings = {
  query: string;
  category: string;
  text: string;
  size: number;
  background: "light" | "dark" | "checker";
};
const defaults: Settings = {
  query: "",
  category: "all",
  text: "우리의 일상, 새로운 이야기 0123456789",
  size: 40,
  background: "light",
};
const sessions = new Map<string, Settings>();
type ListReturn = {
  scope: string;
  href: string;
  index: number;
  cardId: string;
  x: number;
  y: number;
  settings: Settings;
};
const fontRouteId = (family: SpecimenFamily) =>
  family.id.startsWith("registered-") ? family.id.slice(11) : family.id;
const fontHash = (family: SpecimenFamily) =>
  new URLSearchParams({ font: fontRouteId(family) }).toString();
export function FontLibrarySurface({
  sessionKey: key,
  families,
  load,
  faceActions,
  rights,
  registered,
  headingActions,
  listNavigation,
  listHref = "/fonts/",
  notice,
  description,
  faceStyle,
  faceDescription,
}: {
  headingActions?: ReactNode;
  listNavigation?: ReactNode;
  listHref?: string;
  notice?: string;
  description?: string;
  faceStyle?: (family: SpecimenFamily, weight: number) => "normal" | "italic";
  faceDescription?: (family: SpecimenFamily, weight: number) => string;
  sessionKey: string;
  families: SpecimenFamily[];
  load: (
    family: SpecimenFamily,
    weight: number,
    retry: boolean,
  ) => Promise<unknown>;
  faceActions?: (family: SpecimenFamily, weight: number) => ReactNode;
  rights?: (family: SpecimenFamily) => ReactNode;
  registered?: (family: SpecimenFamily, weight: number) => boolean;
}) {
  const tr = useTranslator();
  const location = useLocation();
  const navigate = useNavigate();
  const router = useRouter();
  const listAddress = location.pathname + location.searchStr;
  const selectedId = new URLSearchParams(
    new URL(location.href, window.location.origin).hash.slice(1),
  ).get("font");
  const storedReturn = (
    location.state as typeof location.state & { fontLibraryReturn?: ListReturn }
  ).fontLibraryReturn;
  const listReturn =
    storedReturn?.scope === key && storedReturn.href === listAddress
      ? storedReturn
      : undefined;
  const [settings, setSettings] = useState(
    () => sessions.get(key) ?? listReturn?.settings ?? defaults,
  );
  const [status, setStatus] = useState<Record<string, "ready" | "error">>({});
  const [attempt, setAttempt] = useState(0);
  const root = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const selected = families.find(
    (family) => fontRouteId(family) === selectedId,
  );
  const returnPosition = useRef<ListReturn | undefined>(listReturn);
  const previousSelection = useRef<string | null>(null);
  const filtered = families.filter(
    (family) =>
      `${family.name} ${family.category}`
        .toLowerCase()
        .includes(settings.query.trim().toLowerCase()) &&
      (settings.category === "all" || settings.category === family.category),
  );
  const patch = (value: Partial<Settings>) =>
    setSettings((old) => ({ ...old, ...value }));
  useEffect(() => {
    sessions.set(key, settings);
  }, [key, settings]);
  useEffect(() => {
    let live = true;
    setStatus({});
    for (const family of families)
      for (const weight of family.weights) {
        const file = fontFile(family, weight);
        void load(family, weight, attempt > 0).then(
          () => {
            if (live) setStatus((old) => ({ ...old, [file]: "ready" }));
          },
          () => {
            if (live) setStatus((old) => ({ ...old, [file]: "error" }));
          },
        );
      }
    return () => {
      live = false;
    };
  }, [families, load, attempt]);
  useLayoutEffect(() => {
    const wasSelected = previousSelection.current;
    previousSelection.current = selectedId;
    if (selectedId && listReturn) returnPosition.current = listReturn;
    let frame = 0;
    const schedule = (work: () => void) => {
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(work);
      });
    };
    if (selectedId) {
      schedule(() => {
        root.current?.scrollIntoView({ block: "start" });
        heading.current?.focus({ preventScroll: true });
      });
    } else if (wasSelected) {
      const saved = returnPosition.current;
      schedule(() => {
        if (saved) {
          Array.from(
            root.current?.querySelectorAll<HTMLElement>("[data-font-family]") ??
              [],
          )
            .find((card) => card.dataset.fontFamily === saved.cardId)
            ?.focus({ preventScroll: true });
          window.scrollTo(saved.x, saved.y);
        } else {
          root.current?.scrollIntoView({ block: "start" });
          listHeading.current?.focus({ preventScroll: true });
        }
      });
    }
    return () => cancelAnimationFrame(frame);
  }, [selectedId, listReturn]);
  const close = useCallback(() => {
    if (listReturn && location.state.__TSR_index === listReturn.index + 1)
      router.history.back();
    else
      void navigate({
        to: ".",
        search: true,
        hash: "",
        replace: true,
        resetScroll: false,
        hashScrollIntoView: false,
      });
  }, [listReturn, location.state.__TSR_index, navigate, router]);
  const breadcrumb = useMemo(
    () =>
      selectedId
        ? {
            title: selected?.name ?? "폰트를 찾을 수 없습니다",
            parent: {
              get label() {
                return tr("폰트");
              },
              href: listHref,
              onNavigate: close,
            },
          }
        : null,
    [selectedId, selected, listHref, close, tr],
  );
  usePageBreadcrumb(breadcrumb);
  const availability = (family: SpecimenFamily) => {
    if (!registered) return null;
    const available = family.weights.filter((weight) =>
      registered(family, weight),
    ).length;
    return (
      <span
        className="font-library-availability"
        data-ready={available === family.weights.length}
      >
        {available === family.weights.length
          ? tr("작업공간에 추가됨")
          : available
            ? tr("{{value0}}/{{value1}} 굵기 추가됨", {
                value0: available,
                value1: family.weights.length,
              })
            : tr("미추가")}
      </span>
    );
  };
  const sample = (family: SpecimenFamily, weight: number) => (
    <span
      className="font-library-sample"
      data-surface={settings.background}
      style={{ minHeight: settings.size * 2.9 }}
    >
      {status[fontFile(family, weight)] === "ready" ? (
        <span
          style={{
            fontFamily: cssFamily(family),
            fontWeight: weight,
            fontStyle: faceStyle?.(family, weight) ?? "normal",
            fontSize: settings.size,
          }}
        >
          {settings.text || " "}
        </span>
      ) : (
        <span className="font-library-load" role="status">
          {status[fontFile(family, weight)] === "error"
            ? tr("폰트 파일을 불러오지 못했습니다.")
            : tr("폰트를 불러오는 중입니다…")}
        </span>
      )}
    </span>
  );
  return (
    <section
      className="page font-library"
      ref={root}
      aria-label={tr("폰트 라이브러리")}
      onKeyDown={(event) => {
        if (selectedId && event.key === "Escape" && !event.defaultPrevented) {
          event.stopPropagation();
          close();
        }
      }}
    >
      <div className="page-heading">
        <div>
          <div className="eyebrow">{tr("라이브러리")}</div>
          <h1 ref={listHeading} tabIndex={-1}>
            {tr("폰트 ")}
            <span className="title-count">{families.length}</span>
          </h1>
          <p>
            {description ??
              tr("서체별 글자 모양과 굵기, 이용 정보를 확인합니다.")}
          </p>
        </div>
        {headingActions}
      </div>
      {listNavigation}
      <div className="panel font-library-toolbar">
        <label htmlFor="font-library-search">
          {tr("폰트 검색")}
          <Input
            id="font-library-search"
            type="search"
            value={settings.query}
            placeholder={tr("서체 이름·분류")}
            onChange={(event) => {
              patch({ query: event.target.value });
              if (selectedId) close();
            }}
          />
        </label>
        <label>
          {tr("서체 분류")}
          <select
            value={settings.category}
            onChange={(event) => {
              patch({ category: event.target.value });
              if (selectedId) close();
            }}
          >
            <option value="all">{tr("전체")}</option>
            {[...new Set(families.map((f) => f.category))].map((category) => (
              <option key={category} value={category}>
                {tr(category)}
              </option>
            ))}
          </select>
        </label>
        <label className="font-library-text" htmlFor="font-library-text">
          {tr("미리보기 문구")}
          <Input
            id="font-library-text"
            value={settings.text}
            maxLength={200}
            onChange={(event) => patch({ text: event.target.value })}
          />
        </label>
        <label>
          {tr("견본 크기 ")}
          {settings.size}px
          <input
            type="range"
            min={20}
            max={80}
            step={2}
            value={settings.size}
            onChange={(event) => patch({ size: event.target.valueAsNumber })}
          />
        </label>
        <fieldset>
          <legend>{tr("견본 배경")}</legend>
          <div>
            {(
              [
                ["light", "밝게"],
                ["dark", "어둡게"],
                ["checker", "투명"],
              ] as const
            ).map(([value, label]) => (
              <Button
                key={value}
                variant={settings.background === value ? "secondary" : "ghost"}
                aria-pressed={settings.background === value}
                onClick={() => patch({ background: value })}
              >
                {label}
              </Button>
            ))}
          </div>
        </fieldset>
      </div>
      {Object.values(status).includes("error") && (
        <p className="inline-notice" role="alert">
          {tr("일부 견본을 표시할 수 없습니다.")}{" "}
          <Button
            variant="outline"
            onClick={() => setAttempt((value) => value + 1)}
          >
            <RotateCcw size={14} />
            {tr("다시 불러오기")}
          </Button>
        </p>
      )}
      {selected ? (
        <section
          className="font-library-specimen"
          aria-label={tr("{{value0}} 서체 상세", { value0: selected.name })}
        >
          <div className="font-library-heading">
            <h2 ref={heading} tabIndex={-1}>
              {selected.name}
            </h2>
            <span>
              {tr("{{value0}} · {{value1}}종", {
                value0: selected.category,
                value1: selected.weights.length,
              })}
            </span>
            {availability(selected)}
          </div>
          <h3>{tr("굵기·스타일")}</h3>
          <ul className="font-library-faces">
            {selected.weights.map((weight) => (
              <li className="panel" key={weight}>
                <div className="font-library-face-heading">
                  <strong>
                    {faceName(weight)} {weight}
                  </strong>
                  <span>
                    {faceDescription?.(selected, weight) ??
                      tr("보통 · WOFF2 · 견본 제공")}
                  </span>
                  {faceActions?.(selected, weight)}
                </div>
                {sample(selected, weight)}
              </li>
            ))}
          </ul>
          <section
            className="panel font-library-rights"
            aria-label={tr("권리·출처")}
          >
            <h3>{tr("권리·출처")}</h3>
            {rights ? (
              rights(selected)
            ) : (
              <dl>
                <div>
                  <dt>{tr("라이선스")}</dt>
                  <dd>
                    SIL Open Font License 1.1{" "}
                    <a
                      href={`/fonts/${selected.file}-LICENSE.txt`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {tr("라이선스 원문")}
                      <ArrowUpRight size={14} />
                    </a>
                  </dd>
                </div>
                <div>
                  <dt>{tr("출처")}</dt>
                  <dd>
                    <a href={selected.source} target="_blank" rel="noreferrer">
                      {selected.name}
                      {tr(" 공식 배포처")}
                      <ArrowUpRight size={14} />
                    </a>
                  </dd>
                </div>
              </dl>
            )}
          </section>
        </section>
      ) : selectedId ? (
        <div className="panel empty-state">
          <h2 ref={heading} tabIndex={-1}>
            {tr("폰트를 찾을 수 없습니다")}
          </h2>
          <p>
            {tr(
              "이 작업공간에서 볼 수 없는 서체이거나 더 이상 제공되지 않는 주소입니다.",
            )}
          </p>
          <Button variant="outline" onClick={close}>
            {tr("폰트 목록으로")}
          </Button>
        </div>
      ) : filtered.length ? (
        <ul className="font-library-grid" aria-label={tr("서체 견본")}>
          {filtered.map((family) => (
            <li key={family.id}>
              <Link
                to="."
                search
                hash={fontHash(family)}
                resetScroll={false}
                hashScrollIntoView={false}
                className="panel font-library-card"
                data-font-family={family.id}
                onClick={(event) => {
                  if (
                    event.defaultPrevented ||
                    event.button !== 0 ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey
                  )
                    return;
                  event.preventDefault();
                  const saved: ListReturn = {
                    scope: key,
                    href: listAddress,
                    index: location.state.__TSR_index,
                    cardId: family.id,
                    x: window.scrollX,
                    y: window.scrollY,
                    settings,
                  };
                  returnPosition.current = saved;
                  void navigate({
                    to: ".",
                    search: true,
                    hash: fontHash(family),
                    state: (previous) => ({
                      ...previous,
                      fontLibraryReturn: saved,
                    }),
                    resetScroll: false,
                    hashScrollIntoView: false,
                  });
                }}
              >
                <span className="font-library-card-heading">
                  <strong>{family.name}</strong>
                  <span className="font-library-family-meta">
                    <span>
                      {tr("{{value0}} · {{value1}}종", {
                        value0: family.category,
                        value1: family.weights.length,
                      })}
                    </span>
                    {availability(family)}
                  </span>
                </span>
                {sample(family, family.weights[0] ?? 400)}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="panel empty-state">
          <h2>
            {families.length
              ? tr("검색 결과가 없습니다")
              : tr("등록된 폰트가 없습니다")}
          </h2>
          <p>
            {families.length
              ? tr("검색어나 서체 분류를 바꿔 보세요.")
              : tr("이 작업공간에는 표시할 서체 견본이 없습니다.")}
          </p>
          {families.length > 0 && (
            <Button
              variant="outline"
              onClick={() => patch({ query: "", category: "all" })}
            >
              {tr("필터 초기화")}
            </Button>
          )}
        </div>
      )}
      <p className="font-library-note">
        {notice ??
          tr(
            "목업 서체 견본입니다. 방송 그래픽에 적용하거나 저장하지 않습니다.",
          )}
      </p>
    </section>
  );
}
