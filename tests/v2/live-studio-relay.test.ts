import { describe, expect, it } from "vitest";
import { LiveStudioRelayStore } from "../../apps/api/src/live-studio-relay";

describe("LiveStudioRelayStore (Phase 2 OBS real-time relay)", () => {
  it("issues signed channels, rejects invalid keys and cross-workspace writes", async () => {
    let clock = 1_700_000_000_000;
    const relay = new LiveStudioRelayStore(() => clock);
    const channel = relay.createChannel("ws-1", "actor-1");

    expect(channel.channelId).toMatch(/^[a-f0-9]{32}$/);
    expect(channel.readKey).toMatch(/^[a-f0-9]{48}$/);

    // Invalid key rejected
    await expect(
      relay.readState(channel.channelId, "f".repeat(48), {}),
    ).rejects.toMatchObject({ status: 401 });

    // Cross-workspace IDOR publish rejected
    expect(() =>
      relay.publish("ws-other", channel.channelId, {
        cameraPreset: "two-shot",
        styleTheme: "studio-dark",
        action: "take",
        card: {
          id: "c1",
          kind: "lower-third",
          zone: "lower",
          headline: "위조 시도",
          subtext: "",
        },
      }),
    ).toThrow();

    // Valid read returns initial idle revision 0
    const initial = await relay.readState(
      channel.channelId,
      channel.readKey,
      {},
    );
    expect(initial.revision).toBe(0);
    expect(initial.action).toBe("idle");
    expect(initial.card).toBeNull();

    // TTL expiration cleans up channel
    clock += 13 * 60 * 60 * 1000;
    await expect(
      relay.readState(channel.channelId, channel.readKey, {}),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("immediately wakes waiting long-poll OBS readers on TAKE, OUT, and CUT", async () => {
    const relay = new LiveStudioRelayStore();
    const { channelId, readKey } = relay.createChannel("ws-1", "actor-1");

    const waiting = relay.readState(channelId, readKey, {
      afterRevision: 0,
      waitMs: 5000,
    });

    // Publish TAKE while reader is long-polling
    const taken = relay.publish("ws-1", channelId, {
      cameraPreset: "slide-host",
      styleTheme: "broadcast-clean",
      action: "take",
      card: {
        id: "card-1",
        kind: "qa-card",
        zone: "lower",
        headline: "제임스 웹 적외선 관측 원리는?",
        subtext: "우주팬 · 유튜브 라이브 채팅",
        author: "우주팬",
        badge: "Q&A",
      },
    });
    expect(taken.revision).toBe(1);

    const received = await waiting;
    expect(received.revision).toBe(1);
    expect(received.action).toBe("take");
    expect(received.cameraPreset).toBe("slide-host");
    expect(received.card?.headline).toBe("제임스 웹 적외선 관측 원리는?");

    // CUT clears card immediately
    const cut = relay.publish("ws-1", channelId, {
      cameraPreset: "slide-host",
      styleTheme: "broadcast-clean",
      action: "cut",
      card: {
        id: "card-1",
        kind: "qa-card",
        zone: "lower",
        headline: "무시되어야 함",
        subtext: "",
      },
    });
    expect(cut.revision).toBe(2);
    expect(cut.action).toBe("cut");
    expect(cut.card).toBeNull();
  });
});
