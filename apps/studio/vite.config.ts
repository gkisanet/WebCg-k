import { fileURLToPath } from "node:url";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { PLAYOUT_CONTROL_PROXY_PATTERN } from "../../packages/contracts/src/playout-routing";
import { loopbackApiProxy } from "./server/api-proxy.ts";
import { htmlAiPlugin } from "./server/html-ai.ts";
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, fileURLToPath(new URL(".", import.meta.url)), "");
  const reference = mode === "reference";
  const fixture = mode === "browser-test";
  const target =
    reference || fixture
      ? undefined
      : loopbackApiProxy(
          process.env.WEBCG_V2_API_PROXY ?? env.WEBCG_V2_API_PROXY,
        );
  const controlTarget =
    reference || fixture
      ? undefined
      : loopbackApiProxy(
          process.env.WEBCG_V2_PLAYOUT_PROXY ?? env.WEBCG_V2_PLAYOUT_PROXY,
        );
  return {
    // Product and reference dev servers must not overwrite each other's dependency hashes.
    cacheDir: fileURLToPath(
      new URL(
        reference
          ? "./node_modules/.vite-reference"
          : fixture
            ? "./node_modules/.vite-browser-test"
            : "./node_modules/.vite-product",
        import.meta.url,
      ),
    ),
    optimizeDeps: {
      include: [
        "parse5",
        "prettier/standalone",
        "prettier/plugins/html",
        "prettier/plugins/postcss",
        "prettier/plugins/babel",
        "prettier/plugins/estree",
        "codemirror",
        "@codemirror/autocomplete",
        "@codemirror/commands",
        "@codemirror/lang-css",
        "@codemirror/lang-html",
        "@codemirror/lang-javascript",
        "@codemirror/lang-json",
        "@codemirror/language",
        "@codemirror/lint",
        "@codemirror/search",
        "@codemirror/state",
        "@codemirror/theme-one-dark",
        "@codemirror/view",
      ],
    },
    envDir: fixture ? false : undefined,
    define: fixture
      ? {
          "import.meta.env.VITE_WEBCG_V2_AUTH_URL": '""',
          "import.meta.env.VITE_WEBCG_V2_AUTH_PUBLIC_KEY": '""',
          "import.meta.env.VITE_WEBCG_V2_ALLOW_LOCAL_AUTH": '"0"',
        }
      : undefined,
    build: {
      outDir: fixture ? "dist/browser-test" : "dist",
      rolldownOptions: {
        input: {
          main: fileURLToPath(new URL("./index.html", import.meta.url)),
          htmlValidation: fileURLToPath(
            new URL("./html-validation.html", import.meta.url),
          ),
          thumbnail: fileURLToPath(
            new URL("./thumbnail-capture.html", import.meta.url),
          ),
        },
      },
    },
    plugins: [
      ...(reference
        ? []
        : [
            tanstackRouter({
              target: "react",
              autoCodeSplitting: true,
              routesDirectory: fileURLToPath(
                new URL("./src/connected/routes", import.meta.url),
              ),
              generatedRouteTree: fileURLToPath(
                new URL("./src/connected/routeTree.gen.ts", import.meta.url),
              ),
              quoteStyle: "double",
              semicolons: true,
            }),
          ]),
      // Compile only explicitly opted-in display components; control and
      // preparation hooks keep their existing update semantics.
      babel({
        presets: [reactCompilerPreset({ compilationMode: "annotation" })],
      }),
      tailwindcss(),
      ...(reference ? [htmlAiPlugin({ ...env, ...process.env })] : []),
      {
        name: "no-archived-modules",
        load(id) {
          if (id.replaceAll("\\", "/").includes("/archive/"))
            throw new Error(
              "Archived modules cannot be imported into the current Studio",
            );
        },
      },
    ],
    resolve: {
      alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    },
    server: {
      proxy: target
        ? {
            ...(controlTarget
              ? {
                  [PLAYOUT_CONTROL_PROXY_PATTERN]: {
                    target: controlTarget,
                    changeOrigin: false,
                  },
                }
              : {}),
            "/api/v2": { target, changeOrigin: false },
          }
        : undefined,
    },
  };
});
