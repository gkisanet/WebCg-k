import {
  type ExposedGraphicProperty,
  findElement,
  type GraphicOverrideValue,
  type GraphicPublication,
  type GraphicUsage,
  resolveGraphicInstanceDocument,
} from "@webcg/contracts";

export const adjustmentLabels: Record<
  ExposedGraphicProperty["property"],
  string
> = {
  opacity: "불투명도",
  fill: "채움 색상",
  color: "글자 색상",
  fontSize: "글자 크기",
  letterSpacing: "자간",
  wrap: "줄바꿈",
  x: "가로 위치",
  y: "세로 위치",
  fit: "사진 맞춤",
  crop: "사진 크롭",
};
export type RawAdjustment =
  | string
  | Record<"x" | "y" | "width" | "height", string>;
export function rawAdjustment(value: GraphicOverrideValue): RawAdjustment {
  return typeof value === "object"
    ? {
        x: String(value.x),
        y: String(value.y),
        width: String(value.width),
        height: String(value.height),
      }
    : String(value);
}
export function adjustmentValue(
  property: ExposedGraphicProperty["property"],
  raw: RawAdjustment,
): GraphicOverrideValue {
  const number = (text: string, min: number, max: number, positive = false) => {
    const value = text.trim() ? Number(text) : Number.NaN;
    if (
      !Number.isFinite(value) ||
      value < min ||
      value > max ||
      (positive && value === 0)
    )
      throw new Error(
        `${positive ? "0보다 크고 " : `${min} 이상, `}${max} 이하의 숫자를 입력하세요.`,
      );
    return value;
  };
  if (property === "crop") {
    if (typeof raw === "string") throw new Error("크롭 영역을 확인하세요.");
    const crop = {
      x: number(raw.x, 0, 1),
      y: number(raw.y, 0, 1),
      width: number(raw.width, 0, 1, true),
      height: number(raw.height, 0, 1, true),
    };
    if (crop.x + crop.width > 1 + 1e-12 || crop.y + crop.height > 1 + 1e-12)
      throw new Error("크롭 위치와 크기의 합은 1 이하여야 합니다.");
    return crop;
  }
  if (typeof raw !== "string") throw new Error("보정값을 확인하세요.");
  if (property === "fill" || property === "color") {
    if (!/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(raw))
      throw new Error("#RRGGBB 또는 #RRGGBBAA 색상을 입력하세요.");
    return raw;
  }
  if (property === "fit" || property === "wrap") {
    const choices =
      property === "fit"
        ? ["contain", "cover", "stretch"]
        : ["none", "grapheme"];
    if (!choices.includes(raw)) throw new Error("허용된 값을 선택하세요.");
    return raw;
  }
  return number(
    raw,
    property === "opacity" || property === "fontSize"
      ? 0
      : property === "letterSpacing"
        ? -100
        : -1_000_000,
    property === "opacity" ? 1 : property === "letterSpacing" ? 100 : 1_000_000,
    property === "fontSize",
  );
}
export function adjustmentName(
  publication: GraphicPublication,
  exposed: ExposedGraphicProperty,
): string {
  const label =
    publication.elementMetadata.find((m) => m.nodeId === exposed.nodeId)
      ?.label ?? exposed.nodeId;
  return `${label} · ${adjustmentLabels[exposed.property]}`;
}
export function effectiveAdjustment(
  publication: GraphicPublication,
  item: GraphicUsage,
  exposed: ExposedGraphicProperty,
): GraphicOverrideValue {
  const document = resolveGraphicInstanceDocument(
    publication.definition,
    item.instance,
  );
  const node = findElement(document.elements, exposed.nodeId);
  if (!node || !(exposed.property in node))
    throw new Error("보정할 요소를 찾을 수 없습니다.");
  return (node as unknown as Record<string, GraphicOverrideValue>)[
    exposed.property
  ] as GraphicOverrideValue;
}
