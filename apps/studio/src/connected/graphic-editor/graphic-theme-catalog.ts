import {
  type ProgramDesignCatalog,
  type ProgramDesignMapping,
  type ProgramDesignRelease,
  programDesignCatalogSchema,
  programDesignReleaseSchema,
} from "@webcg/contracts";
import type { GraphicApi } from "../../services/api";

export type GraphicThemeCatalog = {
  programId: string;
  catalog: ProgramDesignCatalog;
  releases: ProgramDesignRelease[];
};
type GraphicSource = {
  graphicId: string;
  metadata: {
    programIds: string[];
    purposeRef: { programId: string; id: string } | null;
  };
};
export type GraphicThemeChoice = {
  id: string;
  label: string;
  mapping: ProgramDesignMapping;
  isDefault: boolean;
};

/** Read fixed published theme choices, including a pinned older release. */
export async function readGraphicThemeCatalog(
  api: GraphicApi,
  programId: string,
  signal: AbortSignal,
): Promise<GraphicThemeCatalog> {
  const base = `/programs/${encodeURIComponent(programId)}/designs`;
  const catalog = programDesignCatalogSchema.parse(
    await api.request(base, { signal }),
  );
  if (catalog.versions.some((version) => version.programId !== programId))
    throw Error("invalid_response");
  const refs = catalog.versions.flatMap((version) =>
    version.publishedRevision === null
      ? []
      : [{ id: version.id, revision: version.publishedRevision }],
  );
  if (
    catalog.defaultDesign &&
    !refs.some(
      (ref) =>
        ref.id === catalog.defaultDesign?.id &&
        ref.revision === catalog.defaultDesign.revision,
    )
  )
    refs.push(catalog.defaultDesign);
  const releases = await Promise.all(
    refs.map(async (ref) => {
      const raw = await api.request<{ design: unknown }>(
        `${base}/${encodeURIComponent(ref.id)}/releases/${ref.revision}`,
        { signal },
      );
      const release = programDesignReleaseSchema.parse(raw.design);
      if (
        release.id !== ref.id ||
        release.programId !== programId ||
        release.revision !== ref.revision
      )
        throw Error("invalid_response");
      return release;
    }),
  );
  return { programId, catalog, releases };
}

export function graphicThemeChoices(
  source: GraphicSource,
  catalogs: readonly GraphicThemeCatalog[],
): GraphicThemeChoice[] {
  return catalogs.flatMap(({ programId, catalog, releases }) => {
    const roles = new Set<string>();
    const mappings = [
      ...catalog.versions.flatMap((version) => [
        ...version.mappings,
        ...(version.pendingMappings ?? []),
      ]),
      ...releases.flatMap((release) => release.mappings),
    ];
    for (const mapping of mappings) {
      if (mapping.kind !== "html" && mapping.graphicId === source.graphicId)
        roles.add(mapping.key);
    }
    if (source.metadata.purposeRef?.programId === programId) {
      roles.clear();
      roles.add(source.metadata.purposeRef.id);
    }
    return releases.flatMap((release) =>
      release.mappings
        .filter((mapping) => mapping.kind !== "html" && roles.has(mapping.key))
        .map((mapping) => {
          const isDefault =
            release.id === catalog.defaultDesign?.id &&
            release.revision === catalog.defaultDesign.revision;
          return {
            id: JSON.stringify([
              programId,
              release.id,
              release.revision,
              mapping.key,
            ]),
            label: `${release.title} · v${release.revision} · ${mapping.title}${isDefault ? " (기본 테마)" : ""}`,
            mapping,
            isDefault,
          };
        }),
    );
  });
}

export function defaultGraphicTheme(choices: readonly GraphicThemeChoice[]) {
  const defaults = choices.filter((choice) => choice.isDefault);
  return defaults.length === 1 ? defaults[0] : undefined;
}
