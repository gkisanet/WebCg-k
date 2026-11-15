/** Isolated multi-process acceptance worker. Never used by the server entrypoint. */
import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles } from "../../../apps/api/src/asset-files";
import { createPool } from "../../../apps/api/src/db";
import { fixtureDatabaseUrl } from "../api/fixture-db";

const { actor, root } = JSON.parse(process.argv[2] ?? "{}");
if (typeof actor !== "string" || typeof root !== "string")
  throw Error("fixture_arguments");
let release = () => {};
const gate = new Promise<void>((resolve) => {
  release = resolve;
});
class Files extends LocalAssetFiles {
  private entered = false;
  override async put(bytes: Buffer) {
    if (!this.entered) {
      this.entered = true;
      process.send?.({ type: "entered" });
    }
    await gate;
    return super.put(bytes);
  }
}
const pool = createPool(fixtureDatabaseUrl());
const app = createApi({
  pool,
  assetFiles: new Files(root),
  authenticate: async (token) => (token === "fixture" ? { id: actor } : null),
});
process.on("message", (message) => {
  if (message === "release") release();
  if (message === "close") {
    release();
    void app
      .close()
      .then(() => pool.end())
      .then(() => process.disconnect?.());
  }
});
const origin = await app.listen({ host: "127.0.0.1", port: 0 });
process.send?.({ type: "ready", origin });
