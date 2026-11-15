import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const studio = fileURLToPath(new URL("../../../apps/studio/", import.meta.url));
const scene = fileURLToPath(
  new URL("../../../packages/scene/src/", import.meta.url),
);
export default defineConfig(async () => {
  // Load Studio's declared CSS dependency without importing its server-side AI
  // plugins or regenerating the product's route tree during a regression test.
  const require = createRequire(
    new URL("../../../apps/studio/package.json", import.meta.url),
  );
  const { default: tailwind } = await import(
    require.resolve("@tailwindcss/vite")
  );
  return {
    root: fileURLToPath(new URL(".", import.meta.url)),
    publicDir: `${studio}/public`,
    cacheDir: fileURLToPath(
      new URL(
        "../../../.local/v2/routing-stability-fix/vite-cache/",
        import.meta.url,
      ),
    ),
    plugins: [tailwind()],
    server: {
      host: "127.0.0.1",
      port: 4188,
      strictPort: true,
      hmr: false,
      watch: null,
    },
    resolve: {
      alias: [
        { find: "react", replacement: `${studio}/node_modules/react` },
        { find: "react-dom", replacement: `${studio}/node_modules/react-dom` },
        {
          find: "@tanstack/react-router",
          replacement: `${studio}/node_modules/@tanstack/react-router`,
        },
        {
          find: "@webcg/contracts",
          replacement: fileURLToPath(
            new URL(
              "../../../packages/contracts/src/index.ts",
              import.meta.url,
            ),
          ),
        },
        { find: /^@webcg\/scene$/, replacement: `${scene}/index.ts` },
        ...["static-text", "static-rich-text", "html-runtime"].map((part) => ({
          find: `@webcg/scene/${part}`,
          replacement: `${scene}/${part}.ts`,
        })),
      ],
    },
  };
});
