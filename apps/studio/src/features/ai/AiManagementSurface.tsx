import { Link } from "@tanstack/react-router";
import type { PaginationState, SortingState } from "@tanstack/react-table";
import { Bot, KeyRound, Plus, RefreshCw, Search, Workflow } from "lucide-react";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import type { Item } from "../../model";
import { type PageDef, pageById } from "../../shell/navigation-catalog";
import { htmlAiModels } from "../html-editor/html-ai";
import {
  CollectionPaginationSurface as CollectionPagination,
  CollectionTableSurface as CollectionTable,
  type Column,
  useCollectionTableSurface,
} from "../library/CollectionTableSurface";
import {
  type AiAssignment,
  type AiCapability,
  type AiCommand,
  type AiKey,
  type AiModel,
  type AiProvider,
  type AiSettings,
  aiCapabilities,
  aiFeatures,
  aiPriceLabel,
  aiProviders,
  assignmentStatus,
  compatibleModel,
  liveAiModel,
  modelIssue,
  modelUsage,
  recommendedAiModel,
} from "./ai-management";
import "./ai-management.css";

type Kind = "assignments" | "models" | "keys";
type KeyDraft = Pick<AiKey, "id" | "name" | "provider" | "enabled">;
type Edit = { revision: number; isNew: boolean } & (
  | { kind: "assignments"; value: AiAssignment }
  | { kind: "models"; value: AiModel }
  | { kind: "keys"; value: KeyDraft }
);
type View = {
  query: string;
  provider: string;
  status: string;
  sorting: SortingState;
  pagination: PaginationState;
};
const views = new Map<string, View>();
// Only non-secret form fields survive cancel/navigation. Passwords are never cached.
const drafts = new Map<string, Edit>();
const tabs = [
  {
    id: "ai-settings",
    get label() {
      return tr("작업별 적용");
    },
    icon: Workflow,
  },
  {
    id: "ai-models",
    get label() {
      return tr("AI 모델");
    },
    icon: Bot,
  },
  {
    id: "api-keys",
    get label() {
      return tr("API 키");
    },
    icon: KeyRound,
  },
];

