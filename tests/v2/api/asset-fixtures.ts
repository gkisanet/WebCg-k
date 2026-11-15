import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { RegisteredFonts } from "../../../apps/api/src/registered-fonts";

export const approvedFonts = new RegisteredFonts([
  {
    key: "suit-regular-v1",
    name: "SUIT Regular",
    weight: 400,
    style: "normal",
    license: "SIL OFL 1.1",
    source: "https://github.com/sun-typeface/SUIT",
    file: fileURLToPath(
      new URL("../fixtures/assets/SUIT-Regular.woff2", import.meta.url),
    ),
    sha256: "7a1971b4e54d6d797f105f2d8ad2fc5f5d6fd532195f582d74f4403177e83185",
  },
  {
    key: "suit-bold-v1",
    name: "SUIT Bold",
    weight: 700,
    style: "normal",
    license: "SIL OFL 1.1",
    source: "https://github.com/sun-typeface/SUIT",
    file: fileURLToPath(
      new URL("../fixtures/assets/SUIT-Bold.woff2", import.meta.url),
    ),
    sha256: "044e7df5d44e38ea371e9d808165fdec8d05257589bdad21da8f3b79ad4000de",
  },
]);
export const imageFixture = () =>
  readFile(new URL("../fixtures/assets/alternate-hd.png", import.meta.url));
