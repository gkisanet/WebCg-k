import { z } from "zod";
import { additionalEditorFontFamilies } from "./additional-editor-fonts";

export const staticEditorFontFamilies = [
  "suit",
  "pretendard",
  "gowun",
  "black",
  "dohyeon",
  ...additionalEditorFontFamilies.map((family) => family.id),
] as const;
const additionalWeights: Record<string, readonly number[]> = Object.fromEntries(
  additionalEditorFontFamilies.map((family) => [
    family.id,
    family.faces.map((face) => face.weight),
  ]),
);
export const staticEditorFontWeights: Readonly<
  Record<string, readonly number[]>
> = {
  suit: [400, 700],
  pretendard: [400, 500, 700],
  gowun: [400, 700],
  black: [400],
  dohyeon: [400],
  ...additionalWeights,
} as const;

// The reviewed editor uses these exact bundled faces. A matching label or
// weight alone must never bind a different registered typeface to its name.
export const staticEditorFontFiles = [
  [
    "suit",
    400,
    "SUIT-Regular",
    "7a1971b4e54d6d797f105f2d8ad2fc5f5d6fd532195f582d74f4403177e83185",
  ],
  [
    "suit",
    700,
    "SUIT-Bold",
    "044e7df5d44e38ea371e9d808165fdec8d05257589bdad21da8f3b79ad4000de",
  ],
  [
    "pretendard",
    400,
    "Pretendard-Regular",
    "fad853f7f47c6c8b103171e7193fa095708cdcd70850a71d93aa5379e8a61d63",
  ],
  [
    "pretendard",
    500,
    "Pretendard-Medium",
    "d03481330eeba0659ab5b87f25ceb504a35de377dd90a0d0aba2982eb2d05e2c",
  ],
  [
    "pretendard",
    700,
    "Pretendard-Bold",
    "4609c3356e536fafe38f4add0daeceb3d8595d3057bce13c428c33ddbd43d362",
  ],
  [
    "gowun",
    400,
    "GowunBatang-Regular",
    "d0d18ee70a986cb3a5050789635f4e0874204b9e9e0bdd3809cd9184f29cbd8a",
  ],
  [
    "gowun",
    700,
    "GowunBatang-Bold",
    "9159e3c6d3442bce3c8959ed62df301b7eeae4d562f3abaaa18ba7fb55694f8c",
  ],
  [
    "black",
    400,
    "BlackHanSans-Regular",
    "5070305d5a829981e884f2370d5c53b18252bf24ef414bb3e6ba9404e90d4af7",
  ],
  [
    "dohyeon",
    400,
    "DoHyeon-Regular",
    "0388ecd04ff99f6669a03db42ce859ee73901d5c15d702694e1c1e4106c569e6",
  ],
  ...additionalEditorFontFamilies.flatMap((family) =>
    family.faces.map(
      (face) => [family.id, face.weight, face.file, face.sha256] as const,
    ),
  ),
] as const;

export function staticEditorRegisteredFace(asset: {
  sha256: string;
  weight: number;
  style: string;
}) {
  const face = staticEditorFontFiles.find(
    ([, weight, , sha256]) =>
      asset.style === "normal" &&
      weight === asset.weight &&
      sha256 === asset.sha256,
  );
  return face ? { family: face[0], weight: face[1] } : undefined;
}

export function editorFontWeight(node: {
  fontFamily?: string;
  fontWeight?: number;
  bold: boolean;
}) {
  const family = node.fontFamily ?? "suit",
    preferred = node.fontWeight ?? (node.bold ? 700 : 400);
  const weights = staticEditorFaceWeights(family);
  if (!weights.length) throw new Error("editor_font_family_invalid");
  return weights.reduce((best, weight) =>
    Math.abs(weight - preferred) < Math.abs(best - preferred) ? weight : best,
  );
}

/** Uploaded faces are identified by bytes, weight and style, never by a caller's display label. */
export const assetFontFamilyPattern =
  /^asset-font-([a-f0-9]{64})-([1-9][0-9]{2})-(normal|italic)$/;
export const staticEditorFontFamilySchema = z.union([
  z.enum(staticEditorFontFamilies),
  z
    .string()
    .regex(assetFontFamilyPattern)
    .refine((f) => {
      const face = parseAssetFontFamily(f);
      return !!face && face.weight <= 900;
    }),
]);
export function parseAssetFontFamily(family: string) {
  const match = assetFontFamilyPattern.exec(family);
  return match
    ? {
        sha256: match[1] as string,
        weight: Number(match[2]),
        style: match[3] as "normal" | "italic",
      }
    : null;
}
export function staticEditorFaceWeights(family: string): readonly number[] {
  if (Object.hasOwn(staticEditorFontWeights, family))
    return staticEditorFontWeights[family] ?? [];
  const face = parseAssetFontFamily(family);
  return face ? [face.weight] : [];
}
export function staticEditorFontStyle(family: string) {
  return parseAssetFontFamily(family)?.style ?? "normal";
}
export function staticEditorAssetFace(asset: {
  sha256: string;
  weight: number;
  style: string;
}) {
  const known = staticEditorRegisteredFace(asset);
  if (known) return known;
  if (
    !/^[a-f0-9]{64}$/.test(asset.sha256) ||
    !Number.isInteger(asset.weight) ||
    asset.weight < 100 ||
    asset.weight > 900 ||
    (asset.style !== "normal" && asset.style !== "italic")
  )
    return undefined;
  return {
    family: `asset-font-${asset.sha256}-${asset.weight}-${asset.style}`,
    weight: asset.weight,
  };
}
