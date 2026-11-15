import { useLocation, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { ProductWorkspaceSettings } from "../../features/playout/workspace/ProductWorkspaceSettings";
import type { ProductLayout } from "../../features/playout/workspace/product-layout";
import { tr, useLocale } from "../../i18n";
import { useWorkspaceApi } from "../context";
import { connectedSearchParams } from "./route-search";
import { useWorkPreference } from "./use-work-preference";
import "./work-preferences.css";

const categories = [
  ["display", "화면·목록"],
  ["playout", "송출"],
  ["cuesheet", "큐시트"],
  ["editor", "그래픽·HTML"],
  ["ai", "AI"],
  ["whiteboard", "판서"],
] as const;
export function WorkPreferencesPage({ appearance }: { appearance: ReactNode }) {
  useLocale();
  const navigate = useNavigate();
  const location = useLocation();
  const search = connectedSearchParams(location.searchStr);
  const category =
    categories.find(([id]) => id === search.get("section"))?.[0] ?? "display";
  return (
    <div className="page preferences-page personal-preferences-page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">{tr("내 작업 환경")}</div>
          <h1>{tr("개인 설정")}</h1>
          <p>{tr("자주 쓰는 기본값과 화면 구성을 한곳에서 관리합니다.")}</p>
        </div>
      </div>
      <div className="personal-preferences-layout">
        <nav aria-label={tr("개인설정 분류")}>
          {categories.map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-current={id === category ? "page" : undefined}
              onClick={() =>
                void navigate({
                  to: location.pathname,
                  search: { ...location.search, section: id },
                })
              }
            >
              {tr(label)}
            </button>
          ))}
        </nav>
        <div className="personal-preferences-content" key={category}>
          {category === "display" && (
            <>
              <ListPreferences />
              {appearance}
            </>
          )}
          {category === "playout" && (
            <>
              <TimelinePreferences />
              <PlayoutPreferences />
            </>
          )}
          {category === "cuesheet" && <CuesheetPreferences />}
          {category === "editor" && (
            <>
              <GraphicPreferences />
              <GridPreferences />
              <HtmlPreferences />
            </>
          )}
          {category === "ai" && <AiPreferences />}
          {category === "whiteboard" && <WhiteboardPreferences />}
        </div>
      </div>
      <p className="settings-footnote">
        {tr(
          "설정은 이 브라우저의 내 계정에 저장됩니다. 메뉴·송출·큐시트 배치와 AI 모델은 작업공간별로 적용됩니다.",
        )}
      </p>
    </div>
  );
}
function Group({
  title,
  detail,
  reset,
  unavailable,
  children,
}: {
  title: string;
  detail?: string;
  reset: () => void;
  unavailable: boolean;
  children: ReactNode;
}) {
  const heading = useId();
  const [resetVersion, setResetVersion] = useState(0);
  return (
    <section
      className="panel personal-preference-group"
      aria-labelledby={heading}
    >
      <div className="personal-preference-heading">
        <div>
          <h2 id={heading}>{tr(title)}</h2>
          {detail && <p>{tr(detail)}</p>}
        </div>
        <Button
          variant="ghost"
          size="sm"
          aria-label={tr("{{value0}} 기본값 복원", { value0: tr(title) })}
          onClick={() => {
            reset();
            setResetVersion((version) => version + 1);
          }}
        >
          {tr("기본값 복원")}
        </Button>
      </div>
      <div className="personal-preference-fields" key={resetVersion}>
        {children}
      </div>
      {unavailable && (
        <p role="alert">
          {tr(
            "설정을 브라우저에 저장하지 못했습니다. 현재 창에서만 유지됩니다.",
          )}
        </p>
      )}
    </section>
  );
}
function Toggle({
  label,
  checked,
  change,
}: {
  label: string;
  checked: boolean;
  change: (value: boolean) => void;
}) {
  return (
    <label className="personal-preference-toggle">
      <input
        type="checkbox"
        aria-label={tr(label)}
        checked={checked}
        onChange={(e) => change(e.target.checked)}
      />
      <span>{tr(label)}</span>
    </label>
  );
}
function NumberSetting({
  label,
  value,
  min,
  max,
  change,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  change: (value: number) => void;
}) {
  const inputId = useId();
  const [text, setText] = useState(String(value)),
    [invalid, setInvalid] = useState(false);
  useEffect(() => {
    setText(String(value));
    setInvalid(false);
  }, [value]);
  const commit = () => {
    const n = Number(text);
    if (!text.trim() || !Number.isInteger(n) || n < min || n > max) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    change(n);
  };
  return (
    <div>
      <label className="personal-preference-field" htmlFor={inputId}>
        <span>
          {tr(label)}
          <small>
            {min}–{max}
          </small>
        </span>
        <Input
          id={inputId}
          aria-label={tr(label)}
          type="number"
          min={min}
          max={max}
          step={1}
          value={text}
          aria-invalid={invalid}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            }
          }}
        />
      </label>
      {invalid && (
        <p role="alert">{tr("표시된 범위 안의 정수를 입력하세요.")}</p>
      )}
    </div>
  );
}
function ListPreferences() {
  const p = useWorkPreference("list");
  return (
    <Group
      title={tr("목록 기본값")}
      detail="목록에서 바꾼 항목 수도 개인설정에 기억합니다."
      {...p}
    >
      <label className="personal-preference-field">
        <span>{tr("페이지당 항목 수")}</span>
        <select
          aria-label={tr("페이지당 항목 수")}
          value={p.value.pageSize}
          onChange={(e) => p.patch({ pageSize: Number(e.target.value) })}
        >
          {[10, 20, 50].map((n) => (
            <option key={n} value={n}>
              {tr("{{value0}}개", { value0: n })}
            </option>
          ))}
        </select>
      </label>
    </Group>
  );
}
function TimelinePreferences() {
  const p = useWorkPreference("timeline");
  return (
    <Group
      title={tr("새 프로젝트 기본값")}
      detail="이후 만드는 프로젝트에 적용합니다. 기존 프로젝트의 배치와 간격은 유지됩니다."
      {...p}
    >
      <NumberSetting
        label={tr("블록 사이 간격")}
        value={p.value.gapGu}
        min={1}
        max={100}
        change={(gapGu) => p.patch({ gapGu })}
      />
      <NumberSetting
        label={tr("부모 안쪽 여유")}
        value={p.value.paddingGu}
        min={1}
        max={100}
        change={(paddingGu) => p.patch({ paddingGu })}
      />
      <p className="personal-preference-note">
        {tr("일반 그래픽 기본 폭 · 2")}
        {" · "}
        {tr("수동 송출의 편집 간격")}
      </p>
    </Group>
  );
}
export function PlayoutPreferences() {
  const p = useWorkPreference("playout");
  const setLayout = (
    value: ProductLayout | ((old: ProductLayout) => ProductLayout),
  ) =>
    p.set((old) => ({
      ...old,
      current: typeof value === "function" ? value(old.current) : value,
    }));
  const setSaved = (
    value:
      | typeof p.value.saved
      | ((old: typeof p.value.saved) => typeof p.value.saved),
  ) =>
    p.set((old) => ({
      ...old,
      saved: typeof value === "function" ? value(old.saved) : value,
    }));
  return (
    <Group
      title={tr("송출 화면 구성")}
      detail="화면 구성 메뉴와 같은 개인 배치입니다. 모니터를 숨겨도 실제 송출은 유지됩니다."
      {...p}
      reset={() => setLayout({ ...p.value.current, ...defaultPlayout() })}
    >
      <ProductWorkspaceSettings
        value={p.value.current}
        change={setLayout}
        saved={p.value.saved}
        setSaved={setSaved}
        notice=""
        sourceLabel={tr("큐시트 변경")}
      />
    </Group>
  );
}

