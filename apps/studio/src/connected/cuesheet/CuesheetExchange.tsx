import { useNavigate } from "@tanstack/react-router";
import {
  type CuesheetExchange,
  cuesheetExchangeSchema,
  type GraphicPublication,
  type HtmlGraphicPublication,
  htmlPublicationSchema,
  isCuesheetGraphic,
  isCuesheetHtml,
  isCuesheetSection,
  parseGraphicPublication,
  resolveHtmlCuesheetUsage,
  validateGraphicUsage,
} from "@webcg/contracts";
import { Download, FileJson, FileSpreadsheet, Upload } from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { useHtmlAssets } from "../../features/html-editor/HtmlAssetSource";
import { HtmlPlayback } from "../../features/html-editor/HtmlPlayback";
import { validateHtmlAiPreview } from "../../features/html-editor/html-ai-client";
import { tr, useLocale } from "../../i18n";
import {
  type CuesheetRecord,
  cuesheetMessageFor,
  type PublicationSummary,
} from "../../services/api";
import {
  type CuesheetCommand,
  CuesheetWrite,
} from "../../services/cuesheet-write";
import { newSection, newUsage } from "../../services/usage";
import { useWorkspaceApi } from "../context";
import { libraryPages } from "../library/library-api";
import { CuesheetGraphicPreview } from "./CuesheetGraphicPreview";
import {
  clearCueDraft,
  readCueDraft,
  writeCueDraft,
} from "./cuesheet-draft-store";
import {
  appendCueImport,
  exportCue,
  importCue,
  parseCueCsv,
} from "./cuesheet-exchange";
import {
  cueItemSource,
  validateCueRecord,
  wholeCueSave,
} from "./cuesheet-operations";
import "./cuesheet-exchange.css";

