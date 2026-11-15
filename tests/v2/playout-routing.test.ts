import { playoutSessionApiOperations } from "@webcg/contracts";
import { expect, it } from "vitest";
import { loopbackApiProxy } from "../../apps/studio/server/api-proxy";
import {
  apiServiceRole,
  isPlayoutControlPath,
  serviceAllowsPath,
} from "../../packages/contracts/src/playout-routing";

it("routes every execution API operation directly to the control process", () => {
  for (const operation of playoutSessionApiOperations)
    expect(
      isPlayoutControlPath(`/api/v2${operation.path}`),
      operation.path,
    ).toBe(true);
  for (const path of [
    "/api/v2/output-client/renderer-bootstrap",
    "/api/v2/workspaces/w/output-clients",
    "/api/v2/workspaces/w/output-projects",
    "/api/v2/workspaces/w/playout-observations/session",
    "/api/v2/playout-renderer/sync?waitMs=2000",
  ])
    expect(isPlayoutControlPath(path), path).toBe(true);
});
it("keeps authoring routes and similarly named URLs out of the control service", () => {
  for (const path of [
    "/api/v2/workspaces/w/catalog/html",
    "/api/v2/workspaces/w/playout-projects/project",
    "/api/v2/workspaces/w/cuesheets/c/playout-projects",
    "/api/v2/playout-renderer-evil/sync",
  ]) {
    expect(serviceAllowsPath("authoring", path)).toBe(true);
    expect(serviceAllowsPath("playout", path)).toBe(false);
  }
  expect(serviceAllowsPath("authoring", "/api/v2/playout-renderer/sync")).toBe(
    false,
  );
  expect(serviceAllowsPath("playout", "/api/v2/session")).toBe(true);
  expect(apiServiceRole(undefined)).toBe("all");
  expect(() => apiServiceRole("unknown")).toThrow();
});
it("refuses remote, credentialed or path-bearing control proxies", () => {
  expect(loopbackApiProxy("http://127.0.0.1:4181")).toBe(
    "http://127.0.0.1:4181",
  );
  for (const value of [
    "https://example.test",
    "http://localhost:4181",
    "http://u:p@127.0.0.1:4181",
    "http://127.0.0.1:4181/path",
    "http://127.0.0.1:4181/?target=x",
  ])
    expect(() => loopbackApiProxy(value)).toThrow();
});
