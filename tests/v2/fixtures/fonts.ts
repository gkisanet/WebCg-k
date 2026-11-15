import type { FontAsset } from "@webcg/contracts";

/** Local licensed files shared by contract and browser tests; no Studio UI dependency. */
export const graphicFonts: FontAsset[] = [
  {
    id: "suit",
    revision: 1,
    url: "/SUIT-Regular.woff2",
    weight: 400,
    style: "normal",
  },
  {
    id: "suit-bold",
    revision: 1,
    url: "/SUIT-Bold.woff2",
    weight: 700,
    style: "normal",
  },
  {
    id: "spoqa",
    revision: 1,
    url: "/SpoqaHanSansNeo-Regular.woff2",
    weight: 400,
    style: "normal",
  },
  {
    id: "spoqa-bold",
    revision: 1,
    url: "/SpoqaHanSansNeo-Bold.woff2",
    weight: 700,
    style: "normal",
  },
];
