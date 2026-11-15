import {
  parseRenderInput,
  type RenderInput,
  RUNTIME_VERSION,
} from "@webcg/contracts";

export function fixture(): RenderInput {
  return parseRenderInput(legacyFixture());
}

export function legacyFixture() {
  return {
    runtimeVersion: RUNTIME_VERSION,
    timeMs: 0,
    output: { width: 1920, height: 1080, imageQuality: "allow-upscale" },
    data: {
      revision: 1,
      values: {
        subtitle:
          "같은 문서, 같은 위치\nBroadcast Graphics · 한글과 English 2026",
      },
    },
    document: {
      schemaVersion: 1,
      id: "scene-runtime-fixture",
      revision: 1,
      width: 1920,
      height: 1080,
      background: "#172b32",
      fonts: [
        {
          id: "suit",
          revision: 1,
          url: "/SUIT-Regular.woff2",
          weight: 400,
          style: "normal",
        },
      ],
      assets: [{ id: "test-pattern", revision: 1, url: "/pattern-1.png" }],
      elements: [
        {
          type: "rect",
          id: "reference",
          x: 192,
          y: 108,
          width: 639.936,
          height: 10,
          fill: "#f4b462",
        },
        {
          type: "text",
          id: "title",
          x: 192,
          y: 168,
          width: 1480,
          height: 180,
          text: "방송 그래픽, 하나의 기준",
          font: { id: "suit", revision: 1 },
          fontSize: 86,
          lineHeight: 108,
          letterSpacing: -1,
          align: "left",
          verticalAlign: "middle",
          wrap: "grapheme",
          overflow: "clip",
          color: "#ffffff",
        },
        {
          type: "text",
          id: "subtitle",
          x: 192,
          y: 390,
          width: 890,
          height: 400,
          text: "",
          dataKey: "subtitle",
          font: { id: "suit", revision: 1 },
          fontSize: 43,
          lineHeight: 70,
          letterSpacing: 0.75,
          align: "left",
          verticalAlign: "top",
          wrap: "grapheme",
          overflow: "clip",
          color: "#c3d6db",
        },
        {
          type: "image",
          id: "pattern",
          x: 1200,
          y: 410,
          width: 528,
          height: 350,
          asset: { id: "test-pattern", revision: 1 },
          fit: "contain",
        },
        {
          type: "text",
          id: "footer",
          x: 192,
          y: 850,
          width: 1536,
          height: 122,
          text: "1920 × 1080  /  좌표·글꼴·이미지 검증용 샘플",
          font: { id: "suit", revision: 1 },
          fontSize: 30,
          lineHeight: 44,
          letterSpacing: 0,
          align: "right",
          verticalAlign: "bottom",
          wrap: "none",
          overflow: "clip",
          color: "#c3d6db",
        },
      ],
    },
  };
}
