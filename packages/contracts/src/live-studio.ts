import { z } from "zod";
import type { CueDraftResult, CueDraftTemplate } from "./ai-cuesheet";

export const LIVE_FEED_MAX_TEXT = 30_000;
export const LIVE_PROPOSAL_MAX_HEADLINE = 200;
export const LIVE_PROPOSAL_MAX_SUBTEXT = 500;
export const LIVE_PROPOSAL_MAX_AUTHOR = 80;
export const LIVE_STUDIO_MAX_PROPOSALS = 60;
export const LIVE_STUDIO_MAX_QUEUE = 120;

export const liveFeedCategorySchema = z.enum([
  "script",
  "qa",
  "live_note",
  "data_feed",
]);
export type LiveFeedCategory = z.infer<typeof liveFeedCategorySchema>;

export const liveCameraPresetSchema = z.enum([
  "solo-talk",
  "two-shot",
  "slide-host",
]);
export type LiveCameraPreset = z.infer<typeof liveCameraPresetSchema>;

export const liveStyleThemeSchema = z.enum([
  "studio-dark",
  "broadcast-clean",
  "vivid-accent",
]);
export type LiveStyleTheme = z.infer<typeof liveStyleThemeSchema>;

export const liveOverlayZoneSchema = z.enum(["lower", "side", "top"]);
export type LiveOverlayZone = z.infer<typeof liveOverlayZoneSchema>;

export const liveProposalKindSchema = z.enum([
  "lower-third",
  "chapter",
  "topic-card",
  "qa-card",
  "quote",
  "data-card",
]);
export type LiveProposalKind = z.infer<typeof liveProposalKindSchema>;

export const liveProposalStatusSchema = z.enum([
  "pending",
  "confirmed",
  "dismissed",
]);
export type LiveProposalStatus = z.infer<typeof liveProposalStatusSchema>;

const safeId = z
  .string()
  .min(1)
  .max(160)
  .refine(
    (value) => !["__proto__", "constructor", "prototype"].includes(value),
    "허용되지 않은 식별자입니다.",
  );

export const liveFeedEventSchema = z.strictObject({
  id: safeId,
  category: liveFeedCategorySchema,
  rawText: z.string().trim().min(1).max(LIVE_FEED_MAX_TEXT),
  author: z.string().trim().max(LIVE_PROPOSAL_MAX_AUTHOR).optional(),
  sourceLabel: z.string().trim().max(120).optional(),
  capturedAt: z.string().min(1).max(64),
});
export type LiveFeedEvent = z.infer<typeof liveFeedEventSchema>;

export const liveProposalInputSchema = z.strictObject({
  fieldId: safeId,
  text: z.string().max(4000),
});

export const liveProposalSchema = z.strictObject({
  id: safeId,
  feedId: safeId,
  kind: liveProposalKindSchema,
  status: liveProposalStatusSchema,
  zone: liveOverlayZoneSchema,
  title: z.string().trim().min(1).max(160),
  headline: z.string().trim().min(1).max(LIVE_PROPOSAL_MAX_HEADLINE),
  subtext: z.string().trim().max(LIVE_PROPOSAL_MAX_SUBTEXT).default(""),
  author: z.string().trim().max(LIVE_PROPOSAL_MAX_AUTHOR).optional(),
  badge: z.string().trim().max(40).optional(),
  sourceQuote: z.string().trim().max(300).optional(),
  templateId: safeId.optional(),
  templateKind: z.enum(["graphic", "html"]).optional(),
  inputs: z.array(liveProposalInputSchema).max(20).optional(),
  createdAt: z.string().min(1).max(64),
});
export type LiveProposal = z.infer<typeof liveProposalSchema>;

export const liveQueueStateSchema = z.enum(["queued", "preview", "on-air"]);
export type LiveQueueState = z.infer<typeof liveQueueStateSchema>;