import { productPreset as defaultPlayout } from "../../features/playout/workspace/product-layout";

function CuesheetPreferences() {
  const p = useWorkPreference("cuesheet");
  return (
    <Group
      title={tr("큐시트 패널")}
      detail="패널 표시와 너비를 기억합니다. 섹션 접힘과 선택 항목은 각 큐시트에서 유지됩니다."
      {...p}
    >
      <Toggle
        label={tr("그래픽 라이브러리 표시")}
        checked={!p.value.hideLibrary}
        change={(show) => p.patch({ hideLibrary: !show })}
      />
      <Toggle
        label={tr("선택 항목 상세 표시")}
        checked={!p.value.hideDetail}
        change={(show) => p.patch({ hideDetail: !show })}
      />
      <NumberSetting
        label={tr("라이브러리 너비")}
        value={p.value.libraryWidth}
        min={160}
        max={480}
        change={(libraryWidth) => p.patch({ libraryWidth })}
      />
      <NumberSetting
        label={tr("상세 패널 너비")}
        value={p.value.detailWidth}
        min={280}
        max={720}
        change={(detailWidth) => p.patch({ detailWidth })}
      />
    </Group>
  );
}
function GraphicPreferences() {
  const p = useWorkPreference("graphic");
  return (
    <Group
      title={tr("그래픽 편집기")}
      detail="가이드와 패널 표시만 바꿉니다. 그래픽의 디자인과 애니메이션은 유지됩니다."
      {...p}
    >
      <Toggle
        label={tr("안전 영역")}
        checked={p.value.safe}
        change={(safe) => p.patch({ safe })}
      />
      <Toggle
        label={tr("글자 기준선")}
        checked={p.value.baselines}
        change={(baselines) => p.patch({ baselines })}
      />
      <Toggle
        label={tr("참고 그리드 표시")}
        checked={p.value.showGrid}
        change={(showGrid) => p.patch({ showGrid })}
      />
      <NumberSetting
        label={tr("그리드 투명도")}
        value={p.value.gridOpacity}
        min={10}
        max={90}
        change={(gridOpacity) => p.patch({ gridOpacity })}
      />
      <Toggle
        label={tr("애니메이션 패널 접기")}
        checked={p.value.collapsed}
        change={(collapsed) => p.patch({ collapsed })}
      />
      <NumberSetting
        label={tr("애니메이션 패널 높이 (%)")}
        value={Math.round(p.value.fraction * 100)}
        min={10}
        max={85}
        change={(height) => p.patch({ fraction: height / 100 })}
      />
    </Group>
  );
}
function GridPreferences() {
  const p = useWorkPreference("grid");
  return (
    <Group
      title={tr("그리드 편집기 표시")}
      detail="저장된 그리드는 바꾸지 않습니다. 문서 기준을 선택하면 기존 그리드의 표시 설정을 따릅니다."
      {...p}
    >
      <label className="personal-preference-field">
        <span>{tr("안전 영역 표시")}</span>
        <select
          aria-label={tr("안전 영역 표시")}
          value={
            p.value.showSafe === null ? "document" : String(p.value.showSafe)
          }
          onChange={(e) =>
            p.patch({
              showSafe:
                e.target.value === "document"
                  ? null
                  : e.target.value === "true",
            })
          }
        >
          <option value="document">{tr("문서 기준")}</option>
          <option value="true">{tr("표시")}</option>
          <option value="false">{tr("숨김")}</option>
        </select>
      </label>
      <label className="personal-preference-field">
        <span>{tr("참고 격자")}</span>
        <select
          aria-label={tr("참고 격자")}
          value={p.value.guide ?? "document"}
          onChange={(e) =>
            p.patch({
              guide:
                e.target.value === "document" ? null : Number(e.target.value),
            })
          }
        >
          <option value="document">{tr("문서 기준")}</option>
          <option value={0}>{tr("표시 안 함")}</option>
          {[2, 3, 4, 8].map((n) => (
            <option key={n} value={n}>
              {n} × {n}
            </option>
          ))}
        </select>
      </label>
    </Group>
  );
}
function HtmlPreferences() {
  const p = useWorkPreference("html");
  return (
    <Group
      title={tr("HTML 편집기")}
      detail="패널 설정은 코드·대화·복구 초안과 별도로 저장합니다."
      {...p}
    >
      <Toggle
        label={tr("데스크톱 대화 패널 표시")}
        checked={!p.value.chatHidden}
        change={(show) => p.patch({ chatHidden: !show })}
      />
      <Toggle
        label={tr("가이드 표시")}
        checked={p.value.guides}
        change={(guides) => p.patch({ guides })}
      />
      <NumberSetting
        label={tr("대화 패널 너비 (%)")}
        value={Math.round(p.value.panelWidth)}
        min={28}
        max={55}
        change={(panelWidth) => p.patch({ panelWidth })}
      />
      <NumberSetting
        label={tr("하단 도구 높이 (px)")}
        value={p.value.toolsHeight}
        min={180}
        max={8192}
        change={(toolsHeight) => p.patch({ toolsHeight })}
      />
    </Group>
  );
}
type AiConfig = {
  enabled: boolean;
  defaultModelId: string;
  models: { id: string; label: string; configured: boolean }[];
};
const aiTasks = [
  ["htmlModel", "HTML 제작 기본 모델", "/ai/html/config"],
  ["cueModel", "큐시트 초안 기본 모델", "/ai/config"],
  ["svgModel", "SVG 제작 기본 모델", "/ai/svg/config"],
] as const;
function AiPreferences() {
  const api = useWorkspaceApi(),
    p = useWorkPreference("ai");
  const [configs, setConfigs] = useState<Record<string, AiConfig>>({}),
    [failed, setFailed] = useState<string[]>([]),
    [attempt, retry] = useState(0),
    [loading, setLoading] = useState(true);
  useEffect(() => {
    void attempt;
    const controller = new AbortController();
    setLoading(true);
    setFailed([]);
    void Promise.allSettled(
      aiTasks.map(([, , path]) =>
        api.request<AiConfig>(path, { signal: controller.signal }),
      ),
    ).then((results) => {
      if (controller.signal.aborted) return;
      const next: Record<string, AiConfig> = {},
        failures: string[] = [];
      results.forEach((result, i) => {
        const key = aiTasks[i]?.[0];
        if (!key) return;
        if (result.status === "fulfilled") next[key] = result.value;
        else failures.push(key);
      });
      setConfigs(next);
      setFailed(failures);
      setLoading(false);
    });
    return () => controller.abort();
  }, [api, attempt]);
  return (
    <Group
      title={tr("AI 기본 모델")}
      detail="새 작업에서 우선 선택할 모델입니다. 이번 작업의 모델 선택과 진행 중인 요청은 유지됩니다."
      {...p}
    >
      {aiTasks.map(([key, label]) => {
        const config = configs[key],
          chosen = p.value[key];
        return (
          <div key={key}>
            <label className="personal-preference-field">
              <span>{tr(label)}</span>
              <select
                aria-label={tr(label)}
                value={chosen}
                disabled={loading || !config || config.enabled === false}
                onChange={(e) => p.patch({ [key]: e.target.value })}
              >
                <option value="">{tr("작업공간 기본 모델")}</option>
                {chosen &&
                  !config?.models.some((model) => model.id === chosen) && (
                    <option value={chosen} disabled>
                      {tr("이전 선택 · 현재 사용 불가")}
                    </option>
                  )}
                {config?.models.map((model) => (
                  <option
                    key={model.id}
                    value={model.id}
                    disabled={!model.configured}
                  >
                    {model.label}
                    {model.configured ? "" : tr(" · 연결 필요")}
                  </option>
                ))}
              </select>
            </label>
            {config?.enabled === false && (
              <p>{tr("관리 설정에서 이 작업의 AI 사용이 꺼져 있습니다.")}</p>
            )}
            {failed.includes(key) && (
              <p role="alert">
                {tr(
                  "모델 목록을 확인하지 못했습니다. 저장된 선택은 유지됩니다.",
                )}
              </p>
            )}
          </div>
        );
      })}
      <div>
        <Button
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={() => retry((old) => old + 1)}
        >
          {loading ? tr("확인 중") : tr("연결 다시 확인")}
        </Button>
      </div>
    </Group>
  );
}
function WhiteboardPreferences() {
  const p = useWorkPreference("whiteboard");
  return (
    <Group
      title={tr("판서 기본 도구")}
      detail="다음 획에 사용할 색과 두께입니다. 이미 그린 판서는 유지됩니다."
      {...p}
    >
      <label className="personal-preference-field">
        <span>{tr("판서 색")}</span>
        <input
          type="color"
          aria-label={tr("판서 색")}
          value={p.value.color}
          onChange={(e) => p.patch({ color: e.target.value })}
        />
      </label>
      <label className="personal-preference-field">
        <span>{tr("판서 두께")}</span>
        <select
          aria-label={tr("판서 두께")}
          value={p.value.width}
          onChange={(e) => p.patch({ width: Number(e.target.value) })}
        >
          {[4, 9, 18, 32].map((n) => (
            <option key={n} value={n}>
              {n}px
            </option>
          ))}
        </select>
      </label>
    </Group>
  );
}
