import { additionalEditorFontFamilies } from "@webcg/contracts";

export const fontFamilies = [
  {
    id: "suit",
    name: "SUIT",
    category: "고딕",
    file: "SUIT",
    weights: [400, 700],
    source: "https://github.com/sunn-us/SUIT",
  },
  {
    id: "pretendard",
    name: "Pretendard",
    category: "고딕",
    file: "Pretendard",
    weights: [400, 500, 700],
    source: "https://github.com/orioncactus/pretendard",
  },
  {
    id: "gowun",
    name: "고운바탕",
    category: "명조",
    file: "GowunBatang",
    weights: [400, 700],
    source: "https://fonts.google.com/specimen/Gowun+Batang",
  },
  {
    id: "black",
    name: "검은고딕",
    category: "제목용",
    file: "BlackHanSans",
    weights: [400],
    source: "https://fonts.google.com/specimen/Black+Han+Sans",
  },
  {
    id: "dohyeon",
    name: "도현",
    category: "제목용",
    file: "DoHyeon",
    weights: [400],
    source: "https://fonts.google.com/specimen/Do+Hyeon",
  },
  ...additionalEditorFontFamilies.map((family) => ({
    id: family.id,
    name: family.name,
    category: family.category,
    file: family.file,
    weights: family.faces.map((face) => face.weight),
    source: family.source,
  })),
];
export type SpecimenFamily = {
  id: string;
  name: string;
  category: string;
  file: string;
  weights: number[];
  source: string;
};
const managed = new Map<string, SpecimenFamily>();
export const managedFontFamily = (id: string) => managed.get(id);
export function setManagedFontFamily(
  family: SpecimenFamily | null,
  id: string,
) {
  if (family) managed.set(id, family);
  else managed.delete(id);
}
export const faceName = (weight: number) =>
  (
    ({
      100: "Thin",
      200: "ExtraLight",
      300: "Light",
      400: "Regular",
      500: "Medium",
      600: "SemiBold",
      700: "Bold",
      800: "ExtraBold",
      900: "Black",
    }) as Record<number, string>
  )[weight] ?? String(weight);
export const cssFamily = (family: SpecimenFamily) =>
  `MockSpecimen-${family.id}`;
export const fontFile = (family: SpecimenFamily, weight: number) =>
  `/fonts/${family.file}-${faceName(weight)}.woff2`;
