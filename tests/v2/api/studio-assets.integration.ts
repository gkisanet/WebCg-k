import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { createPool } from "../../../apps/api/src/db";
import { registerStudioAssets } from "../../../apps/api/src/studio-assets";
import { fixtureDatabaseUrl } from "./fixture-db";

let root: string;
let pool: ReturnType<typeof createPool>;
let app: ReturnType<typeof createApi>;
let roots: { studio: string; renderer: string };
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "webcg-built-assets-"));
  roots = { studio: join(root, "studio"), renderer: join(root, "renderer") };
  for (const [kind, directory] of Object.entries(roots)) {
    await mkdir(join(directory, "assets"), { recursive: true });
    await writeFile(
      join(directory, "index.html"),
      `<html>${kind === "studio" ? "<head></head>" : ""}${kind} fixture</html>`,
    );
  }
  await writeFile(
    join(roots.studio, "assets", "app-a1b2c3d4.js"),
    "window.studio=true;",
  );
  await writeFile(
    join(roots.renderer, "assets", "renderer-a1b2c3d4.js"),
    "window.renderer=true;",
  );
  pool = createPool(fixtureDatabaseUrl());
  vi.spyOn(pool, "query").mockImplementation(() => {
    throw Error("Static request touched database");
  });
  app = createApi({ pool, authenticate: async () => null });
});
afterEach(async () => {
  await app.close();
  await pool.end();
  await rm(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});
it("serves built Studio/renderer on one origin and preserves API authentication", async () => {
  await registerStudioAssets(app, roots);
  for (const path of ["/", "/login/", "/playout/project/?workspace=example"]) {
    const response = await app.inject(path);
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("studio fixture");
    expect(response.body).toContain('name="webcg-renderer-url" content="/"');
    expect(response.headers["cache-control"]).toBe("no-store");
  }
  const output = await app.inject("/?output=program");
  expect(output.body).toBe("<html>renderer fixture</html>");
  expect((await app.inject("/api/v2/session")).statusCode).toBe(401);
  expect(pool.query).not.toHaveBeenCalled();
});
it("serves only the in-memory build allowlist and rejects missing/API/secret files", async () => {
  await writeFile(join(root, "secret.env"), "private fixture");
  await symlink(join(root, "secret.env"), join(roots.studio, "secret.env"));
  await writeFile(join(roots.studio, "assets", "로고 이미지.svg"), "<svg/>");
  await registerStudioAssets(app, roots);
  expect(
    (await app.inject(`/assets/${encodeURIComponent("로고 이미지.svg")}`))
      .statusCode,
  ).toBe(200);
  const asset = await app.inject("/assets/app-a1b2c3d4.js");
  expect(asset.statusCode).toBe(200);
  expect(asset.headers["content-type"]).toContain("text/javascript");
  expect(asset.headers["cache-control"]).toContain("immutable");
  expect(asset.headers["x-content-type-options"]).toBe("nosniff");
  for (const path of [
    "/assets/missing.js",
    "/secret.env",
    "/assets/../../secret.env",
    "/api/v2/unregistered",
  ]) {
    const response = await app.inject(path);
    expect(response.statusCode, path).toBe(404);
    expect(response.body).not.toContain("private fixture");
    expect(response.body).not.toContain("studio fixture");
  }
  expect(pool.query).not.toHaveBeenCalled();
});
it("refuses conflicting builds rather than serving a mismatched asset", async () => {
  await writeFile(
    join(roots.renderer, "assets", "app-a1b2c3d4.js"),
    "different build",
  );
  await expect(registerStudioAssets(app, roots)).rejects.toThrow(
    "studio_build_asset_collision",
  );
});
