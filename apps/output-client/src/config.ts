import { readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { z } from "zod";

export class SyncError extends Error {
  constructor(
    public readonly code: string,
    public readonly status = 0,
  ) {
    super(code);
  }
}
export const keyPattern = /^[A-Za-z0-9_-]{43}$/;
export const configSchema = z.strictObject({
  apiUrl: z
    .string()
    .url()
    .refine((value) => {
      const u = new URL(value);
      return (
        !u.username &&
        !u.password &&
        !u.search &&
        !u.hash &&
        (u.protocol === "https:" ||
          (u.protocol === "http:" &&
            ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)))
      );
    }, "HTTPS required except on loopback"),
  registrationKeyFile: z.string().min(1),
  dataDir: z.string().min(1),
  rendererDir: z.string().min(1).optional(),
  operatorOrigin: z
    .string()
    .url()
    .refine((value) => {
      const u = new URL(value);
      return (
        value === u.origin &&
        (u.protocol === "https:" ||
          (u.protocol === "http:" &&
            ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)))
      );
    }, "An exact HTTPS or loopback Studio origin is required")
    .optional(),
  port: z.number().int().min(1024).max(65535).default(4617),
  pollIntervalMs: z.number().int().min(1000).max(300_000).default(30_000),
  maxCacheBytes: z
    .number()
    .int()
    .min(1024 * 1024)
    .max(1024 ** 4)
    .default(4 * 1024 ** 3),
  minFreeBytes: z
    .number()
    .int()
    .min(0)
    .max(1024 ** 4)
    .default(256 * 1024 ** 2),
  retainBundles: z.number().int().min(1).max(100).default(3),
  retentionMs: z
    .number()
    .int()
    .min(0)
    .max(30 * 86400_000)
    .default(86400_000),
  concurrency: z.number().int().min(1).max(4).default(2),
});
export type ClientConfig = z.infer<typeof configSchema>;
export async function loadConfig(path: string) {
  const config = configSchema.parse(JSON.parse(await readFile(path, "utf8")));
  config.apiUrl = config.apiUrl.replace(/\/+$/, "");
  for (const name of ["registrationKeyFile", "dataDir"] as const)
    config[name] = resolve(dirname(path), config[name]);
  if (config.rendererDir)
    config.rendererDir = resolve(dirname(path), config.rendererDir);
  return config;
}
export async function readKey(path: string) {
  const info = await stat(path);
  if (
    !info.isFile() ||
    info.size > 256 ||
    (process.platform !== "win32" && info.mode & 0o077)
  )
    throw new SyncError("key_file_permissions");
  const value = (await readFile(path, "utf8")).trim();
  if (!keyPattern.test(value)) throw new SyncError("invalid_key");
  return value;
}
export function errorCode(error: unknown): string {
  if (error instanceof SyncError) return error.code;
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "ENOSPC" || code === "EDQUOT") return "disk_full";
  if (code === "EACCES" || code === "EPERM") return "storage_permission";
  return "sync_unavailable";
}
