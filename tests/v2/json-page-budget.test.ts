import { describe, expect, it } from "vitest";
import {
  checkedJsonPage,
  JSON_PAGE_BYTES,
  storedPageWindow,
} from "../../apps/api/src/json-page-budget";
import { readJson } from "../../apps/mcp/src/api-client";

describe("bounded JSON pages and MCP transport", () => {
  it("retains exactly one look-ahead and never makes an empty resumable page", () => {
    const rows = [1, 2, 3, 4].map((id) => ({ id, bytes: 10 * 1024 * 1024 }));
    expect(storedPageWindow(rows, 25)).toEqual({
      count: 2,
      selected: rows.slice(0, 3),
      hasMore: true,
    });
    expect(storedPageWindow(rows.slice(0, 1), 25)).toEqual({
      count: 1,
      selected: rows.slice(0, 1),
      hasMore: false,
    });
    expect(storedPageWindow([], 25)).toEqual({
      count: 0,
      selected: [],
      hasMore: false,
    });
    expect(() => storedPageWindow([{ bytes: JSON_PAGE_BYTES }], 25)).toThrow(
      "payload_too_large",
    );
    expect(() =>
      storedPageWindow([{ bytes: 1 }, { bytes: JSON_PAGE_BYTES }], 1),
    ).toThrow("payload_too_large");
    expect(() => storedPageWindow([{ bytes: "invalid" }], 25)).toThrow(
      "page_size_integrity",
    );
  });
  it("checks the UTF-8 envelope rather than JS character count", () => {
    const value = { text: "가".repeat(Math.floor(JSON_PAGE_BYTES / 3)) };
    expect(() => checkedJsonPage(value)).toThrow("payload_too_large");
  });
  it("accepts exactly 32 MiB and cancels an unadvertised chunked response above that boundary", async () => {
    const limit = 32 * 1024 * 1024;
    const value = await readJson(new Response(`"${"x".repeat(limit - 2)}"`));
    expect(typeof value).toBe("string");
    expect((value as string).length).toBe(limit - 2);
    let cancelled = false,
      chunks = 0;
    const chunk = new Uint8Array(1024 * 1024).fill(120);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunks++;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    await expect(readJson(new Response(body))).rejects.toMatchObject({
      code: "response_too_large",
    });
    expect(cancelled).toBe(true);
    expect(chunks).toBeLessThanOrEqual(34);
  });
});
