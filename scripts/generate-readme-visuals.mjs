/**
 * Wrapper entrypoint for regenerating WebCg-k README broadcast visuals using the
 * REAL Connected full-stack pipeline (`scripts/generate-connected-visuals.ts`):
 *   PostgreSQL (test container) -> Fastify API -> Connected Studio -> Standalone Renderer.
 *
 * Usage:
 *   corepack pnpm test:db:up
 *   node scripts/generate-readme-visuals.mjs
 *   corepack pnpm test:db:stop
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const result = spawnSync(
  "corepack",
  [
    "pnpm",
    "--filter",
    "@webcg/api",
    "exec",
    "node",
    "--import",
    "tsx",
    "../../scripts/generate-connected-visuals.ts",
  ],
  {
    cwd: root,
    stdio: "inherit",
    env: process.env,
  },
);

process.exit(result.status ?? 1);
