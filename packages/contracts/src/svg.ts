import { z } from "zod";
import { gridDocumentSchema } from "./catalog-resources";

export const SVG_LIMITS = {
  bytes: 256 * 1024,
  nodes: 2000,
  depth: 32,
  pathNumbers: 120000,
} as const;
const namespace = "http://www.w3.org/2000/svg";
function utf8Bytes(value: string) {
  let bytes = 0;
  for (const letter of value) {
    const point = letter.codePointAt(0) ?? 0;
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
  }
  return bytes;
}
const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const numberTokens = /[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/gi;
const tags = new Set([
  "svg",
  "g",
  "defs",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "linearGradient",
  "radialGradient",
  "stop",
  "clipPath",
]);
const attributes = new Set([
  "id",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "opacity",
  "transform",
  "clip-path",
]);
const specific: Record<string, string[]> = {
  svg: ["xmlns", "width", "height", "viewBox", "preserveAspectRatio"],
  path: ["d"],
  rect: ["x", "y", "width", "height", "rx", "ry"],
  circle: ["cx", "cy", "r"],
  ellipse: ["cx", "cy", "rx", "ry"],
  line: ["x1", "x2", "y1", "y2"],
  polyline: ["points"],
  polygon: ["points"],
  linearGradient: [
    "x1",
    "x2",
    "y1",
    "y2",
    "gradientUnits",
    "gradientTransform",
    "spreadMethod",
  ],
  radialGradient: [
    "cx",
    "cy",
    "r",
    "fx",
    "fy",
    "fr",
    "gradientUnits",
    "gradientTransform",
    "spreadMethod",
  ],
  stop: ["offset", "stop-color", "stop-opacity"],
  clipPath: ["clipPathUnits"],
};
type SvgNode = {
  tag: string;
  attrs: Record<string, string>;
  children: SvgNode[];
};
function fail(reason: string): never {
  throw new Error(`SVG ${reason}`);
}
const escapeAttribute = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;");
function numbers(value: string) {
  const parts = value.match(numberTokens) ?? [];
  if (value.replace(numberTokens, "").replace(/[\s,]/g, "") || !parts.length)
    fail("숫자 형식을 확인하세요.");
  const result = parts.map(Number);
  if (result.some((n) => !Number.isFinite(n) || Math.abs(n) > 1_000_000))
    fail("좌표가 허용 범위를 벗어났습니다.");
  return result;
}

/** A deliberately small XML parser with no DTD, entity expansion, executable
 * markup or recovery. File mode also accepts known namespace declarations and
 * non-rendered title/description text. Never render the caller's original bytes. */
function parseSvg(input: string, fileImport = false) {
  if (typeof input !== "string" || utf8Bytes(input) > SVG_LIMITS.bytes)
    fail("용량은 256KiB 이하여야 합니다.");
  let position = 0,
    count = 0;
  const blank = () => {
    while (/\s/.test(input[position] ?? "") && position < input.length)
      position++;
  };
  const name = () => {
    const match = (
      fileImport ? /^[A-Za-z][A-Za-z0-9:_.-]*/ : /^[A-Za-z][A-Za-z0-9-]*/
    ).exec(input.slice(position));
    if (!match) fail("태그 또는 속성 이름이 올바르지 않습니다.");
    position += match[0].length;
    return match[0];
  };
  const skipComments = () => {
    blank();
    while (input.startsWith("<!--", position)) {
      const end = input.indexOf("-->", position + 4);
      if (end < 0 || input.slice(position + 4, end).includes("--"))
        fail("주석이 올바르지 않습니다.");
      position = end + 3;
      blank();
    }
  };
  const element = (depth: number): SvgNode => {
    if (depth > SVG_LIMITS.depth || ++count > SVG_LIMITS.nodes)
      fail("요소 수 또는 중첩 한도를 넘었습니다.");
    if (input[position++] !== "<") fail("XML 형식이 올바르지 않습니다.");
    const tag = name();
    if (
      (!tags.has(tag) && !(fileImport && ["title", "desc"].includes(tag))) ||
      (!fileImport && depth > 0 && tag === "svg")
    )
      fail(
        `미지원 태그입니다: ${tag}${tag === "text" ? " · 문자를 윤곽선으로 변환하세요." : tag === "foreignObject" ? " · HTML 내용을 SVG 도형으로 변환하세요. CSS 3D·애니메이션을 유지하려면 HTML 그래픽의 코드 가져오기를 사용하세요." : tag === "style" ? " · 스타일을 도형의 속성으로 저장하세요." : ""}`,
      );
    const attrs: Record<string, string> = Object.create(null);
    while (true) {
      const before = position;
      blank();
      if (input.startsWith("/>", position)) {
        position += 2;
        return { tag, attrs, children: [] };
      }
      if (input[position] === ">") {
        position++;
        break;
      }
      if (position === before) fail("속성 사이에 공백이 필요합니다.");
      const key = name();
      if (
        key in attrs ||
        !(
          attributes.has(key) ||
          specific[tag]?.includes(key) ||
          (fileImport &&
            (["style", "class", "color", "xmlns:xlink", "xml:space"].includes(
              key,
            ) ||
              (tag === "svg" && ["x", "y", "version"].includes(key))))
        )
      )
        fail(`미지원/중복 속성입니다: ${key}`);
      blank();
      if (input[position++] !== "=") fail("속성 값이 올바르지 않습니다.");
      blank();
      const quote = input[position++];
      if (quote !== '"' && quote !== "'")
        fail("속성 값에는 따옴표가 필요합니다.");
      const end = input.indexOf(quote, position);
      if (end < 0) fail("속성 값이 닫히지 않았습니다.");
      const value = input.slice(position, end);
      if (
        value.includes("<") ||
        value.includes("&") ||
        [...value].some(
          (letter) =>
            letter.charCodeAt(0) < 32 &&
            ![9, 10, 13].includes(letter.charCodeAt(0)),
        )
      )
        fail("엔티티와 특수 문자는 지원하지 않습니다.");
      attrs[key] = value;
      position = end + 1;
    }
    const children: SvgNode[] = [];
    while (true) {
      skipComments();
      if (input.startsWith("</", position)) {
        position += 2;
        if (name() !== tag) fail("닫는 태그가 일치하지 않습니다.");
        blank();
        if (input[position++] !== ">") fail("닫는 태그가 올바르지 않습니다.");
        return { tag, attrs, children };
      }
      if (position >= input.length || input[position] !== "<")
        if (fileImport && ["title", "desc"].includes(tag)) {
          const end = input.indexOf("<", position);
          if (end < 0) fail("닫는 태그가 필요합니다.");
          position = end;
          continue;
        } else fail("문자/스크립트/불완전한 SVG는 지원하지 않습니다.");
      children.push(element(depth + 1));
    }
  };
  input = input
    .trim()
    .replace(
      fileImport
        ? /^<\?xml\s+version=(["'])1\.0\1(?:\s+encoding=(["'])UTF-8\2)?(?:\s+standalone=(["'])(?:yes|no)\3)?\s*\?>/i
        : /^<\?xml version=["']1\.0["'](?: encoding=["']UTF-8["'])?\s*\?>/i,
      "",
    );
  skipComments();
  const root = element(0);
  skipComments();
  if (
    position !== input.length ||
    root.tag !== "svg" ||
    (root.attrs.xmlns && root.attrs.xmlns !== namespace)
  )
    fail("단일 SVG 문서가 필요합니다.");
  return root;
}

export function normalizeSvg(
  input: string,
  expected?: { width: number; height: number },
) {
  return checkedSvg(parseSvg(input), expected);
}

/** File import preserves the upload separately. Only this checked, static tree
 * is displayed or rasterized; the deliberately narrow AI language stays intact. */
export function importSvg(input: string) {
  // Preserve existing AI sources byte-for-byte, including their integrity link.
  try {
    const canonical = normalizeSvg(input);
    if (canonical.svg === input) return canonical;
  } catch {
    /* A file may need the import conversion below. */
  }
  const root = parseSvg(input, true);
  const ids = new Set<string>();
  const collect = (node: SvgNode) => {
    if (node.attrs.id) ids.add(node.attrs.id);
    node.children.forEach(collect);
  };
  collect(root);
  let clipSequence = 0;
  const length = (
    raw: string | undefined,
    fallback: number,
    relative: number,
  ) => {
    if (raw === undefined) return fallback;
    const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(px|%)?$/i.exec(
      raw.trim(),
    );
    if (!match) fail("크기는 숫자·px·% 단위로 저장하세요.");
    const value = Number(match[1]) * (match[2] === "%" ? relative / 100 : 1);
    if (!Number.isFinite(value) || Math.abs(value) > 1_000_000)
      fail("크기 한도를 확인하세요.");
    return value;
  };
  const palette: Record<string, string> = {
    red: "#ff0000",
    green: "#008000",
    blue: "#0000ff",
    yellow: "#ffff00",
    cyan: "#00ffff",
    aqua: "#00ffff",
    magenta: "#ff00ff",
    fuchsia: "#ff00ff",
    gray: "#808080",
    grey: "#808080",
    silver: "#c0c0c0",
    maroon: "#800000",
    olive: "#808000",
    purple: "#800080",
    teal: "#008080",
    navy: "#000080",
    lime: "#00ff00",
  };
  const color = (raw: string, inherited: string): string => {
    if (raw.toLowerCase() === "currentcolor") return inherited;
    if (palette[raw.toLowerCase()]) return palette[raw.toLowerCase()] as string;
    const rgb = /^rgba?\(([^()]+)\)$/i.exec(raw);
    if (!rgb) return raw;
    const parts = (rgb[1] ?? "").split(",").map((v) => Number(v.trim()));
    if (
      parts.length !== (/^rgba\(/i.test(raw) ? 4 : 3) ||
      parts.some(
        (v, i) => !Number.isFinite(v) || v < 0 || v > (i === 3 ? 1 : 255),
      )
    )
      fail("RGB 색상 값을 확인하세요.");
    return `#${parts
      .map((v, i) =>
        Math.round(i === 3 ? v * 255 : v)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`;
  };
  type Viewport = {
    width: number;
    height: number;
    color: string;
    fill?: string;
    stroke?: string;
  };
  const convert = (
    node: SvgNode,
    parent: Viewport,
    outer = false,
  ): SvgNode[] => {
    if (["title", "desc"].includes(node.tag)) return [];
    const attrs = { ...node.attrs };
    if (attrs.style) {
      for (const declaration of attrs.style.split(";")) {
        if (!declaration.trim()) continue;
        const match = /^\s*([a-z-]+)\s*:\s*([^;]+?)\s*$/.exec(declaration);
        const key = match?.[1] ?? "",
          value = match?.[2] ?? "";
        if (
          !(attributes.has(key) && !["id", "transform"].includes(key)) &&
          !["color", "stop-color", "stop-opacity"].includes(key)
        )
          fail(
            `미지원 스타일입니다: ${key || declaration} · 스타일을 도형 속성으로 저장하세요.`,
          );
        attrs[key] = value;
      }
    }
    if (
      attrs["xmlns:xlink"] &&
      attrs["xmlns:xlink"] !== "http://www.w3.org/1999/xlink"
    )
      fail("네임스페이스를 확인하세요.");
    if (attrs.xmlns && attrs.xmlns !== namespace)
      fail("SVG 네임스페이스를 확인하세요.");
    if (attrs.version && !["1", "1.0", "1.1", "2.0"].includes(attrs.version))
      fail("SVG 버전을 확인하세요.");
    if (
      attrs["xml:space"] &&
      !["default", "preserve"].includes(attrs["xml:space"])
    )
      fail("공백 속성을 확인하세요.");
    const currentColor = color(attrs.color ?? parent.color, parent.color);
    const fill = attrs.fill ?? parent.fill,
      stroke = attrs.stroke ?? parent.stroke;
    for (const key of ["fill", "stroke", "stop-color"]) {
      const paint =
        attrs[key] ??
        (key === "fill" ? fill : key === "stroke" ? stroke : undefined);
      if (
        paint !== undefined &&
        (attrs[key] !== undefined || paint.toLowerCase() === "currentcolor")
      )
        attrs[key] = color(paint, currentColor);
    }
    for (const key of [
      "style",
      "class",
      "color",
      "xmlns:xlink",
      "xml:space",
      "version",
    ])
      delete attrs[key];
    if (node.tag === "svg") {
      const box = attrs.viewBox ? numbers(attrs.viewBox) : null;
      if (box && (box.length !== 4 || (box[2] ?? 0) <= 0 || (box[3] ?? 0) <= 0))
        fail("viewBox 크기를 확인하세요.");
      const width = length(
        attrs.width,
        outer ? (box?.[2] ?? 0) : parent.width,
        outer ? (box?.[2] ?? 0) : parent.width,
      );
      const height = length(
        attrs.height,
        outer ? (box?.[3] ?? 0) : parent.height,
        outer ? (box?.[3] ?? 0) : parent.height,
      );
      if (width <= 0 || height <= 0 || width > 8192 || height > 8192)
        fail("SVG 너비·높이 또는 viewBox는 1~8192 범위로 준비하세요.");
      const [bx = 0, by = 0, bw = width, bh = height] = box ?? [
        0,
        0,
        width,
        height,
      ];
      const w = outer ? Math.ceil(width) : width,
        h = outer ? Math.ceil(height) : height;
      const alignment = attrs.preserveAspectRatio ?? "xMidYMid meet";
      if (
        !/^(none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max)(?: (?:meet|slice))?)$/.test(
          alignment,
        )
      )
        fail("SVG 맞춤 방식을 확인하세요.");
      let sx = w / bw,
        sy = h / bh;
      if (alignment !== "none")
        sx = sy = alignment.endsWith("slice")
          ? Math.max(sx, sy)
          : Math.min(sx, sy);
      const ax = alignment.includes("xMax")
        ? 1
        : alignment.includes("xMid")
          ? 0.5
          : 0;
      const ay = alignment.includes("YMax")
        ? 1
        : alignment.includes("YMid")
          ? 0.5
          : 0;
      const tx = (w - bw * sx) * ax - bx * sx,
        ty = (h - bh * sy) * ay - by * sy;
      const children = node.children.flatMap((child) =>
        convert(child, {
          width: bw,
          height: bh,
          color: currentColor,
          fill,
          stroke,
        }),
      );
      const mapping: SvgNode = {
        tag: "g",
        attrs: { transform: `matrix(${sx} 0 0 ${sy} ${tx} ${ty})` },
        children,
      };
      const x = outer ? 0 : length(attrs.x, 0, parent.width),
        y = outer ? 0 : length(attrs.y, 0, parent.height);
      for (const key of [
        "width",
        "height",
        "viewBox",
        "preserveAspectRatio",
        "xmlns",
        "x",
        "y",
      ])
        delete attrs[key];
      if (attrs["stroke-width"] !== undefined)
        attrs["stroke-width"] = String(
          length(attrs["stroke-width"], 0, Math.hypot(bw, bh) / Math.SQRT2),
        );
      // An SVG viewport's own clip/transform is outside its viewBox mapping.
      // Presentation paint still inherits through the inner mapping group.
      if (outer)
        return [
          {
            tag: "svg",
            attrs: {
              xmlns: namespace,
              width: String(w),
              height: String(h),
              viewBox: `0 0 ${w} ${h}`,
            },
            children: [{ tag: "g", attrs, children: [mapping] }],
          },
        ];
      // Chromium applies a nested SVG's own clip in its viewBox space.
      // Express that as a mapped group so the PNG renderer agrees as well.
      if (attrs["clip-path"] !== undefined) {
        mapping.attrs["clip-path"] = attrs["clip-path"];
        delete attrs["clip-path"];
      }
      let clipId: string;
      do {
        clipId = `svg-import-clip-${++clipSequence}`;
      } while (ids.has(clipId));
      ids.add(clipId);
      const placed: SvgNode = {
        tag: "g",
        attrs: { transform: `translate(${x} ${y})` },
        children: [
          {
            tag: "defs",
            attrs: {},
            children: [
              {
                tag: "clipPath",
                attrs: { id: clipId, clipPathUnits: "userSpaceOnUse" },
                children: [
                  {
                    tag: "rect",
                    attrs: { width: String(w), height: String(h) },
                    children: [],
                  },
                ],
              },
            ],
          },
          {
            tag: "g",
            attrs: { "clip-path": `url(#${clipId})` },
            children: [mapping],
          },
        ],
      };
      return [{ tag: "g", attrs, children: [placed] }];
    }
    const viewport =
      node.tag === "clipPath" && attrs.clipPathUnits === "objectBoundingBox"
        ? { ...parent, width: 1, height: 1 }
        : parent;
    for (const key of [
      "x",
      "x1",
      "x2",
      "cx",
      "rx",
      "width",
      "y",
      "y1",
      "y2",
      "cy",
      "ry",
      "height",
      "r",
      "stroke-width",
    ]) {
      if (
        attrs[key] === undefined ||
        ![
          "path",
          "rect",
          "circle",
          "ellipse",
          "line",
          "polyline",
          "polygon",
          "g",
        ].includes(node.tag)
      )
        continue;
      const relative = ["r", "stroke-width"].includes(key)
        ? Math.hypot(viewport.width, viewport.height) / Math.SQRT2
        : ["y", "y1", "y2", "cy", "ry", "height"].includes(key)
          ? viewport.height
          : viewport.width;
      attrs[key] = String(length(attrs[key], 0, relative));
    }
    if (
      ["linearGradient", "radialGradient"].includes(node.tag) &&
      attrs.gradientUnits === "userSpaceOnUse"
    ) {
      for (const key of [
        "x1",
        "x2",
        "cx",
        "fx",
        "y1",
        "y2",
        "cy",
        "fy",
        "r",
        "fr",
      ]) {
        if (attrs[key] === undefined) continue;
        const relative = ["r", "fr"].includes(key)
          ? Math.hypot(parent.width, parent.height) / Math.SQRT2
          : ["y1", "y2", "cy", "fy"].includes(key)
            ? parent.height
            : parent.width;
        attrs[key] = String(length(attrs[key], 0, relative));
      }
    }
    return [
      {
        tag: node.tag,
        attrs,
        children: node.children.flatMap((child) =>
          convert(child, { ...viewport, color: currentColor, fill, stroke }),
        ),
      },
    ];
  };
  const converted = convert(
    root,
    { width: 0, height: 0, color: "black" },
    true,
  )[0];
  if (!converted) fail("SVG 내용이 없습니다.");
  // Conversion adds groups/clips. Reapply the same node/depth/byte budgets to
  // the exact canonical source that every reader will receive.
  return normalizeSvg(checkedSvg(converted).svg);
}

function checkedSvg(
  root: SvgNode,
  expected?: { width: number; height: number },
) {
  const viewBox = numbers(root.attrs.viewBox ?? "");
  const [x, y, width = 0, height = 0] = viewBox;
  if (
    viewBox.length !== 4 ||
    x !== 0 ||
    y !== 0 ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > 8192 ||
    height > 8192
  )
    fail("viewBox는 0 0 너비 높이 형식이어야 합니다.");
  if (expected && (width !== expected.width || height !== expected.height))
    fail("viewBox가 선택 영역 크기와 다릅니다.");
  const ids = new Map<string, SvgNode>();
  const refs: { node: SvgNode; key: string; id: string }[] = [];
  let pathCost = 0;
  const visit = (node: SvgNode) => {
    if (node.attrs.id) {
      const id = node.attrs.id;
      if (!/^[A-Za-z][\w-]{0,79}$/.test(id) || ids.has(id))
        fail("ID가 올바르지 않거나 중복되었습니다.");
      ids.set(id, node);
    }
    for (const [key, value] of Object.entries(node.attrs)) {
      if (key === "id" || key === "xmlns" || key === "viewBox") continue;
      if (["fill", "stroke", "stop-color", "clip-path"].includes(key)) {
        const ref = /^url\(#([A-Za-z][\w-]{0,79})\)$/.exec(value);
        if (ref) refs.push({ node, key, id: ref[1] ?? "" });
        else if (
          key === "clip-path"
            ? value !== "none"
            : !/^(?:none|transparent|#[0-9a-f]{3,4}|#[0-9a-f]{6}|#[0-9a-f]{8}|black|white)$/i.test(
                value,
              )
        )
          fail("색상은 HEX, 참조는 내부 ID를 사용하세요.");
      } else if (key === "d") {
        if (!value.trim() || /[^MmZzLlHhVvCcSsQqTtAaEe0-9+.,\s-]/.test(value))
          fail("path 형식이 올바르지 않습니다.");
        const coordinates = value.replace(/[MmZzLlHhVvCcSsQqTtAa]/g, " ");
        pathCost += numbers(coordinates).length;
        if (pathCost > SVG_LIMITS.pathNumbers)
          fail("경로 복잡도 한도를 넘었습니다.");
      } else if (key === "points" || key === "stroke-dasharray") {
        if (key !== "stroke-dasharray" || value !== "none")
          pathCost += numbers(value).length;
      } else if (key === "transform" || key === "gradientTransform") {
        let rest = value;
        while (rest.trim()) {
          const part =
            /^\s*(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^()]*)\)\s*,?/.exec(
              rest,
            );
          if (!part) fail("변환 형식이 올바르지 않습니다.");
          const size = numbers(part[2] ?? "").length;
          const valid =
            part[1] === "matrix"
              ? size === 6
              : part[1] === "rotate"
                ? size === 1 || size === 3
                : part[1]?.startsWith("skew")
                  ? size === 1
                  : size === 1 || size === 2;
          if (!valid) fail("변환 인수 수가 올바르지 않습니다.");
          rest = rest.slice(part[0].length);
        }
      } else if (key === "preserveAspectRatio") {
        if (value !== "xMidYMid meet" && value !== "xMidYMid")
          fail("비율을 유지하는 중앙 맞춤을 사용하세요.");
      } else if (key === "fill-rule") {
        if (!["nonzero", "evenodd"].includes(value))
          fail("채움 규칙이 올바르지 않습니다.");
      } else if (key === "stroke-linecap") {
        if (!["butt", "round", "square"].includes(value))
          fail("선 끝 모양이 올바르지 않습니다.");
      } else if (key === "stroke-linejoin") {
        if (!["miter", "round", "bevel"].includes(value))
          fail("선 연결이 올바르지 않습니다.");
      } else if (key.endsWith("Units")) {
        if (!["userSpaceOnUse", "objectBoundingBox"].includes(value))
          fail("좌표 단위가 올바르지 않습니다.");
      } else if (key === "spreadMethod") {
        if (!["pad", "reflect", "repeat"].includes(value))
          fail("그라데이션 형식이 올바르지 않습니다.");
      } else {
        const isPercent = value.endsWith("%");
        const raw = isPercent ? value.slice(0, -1) : value;
        if (!numeric.test(raw)) fail(`수치 속성이 올바르지 않습니다: ${key}`);
        const n = numbers(raw)[0] ?? 0;
        if (
          (key.includes("opacity") || key === "offset") &&
          (n < 0 || n > (isPercent ? 100 : 1))
        )
          fail("불투명도/스톱 범위가 올바르지 않습니다.");
        if (
          ["width", "height", "r", "rx", "ry", "fr", "stroke-width"].includes(
            key,
          ) &&
          n < 0
        )
          fail("크기는 음수일 수 없습니다.");
      }
    }
    if (
      [
        "path",
        "rect",
        "circle",
        "ellipse",
        "line",
        "polyline",
        "polygon",
        "stop",
      ].includes(node.tag) &&
      node.children.length
    )
      fail("도형 안에 다른 요소를 넣을 수 없습니다.");
    node.children.forEach(visit);
  };
  visit(root);
  if (pathCost > SVG_LIMITS.pathNumbers) fail("경로 복잡도 한도를 넘었습니다.");
  for (const ref of refs) {
    const target = ids.get(ref.id);
    if (
      !target ||
      (ref.key === "clip-path"
        ? target.tag !== "clipPath"
        : !["linearGradient", "radialGradient"].includes(target.tag))
    )
      fail("내부 참조 대상을 확인하세요.");
    // Clip recursion can consume unbounded renderer work even in a tiny XML tree.
    if (
      ref.key === "clip-path" &&
      JSON.stringify(target).includes('"clip-path"')
    )
      fail("중첩 클립 참조는 지원하지 않습니다.");
  }
  root.attrs = {
    ...root.attrs,
    xmlns: namespace,
    width: String(width),
    height: String(height),
    viewBox: `0 0 ${width} ${height}`,
    preserveAspectRatio: "xMidYMid meet",
  };
  const serialize = (node: SvgNode): string =>
    `<${node.tag}${Object.entries(node.attrs)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => ` ${key}="${escapeAttribute(value)}"`)
      .join("")}>${node.children.map(serialize).join("")}</${node.tag}>`;
  const svg = serialize(root);
  if (utf8Bytes(svg) > SVG_LIMITS.bytes)
    fail("정규화한 SVG 용량 한도를 넘었습니다.");
  return { svg, width, height };
}

