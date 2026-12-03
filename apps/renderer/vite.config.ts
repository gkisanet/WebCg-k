import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
export default defineConfig(() => {
  const target =
    process.env.WEBCG_V2_PLAYOUT_PROXY ?? process.env.WEBCG_V2_API_PROXY;
  if (target) {
    const url = new URL(target);
    if (
      url.protocol !== "http:" ||
      url.hostname !== "127.0.0.1" ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      throw new Error("Explicit loopback renderer API proxy required");
  }
  return {
    plugins: [
      {
        name: "renderer-dependency-boundary",
        moduleParsed(module) {
          const id = module.id.replaceAll("\\", "/");
          if (
            /\/(apps\/studio|webcg-k\/src|media-server|supabase|casparcg)\//.test(
              id,
            ) ||
            /\/node_modules\/(react|react-dom|@supabase|@tanstack)\//.test(id)
          ) {
            this.error(`독립 renderer에 허용하지 않은 의존성: ${id}`);
          }
        },
      },
    ],
    publicDir: fileURLToPath(
      new URL("../../tests/v2/fixtures/assets", import.meta.url),
    ),
    resolve: { tsconfigPaths: true },
    build: { target: "es2022" },
    server: {
      proxy: target
        ? {
            "/api/v2/playout-renderer": { target, changeOrigin: false },
            "/api/v2/program-output": { target, changeOrigin: false },
            "/api/v2/live-studio-output": { target, changeOrigin: false },
          }
        : undefined,
    },
  };
});
