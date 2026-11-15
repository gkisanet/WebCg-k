import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { dirname } from "node:path";

/** Server-owned master key. Back up alongside the database; never send to clients. */
export async function loadAiEncryptionKey(path: string) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    const file = await open(
      path,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await file.writeFile(randomBytes(32));
    } finally {
      await file.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size !== 32)
      throw Error("ai_master_key_permissions_or_size");
    return await file.readFile();
  } finally {
    await file.close();
  }
}
export function aiSecretCipher(master: Buffer) {
  if (master.length !== 32) throw Error("ai_master_key_size");
  return {
    encrypt(secret: string, workspace: string, id: string) {
      const iv = randomBytes(12),
        cipher = createCipheriv("aes-256-gcm", master, iv);
      cipher.setAAD(Buffer.from(JSON.stringify([workspace, id])));
      const data = Buffer.concat([
        cipher.update(secret, "utf8"),
        cipher.final(),
      ]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
    },
    decrypt(encrypted: string, workspace: string, id: string) {
      const data = Buffer.from(encrypted, "base64"),
        decipher = createDecipheriv(
          "aes-256-gcm",
          master,
          data.subarray(0, 12),
        );
      decipher.setAAD(Buffer.from(JSON.stringify([workspace, id])));
      decipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([
        decipher.update(data.subarray(28)),
        decipher.final(),
      ]).toString("utf8");
    },
  };
}