export const liveQueueItemSchema = z.strictObject({
  id: safeId,
  proposalId: safeId,
  kind: liveProposalKindSchema,
  zone: liveOverlayZoneSchema,
  title: z.string().trim().min(1).max(160),
  headline: z.string().trim().min(1).max(LIVE_PROPOSAL_MAX_HEADLINE),
  subtext: z.string().trim().max(LIVE_PROPOSAL_MAX_SUBTEXT).default(""),
  author: z.string().trim().max(LIVE_PROPOSAL_MAX_AUTHOR).optional(),
  badge: z.string().trim().max(40).optional(),
  templateId: safeId.optional(),
  templateKind: z.enum(["graphic", "html"]).optional(),
  inputs: z.array(liveProposalInputSchema).max(20).optional(),
  airedCount: z.number().int().min(0).max(10_000).default(0),
  lastAiredAt: z.string().max(64).optional(),
});
export type LiveQueueItem = z.infer<typeof liveQueueItemSchema>;

/** External MCP / AI import payload validated strictly before entering Confirm Inbox. */
export const liveProposalImportSchema = z.strictObject({
  proposals: z
    .array(
      z.strictObject({
        kind: liveProposalKindSchema.default("topic-card"),
        zone: liveOverlayZoneSchema.optional(),
        title: z.string().trim().min(1).max(160).optional(),
        headline: z.string().trim().min(1).max(LIVE_PROPOSAL_MAX_HEADLINE),
        subtext: z.string().trim().max(LIVE_PROPOSAL_MAX_SUBTEXT).optional(),
        author: z.string().trim().max(LIVE_PROPOSAL_MAX_AUTHOR).optional(),
        badge: z.string().trim().max(40).optional(),
        sourceQuote: z.string().trim().max(300).optional(),
      }),
    )
    .min(1)
    .max(LIVE_STUDIO_MAX_PROPOSALS),
});
export type LiveProposalImport = z.infer<typeof liveProposalImportSchema>;

export type CameraZoneRect = {
  id: string;
  zone: LiveOverlayZone;
  label: string;
  /** Normalized 0..1 coordinates on a 1920x1080 broadcast frame. */
  x: number;
  y: number;
  width: number;
  height: number;
};

