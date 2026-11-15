import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  publicDir: fileURLToPath(new URL("../fixtures/assets", import.meta.url)),
  server: { host: "127.0.0.1", port: 4178, strictPort: true },
  resolve: {
    alias: {
      react: fileURLToPath(
        new URL("../../../apps/studio/node_modules/react", import.meta.url),
      ),
      "react-dom": fileURLToPath(
        new URL("../../../apps/studio/node_modules/react-dom", import.meta.url),
      ),
      "@webcg/contracts": fileURLToPath(
        new URL("../../../packages/contracts/src/index.ts", import.meta.url),
      ),
      "@webcg/scene": fileURLToPath(
        new URL("../../../packages/scene/src/index.ts", import.meta.url),
      ),
    },
  },
});
