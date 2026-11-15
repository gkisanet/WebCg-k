import { readFile } from "node:fs/promises";
import { LocalCache } from "../../../apps/output-client/src/cache";
import { configSchema } from "../../../apps/output-client/src/config";
import { imageResponse, syncBundle } from "./output-sync";

const [mode, root] = process.argv.slice(2);
if (!root) throw Error("fixture_root_required");
const config = configSchema.parse({
  apiUrl: "http://127.0.0.1:4280/api/v2",
  registrationKeyFile: "unused",
  dataDir: root,
  minFreeBytes: 0,
});
const cache = await LocalCache.open(config, {
  afterInstall:
    mode === "crash"
      ? async () => {
          process.exit(17);
        }
      : undefined,
});
if (mode === "lock") {
  process.stdout.write("locked\n");
  await new Promise(() => setInterval(() => {}, 60_000));
} else {
  const data = syncBundle();
  // Optional task-owned payload allows crash recovery to be inspected without credentials.
  await readFile(new URL("./assets/alternate-hd.png", import.meta.url));
  await cache.download(
    data.manifest,
    async () => imageResponse(data.bytes),
    async () => data.manifest,
    new AbortController().signal,
  );
  await cache.close();
}
