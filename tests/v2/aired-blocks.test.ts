import type { PlayoutExecutionCommand } from "@webcg/contracts";
import { expect, it } from "vitest";
import {
  broadcastBlockLabel,
  collectAiredBlocks,
} from "../../apps/studio/src/features/playout/aired-blocks";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

it("keeps confirmed airtime after OUT/CUT, never treats a skipped/failed TAKE as aired", () => {
  const f = htmlTransitionFixture();
  const command = (
    status: PlayoutExecutionCommand["status"],
    snapshot = f.snapshot,
  ) => ({ status, snapshot, sequence: 1 }) as PlayoutExecutionCommand;
  for (const status of [
    "accepted",
    "preparing",
    "unconfirmed",
    "failed",
  ] as const)
    expect(collectAiredBlocks(new Set(), [command(status)]).size).toBe(0);
  const ids = collectAiredBlocks(new Set(), [command("applied")]);
  expect(ids.has(f.block.id)).toBe(true);
  collectAiredBlocks(ids, [command("applied", f.blank)]);
  expect(ids.has(f.block.id)).toBe(true);
  expect(ids.has("skipped-block")).toBe(false);
  expect(broadcastBlockLabel(true, true, true)).toBe("PGM");
  expect(broadcastBlockLabel(false, true, true)).toBe("송출 완료");
  expect(broadcastBlockLabel(false, false, true)).toBe("미송출");
  expect(broadcastBlockLabel(false, false, false)).toBe("이력 확인 중");
});

it("only counts applied graphics after the persisted rehearsal boundary", () => {
  const f = htmlTransitionFixture();
  const commands = [1, 2, 3].map(
    (sequence) =>
      ({
        sequence,
        status: "applied",
        snapshot: f.snapshot,
      }) as PlayoutExecutionCommand,
  );
  expect(collectAiredBlocks(new Set(), commands, 3).size).toBe(0);
  expect(collectAiredBlocks(new Set(), commands, 2).has(f.block.id)).toBe(true);
});
