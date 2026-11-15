import { randomBytes } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  aiSecretCipher,
  loadAiEncryptionKey,
} from "../../apps/api/src/ai-secrets";

it("authenticates ciphertext against both workspace and key ID and rejects another master key", () => {
  const cipher = aiSecretCipher(randomBytes(32)),
    encrypted = cipher.encrypt("fixture-private-key", "workspace", "key");
  expect(encrypted).not.toContain("fixture-private-key");
  expect(cipher.decrypt(encrypted, "workspace", "key")).toBe(
    "fixture-private-key",
  );
  expect(() => cipher.decrypt(encrypted, "other", "key")).toThrow();
  expect(() => cipher.decrypt(encrypted, "workspace", "other")).toThrow();
  expect(() =>
    aiSecretCipher(randomBytes(32)).decrypt(encrypted, "workspace", "key"),
  ).toThrow();
  const damaged = Buffer.from(encrypted, "base64");
  damaged[28] = (damaged[28] ?? 0) ^ 1;
  expect(() =>
    cipher.decrypt(damaged.toString("base64"), "workspace", "key"),
  ).toThrow();
});
it("creates a persistent owner-only key file and reopens the same key", async () => {
  const directory = await mkdtemp(join(tmpdir(), "webcg-ai-key-")),
    path = join(directory, "master.key");
  try {
    const first = await loadAiEncryptionKey(path);
    expect(first.length).toBe(32);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await loadAiEncryptionKey(path)).toEqual(first);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