export const svgLayoutSchema = z.strictObject({
  sourceId: z.string().max(160).nullable(),
  sourceTitle: z.string().max(160),
  grid: gridDocumentSchema,
  selectedIds: z.array(z.string().min(1).max(160)).min(1).max(4096),
  output: z.strictObject({
    width: z.number().int().min(64).max(8192),
    height: z.number().int().min(64).max(8192),
  }),
});
export const svgVectorSchema = z
  .strictObject({
    kind: z.literal("svg"),
    version: z.literal(1),
    svg: z.string().min(1).max(SVG_LIMITS.bytes),
    width: z.number().int().min(1).max(8192),
    height: z.number().int().min(1).max(8192),
    layout: svgLayoutSchema,
    prompt: z.string().max(8000),
    model: z.string().max(160),
  })
  .superRefine((value, ctx) => {
    try {
      if (normalizeSvg(value.svg, value).svg !== value.svg) throw Error();
    } catch {
      ctx.addIssue({
        code: "custom",
        message: "검증·정규화한 SVG 원본이 필요합니다.",
      });
    }
    if (value.layout.grid.reference !== null)
      ctx.addIssue({
        code: "custom",
        message: "참고 이미지를 SVG 제작 원본에 포함하지 않습니다.",
      });
  });
export type SvgLayout = z.infer<typeof svgLayoutSchema>;
export type SvgVector = z.infer<typeof svgVectorSchema>;
const svgSourceShape = {
  kind: z.literal("svg"),
  version: z.literal(1),
  svg: z.string().min(1).max(SVG_LIMITS.bytes),
  width: z.number().int().min(1).max(8192),
  height: z.number().int().min(1).max(8192),
};
function checkedSvgSource(
  value: { svg: string; width: number; height: number },
  context: z.RefinementCtx,
) {
  try {
    if (normalizeSvg(value.svg, value).svg !== value.svg) throw Error();
  } catch {
    context.addIssue({
      code: "custom",
      message: "검증·정규화한 SVG 원본이 필요합니다.",
    });
  }
}
/** Safe source retained separately from the caller's byte-exact original. */
export const svgSourceSchema = z
  .strictObject(svgSourceShape)
  .superRefine(checkedSvgSource);
export type SvgSource = z.infer<typeof svgSourceSchema>;
export const importedSvgVectorSchema = z
  .strictObject({ ...svgSourceShape, origin: z.literal("asset") })
  .superRefine(checkedSvgSource);
export const svgImageSourceSchema = z.union([
  svgVectorSchema,
  importedSvgVectorSchema,
]);
export type SvgImageSource = z.infer<typeof svgImageSourceSchema>;
export const svgDataUrl = (svg: string) =>
  `data:image/svg+xml,${encodeURIComponent(svg)}`;
