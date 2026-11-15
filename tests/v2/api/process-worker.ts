import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles, sha256 } from "../../../apps/api/src/asset-files";
import { createPool } from "../../../apps/api/src/db";
import { approvedFonts } from "./asset-fixtures";
import { fixtureAuthentication, fixtureDatabaseUrl } from "./fixture-db";

if (process.env.NODE_ENV !== "test") throw new Error("Test process only");
const pool = createPool(fixtureDatabaseUrl());
const assetRoot = process.env.WEBCG_V2_TEST_ASSET_ROOT;
if (assetRoot && !assetRoot.startsWith("/tmp/webcg-v2-assets-"))
  throw new Error("Only fixture asset roots allowed");
const app = createApi({
  pool,
  authenticate: fixtureAuthentication,
  assetFiles: assetRoot ? new LocalAssetFiles(assetRoot) : undefined,
  registeredFonts: approvedFonts,
});
try {
  let input = "";
  for await (const chunk of process.stdin) input += String(chunk);
  const { method, url, payload, key, token, base64, mimeType } =
    JSON.parse(input);
  const response = await app.inject({
    method,
    url,
    payload: base64 ? Buffer.from(base64, "base64") : payload,
    headers: {
      authorization: `Bearer ${token}`,
      ...(key ? { "idempotency-key": key } : {}),
      ...(mimeType ? { "content-type": mimeType } : {}),
    },
  });
  process.stdout.write(
    JSON.stringify({
      status: response.statusCode,
      body: String(response.headers["content-type"]).startsWith(
        "application/json",
      )
        ? response.json()
        : {
            sha256: sha256(response.rawPayload),
            byteLength: response.rawPayload.length,
          },
    }),
  );
} finally {
  await app.close();
  await pool.end();
}
