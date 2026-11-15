import { findElement } from "@webcg/contracts";
import { fixture } from "./scene";
export function mediaFixture() {
  const input = fixture();
  const node = findElement(input.document.elements, "pattern");
  if (node?.type !== "image") throw new Error("image fixture missing");
  Object.assign(node, {
    x: 0,
    y: 0,
    width: 960,
    height: 540,
    crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
    source: { type: "family", family: { id: "photo", revision: 1 } },
  });
  input.document.elements = [node];
  input.document.fonts = [];
  input.document.fields = [];
  input.data.values = {};
  input.document.background = "#000000";
  input.document.assets = [
    { id: "hd", revision: 1, url: "/media-hd.png" },
    { id: "uhd", revision: 1, url: "/media-uhd.png" },
  ];
  input.document.assetFamilies = [
    {
      id: "photo",
      revision: 1,
      compositionId: "quadrants",
      canonicalWidth: 3840,
      canonicalHeight: 2160,
      variants: [
        {
          id: "hd",
          asset: { id: "hd", revision: 1 },
          pixelWidth: 1920,
          pixelHeight: 1080,
          sha256:
            "83653e0015e4fb4a22cfda95ba81ecbce85d830249795d00ee9d45126dde9ecf",
          compositionId: "quadrants",
          orientation: "normalized",
        },
        {
          id: "uhd",
          asset: { id: "uhd", revision: 1 },
          pixelWidth: 3840,
          pixelHeight: 2160,
          sha256:
            "c61adcd9ac7de2b9139b36bfa2bbd7931be4629067655ad4a38cfc6eecfc5469",
          compositionId: "quadrants",
          orientation: "normalized",
        },
      ],
    },
  ];
  input.output.imageQuality = "strict";
  const family = input.document.assetFamilies[0];
  if (!family) throw new Error("missing family");
  return { input, node, family };
}
