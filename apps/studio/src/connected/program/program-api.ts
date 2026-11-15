import {
  canonicalJson,
  type HtmlGraphicPublication,
  htmlPublicationSchema,
  type ProgramDesignCatalog,
  type ProgramDesignReference,
  type ProgramDesignRelease,
  type ProgramDesignVersion,
  type ProgramRecord,
  programDesignCatalogSchema,
  programDesignReleasePageSchema,
  programDesignReleaseSchema,
  programDesignVersionSchema,
  programRecordSchema,
} from "@webcg/contracts";
import { useEffect, useState, useSyncExternalStore } from "react";
import { type GraphicApi, messageFor, RequestError } from "../../services/api";
import type { GraphicWriteCommand } from "../../services/graphic-write";

export type ProgramResult = {
  program?: ProgramRecord;
  design?: ProgramDesignVersion;
  release?: ProgramDesignRelease;
  programRevision?: number;
  defaultDesign?: ProgramDesignReference | null;
};
export function programResult(
  api: GraphicApi,
  raw: ProgramResult,
  command: Readonly<GraphicWriteCommand>,
): ProgramResult {
  const body = command.body as {
    id?: string;
    expectedRevision?: number;
    title?: string;
    slots?: ProgramRecord["slots"];
    assigneeActorId?: string | null;
    mappings?: ProgramDesignVersion["mappings"];
    pendingMappings?: ProgramDesignVersion["pendingMappings"];
    design?: ProgramDesignReference | null;
  };
  const ids = command.path.split("/").map(decodeURIComponent);
  if (
    command.action === "program.create" ||
    command.action === "program.save"
  ) {
    const program = programRecordSchema.parse(raw.program);
    if (
      program.workspaceId !== api.workspace ||
      program.id !== (body.id ?? ids[2]) ||
      program.title !== body.title ||
      (body.slots !== undefined &&
        canonicalJson(program.slots) !== canonicalJson(body.slots)) ||
      (body.assigneeActorId !== undefined &&
        program.assigneeActorId !== body.assigneeActorId) ||
      program.revision !==
        (body.expectedRevision ? body.expectedRevision + 1 : 1)
    )
      throw Error("invalid_response");
    return { program };
  }
  if (command.action === "program.design.default") {
    if (
      raw.programRevision !== (body.expectedRevision ?? 0) + 1 ||
      canonicalJson(raw.defaultDesign) !== canonicalJson(body.design)
    )
      throw Error("invalid_response");
    return { programRevision: raw.programRevision, defaultDesign: body.design };
  }
  const design = programDesignVersionSchema.parse(raw.design);
  if (
    design.programId !== ids[2] ||
    design.id !== (body.id ?? ids[4]) ||
    (body.title !== undefined && design.title !== body.title) ||
    (body.mappings !== undefined &&
      canonicalJson(design.mappings) !== canonicalJson(body.mappings)) ||
    (body.pendingMappings !== undefined &&
      canonicalJson(design.pendingMappings ?? []) !==
        canonicalJson(body.pendingMappings)) ||
    design.revision !== (body.expectedRevision ? body.expectedRevision + 1 : 1)
  )
    throw Error("invalid_response");
  if (command.action === "program.design.publish") {
    const release = programDesignReleaseSchema.parse(raw.release);
    if (
      release.id !== design.id ||
      release.programId !== design.programId ||
      release.revision !== design.publishedRevision ||
      canonicalJson(release.mappings) !== canonicalJson(design.mappings)
    )
      throw Error("invalid_response");
    return { design, release };
  }
  return { design };
}
export function readDesignCatalog(
  raw: unknown,
  programId: string,
): ProgramDesignCatalog {
  const catalog = programDesignCatalogSchema.parse(raw);
  if (
    catalog.versions.some((v) => v.programId !== programId) ||
    new Set(catalog.versions.map((v) => v.id)).size !==
      catalog.versions.length ||
    (catalog.defaultDesign &&
      !catalog.versions.some(
        (v) =>
          v.id === catalog.defaultDesign?.id &&
          (v.publishedRevision ?? 0) >= (catalog.defaultDesign?.revision ?? 0),
      ))
  )
    throw Error("invalid_response");
  return catalog;
}
export async function programReleasePages(
  api: GraphicApi,
  programId: string,
  designId: string,
  signal?: AbortSignal,
) {
  const items: ProgramDesignRelease[] = [];
  let before: number | null = null;
  do {
    const page = programDesignReleasePageSchema.parse(
      await api.request(
        `/programs/${encodeURIComponent(programId)}/designs/${encodeURIComponent(designId)}/releases?limit=100${before ? `&before=${before}` : ""}`,
        { signal },
      ),
    );
    let previous: number = before ?? Number.POSITIVE_INFINITY;
    for (const item of page.items) {
      if (
        item.id !== designId ||
        item.programId !== programId ||
        item.revision >= previous
      )
        throw Error("invalid_response");
      previous = item.revision;
    }
    if (
      page.nextCursor !== null &&
      (page.nextCursor !== previous || !page.items.length)
    )
      throw Error("invalid_cursor");
    items.push(...page.items);
    before = page.nextCursor;
  } while (before !== null);
  return items;
}
export async function htmlPublicationPages(
  api: GraphicApi,
  id: string,
  signal?: AbortSignal,
) {
  const items: HtmlGraphicPublication[] = [];
  let before: number | null = null;
  do {
    const page: { items: unknown[]; nextCursor: number | null } =
      await api.request<{
        items: unknown[];
        nextCursor: number | null;
      }>(
        `/html-publications/${encodeURIComponent(id)}/revisions?limit=100${before ? `&before=${before}` : ""}`,
        { signal },
      );
    if (!Array.isArray(page.items) || page.items.length > 100)
      throw Error("invalid_response");
    let prior: number = before ?? Number.POSITIVE_INFINITY;
    for (const raw of page.items) {
      const pub = htmlPublicationSchema.parse(raw);
      if (
        pub.id !== id ||
        pub.workspaceId !== api.workspace ||
        pub.revision >= prior
      )
        throw Error("invalid_response");
      prior = pub.revision;
      items.push(pub);
    }
    if (
      page.nextCursor !== null &&
      (!page.items.length || page.nextCursor !== prior)
    )
      throw Error("invalid_cursor");
    before = page.nextCursor;
  } while (before !== null);
  return items;
}

