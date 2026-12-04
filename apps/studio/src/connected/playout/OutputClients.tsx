import { Link } from "@tanstack/react-router";
import type { PaginationState, SortingState } from "@tanstack/react-table";
import {
  type OutputClient,
  type OutputDiscoveryPage,
  outputClientLaunchReceiptSchema,
  outputClientPageSchema,
  outputClientReceiptSchema,
  outputClientSchema,
  outputClientStatusSchema,
  outputDiscoveryPageSchema,
} from "@webcg/contracts";
import {
  Cable,
  Copy,
  ExternalLink,
  Plus,
  RefreshCw,
  Unplug,
} from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { emptyDateFilter } from "../../components/broadcast-date";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import {
  CollectionPaginationSurface,
  CollectionTableSurface,
  type Column,
  useCollectionTableSurface,
} from "../../features/library/CollectionTableSurface";
import { tr, useLocale } from "../../i18n";
import type { Item } from "../../model";
import { messageFor, RequestError } from "../../services/api";
import { useWorkspaceApi } from "../context";

type Pending = {
  id: string;
  path: string;
  body: unknown;
  kind: "register" | "change";
};
/** Reuses the approved management list and dialogs. No CasparCG IP or hardware success mock. */
export function OutputClients() {
  useLocale();
  const api = useWorkspaceApi();
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const [clients, setClients] = useState<OutputClient[]>([]);
  const [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [query, setQuery] = useState(""),
    [status, setStatus] = useState("all"),
    [attempt, retry] = useState(0);
  const [sorting, setSorting] = useState<SortingState>([]),
    [pagination, setPagination] = useState<PaginationState>({
      pageIndex: 0,
      pageSize: 10,
    });
  const [selected, setSelected] = useState<string | null>(null),
    [create, setCreate] = useState(false);
  const [label, setLabel] = useState(""),
    [outlets, setOutlets] = useState<Array<"1TV" | "2TV">>(["1TV"]);
  const [outlet, setOutlet] = useState<"1TV" | "2TV">("1TV"),
    [projectId, setProjectId] = useState("");
  const [projects, setProjects] = useState<OutputDiscoveryPage["items"]>([]),
    [projectLoading, setProjectLoading] = useState(false);
  const [secret, setSecret] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false),
    [retrySame, setRetrySame] = useState(false);
  const pending = useRef<Pending | null>(null),
    writing = useRef(false),
    abort = useRef(new AbortController());
  const current = clients.find((item) => item.id === selected) ?? null;
  const canRegister =
    api.allowed("playout.rehearse") && api.allowed("asset.use");
  const canChange =
    canRegister && current?.ownerActorId === api.owner && !current.revoked;
  const scopeKey = `${api.owner}:${api.workspace}:${auth.phase}:${canRegister}`;
  useEffect(() => {
    void scopeKey;
    void api;
    abort.current.abort();
    abort.current = new AbortController();
    pending.current = null;
    writing.current = false;
    setBusy(false);
    setUncertain(false);
    setRetrySame(false);
    setSecret("");
    setSelected(null);
    setCreate(false);
    setClients([]);
    setNotice("");
    return () => abort.current.abort();
  }, [api, scopeKey]);
  useEffect(() => {
    void attempt;
    void auth.phase;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    async function load() {
      let after: string | null = null;
      const items: OutputClient[] = [];
      do {
        const params = new URLSearchParams({
          limit: "100",
          ...(after ? { after } : {}),
        });
        const page = outputClientPageSchema.parse(
          await api.request(`/output-clients?${params}`, {
            signal: controller.signal,
          }),
        );
        if (page.items.some((item) => item.workspaceId !== api.workspace))
          throw Error("output_client_scope");
        items.push(...page.items);
        after = page.nextCursor;
      } while (after);
      if (!controller.signal.aborted) setClients(items);
    }
    if (api.allowed())
      void load()
        .catch((e) => {
          if (!controller.signal.aborted) setError(messageFor(e));
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    else {
      setClients([]);
      setLoading(false);
    }
    return () => controller.abort();
  }, [api, attempt, auth.phase]);
  useEffect(() => {
    void attempt;
    const controller = new AbortController();
    setProjects([]);
    setProjectLoading(true);
    async function load() {
      let after: string | null = null;
      const items: OutputDiscoveryPage["items"] = [];
      do {
        const params = new URLSearchParams({
          outlet,
          limit: "100",
          ...(after ? { after } : {}),
        });
        const page = outputDiscoveryPageSchema.parse(
          await api.request(`/output-projects?${params}`, {
            signal: controller.signal,
          }),
        );
        if (page.workspaceId !== api.workspace || page.outlet !== outlet)
          throw Error("output_project_scope");
        items.push(...page.items);
        after = page.nextCursor;
      } while (after);
      if (!controller.signal.aborted) setProjects(items);
    }
    if (selected)
      void load()
        .catch((e) => {
          if (!controller.signal.aborted) setError(messageFor(e));
        })
        .finally(() => {
          if (!controller.signal.aborted) setProjectLoading(false);
        });
    else setProjectLoading(false);
    return () => controller.abort();
  }, [api, selected, outlet, attempt]);
  function update(record: OutputClient) {
    if (record.workspaceId !== api.workspace)
      throw Error("output_client_scope");
    setClients((items) => [
      ...items.filter((item) => item.id !== record.id),
      record,
    ]);
  }
  function select(id: string) {
    const record = clients.find((item) => item.id === id);
    if (!record) return;
    setSecret("");
    setNotice("");
    setSelected(id);
    setOutlet(record.binding?.outlet ?? record.outlets[0] ?? "1TV");
    setProjectId(record.binding?.projectId ?? "");
  }
  async function write(request: Pending) {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setError("");
    setSecret("");
    setNotice("");
    pending.current = request;
    const signal = abort.current.signal;
    try {
      const raw = await api.request(request.path, {
        method: request.path.endsWith("/binding") ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request.body),
        signal,
      });
      const receipt = request.path.endsWith("/binding")
        ? { client: outputClientSchema.parse(raw), credential: null }
        : outputClientReceiptSchema.parse(raw);
      if (signal.aborted) return;
      if (
        receipt.client.id !== request.id ||
        receipt.client.ownerActorId !== api.owner
      )
        throw Error("output_client_response_mismatch");
      update(receipt.client);
      setSecret(receipt.credential ?? "");
      setSelected(receipt.client.id);
      setCreate(false);
      setOutlet(
        receipt.client.binding?.outlet ?? receipt.client.outlets[0] ?? "1TV",
      );
      setProjectId(receipt.client.binding?.projectId ?? "");
      setNotice(
        receipt.credential
          ? "접속 키는 지금 한 번만 표시됩니다. 연결 클라이언트에 보관하세요."
          : "서버의 연결 정보를 확인했습니다.",
      );
      pending.current = null;
      setUncertain(false);
      setRetrySame(false);
      retry((n) => n + 1);
    } catch (e) {
      if (signal.aborted) return;
      setError(messageFor(e));
      if (e instanceof RequestError && e.status >= 400 && e.status < 500) {
        pending.current = null;
        setUncertain(false);
        setRetrySame(false);
      } else {
        setUncertain(true);
        setRetrySame(false);
      }
    } finally {
      if (!signal.aborted) {
        writing.current = false;
        setBusy(false);
      }
    }
  }
  async function resolve() {
    const request = pending.current;
    if (!request || writing.current) return;
    if (retrySame) {
      await write(request);
      return;
    }
    writing.current = true;
    setBusy(true);
    const signal = abort.current.signal;
    try {
      const record = outputClientSchema.parse(
        await api.request(`/output-clients/${encodeURIComponent(request.id)}`, {
          signal,
        }),
      );
      if (signal.aborted) return;
      if (record.id !== request.id || record.workspaceId !== api.workspace)
        throw Error("output_client_scope");
      update(record);
      const expected =
        request.kind === "register"
          ? 0
          : Reflect.get(request.body as object, "expectedRevision");
      if (record.revision === expected) {
        setRetrySame(true);
        setNotice("변경 결과가 없습니다. 같은 요청을 재시도할 수 있습니다.");
        return;
      }
      pending.current = null;
      setUncertain(false);
      setRetrySame(false);
      setCreate(false);
      setSelected(record.id);
      setOutlet(record.binding?.outlet ?? record.outlets[0] ?? "1TV");
      setProjectId(record.binding?.projectId ?? "");
      setNotice(
        "서버의 현재 값을 다시 불러왔습니다. 접속 키 응답을 받지 못했다면 연결을 지정하기 전에 새 키를 발급하세요.",
      );
      retry((n) => n + 1);
    } catch (e) {
      if (!signal.aborted) {
        if (e instanceof RequestError && e.status === 404) {
          setRetrySame(true);
          setNotice("등록 결과가 없습니다. 같은 요청을 재시도할 수 있습니다.");
        } else setError(messageFor(e));
      }
    } finally {
      if (!signal.aborted) {
        writing.current = false;
        setBusy(false);
      }
    }
  }
  const selectedProject = projects.find(
    (item) => item.project.id === projectId,
  );
  async function launch() {
    if (!current || writing.current) return;
    const child = window.open("about:blank", "_blank");
    if (!child) {
      setError("출력 창을 열 수 있도록 팝업을 허용하세요.");
      return;
    }
    child.opener = null;
    writing.current = true;
    setBusy(true);
    setError("");
    const signal = abort.current.signal;
    try {
      const state = outputClientStatusSchema.parse(
        await api.request(
          `/output-clients/${encodeURIComponent(current.id)}/status`,
          { signal },
        ),
      );
      if (state.client.revision !== current.revision)
        throw new RequestError(409, "revision_conflict");
      const receipt = outputClientLaunchReceiptSchema.parse(
        await api.request(
          `/output-clients/${encodeURIComponent(current.id)}/renderer-bootstrap`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal,
            body: JSON.stringify({
              expectedRevision: current.revision,
              expectedRendererGeneration: state.rendererGeneration,
            }),
          },
        ),
      );
      if (signal.aborted) {
        child.close();
        return;
      }
      if (
        receipt.clientId !== current.id ||
        receipt.bindingRevision !== current.revision
      )
        throw Error("output_client_scope");
      child.location.replace(receipt.rendererUrl);
      setNotice(
        "출력 창을 열었습니다. 실제 준비·적용 상태는 송출 작업 화면에서 확인하세요.",
      );
    } catch (e) {
      child.close();
      if (!signal.aborted) setError(messageFor(e));
    } finally {
      if (!signal.aborted) {
        writing.current = false;
        setBusy(false);
      }
    }
  }
  const stateLabel = (record: OutputClient) =>
    record.revoked
      ? "철회됨"
      : record.expiresAtMs <= Date.now()
        ? "기간 만료"
        : record.binding
          ? "연결 지정됨"
          : "등록됨";
  const items: Item[] = clients.map((record) => ({
    id: record.id,
    title: record.label,
    program: record.outlets.join(" · "),
    owner: record.ownerActorId === api.owner ? "나" : record.ownerActorId,
    status: stateLabel(record),
    date: "",
    detail: record.id,
    variant: 0,
  }));
  const columns: Column[] = [
    {
      id: "name",
      get label() {
        return tr("이름");
      },
      width: 240,
      render: (item) => (
        <Button
          variant="link"
          onClick={() => select(item.id)}
          disabled={busy || uncertain}
        >
          {item.title}
        </Button>
      ),
    },
    {
      id: "program",
      get label() {
        return tr("매체");
      },
      width: 100,
      render: (item) => item.program,
    },
    {
      id: "owner",
      get label() {
        return tr("등록자");
      },
      width: 160,
      render: (item) => item.owner,
    },
    {
      id: "status",
      get label() {
        return tr("연결 설정");
      },
      width: 150,
      render: (item) => item.status,
    },
  ];
  const model = useCollectionTableSurface({
    items,
    filter: {
      ...emptyDateFilter,
      archive: "all",
      query,
      program: "all",
      status,
    },
    sorting,
    pagination,
    onSortingChange: setSorting,
    onPaginationChange: setPagination,
    customColumns: columns,
  });
  const resetDialog = () => {
    if (busy || uncertain) return;
    setCreate(false);
    setSelected(null);
    setSecret("");
    setNotice("");
  };
  return (
    <section className="page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">{tr("운영 관리")}</div>
          <h1>{tr("연동·출력 장비")}</h1>
          <p>{tr("허용된 매체의 프로젝트와 독립 출력 창을 연결합니다.")}</p>
        </div>
        <div className="playout-tools">
          <Button
            variant="quiet"
            size="icon"
            aria-label={tr("출력 클라이언트 새로 확인")}
            onClick={() => retry((n) => n + 1)}
            disabled={busy || uncertain}
          >
            <RefreshCw />
          </Button>
          <Button
            variant="quiet"
            className="ui-tonal-action"
            size="icon"
            aria-label={tr("출력 클라이언트 등록")}
            disabled={!canRegister || busy || uncertain}
            onClick={() => {
              setSelected(null);
              setSecret("");
              setNotice("");
              setLabel("");
              setProjectId("");
              setOutlets(["1TV"]);
              setCreate(true);
            }}
          >
            <Plus />
          </Button>
        </div>
      </div>
      <div className="collection-toolbar">
        <Input
          aria-label={tr("출력 클라이언트 검색")}
          placeholder={tr("이름·매체 검색")}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPagination((p) => ({ ...p, pageIndex: 0 }));
          }}
        />
        <select
          aria-label={tr("출력 클라이언트 상태")}
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="all">{tr("모든 상태")}</option>
          {["등록됨", "연결 지정됨", "철회됨", "기간 만료"].map((item) => (
            <option key={item}>{item}</option>
          ))}
        </select>
      </div>
      {error && (
        <p className="inline-notice" role="alert">
          {tr(error)}
        </p>
      )}
      {uncertain && (
        <p role="status">
          {tr("요청 결과를 확인하는 동안 연결 설정을 잠시 잠급니다.")}{" "}
          <Button onClick={() => void resolve()} disabled={busy}>
            {retrySame ? tr("같은 요청 재시도") : tr("결과 확인")}
          </Button>
        </p>
      )}
      {loading ? (
        <p role="status">{tr("출력 클라이언트를 확인하는 중입니다.")}</p>
      ) : clients.length ? (
        <>
          <CollectionTableSurface
            model={model}
            label={tr("출력 클라이언트")}
            selectedId={selected ?? undefined}
          />
          <CollectionPaginationSurface
            model={model}
            label={tr("출력 클라이언트")}
          />
        </>
      ) : (
        <section className="panel connected-empty">
          <Cable aria-hidden="true" />
          <p>{tr("등록된 출력 클라이언트가 없습니다.")}</p>
          <p>
            {tr(
              "송출 실행 권한이 있는 사용자가 클라이언트를 등록할 수 있습니다.",
            )}
          </p>
        </section>
      )}
      <Dialog
        open={create || !!current}
        onOpenChange={(open) => {
          if (!open) resetDialog();
        }}
      >
        <DialogContent className="playout-dialog playout-execution-dialog">
          <DialogHeader>
            <DialogTitle>
              {create ? tr("출력 클라이언트 등록") : current?.label}
            </DialogTitle>
            <DialogDescription>
              {tr(
                "프로젝트 조회와 출력 연결용입니다. CasparCG 주소 설정은 장비 쪽에서 관리합니다.",
              )}
            </DialogDescription>
          </DialogHeader>
          {error && <p role="alert">{tr(error)}</p>}
          {notice && <p role="status">{tr(notice)}</p>}
          {create ? (
            <fieldset disabled={busy || uncertain}>
              <legend>{tr("등록 정보")}</legend>
              <label htmlFor="output-client-name">
                {tr("이름")}
                <Input
                  id="output-client-name"
                  aria-label={tr("출력 클라이언트 이름")}
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  maxLength={80}
                />
              </label>
              <div className="playout-tools">
                {(["1TV", "2TV"] as const).map((media) => (
                  <label key={media}>
                    <input
                      type="checkbox"
                      checked={outlets.includes(media)}
                      onChange={(e) =>
                        setOutlets((previous) =>
                          e.target.checked
                            ? [...previous, media]
                            : previous.filter((item) => item !== media),
                        )
                      }
                    />
                    {media}
                  </label>
                ))}
              </div>
              <Button
                disabled={!label.trim() || !outlets.length}
                onClick={() => {
                  const id = crypto.randomUUID();
                  void write({
                    id,
                    path: "/output-clients",
                    body: { id, label: label.trim(), outlets },
                    kind: "register",
                  });
                }}
              >
                {tr("등록")}
              </Button>
            </fieldset>
          ) : (
            current && (
              <>
                <p className="playout-muted">
                  {tr(
                    "{{value0}} · 연결 버전 {{value1}} ·{{value2}}{{value3}}",
                    {
                      value0: stateLabel(current),
                      value1: current.revision,
                      value2: " ",
                      value3: current.outlets.join(" · "),
                    },
                  )}
                </p>
                {secret && (
                  <label htmlFor="output-client-secret">
                    {tr("접속 키")}
                    <div className="playout-tools">
                      <Input
                        id="output-client-secret"
                        type="password"
                        aria-label={tr("출력 클라이언트 접속 키")}
                        value={secret}
                        readOnly
                        onFocus={(e) => e.target.select()}
                      />
                      <Button
                        variant="quiet"
                        aria-label={tr("접속 키 복사")}
                        onClick={() =>
                          void navigator.clipboard
                            .writeText(secret)
                            .then(() => setNotice("접속 키를 복사했습니다."))
                            .catch(() =>
                              setError("접속 키 입력칸에서 직접 복사하세요."),
                            )
                        }
                      >
                        <Copy />
                      </Button>
                    </div>
                  </label>
                )}
                <fieldset disabled={!canChange || busy || uncertain}>
                  <legend>{tr("출력 연결")}</legend>
                  <label>
                    {tr("매체")}
                    <select
                      aria-label={tr("출력 연결 매체")}
                      value={outlet}
                      onChange={(e) => {
                        setOutlet(e.target.value as "1TV" | "2TV");
                        setProjectId("");
                      }}
                    >
                      {current.outlets.map((media) => (
                        <option key={media}>{media}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {tr("프로젝트")}
                    <select
                      aria-label={tr("출력 연결 프로젝트")}
                      value={projectId}
                      onChange={(e) => setProjectId(e.target.value)}
                      disabled={projectLoading}
                    >
                      <option value="">{tr("프로젝트 선택")}</option>
                      {projects.map((item) => (
                        <option
                          key={item.project.id}
                          value={item.project.id}
                          disabled={!item.execution || item.conversionRequired}
                        >
                          {item.project.title}
                          {!item.execution ? tr(" · 출력 준비 필요") : ""}
                          {item.conversionRequired
                            ? tr(" · 배치 변환 필요")
                            : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="playout-muted">
                    {selectedProject?.execution
                      ? `${selectedProject.execution.identity.profile.toUpperCase()} · ${selectedProject.execution.confirmation.state === "confirmed" ? "출력 확인됨" : "출력 확인 전"}`
                      : tr(
                          "송출 작업 화면에서 조작하기로 출력을 준비한 프로젝트를 선택하세요.",
                        )}
                  </p>
                  <div className="playout-tools">
                    <Button
                      disabled={!selectedProject?.execution}
                      onClick={() => {
                        if (!selectedProject?.execution) return;
                        void write({
                          id: current.id,
                          path: `/output-clients/${encodeURIComponent(current.id)}/binding`,
                          kind: "change",
                          body: {
                            expectedRevision: current.revision,
                            binding: {
                              projectId: selectedProject.project.id,
                              sessionId:
                                selectedProject.execution.identity.sessionId,
                              profile:
                                selectedProject.execution.identity.profile,
                              outlet,
                            },
                          },
                        });
                      }}
                    >
                      {tr("선택 프로젝트 연결")}
                    </Button>
                    <Button
                      variant="quiet"
                      className="ui-tonal-action"
                      disabled={!current.binding}
                      onClick={() => void launch()}
                    >
                      <ExternalLink />
                      {tr("출력 창 열기")}
                    </Button>
                  </div>
                  {current.binding && (
                    <div className="playout-tools">
                      <Link
                        to="/playout/$projectId"
                        params={{ projectId: current.binding.projectId }}
                        search={{ workspace: api.workspace }}
                      >
                        {tr("송출 작업 화면")}
                      </Link>
                      <Button
                        variant="quiet"
                        aria-label={tr("출력 클라이언트 연결 해제")}
                        onClick={() =>
                          void write({
                            id: current.id,
                            path: `/output-clients/${encodeURIComponent(current.id)}/binding`,
                            kind: "change",
                            body: {
                              expectedRevision: current.revision,
                              binding: null,
                            },
                          })
                        }
                      >
                        <Unplug />
                        {tr("연결 해제")}
                      </Button>
                    </div>
                  )}
                </fieldset>
                {canChange && (
                  <div className="playout-tools">
                    <Button
                      variant="quiet"
                      className="ui-tonal-action"
                      disabled={busy || uncertain || !!current.binding}
                      onClick={() =>
                        void write({
                          id: current.id,
                          path: `/output-clients/${encodeURIComponent(current.id)}/rotate`,
                          kind: "change",
                          body: { expectedRevision: current.revision },
                        })
                      }
                    >
                      {tr("접속 키 다시 발급")}
                    </Button>
                    <Button
                      variant="quiet"
                      disabled={busy || uncertain}
                      onClick={() =>
                        void write({
                          id: current.id,
                          path: `/output-clients/${encodeURIComponent(current.id)}/revoke`,
                          kind: "change",
                          body: { expectedRevision: current.revision },
                        })
                      }
                    >
                      {tr("접속 철회")}
                    </Button>
                  </div>
                )}
              </>
            )
          )}
          {uncertain && (
            <Button disabled={busy} onClick={() => void resolve()}>
              {retrySame ? tr("같은 요청 재시도") : tr("결과 확인")}
            </Button>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
