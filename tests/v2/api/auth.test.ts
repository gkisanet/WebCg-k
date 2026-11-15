import { describe, expect, it, vi } from "vitest";
import { supabaseAuthentication } from "../../../apps/api/src/auth";
import { fixtureDatabaseUrl } from "./fixture-db";

describe("server authentication boundary", () => {
  it("opts into only the isolated loopback Auth, retaining provider verification", async () => {
    const request = vi.fn<typeof fetch>(async () =>
      Response.json({ id: "local-actor" }),
    );
    expect(() =>
      supabaseAuthentication("http://127.0.0.1:56441", "local-anon", request),
    ).toThrow();
    expect(
      await supabaseAuthentication(
        "http://127.0.0.1:56441",
        "local-anon",
        request,
        true,
      )("local-token"),
    ).toEqual({ id: "local-actor" });
    expect(String(request.mock.calls[0]?.[0])).toBe(
      "http://127.0.0.1:56441/auth/v1/user",
    );
    for (const url of [
      "http://127.0.0.1:54321",
      "http://example.test",
      "http://127.0.0.1:56441/other",
    ])
      expect(() =>
        supabaseAuthentication(url, "local-anon", request, true),
      ).toThrow();
  });
  it("asks the configured provider and uses only its verified user ID", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        id: "real-actor",
        role: "admin",
        user_metadata: { workspaceId: "untrusted" },
      }),
    );
    const authenticate = supabaseAuthentication(
      "https://auth.example.test",
      "public-key",
      fetcher,
    );
    expect(await authenticate("access-token")).toEqual({ id: "real-actor" });
    const [url, request] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toBe("https://auth.example.test/auth/v1/user");
    expect(request?.headers).toEqual({
      Authorization: "Bearer access-token",
      apikey: "public-key",
    });
    expect(request?.redirect).toBe("error");
    expect(request?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([401, 403])(
    "rejects invalid/expired credentials (%i)",
    async (status) => {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(null, { status }));
      expect(
        await supabaseAuthentication(
          "https://auth.example.test",
          "public-key",
          fetcher,
        )("expired"),
      ).toBeNull();
    },
  );

  it.each([500, 429])(
    "does not interpret provider outage (%i) as permission",
    async (status) => {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response("sensitive-provider-detail", { status }),
        );
      await expect(
        supabaseAuthentication(
          "https://auth.example.test",
          "public-key",
          fetcher,
        )("token"),
      ).rejects.toMatchObject({ status: 503, code: "auth_unavailable" });
    },
  );

  it("fails closed on network failures and malformed provider responses", async () => {
    for (const fetcher of [
      vi.fn<typeof fetch>().mockRejectedValue(new Error("secret")),
      vi.fn<typeof fetch>().mockResolvedValue(Response.json({ role: "admin" })),
    ])
      await expect(
        supabaseAuthentication(
          "https://auth.example.test",
          "public-key",
          fetcher,
        )("token"),
      ).rejects.toMatchObject({ status: 503, message: "auth_unavailable" });
  });

  it.each([
    "http://auth.example.test",
    "https://user:pass@auth.example.test",
    "https://auth.example.test/path",
    "https://auth.example.test?key=secret",
  ])("rejects unsafe/misconfigured provider origins: %s", (origin) => {
    expect(() => supabaseAuthentication(origin, "public-key")).toThrow();
  });

  it("integration fixture guard refuses unrelated databases", () => {
    const previous = process.env.WEBCG_V2_TEST_DATABASE_URL;
    try {
      delete process.env.WEBCG_V2_TEST_DATABASE_URL;
      expect(() => fixtureDatabaseUrl()).toThrow("required");
      for (const url of [
        "postgresql://webcg_v2:local@localhost:54322/postgres",
        "postgresql://webcg_v2:local@127.0.0.1:56437/production",
        "postgresql://webcg_v2:local@127.0.0.1:56437/webcg_v2_test?host=remote",
      ]) {
        process.env.WEBCG_V2_TEST_DATABASE_URL = url;
        expect(() => fixtureDatabaseUrl()).toThrow("Refusing");
      }
    } finally {
      if (previous === undefined) delete process.env.WEBCG_V2_TEST_DATABASE_URL;
      else process.env.WEBCG_V2_TEST_DATABASE_URL = previous;
    }
  });
});
