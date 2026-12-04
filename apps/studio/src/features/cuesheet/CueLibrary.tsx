import { ArrowDown, ArrowUp, Layers, Plus, Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import { GraphicPreview } from "../../components/ui";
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
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../../components/ui/tabs";
import { tr, useLocale } from "../../i18n";
import { useMock } from "../../state";
import { publicationDocument } from "../graphic-editor/graphic-usage";
import { htmlPublication } from "../html-editor/html-publication";
import {
  type Cue,
  newId,
  refLabel,
  usePrograms,
} from "../program/program-data";
import { useCueEditing } from "./CueEditing";
import { CueLibrarySearch } from "./CueLibrarySearch";
import {
  bundleFromSection,
  bundleHtmlDocument,
  bundlePreviewDocument,
  type CueBundle,
  type CueBundleRelease,
  type LibraryGraphic,
  libraryGraphics,
  validateCueEntry,
} from "./cue-library";
import { workPermissions } from "./cue-work";
import "./cue-library.css";

type SearchState = {
  tab: "graphics" | "bundles";
  query: string;
  all: boolean;
  format?: "all" | "scene" | "html";
};
const searches = new Map<string, SearchState>();
const createDrafts = new Map<string, { title: string; include: boolean }>();
const editDrafts = new Map<
  string,
  {
    title: string;
    entries: Cue["entries"];
    baseline: number;
  }
>();

function focusInserted(event: Event, submitted: boolean) {
  if (!submitted) return;
  event.preventDefault();
  document.getElementById("cue-work-detail-title")?.focus();
}

export function CueLibrary({
  cue,
  sectionId,
  onAdded,
}: {
  cue: Cue;
  sectionId: string;
  onAdded: (id: string) => void;
}) {
  useLocale();
  const { data } = usePrograms();
  const { person, workspace } = useMock();
  const searchInput = useRef<HTMLInputElement>(null);
  const key = `${workspace.id}:${person.id}:${cue.id}`;
  const [search, setSearch] = useState<SearchState>(
    () => searches.get(key) ?? { tab: "graphics", query: "", all: false },
  );
  const change = (patch: Partial<SearchState>) => {
    const next = { ...search, ...patch };
    searches.set(key, next);
    setSearch(next);
  };
  const permission = workPermissions(cue, person);
  const clearSearch = () => {
    change({ query: "" });
    searchInput.current?.focus();
  };
  const match = (text: string) =>
    text.toLocaleLowerCase().includes(search.query.trim().toLocaleLowerCase());
  const graphics = libraryGraphics(data, cue, search.all).filter(
    (g) =>
      match(`${g.title} ${g.purpose} ${g.program}`) &&
      (!search.format ||
        search.format === "all" ||
        (g.ref.kind ?? "scene") === search.format),
  );
  const bundles = (data.bundles ?? []).filter(
    (b) => (search.all || b.programId === cue.programId) && match(b.title),
  );
  return (
    <Tabs
      asChild
      value={search.tab}
      onValueChange={(tab) => {
        if (tab === "graphics" || tab === "bundles") change({ tab });
      }}
    >
      <section
        className="panel cue-work-library cue-catalog"
        aria-label={tr("그래픽 라이브러리")}
      >
        <header>
          <h2>{tr("그래픽 라이브러리")}</h2>
        </header>
        <div className="cue-library-controls">
          <TabsList
            variant="line"
            className="cue-library-tabs"
            aria-label={tr("그래픽 종류")}
          >
            {(
              [
                ["bundles", "묶음"],
                ["graphics", "단일 그래픽"],
              ] as const
            ).map(([tab, label]) => (
              <TabsTrigger value={tab} key={tab}>
                <Layers size={14} aria-hidden="true" /> {label}
              </TabsTrigger>
            ))}
          </TabsList>
          <CueLibrarySearch
            label={
              search.tab === "bundles" ? tr("묶음 검색") : tr("그래픽 검색")
            }
            name={tr("큐시트 그래픽 검색")}
            value={search.query}
            inputRef={searchInput}
            change={(query) => change({ query })}
            clear={clearSearch}
          />
          <label className="cue-library-filter">
            <span>{tr("범위")}</span>
            <select
              aria-label={tr("라이브러리 검색 범위")}
              value={search.all ? "all" : "program"}
              onChange={(e) => change({ all: e.target.value === "all" })}
            >
              <option value="program">
                {tr("{{value0}} · 현재 프로그램", { value0: cue.program })}
              </option>
              <option value="all">{tr("전체 프로그램")}</option>
            </select>
          </label>
          {search.tab === "graphics" && (
            <label className="cue-library-filter">
              <span>{tr("형식")}</span>
              <select
                aria-label={tr("그래픽 형식")}
                value={search.format ?? "all"}
                onChange={(e) =>
                  change({ format: e.target.value as SearchState["format"] })
                }
              >
                <option value="all">{tr("모든 형식")}</option>
                <option value="scene">{tr("그래픽 원본")}</option>
                <option value="html">{tr("HTML 그래픽")}</option>
              </select>
            </label>
          )}
        </div>
        <TabsContent value={search.tab} className="cue-work-library-items">
          {search.tab === "graphics"
            ? graphics.map((graphic) => (
                <article key={graphic.id}>
                  <LibraryThumbnail graphic={graphic} />
                  <strong>{graphic.title}</strong>
                  <small>
                    {graphic.program} · {graphic.purpose} · r
                    {graphic.ref.revision}
                  </small>
                  {permission.graphics && (
                    <LibraryInsert
                      cue={cue}
                      graphic={graphic}
                      sectionId={sectionId}
                      onAdded={onAdded}
                    />
                  )}
                </article>
              ))
            : bundles.map((bundle) => (
                <BundleCard
                  key={bundle.id}
                  bundle={bundle}
                  cue={cue}
                  sectionId={sectionId}
                  onAdded={onAdded}
                />
              ))}
          {!(search.tab === "graphics" ? graphics.length : bundles.length) && (
            <div className="cue-library-state" role="status">
              <p>
                {search.query
                  ? tr("검색 결과가 없습니다.")
                  : search.tab === "bundles"
                    ? tr(
                        "저장한 묶음이 없습니다. 섹션에서 묶음을 만들어 주세요.",
                      )
                    : tr("사용할 게시 그래픽이 없습니다.")}
              </p>
              {search.query && (
                <Button variant="quiet" size="sm" onClick={clearSearch}>
                  {tr("검색 초기화")}
                </Button>
              )}
            </div>
          )}
        </TabsContent>
      </section>
    </Tabs>
  );
}

function LibraryThumbnail({ graphic }: { graphic: LibraryGraphic }) {
  useLocale();
  const { data } = usePrograms();
  if (graphic.ref.kind === "html") {
    const publication = htmlPublication(data, graphic.ref);
    return publication ? (
      <GraphicPreview
        type="html"
        title={graphic.title}
        htmlDocument={publication.document}
      />
    ) : (
      <p>{tr("미리보기 없음")}</p>
    );
  }
  const publication = data.graphics
    .find((g) => g.id === graphic.ref.graphicId)
    ?.publications.find((p) => p.revision === graphic.ref.revision);
  return publication ? (
    <GraphicPreview
      title={graphic.title}
      document={publicationDocument(publication)}
    />
  ) : (
    <p>{tr("미리보기 없음")}</p>
  );
}

function LibraryInsert({
  cue,
  graphic,
  sectionId,
  onAdded,
}: {
  cue: Cue;
  graphic: LibraryGraphic;
  sectionId: string;
  onAdded: (id: string) => void;
}) {
  useLocale();
  const [open, setOpen] = useState(false),
    [target, setTarget] = useState(sectionId);
  const { commit } = useCueEditing();
  const submitted = useRef(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (value) {
          setTarget(sectionId);
          submitted.current = false;
        }
        setOpen(value);
      }}
    >
      <DialogTrigger asChild>
        <Button
          size="sm"
          variant="quiet"
          className="ui-tonal-action"
          disabled={!cue.sections?.length}
          aria-label={tr("{{value0}} 담기", { value0: graphic.title })}
        >
          {tr("큐시트에 담기 ")}
          <Plus size={14} />
        </Button>
      </DialogTrigger>
      <DialogContent
        className="cue-work-dialog"
        onCloseAutoFocus={(event) => focusInserted(event, submitted.current)}
      >
        <DialogHeader>
          <DialogTitle>{tr("큐시트에 그래픽 담기")}</DialogTitle>
          <DialogDescription>
            {graphic.title} · r{graphic.ref.revision}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const id = newId();
            if (
              commit({
                type: "add-library",
                id,
                libraryId: graphic.id,
                sectionId: target,
              })
            ) {
              submitted.current = true;
              setOpen(false);
              onAdded(id);
            }
          }}
        >
          <label>
            {tr("담을 섹션")}
            <select value={target} onChange={(e) => setTarget(e.target.value)}>
              {cue.sections?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>
          </label>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
            >
              {tr("취소")}
            </Button>
            <Button type="submit" disabled={!target}>
              {tr("담기")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CreateCueBundle({
  cue,
  sectionId,
}: {
  cue: Cue;
  sectionId: string;
}) {
  useLocale();
  const nameId = useId();
  const { data, update } = usePrograms();
  const { person, workspace } = useMock();
  const draftKey = `${workspace.id}:${person.id}:${cue.id}:${sectionId}`;
  const [open, setOpen] = useState(false),
    [title, setTitle] = useState(
      () =>
        createDrafts.get(draftKey)?.title ??
        cue.sections?.find((s) => s.id === sectionId)?.title ??
        "",
    ),
    [include, setInclude] = useState(
      () => createDrafts.get(draftKey)?.include ?? false,
    ),
    [error, setError] = useState("");
  const section = cue.sections?.find((s) => s.id === sectionId);
  const entries = cue.entries.filter((e) => e.sectionId === sectionId);
  if (!section || !workPermissions(cue, person).graphics) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="quiet"
          size="sm"
          disabled={!entries.length}
          onClick={() => setError("")}
        >
          <Layers size={15} />
          {tr("묶음으로 저장")}
        </Button>
      </DialogTrigger>
      <DialogContent className="cue-work-dialog">
        <DialogHeader>
          <DialogTitle>{tr("섹션을 그래픽 묶음으로 저장")}</DialogTitle>
          <DialogDescription>
            {tr("{{value0}} · 그래픽 {{value1}}개", {
              value0: section.title,
              value1: entries.length,
            })}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            try {
              const release = bundleFromSection(data, cue, sectionId, include);
              const bundle = {
                id: newId(),
                title: title.trim(),
                programId: cue.programId,
                owner: person.name,
                releases: [release],
              };
              if (!bundle.title) return;
              update((draft) => {
                draft.bundles = [...(draft.bundles ?? []), bundle];
              });
              createDrafts.delete(draftKey);
              setOpen(false);
            } catch (cause) {
              setError(
                cause instanceof Error
                  ? cause.message
                  : "묶음을 만들지 못했습니다.",
              );
            }
          }}
        >
          <label htmlFor={nameId}>
            {tr("묶음 이름")}
            <Input
              id={nameId}
              value={title}
              maxLength={160}
              onChange={(e) => {
                setTitle(e.target.value);
                createDrafts.set(draftKey, { title: e.target.value, include });
              }}
            />
          </label>
          <label className="cue-library-check">
            <input
              type="checkbox"
              checked={include}
              onChange={(e) => {
                setInclude(e.target.checked);
                createDrafts.set(draftKey, {
                  title,
                  include: e.target.checked,
                });
              }}
            />
            {tr("현재 문구·이미지도 포함")}
          </label>
          <p className="muted">
            {tr(
              "순서와 디자인 보정을 보관합니다. 작업 요청·전달사항은 포함하지 않습니다.",
            )}
          </p>
          {error && <p role="alert">{tr(error)}</p>}
          <DialogFooter>
            <Button
              variant="outline"
              type="button"
              onClick={() => setOpen(false)}
            >
              {tr("취소")}
            </Button>
            <Button type="submit" disabled={!title.trim()}>
              {tr("묶음 저장")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function BundleCard({
  bundle,
  cue,
  sectionId,
  onAdded,
}: {
  bundle: CueBundle;
  cue: Cue;
  sectionId: string;
  onAdded: (id: string) => void;
}) {
  useLocale();
  const { data } = usePrograms();
  const { person } = useMock();
  const { commit } = useCueEditing();
  const submitted = useRef(false);
  const [revision, setRevision] = useState(
    bundle.releases.at(-1)?.revision ?? 1,
  );
  const [open, setOpen] = useState(false),
    [target, setTarget] = useState(sectionId),
    [error, setError] = useState("");
  const permission = workPermissions(cue, person);
  const release = bundle.releases.find((r) => r.revision === revision);
  if (!release) return null;
  const preview = bundlePreviewDocument(data, bundle.id, revision);
  const html = bundleHtmlDocument(data, bundle.id, revision);
  return (
    <article>
      {preview || html ? (
        <GraphicPreview
          title={bundle.title}
          type="bundles"
          document={preview}
          htmlDocument={html}
        />
      ) : (
        <p>{tr("미리보기 없음")}</p>
      )}
      <strong>{bundle.title}</strong>
      <small>
        {tr("{{value0}}{{value1}}· 그래픽 {{value2}}개", {
          value0:
            data.programs.find((p) => p.id === bundle.programId)?.title ??
            tr("공용"),
          value1: " ",
          value2: release.entries.length,
        })}
      </small>
      <select
        aria-label={tr("{{value0}} 게시 버전", { value0: bundle.title })}
        value={revision}
        onChange={(e) => setRevision(Number(e.target.value))}
      >
        {bundle.releases.map((r) => (
          <option value={r.revision} key={r.revision}>
            r{r.revision}
          </option>
        ))}
      </select>
      <details>
        <summary>{tr("포함 그래픽")}</summary>
        <ol>
          {release.entries.map((e) => (
            <li key={e.id}>{refLabel(data, e.ref)}</li>
          ))}
        </ol>
      </details>
      {permission.graphics && (
        <>
          <Dialog
            open={open}
            onOpenChange={(value) => {
              if (value) {
                submitted.current = false;
                setTarget(sectionId || "new");
                setError("");
              }
              setOpen(value);
            }}
          >
            <DialogTrigger asChild>
              <Button variant="quiet" className="ui-tonal-action" size="sm">
                {tr("묶음 담기 ")}
                <Plus size={14} />
              </Button>
            </DialogTrigger>
            <DialogContent
              className="cue-work-dialog"
              onCloseAutoFocus={(event) =>
                focusInserted(event, submitted.current)
              }
            >
              <DialogHeader>
                <DialogTitle>{tr("큐시트에 묶음 담기")}</DialogTitle>
                <DialogDescription>
                  {tr("{{value0}} · r{{value1}} · {{value2}}개", {
                    value0: bundle.title,
                    value1: revision,
                    value2: release.entries.length,
                  })}
                </DialogDescription>
              </DialogHeader>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const ids = release.entries.map(() => newId());
                  const section =
                    target === "new"
                      ? {
                          id: newId(),
                          title: release.sectionTitle,
                          author: person.name,
                          task: "",
                          notes: "",
                        }
                      : undefined;
                  const id = ids[0];
                  if (
                    id &&
                    commit({
                      type: "add-bundle",
                      id,
                      bundleId: bundle.id,
                      revision,
                      sectionId: section?.id ?? target,
                      section,
                      ids,
                    })
                  ) {
                    submitted.current = true;
                    setOpen(false);
                    onAdded(id);
                  } else
                    setError(
                      "묶음을 담을 수 없습니다. 게시본과 대상 섹션을 확인하세요.",
                    );
                }}
              >
                <label>
                  {tr("담을 섹션")}
                  <select
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                  >
                    {cue.sections?.map((s) => (
                      <option value={s.id} key={s.id}>
                        {s.title}
                      </option>
                    ))}
                    {permission.content && (
                      <option value="new">{tr("새 섹션으로 담기")}</option>
                    )}
                  </select>
                </label>
                {error && <p role="alert">{tr(error)}</p>}
                <DialogFooter>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setOpen(false)}
                  >
                    {tr("취소")}
                  </Button>
                  <Button type="submit" disabled={!target}>
                    {tr("한 번에 담기")}
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
          <BundleEdit bundle={bundle} release={release} cue={cue} />
        </>
      )}
    </article>
  );
}