export type AiManagementConnection = {
  workspace: { id: string; name: string };
  actorId: string;
  read: (signal?: AbortSignal) => Promise<{
    settings: AiSettings;
    token?: string;
    executionEnabled?: boolean;
  }>;
  change: (
    revision: number,
    command: AiCommand,
    token: string,
  ) => Promise<{ settings: AiSettings; token?: string }>;
  usage?: React.ReactNode;
  persistent?: boolean;
};
export function AiManagementSurface({
  page,
  connection,
}: {
  page: PageDef;
  connection: AiManagementConnection;
}) {
  useLocale();
  const { workspace, actorId } = connection;
  const kind: Kind =
    page.id === "ai-models"
      ? "models"
      : page.id === "api-keys"
        ? "keys"
        : "assignments";
  const context = `${workspace.id}:${actorId}:${kind}`;
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [token, setToken] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [executionEnabled, setExecutionEnabled] = useState(true);
  const [notice, setNotice] = useState("");
  const [view, setView] = useState<View>(
    () =>
      views.get(context) ?? {
        query: "",
        provider: "all",
        status: "all",
        sorting: [],
        pagination: { pageIndex: 0, pageSize: 10 },
      },
  );
  const [edit, setEdit] = useState<Edit | null>(null);
  const [formError, setFormError] = useState("");
  const [secret, setSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const reload = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError("");
      try {
        const result = await connection.read(signal);
        if (!signal?.aborted) {
          setSettings(result.settings);
          setExecutionEnabled(result.executionEnabled !== false);
          setToken(result.token ?? "");
        }
      } catch (cause) {
        if (!signal?.aborted)
          setError(
            cause instanceof Error
              ? cause.message
              : "AI 설정 서버에 연결하지 못했습니다.",
          );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [connection],
  );
  useEffect(() => {
    const controller = new AbortController();
    void reload(controller.signal);
    return () => controller.abort();
  }, [reload]);
  useEffect(() => {
    views.set(context, view);
  }, [context, view]);
  function filter(patch: Partial<View>) {
    setView((v) => ({
      ...v,
      ...patch,
      pagination: { ...v.pagination, pageIndex: 0 },
    }));
  }
  function open(id?: string) {
    if (!settings) return;
    opener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const saved = drafts.get(`${context}:${id ?? "new"}`);
    const base = { revision: settings.revision, isNew: !id };
    let next: Edit | undefined = saved;
    if (!next && kind === "assignments") {
      const value = settings.assignments.find((a) => a.id === id);
      if (value) next = { ...base, kind, value: structuredClone(value) };
    }
    if (!next && kind === "models")
      next = {
        ...base,
        kind,
        value: structuredClone(
          settings.models.find((m) => m.id === id) ?? {
            id: crypto.randomUUID(),
            name: "",
            provider: "openrouter",
            model: htmlAiModels[0].model,
            capabilities: ["text", "code", "json"],
            keyId: "",
            enabled: true,
          },
        ),
      };
    if (!next && kind === "keys") {
      const key = settings.keys.find((k) => k.id === id);
      next = {
        ...base,
        kind,
        value: key
          ? {
              id: key.id,
              name: key.name,
              provider: key.provider,
              enabled: key.enabled,
            }
          : {
              id: crypto.randomUUID(),
              name: "",
              provider: "openrouter",
              enabled: true,
            },
      };
    }
    setEdit(next ?? null);
    setSecret("");
    setFormError("");
    setConfirmDelete(false);
  }
  const draftKey = (draft: Edit) =>
    `${context}:${draft.isNew ? "new" : draft.value.id}`;
  function close() {
    if (saving) return;
    if (edit) drafts.set(draftKey(edit), edit);
    setEdit(null);
    setSecret("");
    setFormError("");
    setConfirmDelete(false);
  }
  async function save(command: AiCommand) {
    if (!edit || saving) return;
    setSaving(true);
    setFormError("");
    try {
      const result = await connection.change(edit.revision, command, token);
      setSettings(result.settings);
      setToken(result.token ?? "");
      drafts.delete(draftKey(edit));
      setEdit(null);
      setSecret("");
      setNotice(
        command.type.startsWith("delete")
          ? "삭제했습니다."
          : connection.persistent
            ? "작업공간에 저장했습니다."
            : "로컬 서버 세션에 저장했습니다.",
      );
    } catch (cause) {
      setFormError(
        cause instanceof Error ? cause.message : "설정을 저장하지 못했습니다.",
      );
    } finally {
      setSaving(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!edit) return;
    if (edit.kind === "assignments")
      void save({ type: "save-assignment", value: edit.value });
    if (edit.kind === "models")
      void save({ type: "save-model", value: edit.value });
    if (edit.kind === "keys")
      void save({
        type: "save-key",
        value: edit.value,
        ...(secret ? { secret } : {}),
      });
  }
  const rows: Item[] = !settings
    ? []
    : kind === "assignments"
      ? aiFeatures.map((feature) => {
          const assignment = settings.assignments.find(
            (a) => a.id === feature.id,
          );
          const model = settings.models.find(
            (m) => m.id === assignment?.modelId,
          );
          return {
            id: feature.id,
            title: feature.name,
            program: feature.area,
            owner: model?.name ?? "",
            status: assignment
              ? assignmentStatus(assignment, settings)
              : "사용 안 함",
            detail: feature.description,
            date: "",
            variant: 0,
          };
        })
      : kind === "models"
        ? settings.models.map((model) => ({
            id: model.id,
            title: model.name,
            program: aiProviders[model.provider],
            owner: `${model.model} ${model.capabilities.map((c) => aiCapabilities[c]).join(" ")}`,
            status:
              modelIssue(model, settings) ??
              (liveAiModel(model) ? "키 연결됨" : "연결 예정"),
            detail: model.model,
            date: "",
            variant: 0,
          }))
        : settings.keys.map((key) => ({
            id: key.id,
            title: key.name,
            program: aiProviders[key.provider],
            owner:
              key.source === "environment"
                ? "환경변수"
                : key.source === "encrypted"
                  ? "암호화 저장"
                  : "서버 세션",
            status: !key.enabled
              ? "사용 중지"
              : key.configured
                ? "등록됨"
                : "미설정",
            detail: key.masked,
            date: key.updatedAt,
            variant: 0,
          }));
  const columns: Column[] = [
    {
      id: "name",
      label:
        kind === "assignments"
          ? "AI 작업"
          : kind === "models"
            ? "모델"
            : "키 이름",
      width: 210,
      value: (r) => r.title,
      render: (r) => (
        <button
          type="button"
          className="table-title"
          aria-label={tr("{{value0}} 설정", { value0: r.title })}
          onClick={() => open(r.id)}
        >
          <strong>{r.title}</strong>
          {kind === "models" &&
            settings?.models.some(
              (m) => m.id === r.id && recommendedAiModel(m),
            ) && <Badge variant="secondary">{tr("추천 · 유료")}</Badge>}
        </button>
      ),
    },
    {
      id: "provider",
      label: kind === "assignments" ? "사용 위치" : "제공사",
      width: 130,
      value: (r) => r.program,
      render: (r) => r.program,
    },
    {
      id: "status",
      get label() {
        return tr("상태");
      },
      width: 125,
      value: (r) => r.status,
      render: (r) => (
        <Badge
          variant="outline"
          className={
            r.status === "키 연결됨" || r.status === "등록됨"
              ? "ai-status-ready"
              : ""
          }
        >
          {r.status}
        </Badge>
      ),
    },
  ];
  if (kind === "assignments")
    columns.push(
      {
        id: "model",
        get label() {
          return tr("기본 모델");
        },
        width: 175,
        value: (r) => r.owner,
        render: (r) =>
          r.owner || <span className="ai-muted">{tr("미지정")}</span>,
      },
      {
        id: "override",
        get label() {
          return tr("작업자 선택");
        },
        width: 150,
        value: (r) =>
          settings?.assignments.find((a) => a.id === r.id)?.allowOverride
            ? "허용"
            : "고정",
        render: (r) => {
          const a = settings?.assignments.find((a) => a.id === r.id);
          return a?.allowOverride
            ? `허용 모델 ${a.allowedModelIds.length}개`
            : "기본 모델 고정";
        },
      },
    );
  if (kind === "models")
    columns.push(
      {
        id: "capabilities",
        get label() {
          return tr("지원 능력");
        },
        width: 215,
        value: (r) => r.owner,
        render: (r) => (
          <div className="ai-capabilities">
            {settings?.models
              .find((m) => m.id === r.id)
              ?.capabilities.map((c) => (
                <span key={c}>{aiCapabilities[c]}</span>
              ))}
          </div>
        ),
      },
      {
        id: "uses",
        get label() {
          return tr("적용 작업");
        },
        width: 100,
        value: (r) => String(settings ? modelUsage(settings, r.id).length : 0),
        render: (r) => `${settings ? modelUsage(settings, r.id).length : 0}개`,
      },
    );
  if (kind === "keys")
    columns.push(
      {
        id: "source",
        get label() {
          return tr("보관 위치");
        },
        width: 115,
        value: (r) => r.owner,
        render: (r) => r.owner,
      },
      {
        id: "masked",
        get label() {
          return tr("키 식별");
        },
        width: 125,
        value: (r) => r.detail,
        render: (r) => <code>{r.detail}</code>,
      },
      {
        id: "uses",
        get label() {
          return tr("연결 모델");
        },
        width: 100,
        value: (r) =>
          String(settings?.models.filter((m) => m.keyId === r.id).length ?? 0),
        render: (r) =>
          `${settings?.models.filter((m) => m.keyId === r.id).length ?? 0}개`,
      },
    );
  const table = useCollectionTableSurface({
    items: rows,
    customColumns: columns,
    filter: {
      query: view.query,
      program: view.provider,
      status: view.status,
      archive: "all",
      dateFrom: "",
      dateTo: "",
      undated: false,
    },
    sorting: view.sorting,
    pagination: view.pagination,
    onSortingChange: (next) =>
      setView((v) => ({
        ...v,
        sorting: typeof next === "function" ? next(v.sorting) : next,
        pagination: { ...v.pagination, pageIndex: 0 },
      })),
    onPaginationChange: (next) =>
      setView((v) => ({
        ...v,
        pagination: typeof next === "function" ? next(v.pagination) : next,
      })),
  });
  const pageCount = table.table.getPageCount();
  useEffect(() => {
    if (settings && view.pagination.pageIndex >= pageCount)
      setView((v) => ({
        ...v,
        pagination: { ...v.pagination, pageIndex: Math.max(0, pageCount - 1) },
      }));
  }, [settings, pageCount, view.pagination.pageIndex]);
  const existingKey = settings?.keys.find((k) => k.id === edit?.value.id);
  const usage =
    !settings || !edit
      ? []
      : edit.kind === "models"
        ? modelUsage(settings, edit.value.id)
        : edit.kind === "keys"
          ? settings.models
              .filter((m) => m.keyId === edit.value.id)
              .map((m) => m.name)
          : [];
  const canDelete =
    edit &&
    !edit.isNew &&
    edit.kind !== "assignments" &&
    existingKey?.source !== "environment";
  const feature = aiFeatures.find((f) => f.id === edit?.value.id);
  const dialogTitle =
    edit?.kind === "assignments"
      ? `${feature?.name} 설정`
      : edit?.kind === "models"
        ? edit.isNew
          ? "AI 모델 추가"
          : "AI 모델 설정"
        : edit?.isNew
          ? "API 키 추가"
          : "API 키 설정";
  return (
    <div className="page ai-management">
      <div className="page-heading">
        <div>
          <div className="eyebrow">{page.group}</div>
          <h1>
            <page.icon size={23} />
            {page.title}
          </h1>
          <p>
            {tr("{{value0}}에서 사용할 AI와 작업별 적용 범위를 관리합니다.", {
              value0: workspace.name,
            })}
          </p>
        </div>
        {kind !== "assignments" && (
          <Button disabled={!settings || loading} onClick={() => open()}>
            <Plus size={16} />
            {kind === "models" ? tr("모델 추가") : tr("API 키 추가")}
          </Button>
        )}
      </div>
      <nav className="ai-tabs" aria-label={tr("AI 관리 메뉴")}>
        {tabs.map((tab) => (
          <Link
            key={tab.id}
            to={pageById(tab.id).path}
            search={connection.persistent ? { workspace: workspace.id } : {}}
            aria-current={page.id === tab.id ? "page" : undefined}
          >
            <tab.icon size={16} />
            {tr(tab.label)}
          </Link>
        ))}
      </nav>
      <div className="ai-session-note">
        <span>
          {connection.persistent
            ? tr(
                "작업공간 공통 설정 · API 키는 서버에서 암호화하여 보관합니다.",
              )
            : tr("로컬 서버 세션 · 재시작 시 설정과 입력한 키가 초기화됩니다.")}
        </span>
        {connection.usage}
        <Button
          variant="ghost"
          size="sm"
          disabled={loading}
          onClick={() => void reload()}
        >
          <RefreshCw size={14} />
          {tr("새로고침")}
        </Button>
      </div>
      {!executionEnabled && (
        <p className="ai-inline-note" role="status">
          {tr(
            "서버에서 AI 호출을 중지한 상태입니다. 설정을 저장한 뒤 서버의 AI 사용을 활성화하세요.",
          )}
        </p>
      )}
      {error && (
        <div className="ai-error" role="alert">
          {tr(error)}
        </div>
      )}
      {notice && (
        <p className="ai-notice" role="status">
          {tr(notice)}
        </p>
      )}
      {loading && !settings ? (
        <p role="status">{tr("AI 설정을 불러오는 중입니다.")}</p>
      ) : (
        settings && (
          <>
            <div className="collection-toolbar ai-toolbar">
              <div className="search-field">
                <Search size={16} />
                <Input
                  aria-label={tr("AI 설정 검색")}
                  placeholder={
                    kind === "assignments"
                      ? tr("작업·모델 검색")
                      : kind === "models"
                        ? tr("이름·모델 ID 검색")
                        : tr("키 이름 검색")
                  }
                  value={view.query}
                  onChange={(e) => filter({ query: e.target.value })}
                />
              </div>
              <select
                aria-label={
                  kind === "assignments"
                    ? tr("사용 위치 필터")
                    : tr("제공사 필터")
                }
                value={view.provider}
                onChange={(e) => filter({ provider: e.target.value })}
              >
                <option value="all">
                  {kind === "assignments" ? tr("모든 위치") : tr("모든 제공사")}
                </option>
                {[...new Set(rows.map((r) => r.program))].map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
              <select
                aria-label={tr("상태 필터")}
                value={view.status}
                onChange={(e) => filter({ status: e.target.value })}
              >
                <option value="all">{tr("모든 상태")}</option>
                {[...new Set(rows.map((r) => r.status))].map((s) => (
                  <option key={s} value={s}>
                    {tr(s)}
                  </option>
                ))}
              </select>
            </div>
            <CollectionTable
              model={table}
              label={page.title}
              selectedId={edit?.value.id}
            />
            {table.table.getFilteredRowModel().rows.length === 0 && (
              <div className="ai-empty">
                <strong>
                  {rows.length
                    ? tr("검색 결과가 없습니다.")
                    : kind === "keys"
                      ? tr("등록한 API 키가 없습니다.")
                      : tr("등록한 모델이 없습니다.")}
                </strong>
                <p>
                  {rows.length
                    ? tr("검색어 또는 필터를 변경하세요.")
                    : tr("API 키와 모델을 등록한 뒤 작업별로 적용하세요.")}
                </p>
                {rows.length > 0 && (
                  <Button
                    variant="outline"
                    onClick={() =>
                      filter({ query: "", provider: "all", status: "all" })
                    }
                  >
                    {tr("필터 초기화")}
                  </Button>
                )}
              </div>
            )}
            <CollectionPagination model={table} label={page.title} />
            <p className="ai-footnote">
              {kind === "assignments"
                ? tr(
                    "HTML 제작·방송 문구 교정·큐시트 초안 생성에 적용됩니다. 연결 예정 작업은 설정만 준비하며 자동으로 실행되지 않습니다.",
                  )
                : kind === "models"
                  ? tr(
                      "연결된 OpenRouter 모델로 HTML 제작·문구 교정·큐시트 초안을 실행합니다. 직접 등록한 다른 모델은 연결 예정으로 보관합니다.",
                    )
                  : tr(
                      "키 원문은 다시 표시하지 않습니다. 등록 상태는 제공사의 키 유효성 확인을 의미하지 않습니다.",
                    )}
            </p>
          </>
        )
      )}
      <Dialog
        open={!!edit}
        onOpenChange={(value) => {
          if (!value) close();
        }}
      >
        <DialogContent
          className="ai-dialog"
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            opener.current?.focus();
          }}
          showCloseButton={!saving}
        >
          <DialogHeader>
            <DialogTitle>{dialogTitle}</DialogTitle>
            <DialogDescription>
              {edit?.kind === "assignments"
                ? feature?.description
                : edit?.kind === "models"
                  ? tr("모델과 API 키를 연결하고 사용할 작업에 배정하세요.")
                  : connection.persistent
                    ? tr(
                        "키 원문은 서버에 암호화하여 보관하며 다시 표시하지 않습니다.",
                      )
                    : tr("키 원문은 로컬 서버 메모리에만 보관합니다.")}
            </DialogDescription>
          </DialogHeader>
          {edit && settings && (
            <form onSubmit={submit} className="ai-form">
              <fieldset disabled={saving} className="ai-fields">
                {edit.kind === "assignments" && (
                  <>
                    <label className="ai-check">
                      <input
                        type="checkbox"
                        checked={edit.value.enabled}
                        onChange={(e) =>
                          setEdit({
                            ...edit,
                            value: { ...edit.value, enabled: e.target.checked },
                          })
                        }
                      />
                      {tr("이 작업에 AI 사용")}
                    </label>
                    {!feature?.live && (
                      <p className="ai-inline-note">
                        {tr(
                          "연결 예정 · 설정을 저장해도 아직 AI 요청이 실행되지 않습니다.",
                        )}
                      </p>
                    )}
                    <p className="ai-muted">
                      {tr("필요한 능력:{{value0}}{{value1}}", {
                        value0: " ",
                        value1: feature?.requires
                          .map((c) => aiCapabilities[c])
                          .join(" · "),
                      })}
                    </p>
                    <label>
                      {tr("기본 모델")}
                      <select
                        aria-label={tr("기본 모델")}
                        value={edit.value.modelId}
                        onChange={(e) =>
                          setEdit({
                            ...edit,
                            value: {
                              ...edit.value,
                              modelId: e.target.value,
                              allowedModelIds: e.target.value
                                ? [
                                    ...new Set([
                                      ...edit.value.allowedModelIds,
                                      e.target.value,
                                    ]),
                                  ]
                                : edit.value.allowedModelIds,
                            },
                          })
                        }
                      >
                        <option value="">{tr("미지정")}</option>
                        {settings.models
                          .filter((m) => compatibleModel(m, edit.value.id))
                          .map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name} · {aiProviders[m.provider]}
                              {recommendedAiModel(m)
                                ? tr(" · 추천 · 유료")
                                : ""}
                              {!m.enabled ? tr(" · 사용 중지") : ""}
                            </option>
                          ))}
                      </select>
                    </label>
                    <fieldset className="ai-model-choices">
                      <legend>{tr("허용 모델")}</legend>
                      {settings.models
                        .filter((m) => compatibleModel(m, edit.value.id))
                        .map((model) => (
                          <label key={model.id} className="ai-check">
                            <input
                              type="checkbox"
                              checked={edit.value.allowedModelIds.includes(
                                model.id,
                              )}
                              onChange={(e) =>
                                setEdit({
                                  ...edit,
                                  value: {
                                    ...edit.value,
                                    modelId:
                                      !e.target.checked &&
                                      edit.value.modelId === model.id
                                        ? ""
                                        : edit.value.modelId,
                                    allowedModelIds: e.target.checked
                                      ? [
                                          ...edit.value.allowedModelIds,
                                          model.id,
                                        ]
                                      : edit.value.allowedModelIds.filter(
                                          (id) => id !== model.id,
                                        ),
                                  },
                                })
                              }
                            />
                            <span>
                              {model.name}
                              <small>
                                {aiProviders[model.provider]} ·{" "}
                                {modelIssue(model, settings) ??
                                  (liveAiModel(model)
                                    ? tr("키 연결됨")
                                    : tr("연결 예정"))}
                              </small>
                            </span>
                          </label>
                        ))}
                      {!settings.models.some((m) =>
                        compatibleModel(m, edit.value.id),
                      ) && (
                        <p>
                          {tr(
                            "필요한 능력을 갖춘 모델이 없습니다. AI 모델에서 먼저 등록하세요.",
                          )}
                        </p>
                      )}
                    </fieldset>
                    <label className="ai-check">
                      <input
                        type="checkbox"
                        checked={edit.value.allowOverride}
                        onChange={(e) =>
                          setEdit({
                            ...edit,
                            value: {
                              ...edit.value,
                              allowOverride: e.target.checked,
                            },
                          })
                        }
                      />
                      {tr("작업자가 허용 모델 중 선택 가능")}
                    </label>
                    <label htmlFor="ai-output-tokens">
                      {tr("요청당 최대 출력 토큰")}
                      <Input
                        id="ai-output-tokens"
                        type="number"
                        min={512}
                        max={16000}
                        step={1}
                        required
                        value={edit.value.maxOutputTokens}
                        onChange={(e) =>
                          setEdit({
                            ...edit,
                            value: {
                              ...edit.value,
                              maxOutputTokens: Number(e.target.value),
                            },
                          })
                        }
                      />
                    </label>
                    <p className="ai-muted">
                      {tr(
                        "오류나 한도 초과 시 다른 모델로 자동 전환하지 않습니다.",
                      )}
                    </p>
                  </>
                )}
                {edit.kind === "models" && (
                  <>
                    <label htmlFor="ai-model-name">
                      {tr("모델 이름")}
                      <Input
                        id="ai-model-name"
                        required
                        maxLength={120}
                        value={edit.value.name}
                        onChange={(e) =>
                          setEdit({
                            ...edit,
                            value: { ...edit.value, name: e.target.value },
                          })
                        }
                        placeholder={tr("예: 그래픽 제작용 모델")}
                      />
                    </label>
                    <label>
                      {tr("제공사")}
                      <select
                        aria-label={tr("제공사")}
                        value={edit.value.provider}
                        disabled={usage.length > 0}
                        onChange={(e) =>
                          setEdit({
                            ...edit,
                            value: {
                              ...edit.value,
                              provider: e.target.value as AiProvider,
                              keyId: "",
                              model: "",
                            },
                          })
                        }
                      >
                        {Object.entries(aiProviders).map(([id, label]) => (
                          <option key={id} value={id}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      {tr("기존 연결 모델")}
                      <select
                        aria-label={tr("기존 연결 모델")}
                        value={
                          htmlAiModels.find(
                            (m) =>
                              m.model === edit.value.model &&
                              m.provider === edit.value.provider,
                          )?.id ?? "custom"
                        }
                        disabled={usage.length > 0}
                        onChange={(e) => {
                          const model = htmlAiModels.find(
                            (m) => m.id === e.target.value,
                          );
                          setEdit({
                            ...edit,
                            value: {
                              ...edit.value,
                              model: model?.model ?? "",
                              name:
                                edit.value.name ||
                                model?.label.split(" · ")[0] ||
                                "",
                            },
                          });
                        }}
                      >
                        <option value="custom">
                          {tr("직접 입력 · 연결 예정")}
                        </option>
                        {htmlAiModels
                          .filter((m) => m.provider === edit.value.provider)
                          .map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.label}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label htmlFor="ai-model-id">
                      {tr("모델 ID")}
                      <Input
                        id="ai-model-id"
                        required
                        maxLength={200}
                        readOnly={usage.length > 0}
                        value={edit.value.model}
                        onChange={(e) =>
                          setEdit({
                            ...edit,
                            value: { ...edit.value, model: e.target.value },
                          })
                        }
                        placeholder={tr("제공사의 모델 식별자")}
                      />
                    </label>
                    <fieldset className="ai-capability-options">
                      <legend>{tr("지원 능력")}</legend>
                      {Object.entries(aiCapabilities).map(([id, label]) => (
                        <label key={id} className="ai-check">
                          <input
                            type="checkbox"
                            checked={edit.value.capabilities.includes(
                              id as AiCapability,
                            )}
                            onChange={(e) =>
                              setEdit({
                                ...edit,
                                value: {
                                  ...edit.value,
                                  capabilities: e.target.checked
                                    ? [
                                        ...edit.value.capabilities,
                                        id as AiCapability,
                                      ]
                                    : edit.value.capabilities.filter(
                                        (c) => c !== id,
                                      ),
                                },
                              })
                            }
                          />
                          {label}
                        </label>
                      ))}
                    </fieldset>
                    <label>
                      {tr("연결할 API 키")}
                      <select
                        aria-label={tr("연결할 API 키")}
                        value={edit.value.keyId}
                        onChange={(e) =>
                          setEdit({
                            ...edit,
                            value: { ...edit.value, keyId: e.target.value },
                          })
                        }
                      >
                        <option value="">{tr("연결 안 함")}</option>
                        {settings.keys
                          .filter((k) => k.provider === edit.value.provider)
                          .map((k) => (
                            <option key={k.id} value={k.id}>
                              {k.name}
                              {!k.enabled
                                ? tr(" · 사용 중지")
                                : !k.configured
                                  ? tr(" · 미설정")
                                  : ""}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label className="ai-check">
                      <input
                        type="checkbox"
                        checked={edit.value.enabled}
                        onChange={(e) =>
                          setEdit({
                            ...edit,
                            value: { ...edit.value, enabled: e.target.checked },
                          })
                        }
                      />
                      {tr("모델 사용")}
                    </label>
                    <p className="ai-inline-note">
                      {liveAiModel(edit.value)
                        ? aiPriceLabel(edit.value)
                        : tr(
                            "직접 등록한 모델의 호출 연결은 후속 단계입니다. 능력 표시는 관리자가 지정한 값입니다.",
                          )}
                    </p>
                  </>
                )}
                {edit.kind === "keys" && (
                  <>
                    <label htmlFor="ai-key-name">
                      {tr("키 이름")}
                      <Input
                        id="ai-key-name"
                        required
                        maxLength={120}
                        value={edit.value.name}
                        onChange={(e) =>
                          setEdit({
                            ...edit,
                            value: { ...edit.value, name: e.target.value },
                          })
                        }
                        placeholder={tr("예: 디자인팀 제작용")}
                      />
                    </label>
                    <label>
                      {tr("제공사")}
                      <select
                        aria-label={tr("제공사")}
                        value={edit.value.provider}
                        disabled={!edit.isNew}
                        onChange={(e) =>
                          setEdit({
                            ...edit,
                            value: {
                              ...edit.value,
                              provider: e.target.value as AiProvider,
                            },
                          })
                        }
                      >
                        {Object.entries(aiProviders).map(([id, label]) => (
                          <option key={id} value={id}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    {existingKey?.source === "environment" ? (
                      <p className="ai-inline-note">
                        {tr(
                          "OPENROUTER_API_KEY · 서버 환경변수에서 관리합니다. 화면에서 교체하려면 별도 API 키를 추가하세요.",
                        )}
                      </p>
                    ) : (
                      <label htmlFor="ai-key-secret">
                        {edit.isNew ? tr("API 키") : tr("교체할 API 키")}
                        <Input
                          id="ai-key-secret"
                          aria-label={
                            edit.isNew ? tr("API 키") : tr("교체할 API 키")
                          }
                          type="password"
                          autoComplete="new-password"
                          required={edit.isNew}
                          minLength={8}
                          maxLength={4096}
                          value={secret}
                          onChange={(e) => setSecret(e.target.value)}
                          placeholder={
                            edit.isNew
                              ? tr("API 키를 입력하세요")
                              : tr("비워두면 현재 키 유지")
                          }
                        />
                        <small>
                          {tr("취소하거나 화면을 닫으면 키 입력을 지웁니다.")}
                        </small>
                      </label>
                    )}
                    {existingKey && (
                      <p className="ai-muted">
                        {tr("현재 키: ")}
                        <code>{existingKey.masked}</code> ·{" "}
                        {existingKey.configured
                          ? tr("등록됨 · 유효성 미검증")
                          : tr("미설정")}
                      </p>
                    )}
                    <label className="ai-check">
                      <input
                        type="checkbox"
                        checked={edit.value.enabled}
                        onChange={(e) =>
                          setEdit({
                            ...edit,
                            value: { ...edit.value, enabled: e.target.checked },
                          })
                        }
                      />
                      {tr("키 사용")}
                    </label>
                  </>
                )}
                {edit.kind !== "assignments" && (
                  <div className="ai-impact">
                    <strong>
                      {edit.kind === "keys" ? tr("연결 모델") : tr("적용 작업")}
                    </strong>
                    <p>
                      {usage.length
                        ? usage.join(" · ")
                        : tr("아직 연결하지 않았습니다.")}
                    </p>
                    {usage.length > 0 && (
                      <small>
                        {tr(
                          "사용을 중지하면 연결된 AI 요청도 중지됩니다. 삭제하려면 연결을 먼저 해제하세요.",
                        )}
                      </small>
                    )}
                  </div>
                )}
              </fieldset>
              {formError && (
                <div className="ai-error" role="alert">
                  {formError}
                  {formError.includes("다른 화면") && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={async () => {
                        try {
                          const result = await connection.read();
                          setSettings(result.settings);
                          setToken(result.token ?? "");
                          setEdit({
                            ...edit,
                            revision: result.settings.revision,
                          });
                          setFormError("");
                          setNotice(
                            "최신 설정을 불러왔습니다. 유지된 입력을 검토한 뒤 저장하세요.",
                          );
                        } catch {
                          setFormError(
                            "최신 설정을 불러오지 못했습니다. 입력은 유지됩니다.",
                          );
                        }
                      }}
                    >
                      {tr("입력 유지하고 최신 설정 불러오기")}
                    </Button>
                  )}
                </div>
              )}
              {confirmDelete && (
                <div className="ai-error">
                  <p>
                    {tr("이 {{value0}}를 삭제할까요?", {
                      value0: edit.kind === "keys" ? tr("API 키") : tr("모델"),
                    })}
                  </p>
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={saving}
                    onClick={() =>
                      void save({
                        type:
                          edit.kind === "keys" ? "delete-key" : "delete-model",
                        id: edit.value.id,
                      })
                    }
                  >
                    {tr("삭제 확인")}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setConfirmDelete(false)}
                  >
                    {tr("계속 편집")}
                  </Button>
                </div>
              )}
              <DialogFooter>
                {canDelete && (
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={saving || usage.length > 0}
                    onClick={() => setConfirmDelete(true)}
                  >
                    {tr("삭제")}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  disabled={saving}
                  onClick={close}
                >
                  {tr("취소")}
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving ? tr("저장 중…") : tr("저장")}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