export type SpeakerSafeMask = {
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type CameraPresetSpec = {
  id: LiveCameraPreset;
  name: string;
  description: string;
  zones: CameraZoneRect[];
  speakerMasks: SpeakerSafeMask[];
};

/** Camera-aware safe zones designed so overlays never cover hosts or guests. */
export const LIVE_CAMERA_PRESETS: Record<LiveCameraPreset, CameraPresetSpec> = {
  "solo-talk": {
    id: "solo-talk",
    name: "1인 해설 · 스튜디오",
    description:
      "중앙 진행자 얼굴을 비우고 하단 자막과 우측 설명 카드를 배치합니다.",
    zones: [
      {
        id: "top",
        zone: "top",
        label: "좌상단 챕터",
        x: 0.04,
        y: 0.05,
        width: 0.36,
        height: 0.09,
      },
      {
        id: "side",
        zone: "side",
        label: "우측 자료·요약 카드",
        x: 0.66,
        y: 0.14,
        width: 0.3,
        height: 0.56,
      },
      {
        id: "lower",
        zone: "lower",
        label: "하단 자막",
        x: 0.05,
        y: 0.78,
        width: 0.9,
        height: 0.16,
      },
    ],
    speakerMasks: [
      {
        id: "host",
        label: "진행자 영역",
        x: 0.3,
        y: 0.14,
        width: 0.34,
        height: 0.62,
      },
    ],
  },
  "two-shot": {
    id: "two-shot",
    name: "2인 대담 · 토크쇼",
    description:
      "좌우 진행자·게스트 얼굴을 모두 피해서 상단 주제 바와 하단 자막·Q&A를 배치합니다.",
    zones: [
      {
        id: "top",
        zone: "top",
        label: "상단 주제 바",
        x: 0.24,
        y: 0.04,
        width: 0.52,
        height: 0.09,
      },
      {
        id: "side",
        zone: "side",
        label: "중앙 플로팅 카드",
        x: 0.35,
        y: 0.17,
        width: 0.3,
        height: 0.44,
      },
      {
        id: "lower",
        zone: "lower",
        label: "하단 통합 자막·Q&A",
        x: 0.06,
        y: 0.79,
        width: 0.88,
        height: 0.16,
      },
    ],
    speakerMasks: [
      {
        id: "mc",
        label: "MC 영역",
        x: 0.08,
        y: 0.15,
        width: 0.27,
        height: 0.6,
      },
      {
        id: "guest",
        label: "게스트 영역",
        x: 0.65,
        y: 0.15,
        width: 0.27,
        height: 0.6,
      },
    ],
  },
  "slide-host": {
    id: "slide-host",
    name: "자료 화면 + 우측 진행자",
    description:
      "우측 진행자 캠을 가리지 않고 좌측 64% 영역에 챕터·자막·데이터 카드를 배치합니다.",
    zones: [
      {
        id: "top",
        zone: "top",
        label: "좌상단 챕터 바",
        x: 0.04,
        y: 0.05,
        width: 0.6,
        height: 0.09,
      },
      {
        id: "side",
        zone: "side",
        label: "좌측 핵심 도표·카드",
        x: 0.04,
        y: 0.17,
        width: 0.6,
        height: 0.56,
      },
      {
        id: "lower",
        zone: "lower",
        label: "좌측 하단 자막",
        x: 0.04,
        y: 0.78,
        width: 0.62,
        height: 0.16,
      },
    ],
    speakerMasks: [
      {
        id: "cam",
        label: "우측 진행자 캠",
        x: 0.69,
        y: 0.14,
        width: 0.27,
        height: 0.72,
      },
    ],
  },
};

export function defaultZoneForKind(kind: LiveProposalKind): LiveOverlayZone {
  if (kind === "chapter") return "top";
  if (kind === "topic-card" || kind === "data-card") return "side";
  return "lower";
}

function clampText(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/**
 * Parse pasted YouTube Live Chat or audience Q&A lines into structured messages.
 * Supports:
 * - "작성자: 질문 내용"
 * - "[작성자] 질문 내용"
 * - Plain single-line questions
 */
export function parseYouTubeChatLines(
  raw: string,
): Array<{ author?: string; text: string; quote: string }> {
  const lines = raw
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  const items: Array<{ author?: string; text: string; quote: string }> = [];
  for (const line of lines.slice(0, 20)) {
    const bracketMatch = /^\[([^\]]{1,60})\]\s*(.+)$/.exec(line);
    if (bracketMatch?.[1] && bracketMatch[2]) {
      items.push({
        author: clampText(bracketMatch[1], LIVE_PROPOSAL_MAX_AUTHOR),
        text: clampText(bracketMatch[2], LIVE_PROPOSAL_MAX_HEADLINE),
        quote: clampText(line, 240),
      });
      continue;
    }
    const colonMatch = /^([^:：]{1,40})[:：]\s*(.+)$/.exec(line);
    if (colonMatch?.[1] && colonMatch[2]) {
      items.push({
        author: clampText(colonMatch[1], LIVE_PROPOSAL_MAX_AUTHOR),
        text: clampText(colonMatch[2], LIVE_PROPOSAL_MAX_HEADLINE),
        quote: clampText(line, 240),
      });
      continue;
    }
    items.push({
      text: clampText(line, LIVE_PROPOSAL_MAX_HEADLINE),
      quote: clampText(line, 240),
    });
  }
  return items;
}

/**
 * Deterministic instant extractor turning unstructured feed text into structured
 * live broadcast proposals without requiring an external LLM key.
 */
export function generateLocalLiveProposals(
  feed: LiveFeedEvent,
  makeId: () => string,
  nowIso: string,
): LiveProposal[] {
  const out: LiveProposal[] = [];

  // 1. Live note -> single immediate lower-third or topic card
  if (feed.category === "live_note") {
    const lines = feed.rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const headline = clampText(
      lines[0] ?? feed.rawText,
      LIVE_PROPOSAL_MAX_HEADLINE,
    );
    const subtext = clampText(
      lines.slice(1).join(" · "),
      LIVE_PROPOSAL_MAX_SUBTEXT,
    );
    out.push({
      id: makeId(),
      feedId: feed.id,
      kind: "lower-third",
      status: "pending",
      zone: "lower",
      title: clampText(headline, 48),
      headline,
      subtext,
      badge: "LIVE",
      sourceQuote: clampText(feed.rawText, 240),
      createdAt: nowIso,
    });
    return out;
  }

  // 2. Audience Q&A / YouTube live chat -> one Q&A card per parsed line
  if (feed.category === "qa") {
    const parsed = parseYouTubeChatLines(feed.rawText);
    for (const entry of parsed) {
      const author = entry.author ?? feed.author;
      out.push({
        id: makeId(),
        feedId: feed.id,
        kind: "qa-card",
        status: "pending",
        zone: "lower",
        title: author ? `Q&A · ${clampText(author, 32)}` : "시청자 질문",
        headline: entry.text,
        subtext: author ? `${author} 님의 질문` : "유튜브 라이브 질문",
        author,
        badge: "Q&A",
        sourceQuote: entry.quote,
        createdAt: nowIso,
      });
    }
    return out;
  }

  // 3. Structured or semi-structured data feed (JSON or key:value / CSV lines)
  if (feed.category === "data_feed") {
    const trimmed = feed.rawText.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        const rows = Array.isArray(parsed) ? parsed : [parsed];
        for (const row of rows.slice(0, 10)) {
          if (row && typeof row === "object" && !Array.isArray(row)) {
            const entries = Object.entries(row as Record<string, unknown>)
              .filter(
                ([, value]) =>
                  typeof value === "string" ||
                  typeof value === "number" ||
                  typeof value === "boolean",
              )
              .slice(0, 6);
            if (!entries.length) continue;
            const first = entries[0];
            const rest = entries
              .slice(1)
              .map(([k, v]) => `${k}: ${String(v)}`)
              .join(" · ");
            const headline = first
              ? clampText(
                  `${first[0]} · ${String(first[1])}`,
                  LIVE_PROPOSAL_MAX_HEADLINE,
                )
              : "실시간 데이터";
            out.push({
              id: makeId(),
              feedId: feed.id,
              kind: "data-card",
              status: "pending",
              zone: "side",
              title: clampText(feed.sourceLabel || headline, 48),
              headline,
              subtext: clampText(rest, LIVE_PROPOSAL_MAX_SUBTEXT),
              badge: "DATA",
              sourceQuote: clampText(JSON.stringify(row), 240),
              createdAt: nowIso,
            });
          }
        }
        if (out.length) return out;
      } catch {
        // Fall through to line-based key:value parsing for malformed JSON fragments.
      }
    }
    const lines = trimmed
      .split(/\r?\n+/)
      .map((l) => l.trim())
      .filter(Boolean);
    const pairs = lines
      .map((line) => {
        const match = /^([^:=,|]{1,50})\s*[:=|,]\s*(.+)$/.exec(line);
        return match?.[1] && match[2]
          ? { key: match[1].trim(), value: match[2].trim(), raw: line }
          : null;
      })
      .filter((x): x is { key: string; value: string; raw: string } => !!x);
    if (pairs.length >= 2) {
      const headline = clampText(
        feed.sourceLabel || `${pairs[0]?.key ?? "핵심 수치"} 비교`,
        LIVE_PROPOSAL_MAX_HEADLINE,
      );
      const subtext = clampText(
        pairs.map((p) => `${p.key} ${p.value}`).join("  |  "),
        LIVE_PROPOSAL_MAX_SUBTEXT,
      );
      out.push({
        id: makeId(),
        feedId: feed.id,
        kind: "data-card",
        status: "pending",
        zone: "side",
        title: clampText(headline, 48),
        headline,
        subtext,
        badge: "DATA",
        sourceQuote: clampText(lines.slice(0, 3).join(" / "), 240),
        createdAt: nowIso,
      });
      return out;
    }
    for (const line of lines.slice(0, 8)) {
      out.push({
        id: makeId(),
        feedId: feed.id,
        kind: "data-card",
        status: "pending",
        zone: "side",
        title: clampText(feed.sourceLabel || "데이터 요약", 48),
        headline: clampText(line, LIVE_PROPOSAL_MAX_HEADLINE),
        subtext: feed.sourceLabel ?? "",
        badge: "DATA",
        sourceQuote: clampText(line, 240),
        createdAt: nowIso,
      });
    }
    return out;
  }

  // 4. Script / editorial material -> extract chapters, speaker intros, quotes, and topic cards
  const blocks = feed.rawText
    .split(/\r?\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);
  const chunks =
    blocks.length > 1
      ? blocks
      : feed.rawText
          .split(/\r?\n+/)
          .map((l) => l.trim())
          .filter(Boolean);

  for (const chunk of chunks.slice(0, 12)) {
    const clean = chunk.replace(/^[-*•]\s*/, "").trim();
    if (!clean) continue;

    // Markdown heading or explicit chapter marker -> Chapter bar
    const headingMatch = /^(?:#{1,3}\s+|\[(?:챕터|주제|파트)\]\s*)(.+)$/.exec(
      clean,
    );
    if (headingMatch?.[1]) {
      const headline = clampText(headingMatch[1], LIVE_PROPOSAL_MAX_HEADLINE);
      out.push({
        id: makeId(),
        feedId: feed.id,
        kind: "chapter",
        status: "pending",
        zone: "top",
        title: `챕터 · ${clampText(headline, 36)}`,
        headline,
        subtext: feed.sourceLabel ?? "",
        badge: "CHAPTER",
        sourceQuote: clampText(clean, 240),
        createdAt: nowIso,
      });
      continue;
    }

    // Speaker / guest intro pattern ("게스트: 김민서 (물리학자)" or "출연: ...")
    const speakerMatch =
      /^(?:출연|게스트|진행|MC|패널|인터뷰)[:：]\s*([^(\n/|-]{1,40})(?:[/(|-]\s*([^)\n]+)\)?)?/.exec(
        clean,
      );
    if (speakerMatch?.[1]) {
      const name = clampText(speakerMatch[1], LIVE_PROPOSAL_MAX_HEADLINE);
      const role = clampText(speakerMatch[2] ?? "", LIVE_PROPOSAL_MAX_SUBTEXT);
      out.push({
        id: makeId(),
        feedId: feed.id,
        kind: "lower-third",
        status: "pending",
        zone: "lower",
        title: `출연자 · ${name}`,
        headline: name,
        subtext: role,
        badge: "GUEST",
        sourceQuote: clampText(clean, 240),
        createdAt: nowIso,
      });
      continue;
    }

    // Quoted statement ("..." or “...”) -> Quote card
    const quoteMatch = /^[“"'](.+?)[”"'](?:\s*[-—–]\s*(.+))?$/.exec(clean);
    if (quoteMatch?.[1]) {
      out.push({
        id: makeId(),
        feedId: feed.id,
        kind: "quote",
        status: "pending",
        zone: "lower",
        title: "핵심 인용",
        headline: clampText(quoteMatch[1], LIVE_PROPOSAL_MAX_HEADLINE),
        subtext: clampText(quoteMatch[2] ?? "", LIVE_PROPOSAL_MAX_SUBTEXT),
        badge: "QUOTE",
        sourceQuote: clampText(clean, 240),
        createdAt: nowIso,
      });
      continue;
    }

    // Multi-line or title:body chunk -> Topic summary card or lower-third
    const lines = clean
      .split(/\r?\n/)
      .map((l) => l.replace(/^[-*•]\s*/, "").trim())
      .filter(Boolean);
    const hasNumericComparison =
      /\d+(?:\.\d+)?\s*(?:%|배|원|명|억|조|km|m|℃|GB|TB|초|분)/.test(clean);
    const firstLine = lines[0] ?? clean;
    const splitColon = /^([^:：]{2,42})[:：]\s*(.+)$/.exec(firstLine);
    const headline = clampText(
      splitColon?.[1] ?? firstLine,
      LIVE_PROPOSAL_MAX_HEADLINE,
    );
    const subtext = clampText(
      splitColon?.[2]
        ? [splitColon[2], ...lines.slice(1)].join(" · ")
        : lines.slice(1).join(" · "),
      LIVE_PROPOSAL_MAX_SUBTEXT,
    );
    const kind: LiveProposalKind = hasNumericComparison
      ? "data-card"
      : subtext.length > 0
        ? "topic-card"
        : "lower-third";
    out.push({
      id: makeId(),
      feedId: feed.id,
      kind,
      status: "pending",
      zone: defaultZoneForKind(kind),
      title: clampText(headline, 48),
      headline,
      subtext,
      badge:
        kind === "data-card" ? "DATA" : kind === "topic-card" ? "KEY" : "LIVE",
      sourceQuote: clampText(clean, 240),
      createdAt: nowIso,
    });
  }

  return out;
}