export function BundleEdit({
  bundle,
  release,
  cue,
}: {
  bundle: CueBundle;
  release: CueBundleRelease;
  cue: Cue;
}) {
  useLocale();
  const { data, update } = usePrograms();
  const { person, workspace } = useMock();
  const draftKey = `${workspace.id}:${person.id}:${bundle.id}:${release.revision}`;
  const [open, setOpen] = useState(false),
    [entries, setEntries] = useState(release.entries),
    [title, setTitle] = useState(bundle.title),
    [error, setError] = useState("");
  const [source, setSource] = useState("");
  const nameId = useId();
  const [baseline, setBaseline] = useState(bundle.releases.length);
  const changeOpen = (value: boolean) => {
    if (value) {
      const draft = editDrafts.get(draftKey);
      setEntries(structuredClone(draft?.entries ?? release.entries));
      setTitle(draft?.title ?? bundle.title);
      setBaseline(draft?.baseline ?? bundle.releases.length);
      setError("");
    } else {
      editDrafts.set(draftKey, {
        title,
        entries: structuredClone(entries),
        baseline,
      });
    }
    setOpen(value);
  };
  const graphics = libraryGraphics(data, cue, true);
  const move = (index: number, offset: number) =>
    setEntries((old) => {
      const next = [...old];
      const a = next[index],
        b = next[index + offset];
      if (a && b) [next[index], next[index + offset]] = [b, a];
      return next;
    });
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          {tr("묶음 편집")}
        </Button>
      </DialogTrigger>
      <DialogContent className="cue-work-dialog cue-bundle-editor">
        <DialogHeader>
          <DialogTitle>{tr("그래픽 묶음 편집")}</DialogTitle>
          <DialogDescription>
            {tr("새 버전으로 저장합니다. 큐시트에 담긴 항목은 유지됩니다.")}
          </DialogDescription>
        </DialogHeader>
        <label htmlFor={nameId}>
          {tr("묶음 이름")}
          <Input
            id={nameId}
            value={title}
            maxLength={160}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <ol>
          {entries.map((entry, index) => (
            <li key={entry.id}>
              <span>{refLabel(data, entry.ref)}</span>
              <div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tr("{{value0}}번 위로", { value0: index + 1 })}
                  disabled={!index}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUp size={14} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tr("{{value0}}번 아래로", { value0: index + 1 })}
                  disabled={index === entries.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown size={14} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tr("{{value0}}번 삭제", { value0: index + 1 })}
                  disabled={entries.length === 1}
                  onClick={() =>
                    setEntries(entries.filter((e) => e.id !== entry.id))
                  }
                >
                  <Trash2 size={14} />
                </Button>
              </div>
            </li>
          ))}
        </ol>
        <label>
          {tr("추가할 그래픽")}
          <select value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">{tr("그래픽 선택")}</option>
            {graphics.map((g) => (
              <option key={g.id} value={g.id}>
                {g.program} · {g.title}
              </option>
            ))}
          </select>
        </label>
        <Button
          variant="quiet"
          className="ui-tonal-action"
          disabled={!source || entries.length >= 99}
          onClick={() => {
            const g = graphics.find((g) => g.id === source);
            if (g)
              setEntries([
                ...entries,
                {
                  id: newId(),
                  slotId: g.programId === bundle.programId ? g.slotId : "",
                  ref: { ...g.ref },
                  headline: "",
                  image: "",
                },
              ]);
          }}
        >
          {tr("그래픽 추가")}
        </Button>
        {error && <p role="alert">{tr(error)}</p>}
        <DialogFooter>
          <Button
            variant="ghost"
            onClick={() => {
              editDrafts.delete(draftKey);
              setEntries(structuredClone(release.entries));
              setTitle(bundle.title);
              setBaseline(bundle.releases.length);
              setError("");
            }}
          >
            {tr("입력 초기화")}
          </Button>
          <Button variant="outline" onClick={() => changeOpen(false)}>
            {tr("취소")}
          </Button>
          <Button
            disabled={!title.trim()}
            onClick={() => {
              try {
                entries.forEach((entry) => {
                  validateCueEntry(data, entry);
                });
                if (bundle.releases.length !== baseline)
                  throw new Error(
                    "다른 편집에서 새 버전이 추가되었습니다. 입력을 보관했습니다. 새 게시본을 확인하거나 입력을 초기화해 주세요.",
                  );
                update((draft) => {
                  const current = draft.bundles?.find(
                    (b) => b.id === bundle.id,
                  );
                  if (!current || current.releases.length !== baseline) return;
                  current.title = title.trim();
                  current.releases.push({
                    ...structuredClone(release),
                    entries: structuredClone(entries),
                    revision:
                      Math.max(...current.releases.map((r) => r.revision)) + 1,
                    createdAt: new Date().toISOString(),
                  });
                });
                editDrafts.delete(draftKey);
                setOpen(false);
              } catch (cause) {
                setError(
                  cause instanceof Error
                    ? cause.message
                    : "게시본 확인이 필요합니다.",
                );
              }
            }}
          >
            {tr("새 버전 저장")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
