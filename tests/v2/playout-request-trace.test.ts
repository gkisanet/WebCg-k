import { expect, it } from "vitest";
import { createApi } from "../../apps/api/src/app";
import { createPool } from "../../apps/api/src/db";
import { PlayoutRequestTrace } from "./playout-request-trace";

it("correlates response timing with full server work without retaining credentials or raw URLs", async () => {
  const metrics = new PlayoutRequestTrace(1);
  const pool = createPool("postgresql://unused:unused@127.0.0.1:1/unused");
  const app = createApi({
    metrics,
    pool,
    authenticate: async (token) =>
      token === "private-token" ? { id: "actor" } : null,
  });
  app.get("/api/v2/fixture/:id", async () => ({ ok: true }));
  metrics.attach(app);
  try {
    const response = await app.inject({
      url: "/api/v2/fixture/private-id?secret=query",
      headers: { authorization: "Bearer private-token" },
    });
    const entry = metrics.trace().requests[0];
    expect(entry?.id).toBe(response.headers["x-webcg-timing-id"]);
    expect(entry?.id).toBeTruthy();
    expect(entry?.work?.authentication.count).toBe(1);
    expect(response.headers["server-timing"]).toContain("authentication;dur=");
    expect(entry?.status).toBe(200);
    expect(entry?.headers?.monotonic).toBeGreaterThanOrEqual(
      entry?.received.monotonic ?? 0,
    );
    expect(entry?.finished?.monotonic).toBeGreaterThanOrEqual(
      entry?.headers?.monotonic ?? 0,
    );
    expect(JSON.stringify(metrics.trace())).not.toMatch(
      /private-id|private-token|secret=query/,
    );
    await app.inject({
      url: "/api/v2/fixture/second",
      headers: { authorization: "Bearer private-token" },
    });
    expect(metrics.trace().requests).toHaveLength(1);
    expect(metrics.trace().dropped).toBe(1);
  } finally {
    await app.close();
    await pool.end();
  }
});