/** Convert server AI cuesheet draft results into Confirm Inbox proposals. */
export function cueDraftToLiveProposals(
  draft: CueDraftResult,
  feedId: string,
  templates: readonly CueDraftTemplate[],
  makeId: () => string,
  nowIso: string,
): LiveProposal[] {
  const byId = new Map(templates.map((t) => [t.id, t]));
  const out: LiveProposal[] = [];
  for (const section of draft.sections) {
    for (const item of section.items) {
      const template = byId.get(item.templateId);
      const texts = item.inputs
        .map((input) => input.text.trim())
        .filter(Boolean);
      const headline = clampText(
        texts[0] ?? section.title,
        LIVE_PROPOSAL_MAX_HEADLINE,
      );
      const subtext = clampText(
        texts.slice(1).join(" · ") || section.notes,
        LIVE_PROPOSAL_MAX_SUBTEXT,
      );
      const kind: LiveProposalKind =
        template?.kind === "html" ? "topic-card" : "lower-third";
      out.push({
        id: makeId(),
        feedId,
        kind,
        status: "pending",
        zone: defaultZoneForKind(kind),
        title: clampText(template?.title || section.title, 48),
        headline,
        subtext,
        badge: template?.kind === "html" ? "HTML" : "CG",
        sourceQuote: clampText(item.sourceQuote, 240),
        templateId: item.templateId,
        templateKind: template?.kind,
        inputs: item.inputs,
        createdAt: nowIso,
      });
    }
  }
  return out;
}

