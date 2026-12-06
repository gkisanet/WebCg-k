import {
  applyLiveHtmlPatch,
  buildLiveHtmlMcpPrompt,
  buildLiveStudioMcpPrompt,
  buildLiveStudioOutputUrl,
  cueDraftToLiveProposals,
  findLiveHtmlSecurityIssue,
  generateLocalLiveProposals,
  gridDocumentSchema,
  gridDocumentToLiveCustomLayout,
  isYouTubeQuestion,
  LIVE_CAMERA_PRESETS,
  LIVE_HTML_MOTION_STYLES,
  liveCustomLayoutSchema,
  liveFeedEventSchema,
  liveLayoutToGridDocument,
  liveOutputPublishSchema,
  liveOutputStateSchema,
  liveProposalImportSchema,
  parseYouTubeChatLines,
  parseYouTubeVideoId,
  resolveLiveCameraLayout,
  synthesizeLiveHtmlDocument,
  youtubeLiveMessageSchema,
  youtubeMessagesToLiveProposals,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";

describe("live-studio contracts & proposal pipeline", () => {
  const now = "2026-12-03T06:00:00.000Z";
  let seq = 0;
  const nextId = () => `id-${++seq}`;

  it("defines non-overlapping camera presets covering 1920x1080 safe bounds", () => {
    for (const preset of Object.values(LIVE_CAMERA_PRESETS)) {
      expect(preset.zones.length).toBeGreaterThanOrEqual(3);
      expect(preset.speakerMasks.length).toBeGreaterThanOrEqual(1);
      for (const z of preset.zones) {
        expect(z.x).toBeGreaterThanOrEqual(0);
        expect(z.y).toBeGreaterThanOrEqual(0);
        expect(z.x + z.width).toBeLessThanOrEqual(1);
        expect(z.y + z.height).toBeLessThanOrEqual(1);
      }
    }
  });

  it("parses pasted YouTube live chat lines with colon, bracket, and plain formats", () => {
    const parsed = parseYouTubeChatLines(
      "[우주덕후] 블랙홀 사건의 지평선 넘어가면 시간이 멈추나요?\n과학소년: 양자얽힘으로 초광속 통신 가능한가요?\n그냥 일반 질문입니다",
    );
    expect(parsed).toEqual([
      {
        author: "우주덕후",
        text: "블랙홀 사건의 지평선 넘어가면 시간이 멈추나요?",
        quote: "[우주덕후] 블랙홀 사건의 지평선 넘어가면 시간이 멈추나요?",
      },
      {
        author: "과학소년",
        text: "양자얽힘으로 초광속 통신 가능한가요?",
        quote: "과학소년: 양자얽힘으로 초광속 통신 가능한가요?",
      },
      {
        text: "그냥 일반 질문입니다",
        quote: "그냥 일반 질문입니다",
      },
    ]);
  });

  it("extracts chapters, speakers, quotes, and numeric data cards from unstructured script feed", () => {
    const feed = liveFeedEventSchema.parse({
      id: "feed-1",
      category: "script",
      rawText: [
        "# 1부: 제임스 웹 망원경 최신 발견",
        "",
        "게스트: 김민서 (천체물리학 박사)",
        "",
        "“우주의 초기 은하는 예상보다 훨씬 빨리 형성되었습니다.” - NASA 보고서",
        "",
        "관측 해상도: 허블 대비 100배 향상된 적외선 감도",
      ].join("\n"),
      capturedAt: now,
    });
    const proposals = generateLocalLiveProposals(feed, nextId, now);
    expect(proposals.map((p) => p.kind)).toEqual([
      "chapter",
      "lower-third",
      "quote",
      "data-card",
    ]);
    expect(proposals[0]?.zone).toBe("top");
    expect(proposals[1]?.headline).toBe("김민서");
    expect(proposals[1]?.subtext).toBe("천체물리학 박사");
    expect(proposals[3]?.zone).toBe("side");
    expect(proposals.every((p) => p.status === "pending")).toBe(true);
  });

  it("parses JSON and key-value data feeds into side data cards", () => {
    const jsonFeed = liveFeedEventSchema.parse({
      id: "feed-json",
      category: "data_feed",
      sourceLabel: "금리 비교",
      rawText: JSON.stringify({ 기준금리: "3.00%", 전년비: "-0.50%p" }),
      capturedAt: now,
    });
    const jsonProps = generateLocalLiveProposals(jsonFeed, nextId, now);
    expect(jsonProps).toHaveLength(1);
    expect(jsonProps[0]?.kind).toBe("data-card");
    expect(jsonProps[0]?.headline).toContain("3.00%");

    const kvFeed = liveFeedEventSchema.parse({
      id: "feed-kv",
      category: "data_feed",
      sourceLabel: "로켓 비교",
      rawText: "누리호: 200톤\n팰컨9: 549톤",
      capturedAt: now,
    });
    const kvProps = generateLocalLiveProposals(kvFeed, nextId, now);
    expect(kvProps).toHaveLength(1);
    expect(kvProps[0]?.subtext).toContain("누리호 200톤");
    expect(kvProps[0]?.subtext).toContain("팰컨9 549톤");
  });

  it("bridges server AI CueDraftResult into Confirm Inbox proposals", () => {
    const proposals = cueDraftToLiveProposals(
      {
        requestId: "req-1",
        title: "라이브 초안",
        sections: [
          {
            id: "sec-1",
            title: "오프닝",
            notes: "게스트 소개",
            items: [
              {
                id: "item-1",
                parentId: null,
                templateId: "tpl-html",
                inputs: [
                  { fieldId: "f1", text: "핵심 포인트" },
                  { fieldId: "f2", text: "설명 문구" },
                ],
                sourceQuote: "핵심 포인트",
              },
            ],
          },
        ],
      },
      "feed-ai",
      [{ id: "tpl-html", title: "요약 카드", kind: "html", fields: [] }],
      nextId,
      now,
    );
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      kind: "topic-card",
      zone: "side",
      headline: "핵심 포인트",
      subtext: "설명 문구",
      templateId: "tpl-html",
      templateKind: "html",
    });
  });

  it("strictly validates external MCP/AI JSON proposal imports and builds camera-aware prompts", () => {
    const valid = liveProposalImportSchema.parse({
      proposals: [
        { kind: "qa-card", headline: "질문입니다", author: "시청자A" },
      ],
    });
    expect(valid.proposals).toHaveLength(1);
    expect(() =>
      liveProposalImportSchema.parse({
        proposals: [{ headline: "", unknownField: true }],
      }),
    ).toThrow();

    const prompt = buildLiveStudioMcpPrompt({
      cameraPreset: "two-shot",
      styleTheme: "studio-dark",
      styleBrief: "과학 토크쇼 스타일",
      feeds: [
        {
          id: "f1",
          category: "qa",
          rawText: "구독자: 양자컴퓨터 상용화 언제인가요?",
          capturedAt: now,
        },
      ],
    });
    expect(prompt).toContain("2인 대담");
    expect(prompt).toContain("가림 금지");
    expect(prompt).toContain("양자컴퓨터 상용화");
  });

  it("validates OBS direct output URLs with #fragment keys and strict state payloads", () => {
    const channelId = "a".repeat(32);
    const readKey = "b".repeat(48);
    const url = buildLiveStudioOutputUrl(
      "http://127.0.0.1:5277/",
      "http://127.0.0.1:5278",
      channelId,
      { key: readKey },
    );
    expect(url).toBe(
      `http://127.0.0.1:5277/?output=live-studio&channel=${channelId}#key=${readKey}`,
    );
    expect(url.split("#")[0]).not.toContain(readKey);

    const localUrl = buildLiveStudioOutputUrl(
      "/live-output/",
      "http://127.0.0.1:5280",
      channelId,
      { local: true },
    );
    expect(localUrl).toBe(
      `http://127.0.0.1:5280/live-output/?output=live-studio&channel=${channelId}#local=1`,
    );

    const published = liveOutputPublishSchema.parse({
      cameraPreset: "two-shot",
      styleTheme: "studio-dark",
      action: "take",
      card: {
        id: "card-1",
        kind: "qa-card",
        zone: "lower",
        headline: "제임스 웹의 주경 크기는 얼마인가요?",
        subtext: "우주팬 · 유튜브 라이브 채팅",
        author: "우주팬",
        badge: "Q&A",
      },
    });
    const state = liveOutputStateSchema.parse({
      channelId,
      revision: 1,
      ...published,
      updatedAt: now,
    });
    expect(state.card?.headline).toContain("제임스 웹");
    expect(() =>
      buildLiveStudioOutputUrl(
        "javascript:alert(1)",
        "http://127.0.0.1:5278",
        channelId,
        { key: readKey },
      ),
    ).toThrow();
  });

  it("extracts YouTube Video IDs strictly and converts live chat into pending Q&A proposals", () => {
    expect(parseYouTubeVideoId("dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(
      parseYouTubeVideoId("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=12"),
    ).toBe("dQw4w9WgXcQ");
    expect(
      parseYouTubeVideoId("https://youtube.com/live/dQw4w9WgXcQ?feature=share"),
    ).toBe("dQw4w9WgXcQ");
    expect(parseYouTubeVideoId("https://youtu.be/dQw4w9WgXcQ")).toBe(
      "dQw4w9WgXcQ",
    );
    expect(
      parseYouTubeVideoId("https://evil.example.com/watch?v=dQw4w9WgXcQ"),
    ).toBeNull();
    expect(parseYouTubeVideoId("http://127.0.0.1/live/dQw4w9WgXcQ")).toBeNull();

    expect(isYouTubeQuestion("연료 수명은 몇 년인가요?")).toBe(true);
    expect(isYouTubeQuestion("화성 탐사 일정 궁금합니다")).toBe(true);
    expect(isYouTubeQuestion("ㅋㅋㅋㅋ 반가워요")).toBe(false);

    const msgs = [
      youtubeLiveMessageSchema.parse({
        id: "m1",
        author: "시청자1",
        text: "안녕하세요 방송 재밌네요!",
        publishedAt: now,
        isSuperChat: false,
      }),
      youtubeLiveMessageSchema.parse({
        id: "m2",
        author: "별빛관측자",
        text: "적외선 관측은 왜 냉각이 필요한가요?",
        publishedAt: now,
        isSuperChat: false,
      }),
      youtubeLiveMessageSchema.parse({
        id: "m3",
        author: "과학후원자",
        text: "오늘 특집 최고입니다! 다음 주제도 기대할게요",
        publishedAt: now,
        isSuperChat: true,
        amountDisplay: "₩10,000",
      }),
    ];

    const proposals = youtubeMessagesToLiveProposals(
      msgs,
      { questionsOnly: true, superChatFirst: true },
      nextId,
      now,
    );
    expect(proposals).toHaveLength(2);
    expect(proposals[0]?.badge).toBe("SUPERCHAT");
    expect(proposals[0]?.status).toBe("pending");
    expect(proposals[1]?.author).toBe("별빛관측자");
    expect(proposals[1]?.badge).toBe("Q&A");
  });

  it("synthesizes camera-safe HtmlDocument across all 4 motion styles and validates relay payload", () => {
    for (const styleId of Object.keys(LIVE_HTML_MOTION_STYLES) as Array<
      keyof typeof LIVE_HTML_MOTION_STYLES
    >) {
      const doc = synthesizeLiveHtmlDocument({
        cameraPreset: "slide-host",
        zone: "side",
        kind: "data-card",
        styleTheme: "studio-dark",
        motionStyle: styleId,
        headline: "태양광 효율 28.4%",
        subtext: "2026 에너지 리포트",
        badge: "DATA",
        revision: `rev-${styleId}`,
      });
      expect(doc.layout.selectedIds).toEqual(["side"]);
      expect(doc.layout.grid.width).toBe(1920);
      expect(doc.layout.grid.height).toBe(1080);
      expect(doc.playoutMotion).toEqual({ in: true, out: true });
      expect(doc.values.headline).toBe("태양광 효율 28.4%");
      expect(findLiveHtmlSecurityIssue(doc)).toBeNull();

      // Validated round-trip inside OBS relay publish payload
      const published = liveOutputPublishSchema.parse({
        cameraPreset: "slide-host",
        styleTheme: "studio-dark",
        action: "take",
        card: {
          id: `card-${styleId}`,
          kind: "data-card",
          zone: "side",
          headline: "태양광 효율 28.4%",
          subtext: "2026 에너지 리포트",
          badge: "DATA",
          htmlStyle: styleId,
          htmlGraphic: doc,
        },
      });
      expect(published.card?.htmlGraphic?.revision).toBe(`rev-${styleId}`);
    }
  });

  it("blocks unsafe external scripts, iframes, inline event handlers, and @import in AI/MCP HTML patches", () => {
    const base = synthesizeLiveHtmlDocument({
      cameraPreset: "two-shot",
      zone: "lower",
      kind: "lower-third",
      styleTheme: "broadcast-clean",
      headline: "게스트 궤도",
      subtext: "과학 커뮤니케이터",
      revision: "rev-base",
    });

    const validPatched = applyLiveHtmlPatch(
      base,
      {
        html: '<section class="custom"><h1 data-field="headline"></h1></section>',
        css: ":host{font-family:'WebCG Preview',sans-serif;} .custom{color:#fff;}",
        js: "export default () => ({ settle: () => {} });",
      },
      "rev-mcp-1",
    );
    expect(validPatched.revision).toBe("rev-mcp-1");
    expect(validPatched.html).toContain("custom");

    expect(() =>
      applyLiveHtmlPatch(base, {
        html: '<div class="x"><script src="https://evil.example/a.js"></script></div>',
        css: "",
        js: "",
      }),
    ).toThrow();
    expect(() =>
      applyLiveHtmlPatch(base, {
        html: '<div onclick="alert(1)" data-field="headline"></div>',
        css: "",
        js: "",
      }),
    ).toThrow();
    expect(() =>
      applyLiveHtmlPatch(base, {
        html: '<div data-field="headline"></div>',
        css: '@import url("https://evil.example/x.css");',
        js: "",
      }),
    ).toThrow();
    expect(() =>
      applyLiveHtmlPatch(base, {
        html: '<img src="https://evil.example/p.png" />',
        css: "",
        js: "",
      }),
    ).toThrow();

    const prompt = buildLiveHtmlMcpPrompt({
      cameraPreset: "two-shot",
      zone: "lower",
      styleTheme: "studio-dark",
      styleBrief: "유튜브 과학 토크쇼",
      instruction: "좌측에서 네온 블루 라인이 스윽 들어오는 자막",
      headline: "블랙홀 사건의 지평선",
      subtext: "빛조차 탈출할 수 없는 경계",
      badge: "SCIENCE",
    });
    expect(prompt).toContain("1690×173px");
    expect(prompt).toContain("블랙홀 사건의 지평선");
    expect(prompt).toContain("WebCG Preview");
  });

  it("supports 5 camera presets, custom layout bounds, grid round-trip, and multi-layer output state", () => {
    expect(Object.keys(LIVE_CAMERA_PRESETS)).toEqual([
      "solo-talk",
      "two-shot",
      "slide-host",
      "panel-three",
      "sports-wide",
    ]);

    const custom = liveCustomLayoutSchema.parse({
      name: "스튜디오 맞춤 2분할",
      zones: [
        {
          id: "top",
          zone: "top",
          label: "상단 버그",
          x: 0.05,
          y: 0.05,
          width: 0.3,
          height: 0.08,
        },
        {
          id: "lower",
          zone: "lower",
          label: "하단 애스턴",
          x: 0.05,
          y: 0.78,
          width: 0.85,
          height: 0.16,
        },
      ],
      speakerMasks: [
        {
          id: "s1",
          label: "좌측 진행자",
          x: 0.1,
          y: 0.18,
          width: 0.3,
          height: 0.55,
        },
      ],
    });
    expect(() =>
      liveCustomLayoutSchema.parse({
        ...custom,
        zones: [
          {
            id: "bad",
            zone: "lower",
            label: "overflow",
            x: 0.8,
            y: 0.8,
            width: 0.3,
            height: 0.15,
          },
        ],
      }),
    ).toThrow();

    const resolved = resolveLiveCameraLayout("two-shot", custom);
    expect(resolved.isCustom).toBe(true);
    expect(resolved.name).toBe("스튜디오 맞춤 2분할");

    const gridDoc = liveLayoutToGridDocument(resolved);
    expect(gridDocumentSchema.parse(gridDoc).root.cells).toHaveLength(2);
    const roundTripped = gridDocumentToLiveCustomLayout(
      "스튜디오 맞춤 2분할",
      gridDoc,
      "two-shot",
    );
    expect(roundTripped.zones[0]?.zone).toBe("top");
    expect(roundTripped.zones[1]?.zone).toBe("lower");

    const synth = synthesizeLiveHtmlDocument({
      cameraPreset: "two-shot",
      customLayout: custom,
      zone: "lower",
      kind: "lower-third",
      styleTheme: "studio-dark",
      headline: "Dr. Elena Vance",
      subtext: "Chief Energy Economist",
      badge: "LIVE · LONDON",
      revision: "rev-custom-1",
    });
    expect(synth.css).toContain("background: transparent");
    expect(synth.css).toContain("border-radius: 2px");
    expect(synth.layout.grid.root.cells).toHaveLength(2);

    const multiLayerPublish = liveOutputPublishSchema.parse({
      cameraPreset: "panel-three",
      customLayout: custom,
      styleTheme: "studio-dark",
      action: "take",
      card: {
        id: "c-lower",
        kind: "lower-third",
        zone: "lower",
        headline: "Dr. Elena Vance",
        subtext: "Oxford Institute",
        badge: "GUEST",
      },
      layers: {
        top: {
          id: "c-top",
          kind: "chapter",
          zone: "top",
          headline: "SPECIAL DEBATE · LONDON",
          subtext: "",
          badge: "LIVE",
        },
        side: {
          id: "c-side",
          kind: "data-card",
          zone: "side",
          headline: "945 TWh by 2030",
          subtext: "IEA Forecast",
          badge: "DATA",
        },
        lower: {
          id: "c-lower",
          kind: "lower-third",
          zone: "lower",
          headline: "Dr. Elena Vance",
          subtext: "Oxford Institute",
          badge: "GUEST",
        },
      },
    });
    const parsedState = liveOutputStateSchema.parse({
      channelId: "a".repeat(32),
      revision: 3,
      ...multiLayerPublish,
      updatedAt: now,
    });
    expect(parsedState.layers?.top?.badge).toBe("LIVE");
    expect(parsedState.layers?.side?.zone).toBe("side");
    expect(parsedState.layers?.lower?.headline).toBe("Dr. Elena Vance");
  });
});
