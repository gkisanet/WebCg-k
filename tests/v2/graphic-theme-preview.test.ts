import { expect, it } from "vitest";
import {
  defaultGraphicTheme,
  type GraphicThemeCatalog,
  graphicThemeChoices,
} from "../../apps/studio/src/connected/graphic-editor/graphic-theme-catalog";

it("offers two fixed publications of the same source without selecting or rewriting either", () => {
  const catalog: GraphicThemeCatalog = {
    programId: "news",
    catalog: {
      programRevision: 1,
      defaultDesign: { id: "red", revision: 1 },
      versions: [],
    },
    releases: [
      {
        id: "blue",
        programId: "news",
        title: "블루",
        revision: 1,
        mappings: [
          { key: "headline", title: "제목", graphicId: "same", revision: 1 },
        ],
      },
      {
        id: "red",
        programId: "news",
        title: "적갈색",
        revision: 1,
        mappings: [
          { key: "headline", title: "제목", graphicId: "same", revision: 2 },
        ],
      },
    ],
  };
  const before = structuredClone(catalog);
  const source = {
    graphicId: "same",
    metadata: { programIds: ["news"], purposeRef: null },
  };
  const choices = graphicThemeChoices(source, [catalog]);
  expect(choices.map((choice) => choice.mapping.revision)).toEqual([1, 2]);
  expect(defaultGraphicTheme(choices)?.mapping.revision).toBe(2);
  expect(defaultGraphicTheme([...choices, ...choices])).toBeUndefined();
  expect(catalog).toEqual(before);
  expect(
    graphicThemeChoices({ ...source, graphicId: "other" }, [catalog]),
  ).toEqual([]);
});