/** Build a structured prompt for external AI / WebCG MCP agents with camera-safe grid coordinates. */
export function buildLiveStudioMcpPrompt(options: {
  cameraPreset: LiveCameraPreset;
  styleTheme: LiveStyleTheme;
  styleBrief: string;
  feeds: readonly LiveFeedEvent[];
  templates?: readonly { id: string; title: string; kind: string }[];
}): string {
  const spec = LIVE_CAMERA_PRESETS[options.cameraPreset];
  const zoneLines = spec.zones.map(
    (z) =>
      `- ${z.label} (${z.zone}): x=${Math.round(z.x * 1920)}px, y=${Math.round(z.y * 1080)}px, width=${Math.round(z.width * 1920)}px, height=${Math.round(z.height * 1080)}px`,
  );
  const maskLines = spec.speakerMasks.map(
    (m) =>
      `- ${m.label} (가림 금지): x=${Math.round(m.x * 1920)}..${Math.round((m.x + m.width) * 1920)}px, y=${Math.round(m.y * 1080)}..${Math.round((m.y + m.height) * 1080)}px`,
  );
  const feedText = options.feeds
    .slice(0, 12)
    .map(
      (f, i) =>
        `[${i + 1}] (${f.category}${f.author ? ` / ${f.author}` : ""}) ${f.rawText}`,
    )
    .join("\n\n");
  const templateList = options.templates?.length
    ? `\n사용 가능한 게시 그래픽:\n${options.templates.map((t) => `- ${t.title} (${t.kind}, id=${t.id})`).join("\n")}\n`
    : "";

  return [
    "WebCg-k 라이브 퀵 스튜디오용 방송 자막 제안을 JSON으로 생성해 주세요.",
    "WebCG MCP가 연결되어 있다면 이 안전 영역 좌표로 HTML/네이티브 그래픽을 제작·검수해도 됩니다.",
    "",
    `[카메라 구도: ${spec.name} (1920x1080)]`,
    ...zoneLines,
    "",
    "[출연자 얼굴·인물 보호 영역 (그래픽 배치 금지)]",
    ...maskLines,
    "",
    `[채널 비주얼 톤: ${options.styleTheme}]`,
    options.styleBrief.trim()
      ? `추가 스타일 지시: ${options.styleBrief.trim()}`
      : "추가 스타일 지시: 방송 가독성이 높은 깔끔한 한국어 자막",
    templateList,
    "[입력 데이터 피드]",
    feedText ||
      "(아직 입력된 피드가 없습니다. 방송 대본이나 Q&A를 여기에 붙여넣으세요.)",
    "",
    "[응답 JSON 형식 (라이브 퀵 스튜디오에 바로 가져오기 가능)]",
    JSON.stringify(
      {
        proposals: [
          {
            kind: "lower-third | chapter | topic-card | qa-card | quote | data-card",
            zone: "lower | side | top",
            title: "짧은 관리용 제목",
            headline: "화면에 크게 보일 핵심 문구",
            subtext: "보조 설명 또는 출처/직함",
            author: "Q&A 작성자 (선택)",
            badge: "LIVE | Q&A | DATA | CHAPTER",
          },
        ],
      },
      null,
      2,
    ),
  ].join("\n");
}

