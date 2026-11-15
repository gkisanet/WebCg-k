import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { SyncError } from "./config";

export type RendererBuild = Map<string, { body: Buffer; mime: string }>;
/** Load an immutable build once. HTTP paths never become filesystem paths. */
export async function loadRendererBuild(root: string): Promise<RendererBuild> {
  const files: RendererBuild = new Map();
  let bytes = 0;
  const types: Record<string, string> = {
    js: "text/javascript",
    css: "text/css",
    html: "text/html",
    png: "image/png",
    woff2: "font/woff2",
    svg: "image/svg+xml",
    jpg: "image/jpeg",
    webp: "image/webp",
  };
  const visit = async (relative: string) => {
    for (const file of await readdir(join(root, relative), {
      withFileTypes: true,
    })) {
      const path = relative ? `${relative}/${file.name}` : file.name;
      if (file.isDirectory()) {
        await visit(path);
        continue;
      }
      if (!file.isFile() || file.name.endsWith(".map")) continue;
      const mime = types[file.name.split(".").at(-1) ?? ""];
      if (!mime) continue;
      let body = await readFile(join(root, path));
      if (path === "index.html")
        body = Buffer.from(
          body
            .toString("utf8")
            .replace(
              "</head>",
              '<meta name="webcg-local-assets" content="1"></head>',
            ),
        );
      bytes += body.length;
      if (bytes > 64 * 1024 ** 2 || files.size >= 4096)
        throw new SyncError("renderer_build_budget");
      files.set(path === "index.html" ? "/" : `/${path}`, { body, mime });
    }
  };
  await visit("");
  if (
    !files.has("/") ||
    ![...files.keys()].some((p) => /^\/assets\/.+\.js$/.test(p))
  )
    throw new SyncError("renderer_build_missing");
  return files;
}
