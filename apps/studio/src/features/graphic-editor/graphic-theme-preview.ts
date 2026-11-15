import type { Graphic, ProgramData } from "../program/program-data";

export function referenceGraphicThemeChoices(
  data: ProgramData,
  graphic: Graphic,
) {
  const themes = data.themes.filter(
    (theme) => theme.programId === graphic.programId,
  );
  const program = data.programs.find(
    (program) => program.id === graphic.programId,
  );
  const roles = new Set(
    themes.flatMap((theme) =>
      [
        theme.bindings,
        ...theme.publications.map((release) => release.bindings),
      ].flatMap((bindings) =>
        Object.entries(bindings)
          .filter(
            ([, ref]) => ref.kind !== "html" && ref.graphicId === graphic.id,
          )
          .map(([key]) => key),
      ),
    ),
  );
  return themes.flatMap((theme) => {
    const latest = theme.publications.at(-1);
    const pinned =
      program?.defaultTheme?.themeId === theme.id
        ? theme.publications.find(
            (release) => release.revision === program.defaultTheme?.revision,
          )
        : undefined;
    const releases = [
      ...(latest ? [latest] : []),
      ...(pinned && pinned !== latest ? [pinned] : []),
    ];
    return releases.flatMap((release) =>
      Object.entries(release.bindings)
        .filter(([key, ref]) => roles.has(key) && ref.kind !== "html")
        .map(([key, ref]) => {
          const isDefault =
            program?.defaultTheme?.themeId === theme.id &&
            program.defaultTheme.revision === release.revision;
          return {
            id: `${theme.id}:${release.revision}:${key}`,
            label: `${theme.name} · v${release.revision} · ${program?.slots.find((slot) => slot.id === key)?.name ?? key}${isDefault ? " (기본 테마)" : ""}`,
            isDefault,
            publication: data.graphics
              .find((value) => value.id === ref.graphicId)
              ?.publications.find(
                (publication) => publication.revision === ref.revision,
              ),
          };
        }),
    );
  });
}

export function referenceGraphicPreview(data: ProgramData, graphicId: string) {
  const graphic = data.graphics.find((graphic) => graphic.id === graphicId);
  if (!graphic) return undefined;
  const defaults = referenceGraphicThemeChoices(data, graphic).filter(
    (choice) => choice.isDefault,
  );
  return defaults.length === 1 && defaults[0]?.publication
    ? defaults[0].publication
    : graphic;
}
