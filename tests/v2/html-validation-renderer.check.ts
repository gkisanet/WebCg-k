import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  HTML_OUTPUT_RUNTIME_VERSION,
  HTML_VALIDATION_METHOD,
  type HtmlValidationInput,
  htmlDocumentSchema,
} from "@webcg/contracts";
import sharp from "sharp";
import { createServer } from "vite";
import { chromiumHtmlValidator } from "../../apps/api/src/html-validation-renderer";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = resolve(".local/v2/html-validation-renderer");
await mkdir(out, { recursive: true });
const ui = await createServer({
  root: resolve("apps/studio"),
  configFile: resolve("apps/studio/vite.config.ts"),
  server: { host: "127.0.0.1", port: 0 },
});
await ui.listen();
try {
  const origin = ui.resolvedUrls?.local[0];
  assert.ok(origin);
  const renderer = chromiumHtmlValidator(`${origin}html-validation.html`);
  const document = htmlDocumentSchema.parse(createHtmlDocument());
  document.html = '<h1 data-field="headline"></h1>';
  document.js = "";
  const input: HtmlValidationInput = {
    document,
    assets: [],
    method: HTML_VALIDATION_METHOD,
    runtimeVersion: HTML_OUTPUT_RUNTIME_VERSION,
  };
  const checks = [];
  const ok = await renderer(input, AbortSignal.timeout(45000));
  assert.equal(ok.passed, true, JSON.stringify(ok.diagnostics));
  assert.ok(ok.preview);
  await writeFile(resolve(out, "preview.png"), ok.preview);
  checks.push("real lifecycle + preview");
  for (const phase of ["prepare", "show", "update", "goto", "out", "dispose"]) {
    const doc = {
      ...document,
      steps: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ],
      js: `export default () => ({ ${phase}(){throw new Error("private diagnostic");} });`,
    };
    const failed = await renderer(
      { ...input, document: doc },
      AbortSignal.timeout(45000),
    );
    assert.equal(failed.passed, false, phase);
    assert.ok(failed.diagnostics[0]?.phase.startsWith(phase));
    assert.ok(!JSON.stringify(failed).includes("private diagnostic"));
    checks.push(`${phase} failure rejected`);
  }
  const fontBytes = await readFile(
    new URL("./fixtures/assets/SUIT-Regular.woff2", import.meta.url),
  );
  const fontHash = createHash("sha256").update(fontBytes).digest("hex");
  const png = await sharp({
    create: { width: 64, height: 36, channels: 4, background: "#2468ac" },
  })
    .png()
    .toBuffer();
  const imageHash = createHash("sha256").update(png).digest("hex");
  const assetDoc = htmlDocumentSchema.parse({
    ...document,
    html: '<h1 data-field="headline"></h1><img data-field="photo">',
    fields: [
      ...document.fields,
      { id: "photo", key: "photo", label: "사진", type: "image" },
    ],
    values: {
      ...document.values,
      photo: {
        kind: "image-asset",
        asset: { id: "image", revision: 1, url: "/image/content" },
        sha256: imageHash,
        byteLength: png.length,
        width: 64,
        height: 36,
      },
    },
    fonts: [
      {
        family: `WebCGAsset-${fontHash}-400-normal`,
        font: {
          id: "font",
          revision: 1,
          url: "/font/content",
          weight: 400,
          style: "normal",
        },
        sha256: fontHash,
        byteLength: fontBytes.length,
      },
    ],
    defaultFont: `WebCGAsset-${fontHash}-400-normal`,
  });
  const assetInput = {
    ...input,
    document: assetDoc,
    assets: [
      {
        url: "/image/content",
        mimeType: "image/png",
        bytes: png.toString("base64"),
      },
      {
        url: "/font/content",
        mimeType: "font/woff2",
        bytes: fontBytes.toString("base64"),
      },
    ],
  };
  assert.equal(
    (await renderer(assetInput, AbortSignal.timeout(45000))).passed,
    true,
  );
  checks.push("prepared image and font load without network");
  for (const corrupt of ["image/png", "font/woff2"]) {
    const bad = {
      ...assetInput,
      assets: assetInput.assets.map((a) =>
        a.mimeType === corrupt
          ? { ...a, bytes: Buffer.from("invalid").toString("base64") }
          : a,
      ),
    };
    assert.equal(
      (await renderer(bad, AbortSignal.timeout(45000))).passed,
      false,
    );
    checks.push(`corrupt ${corrupt} rejected`);
  }
  const network = {
    ...document,
    js: 'export default () => ({ async show(){await fetch("http://127.0.0.1:56441/auth/v1/health");} });',
  };
  assert.equal(
    (
      await renderer(
        { ...input, document: network },
        AbortSignal.timeout(45000),
      )
    ).passed,
    false,
  );
  checks.push("external request denied");
  const hung = {
    ...document,
    js: "export default () => ({ show(){while(true){} } });",
  };
  await assert.rejects(() =>
    renderer({ ...input, document: hung }, AbortSignal.timeout(2000)),
  );
  checks.push("hung script cancelled and browser closed");
  await writeFile(
    resolve(out, "result.json"),
    JSON.stringify({ checks }, null, 2),
  );
  console.info(JSON.stringify({ out, checks }, null, 2));
} finally {
  await ui.close();
}
