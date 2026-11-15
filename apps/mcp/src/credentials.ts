import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import type { McpConfig } from "./config";
import { McpFailure } from "./errors";

export const credentialSchema = z.strictObject({
  version: z.literal(1),
  apiOrigin: z.string(),
  actorId: z.string().min(1).max(160),
  accessToken: z.string().min(1).max(16384).regex(/^\S+$/),
  expiresAt: z.number().int().positive(),
});
export type Credential = z.infer<typeof credentialSchema>;

export async function readCredential(config: McpConfig): Promise<Credential> {
  try {
    const file = await open(
      config.credentialFile,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        (stat.mode & 0o777) !== 0o600 ||
        (process.getuid && stat.uid !== process.getuid()) ||
        stat.size > 20000
      )
        throw new McpFailure("unsafe_credential_file");
      const credential = credentialSchema.parse(
        JSON.parse(await file.readFile("utf8")),
      );
      if (credential.apiOrigin !== config.apiOrigin)
        throw new McpFailure("credential_origin_mismatch");
      if (credential.expiresAt <= Date.now() + 5000)
        throw new McpFailure("login_required");
      return credential;
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error instanceof McpFailure) throw error;
    throw new McpFailure("login_required");
  }
}

export async function saveCredential(path: string, credential: Credential) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(JSON.stringify(credentialSchema.parse(credential)));
    } finally {
      await file.close();
    }
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}