export function downloadCue(record: CuesheetRecord, section?: string) {
  const file = exportCue(record, section),
    blob = new Blob([JSON.stringify(file, null, 2)], {
      type: "application/json",
    });
  const url = URL.createObjectURL(blob),
    anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${file.cuesheet.title.replace(/[\\/:*?"<>|]/g, "-")}${section ? "-섹션" : ""}.json`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
type ExchangeDialogControl = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
};

export function CuesheetExport({
  record,
  sectionId,
  dirty = false,
  dialog,
}: {
  record: CuesheetRecord;
  sectionId?: string;
  dirty?: boolean;
  dialog?: ExchangeDialogControl;
}) {
  useLocale();
  const [error, setError] = useState("");
  return (
    <Dialog open={dialog?.open} onOpenChange={dialog?.onOpenChange}>
      {!dialog && (
        <DialogTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            title={tr("큐시트 JSON 내보내기")}
            aria-label={tr("큐시트 JSON 내보내기")}
          >
            <Download size={16} />
          </Button>
        </DialogTrigger>
      )}
      <DialogContent
        onCloseAutoFocus={(event) => {
          if (!dialog?.returnFocusRef.current) return;
          event.preventDefault();
          dialog.returnFocusRef.current.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{tr("JSON 내보내기")}</DialogTitle>
          <DialogDescription>
            {tr(
              "같은 작업공간의 게시본·사진·서체를 참조하는 파일입니다.{{value0}}{{value1}}",
              {
                value0: " ",
                value1: dirty
                  ? tr("미저장 입력은 제외하고 서버 저장본을 내보냅니다.")
                  : tr("저장한 문구·사진·보정과 순서를 포함합니다."),
              },
            )}
          </DialogDescription>
        </DialogHeader>
        <p>
          {tr("{{value0}} · 항목 {{value1}}개", {
            value0: record.cuesheet.title,
            value1: record.items.length,
          })}
        </p>
        {error && <p role="alert">{tr(error)}</p>}
        <DialogFooter>
          {sectionId && (
            <Button
              variant="outline"
              onClick={() => {
                try {
                  downloadCue(record, sectionId);
                } catch (cause) {
                  setError(cuesheetMessageFor(cause));
                }
              }}
            >
              <Download size={14} />
              {tr("선택 섹션")}
            </Button>
          )}
          <Button
            onClick={() => {
              try {
                downloadCue(record);
              } catch (cause) {
                setError(cuesheetMessageFor(cause));
              }
            }}
          >
            <Download size={14} />
            {tr("전체 큐시트")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type CsvData = ReturnType<typeof parseCueCsv>;
type Summary = { id: string; revision: number; title: string };
type Form = "json" | "csv";
type ImportBuffer = {
  preview: CuesheetRecord;
  fileName: string;
  format: Form;
  command: CuesheetCommand | null;
};
export function CuesheetImport({
  record,
  disabled = false,
  save,
  recovery,
  initialFormat = "json",
  trigger,
  dialog,
}: {
  record?: CuesheetRecord;
  disabled?: boolean;
  save?: (record: CuesheetRecord, selected: string) => Promise<boolean>;
  recovery?: ReactNode;
  initialFormat?: Form;
  trigger?: ReactNode;
  dialog?: ExchangeDialogControl;
}) {
  useLocale();
  const api = useWorkspaceApi(),
    navigate = useNavigate(),
    fetchAsset = useHtmlAssets(),
    bufferKey = JSON.stringify([
      api.owner,
      api.workspace,
      "cue-import",
      record?.cuesheet.id ?? "new",
    ]);
  const controlId = useId();
  const submittedId = useRef<string | null>(null);
  const latest = useRef<ImportBuffer | null>(null);
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const writer = useMemo(
    () =>
      new CuesheetWrite(
        api,
        cuesheetMessageFor,
        (result) => {
          if (
            result.cuesheet.id !== submittedId.current ||
            !result.items.length
          )
            throw Error("가져오기 결과를 확인하지 못했습니다.");
          validateCueRecord(result, api.workspace, result.cuesheet.id);
          return result;
        },
        async (command) => {
          if (!latest.current) throw Error("가져오기 검토본을 확인하세요.");
          await writeCueDraft(bufferKey, { ...latest.current, command });
        },
      ),
    [api, bufferKey],
  );
  const write = useSyncExternalStore(writer.subscribe, writer.snapshot);
  const [localOpen, setLocalOpen] = useState(false),
    [format, setFormat] = useState<Form>(initialFormat);
  const open = dialog?.open ?? localOpen;
  const onOpenChange = dialog?.onOpenChange;
  const setOpen = useCallback(
    (value: boolean) => {
      if (onOpenChange) onOpenChange(value);
      else setLocalOpen(value);
    },
    [onOpenChange],
  );
  const [file, setFile] = useState<CuesheetExchange | null>(null),
    [csv, setCsv] = useState<CsvData | null>(null);
  const [title, setTitle] = useState(""),
    [fileName, setFileName] = useState(""),
    [templateId, setTemplateId] = useState("");
  const [mapping, setMapping] = useState<Record<string, string>>({}),
    [templates, setTemplates] = useState<Summary[]>([]);
  const [publication, setPublication] = useState<GraphicPublication | null>(
      null,
    ),
    [publications, setPublications] = useState(
      new Map<string, GraphicPublication>(),
    ),
    [htmlPublications, setHtmlPublications] = useState(
      new Map<string, HtmlGraphicPublication>(),
    );
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [page, setPage] = useState(0);
  const [preview, setPreview] = useState<CuesheetRecord | null>(null),
    [selected, setSelected] = useState("");
  const [sections, setSections] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  latest.current = preview
    ? { preview, fileName, format, command: write.pending }
    : null;
  const locked =
    disabled ||
    !loaded ||
    busy ||
    !!write.pending ||
    !api.allowed("cuesheet.edit");
  const inspect = useCallback(
    async (incoming: CuesheetRecord, signal: AbortSignal) => {
      validateCueRecord(incoming, api.workspace, incoming.cuesheet.id);
      const native = new Map<string, GraphicPublication>();
      const html = new Map<string, HtmlGraphicPublication>();
      for (const item of incoming.items) {
        signal.throwIfAborted();
        if (isCuesheetGraphic(item)) {
          const ref = item.instance.definitionRef,
            key = `${ref.id}@${ref.revision}`;
          let pub = native.get(key);
          if (!pub) {
            pub = parseGraphicPublication(
              await api.request(
                `/publications/${encodeURIComponent(ref.id)}/revisions/${ref.revision}`,
                { signal },
              ),
            );
            if (
              pub.workspaceId !== api.workspace ||
              pub.definition.id !== ref.id ||
              pub.definition.revision !== ref.revision
            )
              throw Error("가져올 그래픽의 게시본을 확인하세요.");
            native.set(key, pub);
          }
          validateGraphicUsage(pub, item);
        } else if (isCuesheetHtml(item)) {
          const key = `${item.ref.id}@${item.ref.revision}`;
          let pub = html.get(key);
          if (!pub) {
            pub = htmlPublicationSchema.parse(
              await api.request(
                `/html-publications/${encodeURIComponent(item.ref.id)}/revisions/${item.ref.revision}`,
                { signal },
              ),
            );
            if (
              pub.workspaceId !== api.workspace ||
              pub.id !== item.ref.id ||
              pub.revision !== item.ref.revision
            )
              throw Error("가져올 HTML 게시본을 확인하세요.");
            html.set(key, pub);
          }
          const resolved = resolveHtmlCuesheetUsage(pub, item);
          await validateHtmlAiPreview(
            resolved.document,
            item.htmlInputs,
            signal,
            fetchAsset,
          );
        }
      }
      return { native, html };
    },
    [api, fetchAsset],
  );
  useEffect(() => {
    const abort = new AbortController();
    setLoaded(false);
    void readCueDraft<ImportBuffer>(bufferKey)
      .then(async (saved) => {
        if (!saved || abort.signal.aborted || !api.allowed("cuesheet.edit"))
          return;
        validateCueRecord(
          saved.preview,
          api.workspace,
          record?.cuesheet.id ?? saved.preview.cuesheet.id,
        );
        if (
          typeof saved.fileName !== "string" ||
          !["json", "csv"].includes(saved.format)
        )
          throw Error("보관한 가져오기 자료를 확인하세요.");
        if (saved.command) {
          submittedId.current = saved.preview.cuesheet.id;
          if (!writer.restore(saved.command, "/cuesheets"))
            throw Error("보관한 생성 요청을 확인하세요.");
        }
        setPreview(saved.preview);
        setSelected(
          saved.preview.items.find((item) => !isCuesheetSection(item))?.id ??
            "",
        );
        setTitle(saved.preview.cuesheet.title);
        setFileName(saved.fileName);
        setFormat(saved.format);
        setOpen(true);
        const pubs = await inspect(saved.preview, abort.signal);
        if (!abort.signal.aborted) {
          setPublications(pubs.native);
          setHtmlPublications(pubs.html);
        }
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(cuesheetMessageFor(cause));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoaded(true);
      });
    return () => abort.abort();
  }, [api, bufferKey, inspect, writer, record?.cuesheet.id, setOpen]);
  useEffect(() => {
    if (!loaded || !api.allowed("cuesheet.edit")) return;
    const saved = preview
      ? { preview, fileName, format, command: write.pending }
      : null;
    void (
      saved ? writeCueDraft(bufferKey, saved) : clearCueDraft(bufferKey)
    ).catch(() => setError("가져오기 검토본의 브라우저 보관을 확인하세요."));
  }, [api, bufferKey, loaded, preview, fileName, format, write.pending]);
  useEffect(() => {
    if (!open || format !== "csv") return;
    const abort = new AbortController();
    void libraryPages<PublicationSummary>(api, "/publications", abort.signal)
      .then((items) => {
        if (!abort.signal.aborted)
          setTemplates(
            items.map((item) => ({
              id: item.graphicId,
              revision: item.revision,
              title: item.metadata.title,
            })),
          );
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(cuesheetMessageFor(cause));
      });
    return () => abort.abort();
  }, [api, open, format]);
  useEffect(() => {
    if (!templateId) {
      setPublication(null);
      return;
    }
    const abort = new AbortController(),
      template = templates.find((item) => item.id === templateId);
    if (!template) return;
    void api
      .request(
        `/publications/${encodeURIComponent(template.id)}/revisions/${template.revision}`,
        { signal: abort.signal },
      )
      .then(parseGraphicPublication)
      .then((value) => {
        if (!abort.signal.aborted) setPublication(value);
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(cuesheetMessageFor(cause));
      });
    return () => abort.abort();
  }, [api, templateId, templates]);
  const resetPreview = () => {
    setPreview(null);
    setPage(0);
    setError("");
  };
  const load = async (chosen: File) => {
    resetPreview();
    setBusy(true);
    setFile(null);
    setCsv(null);
    try {
      if (chosen.size > 5_000_000) throw Error("파일은 최대 5 MB입니다.");
      const text = await chosen.text();
      if (format === "json") {
        const parsed = cuesheetExchangeSchema.parse(JSON.parse(text));
        if (parsed.workspaceId !== api.workspace)
          throw Error(
            "다른 작업공간의 파일입니다. 같은 작업공간에서 가져오세요.",
          );
        setFile(parsed);
        setSections(
          parsed.items.filter(isCuesheetSection).map((item) => item.id),
        );
        setTitle(parsed.cuesheet.title);
      } else {
        const parsed = parseCueCsv(text);
        setCsv(parsed);
        setMapping(
          Object.fromEntries(
            parsed.headers.map((header) => [
              header,
              header === "섹션"
                ? "section"
                : ["항목", "제목"].includes(header)
                  ? "title"
                  : "",
            ]),
          ),
        );
        setTitle(chosen.name.replace(/\.[^.]+$/, "").slice(0, 160));
      }
      setFileName(chosen.name);
    } catch (cause) {
      setError(
        cause instanceof Error && cause.name === "ZodError"
          ? "JSON 형식·버전·항목 관계를 확인하세요."
          : cuesheetMessageFor(cause),
      );
    } finally {
      setBusy(false);
    }
  };
  const build = async () => {
    if (locked) return;
    const abort = new AbortController();
    setBusy(true);
    setError("");
    try {
      const id = record?.cuesheet.id ?? crypto.randomUUID();
      let incoming: CuesheetRecord;
      if (format === "json" && file) {
        let active = true;
        const items = file.items.filter((item) => {
          if (isCuesheetSection(item)) active = sections.includes(item.id);
          return active;
        });
        const filtered = cuesheetExchangeSchema.parse({
          ...file,
          items,
          dependencies: file.dependencies.filter((ref) =>
            items.some((item) =>
              isCuesheetGraphic(item)
                ? ref.kind === "native" &&
                  item.instance.definitionRef.id === ref.id &&
                  item.instance.definitionRef.revision === ref.revision
                : !isCuesheetSection(item) &&
                  ref.kind === "html" &&
                  item.ref.id === ref.id &&
                  item.ref.revision === ref.revision,
            ),
          ),
          itemDesignSources: Object.fromEntries(
            items
              .filter((item) => !isCuesheetSection(item))
              .map((item) => [item.id, file.itemDesignSources[item.id]]),
          ),
        });
        incoming = importCue(filtered, api.workspace, id);
      } else if (format === "csv" && csv && publication) {
        const fields = publication.definition.base.fields.filter(
          (field) => field.type === "string",
        );
        const mapped = Object.values(mapping).filter(Boolean);
        if (
          new Set(mapped).size !== mapped.length ||
          !fields.some((field) => mapped.includes(`field:${field.id}`))
        )
          throw Error(
            "서로 다른 열을 연결하고 문구 입력을 하나 이상 선택하세요.",
          );
        incoming = {
          cuesheet: {
            schemaVersion: 1,
            workspaceId: api.workspace,
            id,
            revision: 1,
            title: title.trim(),
            airDate: null,
            programId: record?.cuesheet.programId ?? null,
          },
          items: [],
        };
        const value = (row: string[], target: string) =>
          row[csv.headers.findIndex((header) => mapping[header] === target)] ??
          "";
        let previous: string | null = null;
        csv.rows.forEach((row, index) => {
          const section = value(row, "section").trim() || title.trim();
          if (previous !== section) {
            incoming.items.push(
              newSection(
                id,
                api.workspace,
                crypto.randomUUID(),
                section.slice(0, 160),
              ),
            );
            previous = section;
          }
          const usage = newUsage(
            id,
            api.workspace,
            publication,
            crypto.randomUUID(),
            value(row, "title").trim().slice(0, 160) ||
              `${publication.metadata.title} ${index + 1}`,
          );
          usage.data.values = Object.fromEntries(
            fields
              .filter((field) => mapped.includes(`field:${field.id}`))
              .map((field) => [field.id, value(row, `field:${field.id}`)]),
          );
          validateGraphicUsage(publication, usage);
          incoming.items.push(usage);
        });
        if (incoming.items.length > 500)
          throw Error(
            "섹션을 포함한 항목이 500개를 넘습니다. 행 수를 줄여 주세요.",
          );
        incoming.cuesheet.designSourceRefs = Object.fromEntries(
          incoming.items
            .filter((item) => !isCuesheetSection(item))
            .map((item) => [item.id, null]),
        );
      } else throw Error("가져올 파일과 방송 그래픽을 선택하세요.");
      if (!incoming.items.length || !title.trim())
        throw Error("큐시트 이름과 가져올 항목을 확인하세요.");
      incoming.cuesheet.title = title.trim();
      const pubs = await inspect(incoming, abort.signal);
      await writeCueDraft(bufferKey, {
        preview: incoming,
        fileName,
        format,
        command: null,
      });
      setPublications(pubs.native);
      setHtmlPublications(pubs.html);
      setPreview(incoming);
      setSelected(
        incoming.items.find((item) => !isCuesheetSection(item))?.id ??
          incoming.items[0]?.id ??
          "",
      );
      setPage(0);
    } catch (cause) {
      setError(cuesheetMessageFor(cause));
    } finally {
      abort.abort();
      setBusy(false);
    }
  };
  const accept = async (result: CuesheetRecord | null) => {
    if (!result) return;
    setOpen(false);
    setPreview(null);
    await clearCueDraft(bufferKey);
    await navigate({
      to: "/cuesheets/$cueId",
      params: { cueId: result.cuesheet.id },
      search: { workspace: api.workspace },
    });
  };
  const submit = async () => {
    if (!preview || locked) return;
    if (record && save) {
      setBusy(true);
      try {
        const merged = appendCueImport(record, preview);
        if (await save(merged, merged.items[record.items.length]?.id ?? "")) {
          setOpen(false);
          setPreview(null);
        }
      } catch (cause) {
        setError(cuesheetMessageFor(cause));
      } finally {
        setBusy(false);
      }
    } else {
      submittedId.current = preview.cuesheet.id;
      const empty = { ...preview, items: [] };
      const { expectedRevision: _expected, ...body } = wholeCueSave(
        empty,
        preview,
      );
      await accept(
        await writer.execute(
          "/cuesheets",
          "POST",
          {
            id: preview.cuesheet.id,
            ...body,
            itemDesignSources: Object.fromEntries(
              preview.items
                .filter((item) => !isCuesheetSection(item))
                .map((item) => [item.id, cueItemSource(preview, item.id)]),
            ),
          },
          "cuesheet.create",
        ),
      );
    }
  };
  return (
    <Dialog
      open={open && api.allowed("cuesheet.edit")}
      onOpenChange={(value) => {
        if (!write.pending && !busy) setOpen(value);
      }}
    >
      {!dialog && (
        <DialogTrigger asChild>
          {trigger ?? (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={tr("큐시트 가져오기")}
              title={tr("JSON·CSV 가져오기")}
              disabled={disabled}
            >
              <Upload size={16} />
            </Button>
          )}
        </DialogTrigger>
      )}
      <DialogContent
        className="cue-exchange-dialog"
        onCloseAutoFocus={(event) => {
          if (!dialog?.returnFocusRef.current) return;
          event.preventDefault();
          dialog.returnFocusRef.current.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {record
              ? tr("현재 큐시트에 가져오기")
              : tr("파일에서 큐시트 만들기")}
          </DialogTitle>
          <DialogDescription>
            {record
              ? tr(
                  "새 섹션으로 추가합니다. 기존 항목의 입력과 순서는 유지됩니다.",
                )
              : tr("파일과 고정 게시본을 검토한 뒤 새 큐시트로 저장합니다.")}
          </DialogDescription>
        </DialogHeader>
        <div className="cue-exchange-options">
          <Button
            variant={format === "json" ? "secondary" : "ghost"}
            disabled={locked}
            onClick={() => {
              setFormat("json");
              resetPreview();
            }}
          >
            <FileJson size={16} />
            JSON
          </Button>
          <Button
            variant={format === "csv" ? "secondary" : "ghost"}
            disabled={locked}
            onClick={() => {
              setFormat("csv");
              resetPreview();
            }}
          >
            <FileSpreadsheet size={16} />
            {tr("CSV·표")}
          </Button>
          <label htmlFor={`${controlId}-file`}>
            {tr("파일")}
            <Input
              id={`${controlId}-file`}
              aria-label={tr("큐시트 가져올 파일")}
              type="file"
              accept={
                format === "json"
                  ? ".json,application/json"
                  : ".csv,.tsv,text/csv,text/tab-separated-values"
              }
              disabled={locked}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void load(file);
                event.target.value = "";
              }}
            />
          </label>
        </div>
        {(file || csv || preview) && (
          <>
            <label htmlFor={`${controlId}-title`}>
              {tr("큐시트 이름")}
              <Input
                id={`${controlId}-title`}
                aria-label={tr("가져온 큐시트 이름")}
                value={title}
                maxLength={160}
                disabled={locked}
                onChange={(event) => {
                  setTitle(event.target.value);
                  resetPreview();
                }}
              />
            </label>
            {!preview && file && (
              <div className="cue-exchange-sections">
                {file.items.filter(isCuesheetSection).map((section) => (
                  <label key={section.id}>
                    <input
                      type="checkbox"
                      checked={sections.includes(section.id)}
                      disabled={locked}
                      onChange={(event) =>
                        setSections((old) =>
                          event.target.checked
                            ? [...old, section.id]
                            : old.filter((id) => id !== section.id),
                        )
                      }
                    />
                    {section.title}
                  </label>
                ))}
              </div>
            )}
            {!preview && csv && (
              <>
                <label>
                  {tr("사용할 방송 그래픽")}
                  <select
                    aria-label={tr("CSV 방송 그래픽")}
                    value={templateId}
                    disabled={locked}
                    onChange={(event) => {
                      setTemplateId(event.target.value);
                      resetPreview();
                    }}
                  >
                    <option value="">{tr("게시본 선택")}</option>
                    {templates.map((template) => (
                      <option key={template.id} value={template.id}>
                        {template.title} · r{template.revision}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="cue-csv-mapping">
                  {csv.headers.map((header, index) => (
                    <label key={header}>
                      <span title={csv.rows[0]?.[index]}>
                        {header}
                        <small>{csv.rows[0]?.[index]?.slice(0, 45)}</small>
                      </span>
                      <select
                        aria-label={tr("{{value0}} 연결", { value0: header })}
                        value={mapping[header] ?? ""}
                        disabled={locked}
                        onChange={(event) =>
                          setMapping((old) => ({
                            ...old,
                            [header]: event.target.value,
                          }))
                        }
                      >
                        <option value="">{tr("무시")}</option>
                        <option value="section">{tr("섹션 이름")}</option>
                        <option value="title">{tr("항목 이름")}</option>
                        {publication?.definition.base.fields
                          .filter((field) => field.type === "string")
                          .map((field) => (
                            <option key={field.id} value={`field:${field.id}`}>
                              {tr("문구 · {{value0}}", { value0: field.label })}
                            </option>
                          ))}
                      </select>
                    </label>
                  ))}
                </div>
                <p className="muted">
                  {tr(
                    "{{value0}}행 · 문구 입력 열을 연결하세요. 사진은 게시본 기본값을 사용합니다.",
                    { value0: csv.rows.length },
                  )}
                </p>
              </>
            )}
            {preview && (
              <div className="cue-exchange-review">
                <div>
                  <p>
                    {tr("{{value0}} · 항목 {{value1}}개", {
                      value0: fileName,
                      value1: preview.items.length,
                    })}
                  </p>
                  <div className="cue-exchange-items">
                    {preview.items
                      .slice(page * 7, (page + 1) * 7)
                      .map((item) => (
                        <Button
                          key={item.id}
                          variant={item.id === selected ? "secondary" : "ghost"}
                          title={item.title}
                          onClick={() => setSelected(item.id)}
                        >
                          {isCuesheetSection(item) ? tr("섹션 · ") : ""}
                          {item.title}
                        </Button>
                      ))}
                  </div>
                  <nav aria-label={tr("가져오기 검토 페이지")}>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={!page}
                      onClick={() => setPage(page - 1)}
                    >
                      {tr("이전")}
                    </Button>
                    <span>
                      {page + 1}/{Math.ceil(preview.items.length / 7)}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={(page + 1) * 7 >= preview.items.length}
                      onClick={() => setPage(page + 1)}
                    >
                      {tr("다음")}
                    </Button>
                  </nav>
                </div>
                <div>
                  {(() => {
                    const item = preview.items.find(
                      (item) => item.id === selected,
                    );
                    if (item && isCuesheetHtml(item)) {
                      const pub = htmlPublications.get(
                        `${item.ref.id}@${item.ref.revision}`,
                      );
                      if (!pub)
                        return (
                          <p role="status">
                            {tr("HTML 게시본을 확인하는 중…")}
                          </p>
                        );
                      const resolved = resolveHtmlCuesheetUsage(pub, item);
                      return (
                        <div className="cue-ai-html-preview">
                          <HtmlPlayback
                            doc={resolved.document}
                            values={resolved.values}
                            step={resolved.step}
                          />
                        </div>
                      );
                    }
                    return (
                      <CuesheetGraphicPreview
                        api={api}
                        record={preview}
                        selected={selected}
                        drafts={{}}
                        publications={publications}
                      />
                    );
                  })()}
                  <dl>
                    {(() => {
                      const item = preview.items.find(
                        (item) => item.id === selected,
                      );
                      return item && isCuesheetGraphic(item) ? (
                        Object.entries(item.data.values)
                          .filter(([, value]) => typeof value === "string")
                          .map(([id, value]) => (
                            <div key={id}>
                              <dt>
                                {publications
                                  .get(
                                    `${item.instance.definitionRef.id}@${item.instance.definitionRef.revision}`,
                                  )
                                  ?.definition.base.fields.find(
                                    (field) => field.id === id,
                                  )?.label ?? id}
                              </dt>
                              <dd>{String(value)}</dd>
                            </div>
                          ))
                      ) : item && isCuesheetHtml(item) ? (
                        Object.entries(item.htmlInputs).map(([id, value]) => (
                          <div key={id}>
                            <dt>
                              {htmlPublications
                                .get(`${item.ref.id}@${item.ref.revision}`)
                                ?.document.fields.find(
                                  (field) => field.id === id,
                                )?.label ?? id}
                            </dt>
                            <dd>
                              {typeof value === "object"
                                ? tr("사진 자산")
                                : String(value)}
                            </dd>
                          </div>
                        ))
                      ) : (
                        <p className="muted">
                          {item && isCuesheetSection(item)
                            ? tr("섹션의 방송 그래픽을 선택해 확인하세요.")
                            : tr("방송 그래픽을 선택해 입력을 확인하세요.")}
                        </p>
                      );
                    })()}
                  </dl>
                </div>
              </div>
            )}
          </>
        )}
        {error && <p role="alert">{tr(error)}</p>}
        {write.error && (
          <div role="alert">
            <p>{write.error}</p>
            {write.pending && (
              <>
                <Button
                  variant="outline"
                  disabled={write.busy}
                  onClick={() => void writer.recover().then(accept)}
                >
                  {tr("저장 결과 확인")}
                </Button>
                {write.recovery === "retry" && (
                  <Button
                    variant="outline"
                    disabled={write.busy}
                    onClick={() => void writer.retry().then(accept)}
                  >
                    {tr("동일 요청 재시도")}
                  </Button>
                )}
              </>
            )}
          </div>
        )}
        {recovery}
        <DialogFooter>
          <Button
            variant="outline"
            disabled={locked}
            onClick={() => {
              if (preview) setPreview(null);
              else setOpen(false);
            }}
          >
            {preview ? tr("다시 연결") : tr("취소")}
          </Button>
          {preview ? (
            <Button disabled={locked} onClick={() => void submit()}>
              <Upload size={15} />
              {record ? tr("새 섹션으로 추가") : tr("새 큐시트 만들기")}
            </Button>
          ) : (
            <Button
              disabled={locked || !title.trim() || !(file || csv)}
              onClick={() => void build()}
            >
              {busy ? tr("검사 중…") : tr("가져올 내용 검토")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CuesheetDataPage() {
  useLocale();
  const api = useWorkspaceApi();
  return (
    <section className="page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">{tr("제작 도구")}</div>
          <h1>{tr("표 데이터로 큐시트 작성")}</h1>
          <p>{tr("CSV · 탭 구분 표")}</p>
        </div>
      </div>
      <div className="panel cue-data-start">
        <FileSpreadsheet size={32} />
        <h2>{tr("파일 → 열 연결 → 방송 그래픽 검토")}</h2>
        <p>{tr("첫 행 · 열 이름")}</p>
        <CuesheetImport
          initialFormat="csv"
          trigger={
            <Button disabled={!api.allowed("cuesheet.edit")}>
              <Upload size={16} />
              {tr("CSV·표 가져오기")}
            </Button>
          }
        />
      </div>
    </section>
  );
}
