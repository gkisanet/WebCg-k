import { expect, it } from "vitest";
import {
  connectedSearch,
  connectedSearchParams,
} from "../../apps/studio/src/connected/shell/route-search";

it("preserves router-encoded numeric identifiers and the graphic revision", () => {
  const search = {
    workspace: "5",
    resourcePage: "graphics",
    resource: "123",
    source: "draft",
    revision: "5",
    fromCueWork: "8",
    fromDashboard: "true",
  };
  expect(
    Object.fromEntries(
      connectedSearchParams(
        "?workspace=%225%22&resourcePage=graphics&resource=%22123%22&source=draft&revision=%225%22&fromCueWork=%228%22&fromDashboard=%22true%22",
      ),
    ),
  ).toEqual(search);
});
it("keeps existing direct bookmarks with primitive revisions and flags", () => {
  expect(
    connectedSearch({
      workspace: "team",
      revision: 5,
      fromDashboard: true,
      selection: 8,
      unrecognized: "secret",
    }),
  ).toEqual({
    workspace: "team",
    revision: "5",
    fromDashboard: "true",
    selection: "8",
  });
  expect(
    Object.fromEntries(
      connectedSearchParams(
        "?workspace=team&revision=5&fromDashboard=true&selection=8",
      ),
    ),
  ).toEqual({
    workspace: "team",
    revision: "5",
    fromDashboard: "true",
    selection: "8",
  });
});
it("drops objects, arrays, nulls and unknown search properties", () => {
  expect(
    connectedSearch({
      workspace: null,
      revision: { value: 5 },
      selection: ["8", "9"],
      resourcePage: "graphics",
      unknown: "x",
    }),
  ).toEqual({ resourcePage: "graphics" });
});
