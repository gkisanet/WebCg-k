import { describe, expect, it } from "vitest";
import { LiveStudioRelayStore } from "../../apps/api/src/live-studio-relay";

describe("LiveStudioRelayStore multi-layer & customLayout relay", () => {
  it("preserves simultaneous layers and customLayout across publish -> readState and clears on cut", async () => {
    let nowMs = Date.parse("2026-12-06T12:00:00.000Z");
    const store = new LiveStudioRelayStore(() => nowMs);
    const receipt = store.createChannel("ws-1", "actor-1");

    const customLayout = {
      name: "Debate Custom",
      zones: [
        {
          id: "top",
          zone: "top" as const,
          label: "Top Bug",
          x: 0.05,
          y: 0.05,
          width: 0.36,
          height: 0.08,
        },
        {
          id: "side",
          zone: "side" as const,
          label: "OTS Fact",
          x: 0.65,
          y: 0.14,
          width: 0.3,
          height: 0.52,
        },
        {
          id: "lower",
          zone: "lower" as const,
          label: "Speaker Aston",
          x: 0.05,
          y: 0.78,
          width: 0.9,
          height: 0.16,
        },
      ],
      speakerMasks: [
        {
          id: "host",
          label: "Host",
          x: 0.25,
          y: 0.15,
          width: 0.34,
          height: 0.6,
        },
      ],
    };

    const topCard = {
      id: "c-top",
      kind: "chapter" as const,
      zone: "top" as const,
      headline: "LIVE · LONDON",
      subtext: "",
      badge: "LIVE",
    };
    const sideCard = {
      id: "c-side",
      kind: "data-card" as const,
      zone: "side" as const,
      headline: "IEA 2030 Forecast",
      subtext: "415 TWh -> 945 TWh",
      badge: "DATA",
    };
    const lowerCard = {
      id: "c-lower",
      kind: "lower-third" as const,
      zone: "lower" as const,
      headline: "Dr. Elena Vance",
      subtext: "Chief Energy Economist, Oxford Institute",
      badge: "GUEST",
    };

    // Start a long-poll reader waiting after revision 0 before publishing.
    const waiter = store.readState(receipt.channelId, receipt.readKey, {
      afterRevision: 0,
      waitMs: 5000,
    });

    nowMs += 1000;
    store.publish("ws-1", receipt.channelId, {
      cameraPreset: "solo-talk",
      customLayout,
      styleTheme: "studio-dark",
      action: "take",
      card: lowerCard,
      layers: {
        top: topCard,
        side: sideCard,
        lower: lowerCard,
      },
    });

    const delivered = await waiter;
    expect(delivered.revision).toBe(1);
    expect(delivered.customLayout?.name).toBe("Debate Custom");
    expect(delivered.layers?.top?.headline).toBe("LIVE · LONDON");
    expect(delivered.layers?.side?.headline).toBe("IEA 2030 Forecast");
    expect(delivered.layers?.lower?.headline).toBe("Dr. Elena Vance");

    // Cross-workspace publish must be rejected (IDOR guard).
    expect(() =>
      store.publish("ws-other", receipt.channelId, {
        cameraPreset: "solo-talk",
        styleTheme: "studio-dark",
        action: "cut",
        card: null,
      }),
    ).toThrow();

    // CUT clears card and all active layers cleanly.
    nowMs += 1000;
    const afterCut = store.publish("ws-1", receipt.channelId, {
      cameraPreset: "solo-talk",
      customLayout,
      styleTheme: "studio-dark",
      action: "cut",
      card: lowerCard,
      layers: {
        top: topCard,
        side: sideCard,
        lower: lowerCard,
      },
    });
    expect(afterCut.card).toBeNull();
    expect(afterCut.layers).toEqual({ top: null, side: null, lower: null });
    expect(afterCut.customLayout?.name).toBe("Debate Custom");
  });
});
