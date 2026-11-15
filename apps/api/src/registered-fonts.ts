import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { staticEditorRegisteredFace } from "@webcg/contracts";
import { z } from "zod";
import { sha256 } from "./asset-files";
import { ApiError } from "./errors";

const registeredFontSchema = z.strictObject({
  key: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,99}$/),
  name: z.string().min(1).max(160),
  weight: z.number().int().min(100).max(900),
  style: z.enum(["normal", "italic"]),
  license: z.string().min(1).max(2000),
  source: z.url().refine((value) => value.startsWith("https://")),
  file: z.string().refine(isAbsolute),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export type RegisteredFont = z.infer<typeof registeredFontSchema>;

/** Trusted operator allowlist, never a public arbitrary-font or filesystem-path upload. */
export class RegisteredFonts {
  private entries: RegisteredFont[];
  constructor(value: unknown = []) {
    this.entries = z.array(registeredFontSchema).max(256).parse(value);
    if (
      new Set(this.entries.map((entry) => entry.key)).size !==
      this.entries.length
    )
      throw new Error("Duplicate registered font key");
  }
  static async fromFile(path: string) {
    if (!isAbsolute(path))
      throw new Error("Explicit font catalog path required");
    return new RegisteredFonts(JSON.parse(await readFile(path, "utf8")));
  }
  list() {
    return this.entries.map(({ file: _file, ...entry }) => {
      const editorFace = staticEditorRegisteredFace(entry);
      return { ...entry, ...(editorFace ? { editorFace } : {}) };
    });
  }
  async read(key: string) {
    const entry = this.entries.find((candidate) => candidate.key === key);
    if (!entry) throw new ApiError(404, "not_found");
    try {
      const bytes = await readFile(entry.file);
      if (
        bytes.length < 48 ||
        bytes.length > 8 * 1024 * 1024 ||
        bytes.toString("ascii", 0, 4) !== "wOF2" ||
        bytes.readUInt32BE(8) !== bytes.length ||
        sha256(bytes) !== entry.sha256
      )
        throw new Error("Unapproved or damaged font bytes");
      const { file: _file, ...metadata } = entry;
      return { metadata, bytes };
    } catch {
      throw new ApiError(503, "asset_unavailable");
    }
  }
}
