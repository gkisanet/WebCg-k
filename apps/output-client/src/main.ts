import { resolve } from "node:path";
import { SyncAgent } from "./agent";
import { LocalCache } from "./cache";
import { CentralClient } from "./central";
import { errorCode, loadConfig, readKey, SyncError } from "./config";
import { loadRendererBuild } from "./renderer-build";
import { RendererRelay } from "./renderer-relay";
import { createLocalServer } from "./server";

async function main() {
  const args = process.argv.slice(2);
  const path =
    args[0] === "--config" && args.length === 2
      ? args[1]
      : process.env.WEBCG_OUTPUT_CLIENT_CONFIG;
  if (!path || (args.length && args[0] !== "--config"))
    throw new SyncError("config_required");
  const config = await loadConfig(resolve(path));
  const key = await readKey(config.registrationKeyFile);
  const build = config.rendererDir
    ? await loadRendererBuild(config.rendererDir)
    : null;
  const cache = await LocalCache.open(config);
  try {
    const central = new CentralClient(config.apiUrl, key);
    const agent = new SyncAgent(cache, central, config);
    const app = createLocalServer(
      agent,
      await cache.localKey(),
      config.port,
      build ? { build, relay: new RendererRelay(agent, central) } : undefined,
      config.operatorOrigin,
    );
    try {
      await app.listen({ host: "127.0.0.1", port: config.port });
      agent.start();
      console.info(`WebCG output client listening on 127.0.0.1:${config.port}`);
      await new Promise<void>((done) => {
        const stop = () => {
          process.removeListener("SIGINT", stop);
          process.removeListener("SIGTERM", stop);
          done();
        };
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
      });
    } finally {
      await agent.stop();
      await app.close();
    }
  } finally {
    await cache.close();
  }
}
main().catch((error) => {
  console.error(`output_client:${errorCode(error)}`);
  process.exitCode = 1;
});