/** Read results are fenced to the exact session snapshot, owner and workspace.
 * Refocusing refreshes metadata without writing a document or selecting a theme. */
export function useProgramRead<T>(
  api: GraphicApi,
  key: string,
  read: (signal: AbortSignal) => Promise<T>,
) {
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const [attempt, refresh] = useState(0);
  const [state, setState] = useState<{
    api: GraphicApi;
    auth: typeof auth;
    key: string;
    value: T | null;
    error: string;
    loading: boolean;
  } | null>(null);
  useEffect(() => {
    void attempt;
    const controller = new AbortController();
    setState((previous) => ({
      api,
      auth,
      key,
      value:
        previous?.api === api && previous.auth === auth && previous.key === key
          ? previous.value
          : null,
      error: "",
      loading: true,
    }));
    if (!api.allowed()) {
      setState({
        api,
        auth,
        key,
        value: null,
        error: "접근 권한을 확인하세요.",
        loading: false,
      });
      return;
    }
    void read(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted && api.session.snapshot() === auth)
          setState({ api, auth, key, value, error: "", loading: false });
      })
      .catch((error) => {
        if (controller.signal.aborted || api.session.snapshot() !== auth)
          return;
        setState((previous) => ({
          api,
          auth,
          key,
          value:
            !(
              error instanceof RequestError && [401, 403].includes(error.status)
            ) &&
            previous?.api === api &&
            previous.auth === auth &&
            previous.key === key
              ? previous.value
              : null,
          error: messageFor(error),
          loading: false,
        }));
        if (error instanceof RequestError && error.status === 403)
          void api.session.refreshAccess().catch(() => {});
      });
    return () => controller.abort();
    // The key describes the reader. Callers construct it from every input.
  }, [api, auth, key, attempt, read]);
  useEffect(() => {
    const update = () => {
      if (document.visibilityState === "visible") refresh((n) => n + 1);
    };
    window.addEventListener("focus", update);
    return () => window.removeEventListener("focus", update);
  }, []);
  const visible =
    state?.api === api && state.auth === auth && state.key === key
      ? state
      : null;
  return {
    value: visible?.value ?? null,
    error: visible?.error ?? "",
    loading: visible?.loading ?? true,
    refresh: () => refresh((n) => n + 1),
  };
}