/* -------------------------------------------------------------------------- */
/* Phase 2: Direct OBS Transparent Output Relay & Real-Time Live Connectors   */
/* -------------------------------------------------------------------------- */

export const liveOutputActionSchema = z.enum(["idle", "take", "out", "cut"]);
export type LiveOutputAction = z.infer<typeof liveOutputActionSchema>;

export const liveOutputChannelIdSchema = z
  .string()
  .regex(/^[a-f0-9]{16,64}$/, "invalid_channel_id");

export const liveOutputReadKeySchema = z
  .string()
  .regex(/^[a-f0-9]{32,128}$/, "invalid_read_key");

/** Minimal, XSS-safe plain-text card payload rendered on transparent OBS output. */
export const liveOutputCardSchema = z.strictObject({
  id: safeId,
  kind: liveProposalKindSchema,
  zone: liveOverlayZoneSchema,
  headline: z.string().trim().min(1).max(LIVE_PROPOSAL_MAX_HEADLINE),
  subtext: z.string().trim().max(LIVE_PROPOSAL_MAX_SUBTEXT).default(""),
  author: z.string().trim().max(LIVE_PROPOSAL_MAX_AUTHOR).optional(),
  badge: z.string().trim().max(40).optional(),
});
export type LiveOutputCard = z.infer<typeof liveOutputCardSchema>;

