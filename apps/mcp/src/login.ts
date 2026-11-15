import { sessionAccessSchema } from "@webcg/contracts";
import { z } from "zod";
import { parseAuthOrigin } from "../../auth-origin";
import { readJson } from "./api-client";
import type { McpConfig } from "./config";
import { saveCredential } from "./credentials";
import { McpFailure } from "./errors";

export async function login(
  config: McpConfig,
  input: {
    authOrigin: string;
    publicKey: string;
    email: string;
    password: string;
  },
  fetcher: typeof fetch = fetch,
) {
  try {
    const origin = parseAuthOrigin(input.authOrigin, config.allowLocalHttp);
    if (!origin || !input.publicKey || !input.email || !input.password)
      throw new McpFailure("invalid_login_config");
    const response = await fetcher(
      new URL("/auth/v1/token?grant_type=password", origin),
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: {
          apikey: input.publicKey,
          "content-type": "application/json",
        },
        body: JSON.stringify({ email: input.email, password: input.password }),
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new McpFailure("login_failed");
    }
    const token = z
      .object({
        access_token: z.string().min(1).max(16384).regex(/^\S+$/),
        expires_in: z.number().positive().max(86400),
        user: z.object({ id: z.string() }),
      })
      .parse(await readJson(response, 100000));
    const sessionResponse = await fetcher(
      new URL("/api/v2/session", config.apiOrigin),
      {
        headers: { authorization: `Bearer ${token.access_token}` },
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!sessionResponse.ok) {
      await sessionResponse.body?.cancel();
      throw new McpFailure("login_failed");
    }
    const session = sessionAccessSchema.parse(
      await readJson(sessionResponse, 100000),
    );
    if (session.actorId !== token.user.id) throw new McpFailure("login_failed");
    if (config.expectedActorId && session.actorId !== config.expectedActorId)
      throw new McpFailure("account_mismatch");
    await saveCredential(config.credentialFile, {
      version: 1,
      apiOrigin: config.apiOrigin,
      actorId: session.actorId,
      accessToken: token.access_token,
      expiresAt: Date.now() + token.expires_in * 1000,
    });
    return { actorId: session.actorId };
  } catch (error) {
    if (error instanceof McpFailure) throw error;
    throw new McpFailure("login_failed");
  }
}
