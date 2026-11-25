import { useBlocker } from "@tanstack/react-router";
import {
  type CuesheetDesignChoice,
  type CuesheetDesignPlan,
  type CuesheetDesignPlanRow,
  canonicalJson,
  cuesheetDesignPlanSchema,
  findHtmlProgramDesignSourceMapping,
  findProgramDesignSourceMapping,
  type GraphicPublication,
  type GraphicUsage,
  type HtmlCuesheetUsage,
  htmlPublicationSchema,
  isCuesheetGraphic,
  isCuesheetHtml,
  type ProgramDesignCatalog,
  type ProgramDesignMapping,
  type ProgramDesignRelease,
  parseCuesheetItem,
  parseGraphicPublication,
  remapHtmlProgramDesignUsage,
  remapProgramDesignData,
} from "@webcg/contracts";
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { UsagePreview } from "../../components/UsagePreview";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { tr, useLocale } from "../../i18n";
import {
  type CuesheetRecord,
  type CuesheetSummary,
  cuesheetMessageFor,
  type GraphicApi,
} from "../../services/api";
import { CuesheetWrite } from "../../services/cuesheet-write";
import { workspaceAssetFetcher } from "../../services/workspace-assets";
import { prepareCuesheetItem } from "../cuesheet/prepare-cuesheet";
import { HtmlSubmittedUsage } from "../html-editor/HtmlCuesheet";
import { programReleasePages, useProgramRead } from "./program-api";

type DesignUsage = GraphicUsage | HtmlCuesheetUsage;
const isDesignUsage = (
  item: CuesheetRecord["items"][number],
): item is DesignUsage => isCuesheetGraphic(item) || isCuesheetHtml(item);