export const liveOutputPublishSchema = z.strictObject({
  cameraPreset: liveCameraPresetSchema,
  styleTheme: liveStyleThemeSchema,
  action: liveOutputActionSchema,
  card: liveOutputCardSchema.nullable(),
});
export type LiveOutputPublish = z.infer<typeof liveOutputPublishSchema>;

export const liveOutputStateSchema = z.strictObject({
  channelId: liveOutputChannelIdSchema,
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  cameraPreset: liveCameraPresetSchema,
  styleTheme: liveStyleThemeSchema,
  action: liveOutputActionSchema,
  card: liveOutputCardSchema.nullable(),
  updatedAt: z.string().min(1).max(64),
});
export type LiveOutputState = z.infer<typeof liveOutputStateSchema>;

export const liveOutputChannelReceiptSchema = z.strictObject({
  channelId: liveOutputChannelIdSchema,
  readKey: liveOutputReadKeySchema,
  expiresAt: z.string().min(1).max(64),
});
export type LiveOutputChannelReceipt = z.infer<
  typeof liveOutputChannelReceiptSchema
>;

type WhatwgUrlLike = {
  protocol: string;
  hostname: string;
  pathname: string;
  username: string;
  password: string;
  hash: string;
  search: string;
  href: string;
  searchParams: {
    get(name: string): string | null;
    set(name: string, value: string): void;
  };
};

function parseWhatwgUrl(input: string, base?: string): WhatwgUrlLike {
  const UrlCtor = (
    globalThis as {
      URL?: new (url: string, base?: string) => WhatwgUrlLike;
    }
  ).URL;
  if (!UrlCtor) throw Error("URL API unavailable");
  return base === undefined ? new UrlCtor(input) : new UrlCtor(input, base);
}

/**
 * Build a validated OBS Browser Source URL for Live Quick Studio transparent output.
 * Security: readKey is strictly placed in the URL #fragment so it is never sent to
 * HTTP access logs or Referer headers.
 */
export function buildLiveStudioOutputUrl(
  base: string,
  origin: string,
  channelId: string,
  options: { key?: string; local?: boolean },
): string {
  const validChannel = liveOutputChannelIdSchema.parse(channelId);
  const url = parseWhatwgUrl(base, origin);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  ) {
    throw Error("출력 창 주소 설정을 확인하세요.");
  }
  url.searchParams.set("output", "live-studio");
  url.searchParams.set("channel", validChannel);
  if (options.key) {
    const validKey = liveOutputReadKeySchema.parse(options.key);
    url.hash = `key=${validKey}`;
  } else if (options.local) {
    url.hash = "local=1";
  } else {
    throw Error("출력 키 또는 로컬 모드가 필요합니다.");
  }
  return url.href;
}

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_ALLOWED_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "youtu.be",
]);

