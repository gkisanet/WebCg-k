import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { writeLocalLogin } from "../../apps/api/src/local-login";

it("retains developer credentials and regenerates all three seed accounts in the single private login guide", async () => {
  const local = await mkdtemp(join(tmpdir(), "webcg-login-test-"));
  try {
    const secrets = { editor: "fixture-editor", viewer: "fixture-viewer" };
    await writeLocalLogin(local, secrets);
    expect(await readFile(join(local, "login.txt"), "utf8")).toContain(
      "editor@webcg.local",
    );
    const accounts = ["seoul-designer", "cj-designer", "reporter"].map(
      (name, i) => ({
        id: String(i),
        email: `${name}@example.test`,
        password: `fixture-${name}`,
      }),
    );
    await writeFile(
      join(local, "start-seed-accounts.json"),
      JSON.stringify({ accounts }),
    );
    await writeLocalLogin(local, secrets);
    const first = await readFile(join(local, "login.txt"), "utf8");
    for (const account of accounts) {
      expect(first).toContain(account.email);
      expect(first).toContain(account.password);
    }
    expect(first).toContain(secrets.editor);
    expect(first).toContain(secrets.viewer);
    await writeLocalLogin(local, secrets);
    expect(await readFile(join(local, "login.txt"), "utf8")).toBe(first);
    expect((await stat(join(local, "login.txt"))).mode & 0o777).toBe(0o600);
  } finally {
    await rm(local, { recursive: true, force: true });
  }
});
