import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { writeLocalLogin } from "../../apps/api/src/local-login";

it("writes local developer credentials cleanly with 0600 permissions", async () => {
  const local = await mkdtemp(join(tmpdir(), "webcg-login-test-"));
  try {
    const secrets = { editor: "fixture-editor", viewer: "fixture-viewer" };
    await writeLocalLogin(local, secrets);
    const first = await readFile(join(local, "login.txt"), "utf8");
    expect(first).toContain("editor@webcg.local");
    expect(first).toContain("viewer@webcg.local");
    expect(first).toContain(secrets.editor);
    expect(first).toContain(secrets.viewer);
    await writeLocalLogin(local, secrets);
    expect(await readFile(join(local, "login.txt"), "utf8")).toBe(first);
    expect((await stat(join(local, "login.txt"))).mode & 0o777).toBe(0o600);
  } finally {
    await rm(local, { recursive: true, force: true });
  }
});
