import { z } from "zod";
import { playoutRendererCredentialSchema } from "./playout-execution";

export const programOutputProfileSchema = z.enum(["hd", "uhd"]);
export const programOutputConnectSchema = z.strictObject({
  projectId: z.string().min(1).max(200),
  profile: programOutputProfileSchema,
  connectionId: z.uuid(),
});
export const programOutputConnectionSchema = z.strictObject({
  id: z.string(),
  lastSeenAtMs: z.number(),
  sequence: z.number().nullable(),
  hash: z.string().nullable(),
});
export const programOutputLinkSchema = z.strictObject({
  workspaceId: z.string(),
  projectId: z.string(),
  profile: programOutputProfileSchema,
  key: z.string().min(32),
  connections: z.array(programOutputConnectionSchema),
});
export const programOutputBindingSchema = z.strictObject({
  credential: playoutRendererCredentialSchema.nullable(),
});
