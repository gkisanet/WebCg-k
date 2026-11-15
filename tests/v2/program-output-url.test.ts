import { expect, it } from "vitest";
import { programOutputUrl } from "../../apps/studio/src/features/playout/program-output-url";

const link = {
  workspaceId: "space",
  projectId: "news project",
  profile: "uhd",
  key: "k".repeat(43),
  connections: [],
};
it("provides a complete reusable output address with an explicit profile and fragment-scoped display key", () => {
  const url = new URL(
    programOutputUrl("http://192.168.0.2:5277/", "http://studio.local", link),
  );
  expect(url.searchParams.get("projectId")).toBe("news project");
  expect(url.searchParams.get("profile")).toBe("uhd");
  expect(url.searchParams.get("output")).toBe("program");
  expect(new URLSearchParams(url.hash.slice(1)).get("key")).toBe(link.key);
  expect(url.search).not.toContain(link.key);
  expect(url.href).not.toMatch(/sessionId|bootstrap/);
});
it("rejects credentials, unsupported protocols and ambiguous renderer base addresses", () => {
  for (const base of [
    "javascript:alert(1)",
    "http://u:p@localhost/",
    "http://localhost/?bootstrap=x",
    "http://localhost/#key=x",
  ])
    expect(() => programOutputUrl(base, "http://studio.local", link)).toThrow();
});
