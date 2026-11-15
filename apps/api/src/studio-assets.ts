import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { ApiError } from "./errors";

const mime: Record<string, string> = {
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  html: "text/html; charset=utf-8",
  json: "application/json",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  ico: "image/x-icon",
};
/** Explicit build-only mode. Files are loaded as one immutable build at startup;
 * request paths never reach the filesystem. API routes keep their own auth hooks.
 */
export async function registerStudioAssets(
  app: FastifyInstance,
  roots: { studio: string; renderer: string },
) {
  const assets = new Map<string, { body: Buffer; type: string }>();
  let totalBytes = 0;
  const load = async (root: string, prefix = "") => {
    for (const file of await readdir(join(root, prefix), {
      withFileTypes: true,
    })) {
      const relative = prefix ? `${prefix}/${file.name}` : file.name;
      if (file.isDirectory()) {
        await load(root, relative);
        continue;
      }
      if (
        !file.isFile() ||
        file.name.endsWith(".map") ||
        relative === "index.html"
      )
        continue;
      const body = await readFile(join(root, relative));
      totalBytes += body.length;
      if (totalBytes > 64 * 1024 * 1024 || assets.size >= 4096)
        throw Error("studio_build_budget_exceeded");
      const key = `/${relative.split("/").map(encodeURIComponent).join("/")}`;
      const previous = assets.get(key);
      if (previous && !previous.body.equals(body))
        throw Error("studio_build_asset_collision");
      assets.set(key, {
        body,
        type:
          mime[file.name.split(".").at(-1) ?? ""] ?? "application/octet-stream",
      });
    }
  };
  const [studio, renderer] = await Promise.all([
    readFile(join(roots.studio, "index.html")),
    readFile(join(roots.renderer, "index.html")),
  ]);
  const studioPage = Buffer.from(
    studio
      .toString("utf8")
      .replace(
        "</head>",
        '<meta name="webcg-renderer-url" content="/" /></head>',
      ),
  );
  totalBytes = studio.length + renderer.length;
  await load(roots.studio);
  await load(roots.renderer);
  app.get(
    "/*",
    { config: { rendererAuth: true, serviceCommon: true } },
    (request, reply) => {
      const url = new URL(request.url, "http://127.0.0.1");
      let path: string;
      try {
        path = url.pathname
          .split("/")
          .map((part) => encodeURIComponent(decodeURIComponent(part)))
          .join("/");
      } catch {
        throw new ApiError(404, "not_found");
      }
      if (path === "/api" || path.startsWith("/api/"))
        throw new ApiError(404, "not_found");
      reply.header("X-Content-Type-Options", "nosniff");
      const asset = assets.get(path);
      if (asset)
        return reply
          .type(asset.type)
          .header(
            "Cache-Control",
            path.startsWith("/assets/") &&
              /-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/i.test(path)
              ? "public, max-age=31536000, immutable"
              : "no-cache",
          )
          .send(asset.body);
      if (
        path.startsWith("/assets/") ||
        (!path.startsWith("/playout/") && /\.[^/]+$/.test(path))
      )
        throw new ApiError(404, "not_found");
      return reply
        .type(mime.html as string)
        .header("Cache-Control", "no-store")
        .send(
          url.searchParams.get("output") === "program" ? renderer : studioPage,
        );
    },
  );
}