/**
 * Strictly extract an 11-character YouTube Video ID from a raw ID or YouTube URL.
 * Rejects non-YouTube domains to prevent SSRF or accidental credential leakage.
 */
export function parseYouTubeVideoId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (YOUTUBE_VIDEO_ID_RE.test(trimmed)) return trimmed;
  let url: WhatwgUrlLike;
  try {
    url = parseWhatwgUrl(trimmed);
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(url.protocol)) return null;
  const host = url.hostname.toLowerCase();
  if (!YOUTUBE_ALLOWED_HOSTS.has(host)) return null;
  if (host === "youtu.be") {
    const seg = url.pathname.replace(/^\/+/, "").split("/")[0] ?? "";
    return YOUTUBE_VIDEO_ID_RE.test(seg) ? seg : null;
  }
  const v = url.searchParams.get("v");
  if (v && YOUTUBE_VIDEO_ID_RE.test(v)) return v;
  const pathMatch =
    /^\/(?:live|embed|shorts)\/([A-Za-z0-9_-]{11})(?:\/|$)/.exec(url.pathname);
  return pathMatch?.[1] ?? null;
}

export const youtubeLiveMessageSchema = z.strictObject({
  id: z.string().trim().min(1).max(160),
  author: z.string().trim().min(1).max(LIVE_PROPOSAL_MAX_AUTHOR),
  text: z.string().trim().min(1).max(500),
  publishedAt: z.string().trim().min(1).max(64),
  isSuperChat: z.boolean().default(false),
  amountDisplay: z.string().trim().max(40).optional(),
});
export type YouTubeLiveMessage = z.infer<typeof youtubeLiveMessageSchema>;

/** Heuristic check to detect viewer questions from Korean/English live chat. */
export function isYouTubeQuestion(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  if (/[?？]/.test(clean)) return true;
  if (
    /(?:질문|궁금|인가요|할까요|나요$|까요$|어떻게|왜\s|무엇|알려주|설명해)/.test(
      clean,
    )
  ) {
    return true;
  }
  if (/^(?:what|why|how|when|where|who|could|would|can)\b/i.test(clean)) {
    return true;
  }
  return false;
}

/**
 * Convert validated YouTube Live Chat messages into pending Confirm Inbox proposals.
 * Never bypasses Human-in-the-Loop Confirm Gate.
 */
export function youtubeMessagesToLiveProposals(
  messages: readonly YouTubeLiveMessage[],
  options: { questionsOnly: boolean; superChatFirst: boolean },
  makeId: () => string,
  nowIso: string,
): LiveProposal[] {
  const filtered = messages.filter(
    (msg) =>
      msg.isSuperChat || !options.questionsOnly || isYouTubeQuestion(msg.text),
  );
  const ordered = options.superChatFirst
    ? [
        ...filtered.filter((m) => m.isSuperChat),
        ...filtered.filter((m) => !m.isSuperChat),
      ]
    : filtered;

  return ordered.slice(0, 20).map((msg) => {
    const headline = clampText(msg.text, LIVE_PROPOSAL_MAX_HEADLINE);
    const subtext = msg.isSuperChat
      ? clampText(
          `${msg.author}${msg.amountDisplay ? ` · ${msg.amountDisplay}` : ""} 슈퍼챗`,
          LIVE_PROPOSAL_MAX_SUBTEXT,
        )
      : clampText(
          `${msg.author} · 유튜브 라이브 채팅`,
          LIVE_PROPOSAL_MAX_SUBTEXT,
        );
    return {
      id: makeId(),
      feedId: `yt:${msg.id}`,
      kind: "qa-card",
      status: "pending",
      zone: "lower",
      title: msg.isSuperChat
        ? `슈퍼챗 · ${clampText(msg.author, 32)}`
        : `Q&A · ${clampText(msg.author, 32)}`,
      headline,
      subtext,
      author: clampText(msg.author, LIVE_PROPOSAL_MAX_AUTHOR),
      badge: msg.isSuperChat ? "SUPERCHAT" : "Q&A",
      sourceQuote: clampText(`[${msg.author}] ${msg.text}`, 240),
      createdAt: nowIso,
    };
  });
}
