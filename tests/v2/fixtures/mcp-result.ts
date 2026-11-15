import assert from "node:assert/strict";

export function mcpData(result: unknown): Record<string, unknown> {
  assert.ok(
    result && typeof result === "object" && "structuredContent" in result,
  );
  const content = result.structuredContent;
  assert.ok(content && typeof content === "object" && "data" in content);
  assert.ok(
    content.data &&
      typeof content.data === "object" &&
      !Array.isArray(content.data),
  );
  return content.data as Record<string, unknown>;
}
