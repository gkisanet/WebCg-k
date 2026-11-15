import {
  copyGraphicItems,
  graphicSourceReferenceSchema,
} from "../../../../../packages/contracts/src/graphic-source";
import {
  publicationDocument,
  usageDocument,
  validateUsage,
} from "../graphic-editor/graphic-usage";
import { htmlUsage } from "../html-editor/html-publication";
import type { Cue, GraphicRef, ProgramData } from "../program/program-data";
import { validateCueTree } from "./cue-tree";

export type CueBundleRelease = {
  revision: number;
  sectionTitle: string;
  entries: Cue["entries"];
  createdAt: string;
};
export type CueBundle = {
  id: string;
  title: string;
  programId: string;
  owner?: string;
  releases: CueBundleRelease[];
};
export type LibraryGraphic = {
  id: string;
  title: string;
  programId: string;
  program: string;
  slotId: string;
  purpose: string;
  ref: GraphicRef;
};

export function bundlePreviewDocument(
  data: ProgramData,
  id: string,
  revision?: number,
) {
  const releases = data.bundles?.find((b) => b.id === id)?.releases;
  const entry = (
    revision === undefined
      ? releases?.at(-1)
      : releases?.find((r) => r.revision === revision)
  )?.entries[0];
  try {
    return entry ? usageDocument(data, entry) : undefined;
  } catch {
    return undefined;
  }
}

export function bundleHtmlDocument(
  data: ProgramData,
  id: string,
  revision?: number,
) {
  const releases = data.bundles?.find((b) => b.id === id)?.releases;
  const entry = (
    revision === undefined
      ? releases?.at(-1)
      : releases?.find((r) => r.revision === revision)
  )?.entries[0];
  if (entry?.ref.kind !== "html") return undefined;
  try {
    const { doc, values } = htmlUsage(data, entry);
    return { ...doc, values };
  } catch {
    return undefined;
  }
}

/** Search the whole program catalog; a theme only pins the matching purpose's release. */
export function libraryGraphics(
  data: ProgramData,
  cue: Cue,
  allPrograms = false,
): LibraryGraphic[] {
  const theme = data.themes.find((t) => t.id === cue.theme?.themeId);
  const bindings =
    theme?.publications.find((p) => p.revision === cue.theme?.revision)
      ?.bindings ?? {};
  const native = data.graphics.flatMap((graphic) => {
    if (!allPrograms && graphic.programId !== cue.programId) return [];
    const program = data.programs.find((p) => p.id === graphic.programId);
    const bound =
      graphic.programId === cue.programId
        ? Object.entries(bindings).filter(
            ([, ref]) => ref.graphicId === graphic.id,
          )
        : [];
    const targets = bound.length
      ? bound
      : ([
          [
            "",
            {
              graphicId: graphic.id,
              revision: Math.max(
                0,
                ...graphic.publications.map((p) => p.revision),
              ),
            },
          ],
        ] as [string, GraphicRef][]);
    return targets.flatMap(([slotId, ref]) => {
      const publication = graphic.publications.find(
        (p) => p.revision === ref.revision,
      );
      if (!publication) return [];
      return [
        {
          id: `${graphic.id}:${slotId}`,
          title: graphic.title,
          programId: graphic.programId,
          program: program?.title ?? "공용",
          slotId,
          purpose:
            program?.slots.find((s) => s.id === slotId)?.name ?? "직접 선택",
          ref: { ...ref },
        },
      ];
    });
  });
  const html: LibraryGraphic[] = data.htmlGraphics.flatMap((graphic) => {
    const programId =
      graphic.programId ??
      data.programs.find((p) => p.title === graphic.program)?.id ??
      "";
    if (!allPrograms && programId !== cue.programId) return [];
    const publication = graphic.publications?.at(-1);
    if (!publication) return [];
    return [
      {
        id: `html:${graphic.id}`,
        title: graphic.title,
        programId,
        program: data.programs.find((p) => p.id === programId)?.title ?? "공용",
        slotId: "",
        purpose: "HTML",
        ref: {
          kind: "html",
          graphicId: graphic.id,
          revision: publication.revision,
        },
      },
    ];
  });
  return [...native, ...html];
}

export function validateCueEntry(
  data: ProgramData,
  entry: Cue["entries"][number],
) {
  graphicSourceReferenceSchema.parse({
    kind: entry.ref.kind ?? "scene",
    publication: { id: entry.ref.graphicId, revision: entry.ref.revision },
  });
  if (entry.ref.kind === "html") {
    htmlUsage(data, entry);
    return;
  }
  const publication = data.graphics
    .find((g) => g.id === entry.ref.graphicId)
    ?.publications.find((p) => p.revision === entry.ref.revision);
  if (!publication) throw new Error("사용할 그래픽 게시본을 찾을 수 없습니다.");
  validateUsage(publicationDocument(publication), entry);
}

export function bundleFromSection(
  data: ProgramData,
  cue: Cue,
  sectionId: string,
  includeData: boolean,
): CueBundleRelease {
  validateCueTree(cue);
  const section = cue.sections?.find((s) => s.id === sectionId);
  const entries = cue.entries.filter((entry) => entry.sectionId === sectionId);
  if (!section || !entries.length || entries.length > 99)
    throw new Error("묶음에는 그래픽 1~99개가 필요합니다.");
  entries.forEach((entry) => {
    validateCueEntry(data, entry);
  });
  return {
    revision: 1,
    sectionTitle: section.title,
    createdAt: new Date().toISOString(),
    entries: entries.map((entry) => {
      const copy = structuredClone(entry);
      delete copy.sectionId;
      delete copy.modifiedAt;
      delete copy.modifiedBy;
      if (!includeData) {
        copy.headline = "";
        copy.image = "";
        delete copy.imageSource;
        copy.inputs = {};
        delete copy.htmlInputs;
      }
      return copy;
    }),
  };
}

export function instantiateCueBundle(
  data: ProgramData,
  cue: Cue,
  bundle: CueBundle,
  release: CueBundleRelease,
  sectionId: string,
  nextId: () => string,
) {
  // Validation is completed before mutation. Shared recipes and earlier insertions never change.
  release.entries.forEach((entry) => {
    validateCueEntry(data, entry);
  });
  validateCueTree({
    sections: [],
    entries: release.entries.map((e) => ({ ...e, sectionId: undefined })),
  });
  const result = copyGraphicItems(release.entries, nextId);
  return result.map((entry) => ({
    ...entry,
    sectionId,
    slotId: bundle.programId === cue.programId ? entry.slotId : "",
    bundleSource: { id: bundle.id, revision: release.revision },
  }));
}