function readCue(api: GraphicApi, id: string, raw: CuesheetRecord) {
  if (
    raw.cuesheet.workspaceId !== api.workspace ||
    raw.cuesheet.id !== id ||
    !Number.isSafeInteger(raw.cuesheet.revision) ||
    raw.cuesheet.revision < 1
  )
    throw Error("invalid_response");
  return { ...raw, items: raw.items.map((i) => parseCuesheetItem(i)) };
}
export function ProgramCueTheme({
  api,
  cue,
  catalog,
  programId,
  currentRecord,
  disabled = false,
  onApplied,
}: {
  api: GraphicApi;
  cue: Pick<CuesheetSummary, "id" | "title" | "revision">;
  catalog: ProgramDesignCatalog;
  programId: string;
  currentRecord?: CuesheetRecord;
  disabled?: boolean;
  onApplied?: (record: CuesheetRecord) => void;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const read = useCallback(
    async (signal: AbortSignal) =>
      readCue(
        api,
        cue.id,
        await api.request<CuesheetRecord>(
          `/cuesheets/${encodeURIComponent(cue.id)}`,
          { signal },
        ),
      ),
    [api, cue.id],
  );
  const head = useProgramRead(api, `cue-theme:${cue.id}:${cue.revision}`, read);
  const ref = (currentRecord ?? head.value)?.cuesheet.designRef;
  const label = ref
    ? `${catalog.versions.find((v) => v.id === ref.id)?.title ?? ref.id} · v${ref.revision}`
    : "미지정";
  return (
    <div className="cue-theme-control">
      <span data-testid="cue-theme">
        {head.error
          ? tr("테마 확인 필요")
          : head.loading && !head.value
            ? tr("테마 확인 중…")
            : label}
      </span>
      {api.allowed("cuesheet.edit") && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled || head.loading || !!head.error}
              title={
                disabled
                  ? tr(
                      "미저장 입력과 진행 중인 작업을 저장한 뒤 테마를 변경하세요.",
                    )
                  : tr("이 큐시트의 디자인 테마 변경")
              }
              onClick={() => setNotice("")}
            >
              {tr("테마 변경")}
            </Button>
          </DialogTrigger>
          {open && (
            <ThemeChange
              api={api}
              cue={cue}
              catalog={catalog}
              programId={programId}
              initial={currentRecord ?? head.value}
              close={() => setOpen(false)}
              applied={(record) => {
                setOpen(false);
                head.refresh();
                onApplied?.(record);
                if (!onApplied)
                  setNotice(
                    "큐시트 디자인을 반영했습니다. 송출 프로젝트는 유지됩니다.",
                  );
              }}
            />
          )}
        </Dialog>
      )}
      {notice && <p role="status">{tr(notice)}</p>}
    </div>
  );
}
function ThemeChange({
  api,
  cue,
  catalog,
  programId,
  initial,
  close,
  applied,
}: {
  api: GraphicApi;
  cue: Pick<CuesheetSummary, "id" | "title" | "revision">;
  catalog: ProgramDesignCatalog;
  programId: string;
  initial: CuesheetRecord | null;
  close: () => void;
  applied: (record: CuesheetRecord) => void;
}) {
  useLocale();
  const [selection, setSelection] = useState("");
  const [policy, setPolicy] = useState<"keep" | "reset" | undefined>();
  const [choices, setChoices] = useState<CuesheetDesignChoice[] | null>(null);
  const [record, setRecord] = useState(initial);
  const [error, setError] = useState("");
  const readOptions = useCallback(
    async (signal: AbortSignal) => {
      const tasks = catalog.versions.filter((v) => v.publishedRevision),
        output: ProgramDesignRelease[][] = new Array(tasks.length);
      let index = 0;
      await Promise.all(
        Array.from({ length: Math.min(4, tasks.length) }, async () => {
          while (index < tasks.length) {
            const i = index++,
              v = tasks[i];
            if (v)
              output[i] = await programReleasePages(
                api,
                programId,
                v.id,
                signal,
              );
          }
        }),
      );
      return output.flat();
    },
    [api, programId, catalog.versions],
  );
  const options = useProgramRead(
    api,
    `cue-theme-options:${programId}`,
    readOptions,
  );
  const target =
    options.value?.find(
      (v) =>
        `${v.id}:${v.revision}` ===
        (selection ||
          (record?.cuesheet.designRef
            ? `${record.cuesheet.designRef.id}:${record.cuesheet.designRef.revision}`
            : "")),
    ) ?? options.value?.[0];
  const sourceKey = canonicalJson([
    record?.cuesheet.revision,
    target?.id,
    target?.revision,
    choices,
  ]);
  const readPlan = useCallback(
    async (signal: AbortSignal) => {
      if (!record || !target) return null;
      const plan = cuesheetDesignPlanSchema.parse(
        await api.request(
          `/cuesheets/${encodeURIComponent(cue.id)}/design-plan`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              expectedRevision: record.cuesheet.revision,
              design: { id: target.id, revision: target.revision },
              ...(choices ? { choices } : {}),
            }),
            signal,
          },
        ),
      );
      const ids = record.items.filter(isDesignUsage).map((i) => i.id);
      if (
        plan.cuesheetId !== cue.id ||
        plan.revision !== record.cuesheet.revision ||
        plan.design.programId !== programId ||
        plan.design.id !== target.id ||
        plan.design.revision !== target.revision ||
        plan.rows.length !== ids.length ||
        new Set(plan.rows.map((r) => r.itemId)).size !== ids.length ||
        plan.rows.some((r) => !ids.includes(r.itemId))
      )
        throw Error("invalid_response");
      return plan as CuesheetDesignPlan;
    },
    [api, cue.id, programId, record, target, choices],
  );
  const plan = useProgramRead(api, sourceKey, readPlan);
  const reviewed = useRef<{
    revision: number;
    id: string;
    designRevision: number;
  } | null>(null);
  const writer = useMemo(
    () =>
      new CuesheetWrite<CuesheetRecord>(api, cuesheetMessageFor, (result) => {
        const parsed = readCue(api, cue.id, result);
        const r = reviewed.current;
        if (
          !r ||
          parsed.cuesheet.revision !== r.revision + 1 ||
          parsed.cuesheet.designRef?.id !== r.id ||
          parsed.cuesheet.designRef.revision !== r.designRevision
        )
          throw Error("invalid_response");
        return parsed;
      }),
    [api, cue.id],
  );
  const write = useSyncExternalStore(writer.subscribe, writer.snapshot);
  useBlocker({
    shouldBlockFn: () => !!writer.snapshot().pending,
    enableBeforeUnload: !!write.pending,
  });
  const locked = !!write.pending || !api.allowed("cuesheet.edit");
  const native = record?.items.filter(isCuesheetGraphic) ?? [];
  const adjusted = native.some(
    (i) => Object.keys(i.instance.overrides).length > 0,
  );
  const proposal = plan.value;
  const prepare = useCallback(
    async (signal: AbortSignal) => {
      if (!record || !proposal) return null;
      const auth = api.session.snapshot();
      const transport = workspaceAssetFetcher({
        apiOrigin: location.origin,
        workspaceId: api.workspace,
        accessToken: () =>
          api.allowed("asset.use") && api.session.snapshot() === auth
            ? api.session.accessToken()
            : Promise.resolve(null),
      });
      const fetchAsset: typeof transport = (url, init) =>
        transport(url, {
          ...init,
          signal: AbortSignal.any([signal, init.signal]),
        });
      const issues: string[] = [];
      for (const row of proposal.rows) {
        if (!row.selectedMappingKey) continue;
        const item = record.items
          .filter(isDesignUsage)
          .find((i) => i.id === row.itemId);
        const mapping = proposal.design.mappings.find(
          (m) => m.key === row.selectedMappingKey,
        );
        if (!item || !mapping) throw Error("디자인 연결을 확인하세요.");
        const resolved = await resolveThemeUsage(
          api,
          item,
          proposal,
          mapping,
          policy === "keep",
          signal,
        );
        const reason = await prepareCuesheetItem(
          api,
          resolved.usage,
          signal,
          fetchAsset,
        );
        if (reason) issues.push(`${row.title}: ${reason}`);
      }
      return issues;
    },
    [api, record, proposal, policy],
  );
  const preparation = useProgramRead(
    api,
    `theme-output:${sourceKey}:${policy ?? "reset"}`,
    prepare,
  );
  const makeChoices = (
    mapping?: { itemId: string; key: string | null },
    nextPolicy = policy,
  ) =>
    proposal?.rows
      .filter(
        (row) =>
          row.selectedMappingKey !== null ||
          row.excluded ||
          row.itemId === mapping?.itemId,
      )
      .map((row) => ({
        itemId: row.itemId,
        mappingKey:
          mapping?.itemId === row.itemId ? mapping.key : row.selectedMappingKey,
        keepOverrides: nextPolicy === "keep",
      })) ?? [];
  const blocked =
    !proposal ||
    plan.loading ||
    !!plan.error ||
    !!options.error ||
    options.loading ||
    locked ||
    preparation.loading ||
    !!preparation.error ||
    !preparation.value ||
    preparation.value.length > 0 ||
    (!choices &&
      record?.cuesheet.designRef?.id === target?.id &&
      record?.cuesheet.designRef?.revision === target?.revision) ||
    (adjusted && !policy) ||
    proposal.rows.some((r) => r.selectedMappingKey === null && !r.excluded) ||
    proposal.rows.some(
      (r) =>
        r.selectedMappingKey !== null &&
        !(policy === "keep" ? r.keepValid : r.resetValid),
    );
  const accept = (result: CuesheetRecord | null) => {
    if (result) applied(result);
  };
  const currentRef = record?.cuesheet.designRef;
  const currentThemeTitle = currentRef
    ? (catalog.versions.find((v) => v.id === currentRef.id)?.title ??
      currentRef.id)
    : null;
  const currentThemeLabel = currentRef
    ? `${currentThemeTitle} · v${currentRef.revision}`
    : tr("미지정");
  const changedCount =
    proposal?.rows.filter((row) => row.selectedMappingKey !== null).length ?? 0;
  const keptCount =
    proposal?.rows.filter(
      (row) => row.selectedMappingKey === null && row.excluded,
    ).length ?? 0;
  const unresolvedCount =
    proposal?.rows.filter(
      (row) => row.selectedMappingKey === null && !row.excluded,
    ).length ?? 0;
  return (
    <DialogContent
      className="theme-change-dialog"
      showCloseButton={!write.pending}
      onEscapeKeyDown={(e) => {
        if (write.pending) e.preventDefault();
      }}
      onInteractOutside={(e) => {
        if (write.pending) e.preventDefault();
      }}
    >
      <DialogHeader>
        <DialogTitle>{tr("큐시트 디자인 테마 변경")}</DialogTitle>
        <DialogDescription>
          {tr(
            "{{value0}}의 그래픽에만 적용합니다. 프로그램 기본 테마와 다른 큐시트는 유지됩니다.",
            { value0: cue.title },
          )}
        </DialogDescription>
      </DialogHeader>
      <div className="theme-change-body">
        <div className="theme-change-field">
          <div className="theme-change-field-head">
            <label htmlFor="cue-theme-choice">{tr("적용할 디자인 테마")}</label>
            <span className="theme-change-current">
              {tr("현재: {{value0}}", { value0: currentThemeLabel })}
            </span>
          </div>
          <select
            id="cue-theme-choice"
            value={target ? `${target.id}:${target.revision}` : ""}
            disabled={locked || options.loading}
            onChange={(e) => {
              setSelection(e.target.value);
              setChoices(null);
              setPolicy(undefined);
            }}
          >
            {!options.value?.length && (
              <option value="">{tr("게시된 테마 없음")}</option>
            )}
            {options.value?.map((v) => (
              <option
                key={`${v.id}:${v.revision}`}
                value={`${v.id}:${v.revision}`}
              >
                {v.title} · v{v.revision}
              </option>
            ))}
          </select>
        </div>
        <div className="theme-change-preview">
          {record && proposal ? (
            <CueThemePreview
              api={api}
              record={record}
              plan={proposal}
              keep={policy === "keep"}
            />
          ) : (
            <span>{tr("비교 자료를 준비하고 있습니다.")}</span>
          )}
          <div className="theme-change-summary">
            <strong>{tr("문구·이미지·순서 유지")}</strong>
            <p>
              {tr(
                "{{value0}}개 연결 그래픽의 디자인을 함께 바꿉니다. 현재 게시본 유지를 선택한 항목은 그대로 유지합니다.",
                {
                  value0: changedCount,
                },
              )}
            </p>
            <p>{tr("송출 프로젝트의 화면은 바뀌지 않습니다.")}</p>
            {proposal && (
              <div className="theme-change-stats">
                <span data-stat="changed">
                  {tr("변경 {{value0}}", { value0: changedCount })}
                </span>
                <span data-stat="kept">
                  {tr("유지 {{value0}}", { value0: keptCount })}
                </span>
                {unresolvedCount > 0 && (
                  <span data-stat="unresolved">
                    {tr("선택 필요 {{value0}}", { value0: unresolvedCount })}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
        {adjusted && (
          <div className="theme-change-policy">
            <label htmlFor="cue-theme-policy">
              {tr("이번만 수정한 디자인")}
            </label>
            <select
              id="cue-theme-policy"
              aria-label={tr("기존 디자인 보정 처리")}
              value={policy ?? ""}
              disabled={locked}
              onChange={(e) => {
                const next = (e.target.value || undefined) as typeof policy;
                setPolicy(next);
                setChoices(makeChoices(undefined, next));
              }}
            >
              <option value="">{tr("적용 방법 선택")}</option>
              <option value="reset">
                {tr("새 테마 기준으로 초기화 · 문구/사진 유지")}
              </option>
              <option value="keep">{tr("호환되는 기존 보정 유지")}</option>
            </select>
          </div>
        )}
        {preparation.loading && (
          <p className="theme-change-status" role="status">
            {tr("선택한 모든 그래픽의 문구·사진·서체를 확인하고 있습니다.")}
          </p>
        )}
        {(preparation.error ||
          (preparation.value && preparation.value.length > 0)) && (
          <div className="theme-warning">
            {preparation.error && <p role="alert">{preparation.error}</p>}
            {preparation.value?.map((issue) => (
              <p key={issue} role="alert">
                {tr(issue)}
              </p>
            ))}
          </div>
        )}
        {proposal && (
          <div className="cue-theme-comparison">
            <div className="cue-theme-comparison-header">
              <strong>{tr("항목별 그래픽 매핑")}</strong>
              <span>
                {tr("전체 {{value0}}건", { value0: proposal.rows.length })}
              </span>
            </div>
            {proposal.rows.map((row, index) => {
              const sourceTitle = sourceLabelForRow(proposal, row);
              const rowState = row.selectedMappingKey
                ? "mapped"
                : row.excluded
                  ? "kept"
                  : "unresolved";
              return (
                <div
                  key={row.itemId}
                  data-entry-id={row.itemId}
                  className="cue-theme-row"
                  data-row-state={rowState}
                >
                  <div className="cue-theme-row-head">
                    <span className="cue-theme-row-index">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <strong>
                      {index + 1}. {row.title}
                    </strong>
                    <span className="cue-theme-row-kind">
                      {row.current.kind === "html" ? "HTML" : tr("그래픽")}
                    </span>
                    <span className="cue-theme-row-state" data-state={rowState}>
                      {rowState === "mapped"
                        ? tr("변경")
                        : rowState === "kept"
                          ? tr("기존 유지")
                          : tr("선택 필요")}
                    </span>
                  </div>
                  <div className="cue-theme-row-map">
                    <span
                      className="cue-theme-row-source"
                      title={row.current.graphicId}
                    >
                      {sourceTitle} · r{row.current.revision}
                      {row.current.htmlStep
                        ? tr(" · 단계 {{value0}}", {
                            value0: row.current.htmlStep,
                          })
                        : ""}
                    </span>
                    <span className="cue-theme-row-arrow" aria-hidden="true">
                      →
                    </span>
                    <select
                      aria-label={tr("{{value0}} 디자인 대응", {
                        value0: row.title,
                      })}
                      value={
                        row.selectedMappingKey ??
                        (row.excluded ? "" : "unresolved")
                      }
                      disabled={locked}
                      onChange={(e) =>
                        setChoices(
                          makeChoices({
                            itemId: row.itemId,
                            key: e.target.value || null,
                          }),
                        )
                      }
                    >
                      {!row.excluded && row.selectedMappingKey === null && (
                        <option value="unresolved" disabled>
                          {tr("대응 그래픽 또는 현재 게시본 유지 선택")}
                        </option>
                      )}
                      <option value="">{tr("현재 게시본 유지")}</option>
                      {proposal.design.mappings
                        .filter(
                          (m) =>
                            (m.kind ?? "scene") ===
                            (row.current.kind ?? "scene"),
                        )
                        .map((m) => (
                          <option key={m.key} value={m.key}>
                            {m.kind === "html" ? "HTML · " : ""}
                            {m.title} · r{m.revision}
                            {m.htmlStep
                              ? tr(" · 단계 {{value0}}", {
                                  value0: m.htmlStep,
                                })
                              : ""}
                          </option>
                        ))}
                    </select>
                  </div>
                  {row.issues.length > 0 && (
                    <p className="cue-theme-row-issues" role="alert">
                      {row.issues.join(" / ")}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {(plan.error || options.error || write.error || error) && (
          <div className="theme-warning">
            <p role="alert">
              {plan.error || options.error || write.error || error}
            </p>
          </div>
        )}
        {(write.conflict || plan.error) && (
          <div>
            <Button
              type="button"
              variant="outline"
              disabled={locked}
              onClick={() => {
                void api
                  .request<CuesheetRecord>(
                    `/cuesheets/${encodeURIComponent(cue.id)}`,
                  )
                  .then((raw) => {
                    setRecord(readCue(api, cue.id, raw));
                    setChoices(null);
                    writer.clearError();
                    setError("");
                  })
                  .catch((e) => setError(cuesheetMessageFor(e)));
              }}
            >
              {tr("최신본 확인")}
            </Button>
          </div>
        )}
      </div>
      <div className="theme-change-footer">
        <div className="theme-change-footer-summary">
          {proposal && (
            <span>
              {unresolvedCount > 0
                ? tr("선택 필요 {{value0}}", { value0: unresolvedCount })
                : tr("변경 {{value0}}", { value0: changedCount })}
            </span>
          )}
        </div>
        <div className="theme-change-footer-actions">
          <Button variant="outline" disabled={!!write.pending} onClick={close}>
            {tr("취소")}
          </Button>
          <Button
            disabled={write.busy || (!write.pending && blocked)}
            onClick={() => {
              if (write.pending) {
                void (
                  write.recovery === "retry" ? writer.retry() : writer.recover()
                ).then(accept);
                return;
              }
              if (!proposal || !target || !record) return;
              reviewed.current = {
                revision: record.cuesheet.revision,
                id: target.id,
                designRevision: target.revision,
              };
              void writer
                .execute(
                  `/cuesheets/${encodeURIComponent(cue.id)}/design-apply`,
                  "POST",
                  {
                    expectedRevision: record.cuesheet.revision,
                    design: { id: target.id, revision: target.revision },
                    choices: makeChoices(),
                  },
                  "cuesheet.design.apply",
                )
                .then(accept);
            }}
          >
            {write.pending
              ? write.recovery === "retry"
                ? tr("같은 요청 재시도")
                : tr("결과 확인")
              : tr("이 큐시트에 적용")}
          </Button>
        </div>
      </div>
    </DialogContent>
  );
}

function sourceLabelForRow(
  plan: CuesheetDesignPlan,
  row: CuesheetDesignPlanRow,
): string {
  const itemDesign =
    plan.itemSourceDesigns && Object.hasOwn(plan.itemSourceDesigns, row.itemId)
      ? plan.itemSourceDesigns[row.itemId]
      : plan.sourceDesign;
  const kind = row.current.kind ?? "scene";
  const matched = itemDesign?.mappings.find(
    (mapping) =>
      mapping.graphicId === row.current.graphicId &&
      (mapping.kind ?? "scene") === kind,
  );
  return matched?.title ?? row.title;
}
function CueThemePreview({
  api,
  record,
  plan,
  keep,
}: {
  api: GraphicApi;
  record: CuesheetRecord;
  plan: CuesheetDesignPlan;
  keep: boolean;
}) {
  useLocale();
  const row = plan.rows.find(
    (r) => r.selectedMappingKey !== null && (keep ? r.keepValid : r.resetValid),
  );
  const item = record.items
    .filter(isDesignUsage)
    .find((i) => i.id === row?.itemId);
  const mapping = plan.design.mappings.find(
    (m) => m.key === row?.selectedMappingKey,
  );
  const read = useCallback(
    async (signal: AbortSignal) => {
      if (!item || !mapping) return null;
      const { usage, target } = await resolveThemeUsage(
        api,
        item,
        plan,
        mapping,
        keep,
        signal,
      );
      return isCuesheetHtml(usage)
        ? { kind: "html" as const, usage }
        : {
            kind: "scene" as const,
            blocks: [{ id: usage.id, usage }],
            publications: new Map<string, GraphicPublication>([
              [
                `${mapping.graphicId}@${mapping.revision}`,
                target as GraphicPublication,
              ],
            ]),
          };
    },
    [api, item, mapping, plan, keep],
  );
  const preview = useProgramRead(
    api,
    `cue-theme-preview:${record.cuesheet.revision}:${canonicalJson(row)}:${keep}`,
    read,
  );
  return preview.value ? (
    preview.value.kind === "html" ? (
      <div className="cue-theme-html-preview">
        <HtmlSubmittedUsage api={api} item={preview.value.usage} />
      </div>
    ) : (
      <UsagePreview
        api={api}
        {...preview.value}
        label={tr("큐시트 테마 변경 미리보기")}
        allowRetry={false}
      />
    )
  ) : (
    <span role="status">
      {preview.error ||
        (!item ? tr("변경할 그래픽 없음") : tr("미리보기 준비 중…"))}
    </span>
  );
}

async function resolveThemeUsage(
  api: GraphicApi,
  item: DesignUsage,
  plan: CuesheetDesignPlan,
  mapping: ProgramDesignMapping,
  keep: boolean,
  signal: AbortSignal,
) {
  if (isCuesheetHtml(item)) {
    if (mapping.kind !== "html")
      throw Error("HTML 항목에는 HTML 게시본을 선택하세요.");
    const [source, target] = await Promise.all([
      api
        .request(
          `/html-publications/${encodeURIComponent(item.ref.id)}/revisions/${item.ref.revision}`,
          { signal },
        )
        .then(htmlPublicationSchema.parse),
      api
        .request(
          `/html-publications/${encodeURIComponent(mapping.graphicId)}/revisions/${mapping.revision}`,
          { signal },
        )
        .then(htmlPublicationSchema.parse),
    ]);
    if (
      source.workspaceId !== api.workspace ||
      target.workspaceId !== api.workspace
    )
      throw Error("invalid_response");
    const lineage =
      plan.itemSourceDesigns && Object.hasOwn(plan.itemSourceDesigns, item.id)
        ? (plan.itemSourceDesigns[item.id] ?? null)
        : (plan.sourceDesign ?? null);
    return {
      usage: remapHtmlProgramDesignUsage(
        item,
        source,
        target,
        findHtmlProgramDesignSourceMapping(item, lineage, mapping),
        mapping,
      ),
      target,
    };
  }
  if (mapping.kind === "html")
    throw Error("정적 항목에는 정적 게시본을 선택하세요.");
  const sourceRef = item.instance.definitionRef;
  const [source, target] = await Promise.all([
    api
      .request(
        `/publications/${encodeURIComponent(sourceRef.id)}/revisions/${sourceRef.revision}`,
        { signal },
      )
      .then(parseGraphicPublication),
    api
      .request(
        `/publications/${encodeURIComponent(mapping.graphicId)}/revisions/${mapping.revision}`,
        { signal },
      )
      .then(parseGraphicPublication),
  ]);
  if (
    source.workspaceId !== api.workspace ||
    target.workspaceId !== api.workspace ||
    source.definition.id !== sourceRef.id ||
    source.definition.revision !== sourceRef.revision ||
    target.definition.id !== mapping.graphicId ||
    target.definition.revision !== mapping.revision
  )
    throw Error("invalid_response");
  const lineage =
    plan.itemSourceDesigns && Object.hasOwn(plan.itemSourceDesigns, item.id)
      ? (plan.itemSourceDesigns[item.id] ?? null)
      : (plan.sourceDesign ?? null);
  const sourceMapping = findProgramDesignSourceMapping(item, lineage, mapping);
  const usage = {
    ...item,
    instance: {
      ...item.instance,
      definitionRef: { id: mapping.graphicId, revision: mapping.revision },
      variantId: mapping.variantId ?? null,
      overrides: keep ? item.instance.overrides : {},
    },
    data: remapProgramDesignData(item, source, target, sourceMapping, mapping),
  };
  return { usage, target };
}
