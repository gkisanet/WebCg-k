import { z } from "zod";
import type { CueDraftResult, CueDraftTemplate } from "./ai-cuesheet";
import { gridDocumentSchema, htmlDocumentSchema } from "./catalog-resources";

export type LiveHtmlDocument = z.infer<typeof htmlDocumentSchema>;

export const LIVE_HTML_MAX_HTML = 60_000;
export const LIVE_HTML_MAX_CSS = 40_000;
export const LIVE_HTML_MAX_JS = 40_000;
export const LIVE_HTML_MAX_TOTAL = 120_000;

export const liveHtmlMotionStyleSchema = z.enum([
  "kinetic-wipe",
  "glass-pulse",
  "editorial-reveal",
  "data-bar",
]);
export type LiveHtmlMotionStyle = z.infer<typeof liveHtmlMotionStyleSchema>;

export const liveHtmlSourceSchema = z.enum(["synthesized", "server-ai", "mcp"]);
export type LiveHtmlSource = z.infer<typeof liveHtmlSourceSchema>;

const FORBIDDEN_HTML_TAGS_RE =
  /<\s*(?:script|iframe|object|embed|link|meta|base|form)\b/i;
const FORBIDDEN_EVENT_ATTR_RE = /\bon[a-z]{2,24}\s*=/i;
const FORBIDDEN_EXTERNAL_CSS_RE = /@import\b|url\(\s*["']?(?!data:)[^\s"')]/i;
const FORBIDDEN_EXTERNAL_IMG_RE =
  /<\s*img\b[^>]*\bsrc\s*=\s*["']?(?!data:image\/)/i;

/**
 * Security guard for dynamic AI/MCP HTML graphics before saving or relaying to OBS.
 * Enforces strict size caps and rejects external network fetches, embedded frames,
 * or inline event handlers. Execution itself always runs inside an opaque-origin
 * sandbox="allow-scripts" iframe (@webcg/scene/html-runtime).
 */
export function findLiveHtmlSecurityIssue(doc: {
  html: string;
  css: string;
  js: string;
}): string | null {
  if (!doc.html.trim()) return "HTML 본문이 비어 있습니다.";
  if (doc.html.length > LIVE_HTML_MAX_HTML)
    return "HTML 크기가 허용 한도(60KB)를 초과했습니다.";
  if (doc.css.length > LIVE_HTML_MAX_CSS)
    return "CSS 크기가 허용 한도(40KB)를 초과했습니다.";
  if (doc.js.length > LIVE_HTML_MAX_JS)
    return "JS 크기가 허용 한도(40KB)를 초과했습니다.";
  if (doc.html.length + doc.css.length + doc.js.length > LIVE_HTML_MAX_TOTAL)
    return "HTML 그래픽 전체 코드 크기가 120KB를 초과했습니다.";
  if (FORBIDDEN_HTML_TAGS_RE.test(doc.html))
    return "보안상 HTML에 script·iframe·object·embed·link·form 태그는 포함할 수 없습니다.";
  if (FORBIDDEN_EVENT_ATTR_RE.test(doc.html))
    return "HTML 인라인 이벤트 속성(on*=) 대신 JS 모듈 훅을 사용하세요.";
  if (FORBIDDEN_EXTERNAL_CSS_RE.test(doc.css))
    return "CSS에서 외부 URL 또는 @import는 허용되지 않습니다.";
  if (FORBIDDEN_EXTERNAL_IMG_RE.test(doc.html))
    return "HTML 이미지는 내장 data:image/ 형식만 허용됩니다.";
  return null;
}

export const liveHtmlDocumentSchema = htmlDocumentSchema.superRefine(
  (doc, ctx) => {
    const issue = findLiveHtmlSecurityIssue(doc);
    if (issue) {
      ctx.addIssue({ code: "custom", message: issue });
    }
  },
);

export const liveHtmlPatchImportSchema = z
  .strictObject({
    html: z.string().trim().min(1).max(LIVE_HTML_MAX_HTML),
    css: z.string().max(LIVE_HTML_MAX_CSS).default(""),
    js: z.string().max(LIVE_HTML_MAX_JS).default(""),
    note: z.string().trim().max(300).optional(),
  })
  .superRefine((patch, ctx) => {
    const issue = findLiveHtmlSecurityIssue(patch);
    if (issue) ctx.addIssue({ code: "custom", message: issue });
  });
export type LiveHtmlPatchImport = z.infer<typeof liveHtmlPatchImportSchema>;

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
  htmlGraphic: liveHtmlDocumentSchema.optional(),
  htmlStyle: liveHtmlMotionStyleSchema.optional(),
  htmlSource: liveHtmlSourceSchema.optional(),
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

/** Minimal, XSS-safe card payload rendered on transparent OBS output (plain text or sandboxed HTML graphic). */
export const liveOutputCardSchema = z.strictObject({
  id: safeId,
  kind: liveProposalKindSchema,
  zone: liveOverlayZoneSchema,
  headline: z.string().trim().min(1).max(LIVE_PROPOSAL_MAX_HEADLINE),
  subtext: z.string().trim().max(LIVE_PROPOSAL_MAX_SUBTEXT).default(""),
  author: z.string().trim().max(LIVE_PROPOSAL_MAX_AUTHOR).optional(),
  badge: z.string().trim().max(40).optional(),
  htmlGraphic: liveHtmlDocumentSchema.optional(),
  htmlStyle: liveHtmlMotionStyleSchema.optional(),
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

/* -------------------------------------------------------------------------- */
/* Phase 3: AI Dynamic HTML Motion Graphic Loop (Sandboxed WebCG HTML Engine) */
/* -------------------------------------------------------------------------- */

export type LiveHtmlMotionStyleSpec = {
  id: LiveHtmlMotionStyle;
  name: string;
  description: string;
};

export const LIVE_HTML_MOTION_STYLES: Record<
  LiveHtmlMotionStyle,
  LiveHtmlMotionStyleSpec
> = {
  "kinetic-wipe": {
    id: "kinetic-wipe",
    name: "키네틱 와이프",
    description:
      "강렬한 방송 악센트 바와 수평 와이프·텍스트 시차 등장 모션입니다.",
  },
  "glass-pulse": {
    id: "glass-pulse",
    name: "글래스 펄스",
    description:
      "반투명 스튜디오 글래스 플레이트와 미세 광택 스캔 라인 모션입니다.",
  },
  "editorial-reveal": {
    id: "editorial-reveal",
    name: "에디토리얼 리빌",
    description:
      "뉴스·다큐멘터리 톤의 언더라인 드로잉과 세로 마스크 타이포 등장입니다.",
  },
  "data-bar": {
    id: "data-bar",
    name: "데이터 인포 바",
    description:
      "수치·Q&A·핵심 포인트에 특화된 상단 게이지 스윕과 강조 카드 모션입니다.",
  },
};

export function defaultMotionStyleForKind(
  kind: LiveProposalKind,
): LiveHtmlMotionStyle {
  if (kind === "data-card" || kind === "qa-card") return "data-bar";
  if (kind === "quote") return "editorial-reveal";
  if (kind === "chapter") return "glass-pulse";
  return "kinetic-wipe";
}

type ThemePalette = {
  surface: string;
  surfaceAlt: string;
  border: string;
  accent: string;
  accentSoft: string;
  text: string;
  muted: string;
  badgeBg: string;
  badgeText: string;
};

const THEME_PALETTES: Record<LiveStyleTheme, ThemePalette> = {
  "studio-dark": {
    surface: "rgba(11, 18, 30, 0.92)",
    surfaceAlt: "rgba(19, 30, 48, 0.94)",
    border: "rgba(148, 163, 184, 0.34)",
    accent: "#38bdf8",
    accentSoft: "rgba(56, 189, 248, 0.24)",
    text: "#f8fafc",
    muted: "rgba(226, 232, 240, 0.84)",
    badgeBg: "rgba(56, 189, 248, 0.24)",
    badgeText: "#bae6fd",
  },
  "broadcast-clean": {
    surface: "rgba(255, 255, 255, 0.96)",
    surfaceAlt: "rgba(241, 245, 249, 0.96)",
    border: "rgba(15, 23, 42, 0.14)",
    accent: "#2563eb",
    accentSoft: "rgba(37, 99, 235, 0.16)",
    text: "#0f172a",
    muted: "rgba(51, 65, 85, 0.88)",
    badgeBg: "#dbeafe",
    badgeText: "#1d4ed8",
  },
  "vivid-accent": {
    surface:
      "linear-gradient(135deg, rgba(28, 22, 74, 0.95), rgba(86, 26, 128, 0.93))",
    surfaceAlt: "rgba(49, 24, 96, 0.94)",
    border: "rgba(216, 180, 254, 0.38)",
    accent: "#f472b6",
    accentSoft: "rgba(244, 114, 182, 0.24)",
    text: "#fdf4ff",
    muted: "rgba(245, 208, 254, 0.88)",
    badgeBg: "rgba(244, 114, 182, 0.26)",
    badgeText: "#fce7f3",
  },
};

export type SynthesizeLiveHtmlParams = {
  cameraPreset: LiveCameraPreset;
  zone: LiveOverlayZone;
  kind: LiveProposalKind;
  styleTheme: LiveStyleTheme;
  motionStyle?: LiveHtmlMotionStyle;
  headline: string;
  subtext?: string;
  author?: string;
  badge?: string;
  revision?: string;
};

/**
 * 1단계~3단계: 카메라 안전 영역 좌표를 WebCG 공식 HtmlDocument로 합성합니다.
 * - 모든 텍스트는 data-field 바인딩으로 주입되어 HTML 인젝션이 원천 차단됩니다.
 * - WAAPI show/out/settle 훅을 포함해 독립 렌더러(OBS)와 스튜디오 모니터에서 동일하게 동작합니다.
 */
export function synthesizeLiveHtmlDocument(
  params: SynthesizeLiveHtmlParams,
): LiveHtmlDocument {
  const preset = LIVE_CAMERA_PRESETS[params.cameraPreset];
  const zoneSpec =
    preset.zones.find((z) => z.zone === params.zone) ?? preset.zones[0];
  if (!zoneSpec) throw Error("카메라 안전 영역을 찾을 수 없습니다.");

  const motionStyle =
    params.motionStyle ?? defaultMotionStyleForKind(params.kind);
  const palette = THEME_PALETTES[params.styleTheme];
  const alignItems =
    params.zone === "top"
      ? "flex-start"
      : params.zone === "side"
        ? "center"
        : "flex-end";

  // 1단계: 카메라 구도의 1920x1080 정규화 안전 영역을 HtmlDocument 레이아웃 그리드로 고정
  const grid = gridDocumentSchema.parse({
    width: 1920,
    height: 1080,
    safe: 5,
    showSafe: true,
    guide: 0,
    reference: null,
    root: {
      kind: "layout",
      cells: preset.zones.map((z) => ({
        id: z.id,
        name: z.label,
        kind: "area" as const,
        x: z.x,
        y: z.y,
        width: z.width,
        height: z.height,
      })),
    },
  });

  // 2단계: 순수 데이터 바인딩 마크업 (사용자 문자열은 values 객체로만 전달)
  const html = `<section class="cg-stage cg-zone-${params.zone} cg-style-${motionStyle}" data-step="main">
  <article class="cg-plate" aria-label="방송 자막 그래픽">
    <div class="cg-beam" aria-hidden="true"></div>
    <div class="cg-gauge" aria-hidden="true"><span class="cg-gauge-fill"></span></div>
    <div class="cg-body">
      <header class="cg-meta">
        <span class="cg-badge" data-field="badge"></span>
        <span class="cg-author" data-field="author"></span>
      </header>
      <div class="cg-headline-wrap">
        <h1 class="cg-headline" data-field="headline"></h1>
      </div>
      <div class="cg-rule" aria-hidden="true"></div>
      <p class="cg-subtext" data-field="subtext"></p>
    </div>
  </article>
</section>`;

  // 3단계: 영역 크기(1920x1080 픽셀 타깃)에 맞춘 무클리핑 타이포그래피 & 테마 스타일
  const headlineSize =
    params.zone === "top"
      ? "clamp(20px, 28cqh, 34px)"
      : params.zone === "side"
        ? "clamp(24px, 6.2cqw, 38px)"
        : "clamp(26px, 25cqh, 44px)";
  const subtextSize =
    params.zone === "top"
      ? "clamp(14px, 17cqh, 20px)"
      : params.zone === "side"
        ? "clamp(16px, 3.8cqw, 24px)"
        : "clamp(16px, 14cqh, 24px)";

  const css = `:host {
  --surface: ${palette.surface};
  --surface-alt: ${palette.surfaceAlt};
  --border: ${palette.border};
  --accent: ${palette.accent};
  --accent-soft: ${palette.accentSoft};
  --text: ${palette.text};
  --muted: ${palette.muted};
  --badge-bg: ${palette.badgeBg};
  --badge-text: ${palette.badgeText};
  font-family: 'WebCG Preview', sans-serif;
}
* { box-sizing: border-box; }
html, body { margin: 0; width: 100%; height: 100%; background: transparent; }
.cg-stage {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: ${alignItems};
  justify-content: flex-start;
  padding: 6px 12px 12px 6px;
}
.cg-plate {
  position: relative;
  width: 100%;
  max-height: 100%;
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text);
  overflow: hidden;
  box-shadow: 0 6px 14px rgba(2, 6, 23, 0.22);
}
.cg-zone-top .cg-plate {
  border-radius: 10px;
}
.cg-beam {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 8px;
  background: var(--accent);
  transform-origin: center bottom;
}
.cg-gauge {
  display: none;
  width: 100%;
  height: 5px;
  background: var(--accent-soft);
  overflow: hidden;
}
.cg-gauge-fill {
  display: block;
  width: 100%;
  height: 100%;
  background: var(--accent);
  transform-origin: left center;
}
.cg-style-data-bar .cg-gauge {
  display: block;
}
.cg-style-data-bar .cg-beam {
  width: 4px;
}
.cg-style-glass-pulse .cg-plate {
  backdrop-filter: blur(14px);
  border-width: 1.5px;
}
.cg-style-glass-pulse .cg-gauge {
  display: block;
  height: 3px;
}
.cg-style-editorial-reveal .cg-beam {
  display: none;
}
.cg-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 22px 14px 26px;
}
.cg-zone-top .cg-body {
  flex-direction: row;
  align-items: center;
  gap: 14px;
  padding: 12px 18px 12px 22px;
}
.cg-style-editorial-reveal .cg-body {
  padding-left: 22px;
}
.cg-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 0;
}
.cg-meta[hidden] { display: none !important; }
.cg-badge {
  display: inline-flex;
  align-items: center;
  padding: 3px 10px;
  border-radius: 6px;
  background: var(--badge-bg);
  color: var(--badge-text);
  font-size: clamp(12px, 12cqh, 16px);
  font-weight: 800;
  letter-spacing: 0.05em;
  line-height: 1.2;
  white-space: nowrap;
}
.cg-badge:empty { display: none; }
.cg-author {
  font-size: clamp(13px, 13cqh, 18px);
  font-weight: 600;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cg-author:empty { display: none; }
.cg-headline-wrap {
  overflow: hidden;
  min-width: 0;
}
.cg-headline {
  margin: 0;
  font-size: ${headlineSize};
  font-weight: 800;
  line-height: 1.18;
  letter-spacing: -0.02em;
  color: var(--text);
  word-break: keep-all;
}
.cg-rule {
  display: none;
  height: 3px;
  width: 72%;
  border-radius: 999px;
  background: var(--accent);
  transform-origin: left center;
}
.cg-style-editorial-reveal .cg-rule {
  display: block;
}
.cg-zone-top .cg-rule {
  display: none;
}
.cg-subtext {
  margin: 0;
  font-size: ${subtextSize};
  font-weight: 500;
  line-height: 1.32;
  color: var(--muted);
  word-break: keep-all;
}
.cg-subtext:empty { display: none; }`;

  // 4단계: WAAPI 모션 훅 (show IN / out OUT / settle 즉시 / update 메타 정리 / dispose 정리)
  const js = `export default (graphic) => {
  const style = ${JSON.stringify(motionStyle)};
  let ambientLoops = [];

  const stopLoops = () => {
    for (const anim of ambientLoops) {
      try { anim.cancel(); } catch {}
    }
    ambientLoops = [];
  };

  const syncMeta = ({ data }) => {
    for (const { root } of graphic.targets) {
      const meta = root.querySelector('.cg-meta');
      if (meta) {
        const hasBadge = typeof data.badge === 'string' && data.badge.trim().length > 0;
        const hasAuthor = typeof data.author === 'string' && data.author.trim().length > 0;
        meta.hidden = !hasBadge && !hasAuthor;
      }
    }
  };

  const waitAnim = (anim, signal) => new Promise((resolve) => {
    if (!anim) return resolve();
    if (signal?.aborted) { try { anim.cancel(); } catch {} return resolve(); }
    const onAbort = () => { try { anim.cancel(); } catch {} resolve(); };
    signal?.addEventListener('abort', onAbort, { once: true });
    anim.finished.then(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }).catch(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    });
  });

  const settle = (ctx) => {
    stopLoops();
    syncMeta(ctx);
    for (const { root } of graphic.targets) {
      for (const el of root.querySelectorAll('.cg-plate,.cg-beam,.cg-gauge-fill,.cg-headline,.cg-subtext,.cg-rule')) {
        for (const a of el.getAnimations()) a.cancel();
        el.style.opacity = '';
        el.style.transform = '';
        el.style.clipPath = '';
      }
    }
  };

  const show = async (ctx) => {
    settle(ctx);
    const { signal } = ctx;
    const jobs = [];
    for (const { root } of graphic.targets) {
      const plate = root.querySelector('.cg-plate');
      const beam = root.querySelector('.cg-beam');
      const gauge = root.querySelector('.cg-gauge-fill');
      const headline = root.querySelector('.cg-headline');
      const subtext = root.querySelector('.cg-subtext');
      const rule = root.querySelector('.cg-rule');

      if (style === 'editorial-reveal') {
        if (plate) jobs.push(waitAnim(plate.animate([
          { opacity: 0, transform: 'translateY(16px)' },
          { opacity: 1, transform: 'translateY(0)' }
        ], { duration: 360, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both' }), signal));
        if (headline) jobs.push(waitAnim(headline.animate([
          { clipPath: 'inset(0 0 100% 0)', transform: 'translateY(10px)' },
          { clipPath: 'inset(0 0 0% 0)', transform: 'translateY(0)' }
        ], { duration: 420, delay: 90, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both' }), signal));
        if (rule) jobs.push(waitAnim(rule.animate([
          { transform: 'scaleX(0)' },
          { transform: 'scaleX(1)' }
        ], { duration: 440, delay: 140, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }), signal));
      } else if (style === 'data-bar') {
        if (plate) jobs.push(waitAnim(plate.animate([
          { opacity: 0, transform: 'translateX(-20px)' },
          { opacity: 1, transform: 'translateX(0)' }
        ], { duration: 320, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }), signal));
        if (gauge) jobs.push(waitAnim(gauge.animate([
          { transform: 'scaleX(0)' },
          { transform: 'scaleX(1)' }
        ], { duration: 520, delay: 80, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both' }), signal));
      } else if (style === 'glass-pulse') {
        if (plate) jobs.push(waitAnim(plate.animate([
          { opacity: 0, transform: 'scale(0.96) translateY(12px)' },
          { opacity: 1, transform: 'scale(1) translateY(0)' }
        ], { duration: 380, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }), signal));
        if (gauge) {
          const loop = gauge.animate([
            { opacity: 0.65, transform: 'scaleX(0.35)' },
            { opacity: 1, transform: 'scaleX(1)' },
            { opacity: 0.65, transform: 'scaleX(0.35)' }
          ], { duration: 3200, iterations: Infinity, easing: 'ease-in-out' });
          ambientLoops.push(loop);
        }
      } else {
        if (plate) jobs.push(waitAnim(plate.animate([
          { opacity: 0, clipPath: 'inset(0 100% 0 0)' },
          { opacity: 1, clipPath: 'inset(0 0% 0 0)' }
        ], { duration: 380, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both' }), signal));
        if (beam) jobs.push(waitAnim(beam.animate([
          { transform: 'scaleY(0)' },
          { transform: 'scaleY(1)' }
        ], { duration: 300, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'both' }), signal));
        if (headline) jobs.push(waitAnim(headline.animate([
          { opacity: 0, transform: 'translateX(-14px)' },
          { opacity: 1, transform: 'translateX(0)' }
        ], { duration: 340, delay: 110, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'both' }), signal));
      }
      if (subtext) jobs.push(waitAnim(subtext.animate([
        { opacity: 0, transform: 'translateY(8px)' },
        { opacity: 1, transform: 'translateY(0)' }
      ], { duration: 320, delay: 150, easing: 'ease-out', fill: 'both' }), signal));
    }
    await Promise.all(jobs);
  };

  const out = async ({ signal }) => {
    stopLoops();
    const jobs = [];
    for (const { root } of graphic.targets) {
      const plate = root.querySelector('.cg-plate');
      if (plate) {
        const frames = style === 'kinetic-wipe'
          ? [{ opacity: 1, clipPath: 'inset(0 0% 0 0)' }, { opacity: 0, clipPath: 'inset(0 0 0 100%)' }]
          : [{ opacity: 1, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(14px)' }];
        jobs.push(waitAnim(plate.animate(frames, {
          duration: 240,
          easing: 'cubic-bezier(0.4, 0, 1, 1)',
          fill: 'forwards',
        }), signal));
      }
    }
    await Promise.all(jobs);
  };

  return {
    prepare: syncMeta,
    settle,
    show,
    update: syncMeta,
    out,
    dispose: stopLoops,
  };
};`;

  const values = {
    badge: clampText(params.badge ?? "", 40),
    author: clampText(params.author ?? "", LIVE_PROPOSAL_MAX_AUTHOR),
    headline: clampText(params.headline, LIVE_PROPOSAL_MAX_HEADLINE),
    subtext: clampText(params.subtext ?? "", LIVE_PROPOSAL_MAX_SUBTEXT),
  };

  return liveHtmlDocumentSchema.parse({
    revision: params.revision ?? `live-html-${Date.now()}`,
    layout: {
      sourceId: `live-preset:${params.cameraPreset}`,
      sourceTitle: `${preset.name} 안전영역`,
      sourceSignature: `${params.cameraPreset}:${zoneSpec.id}:1920x1080`,
      sourceDraft: false,
      grid,
      selectedIds: [zoneSpec.id],
      mode: "separate",
    },
    html,
    css,
    js,
    playoutMotion: { in: true, out: true },
    fields: [
      { id: "badge", key: "badge", label: "배지", type: "text" },
      { id: "author", key: "author", label: "작성자·출처", type: "text" },
      { id: "headline", key: "headline", label: "핵심 문구", type: "text" },
      { id: "subtext", key: "subtext", label: "보조 설명", type: "multiline" },
    ],
    values,
    steps: [{ id: "main", label: "기본 송출" }],
  });
}

/**
 * Apply an external AI/MCP `{ html, css, js }` patch cleanly on top of a
 * camera-aware LiveHtmlDocument, enforcing strict schema & security checks.
 */
export function applyLiveHtmlPatch(
  baseDoc: LiveHtmlDocument,
  rawPatch: unknown,
  nextRevision?: string,
): LiveHtmlDocument {
  const patch = liveHtmlPatchImportSchema.parse(rawPatch);
  return liveHtmlDocumentSchema.parse({
    ...baseDoc,
    revision: nextRevision ?? `live-mcp-${Date.now()}`,
    html: patch.html,
    css: patch.css,
    js: patch.js,
  });
}

/**
 * Build a camera-aware prompt for external AI (Claude / Antigravity / WebCG MCP)
 * to author a custom sandboxed HTML motion graphic matching exact 1920x1080 safe pixels.
 */
export function buildLiveHtmlMcpPrompt(options: {
  cameraPreset: LiveCameraPreset;
  zone: LiveOverlayZone;
  styleTheme: LiveStyleTheme;
  styleBrief: string;
  instruction: string;
  headline: string;
  subtext?: string;
  author?: string;
  badge?: string;
}): string {
  const preset = LIVE_CAMERA_PRESETS[options.cameraPreset];
  const zoneSpec =
    preset.zones.find((z) => z.zone === options.zone) ?? preset.zones[0];
  const pxW = Math.round((zoneSpec?.width ?? 0.88) * 1920);
  const pxH = Math.round((zoneSpec?.height ?? 0.16) * 1080);

  return [
    "당신은 WebCg-k 방송용 HTML 모션 그래픽 디자이너입니다.",
    "아래 카메라 안전 영역 안에서만 렌더링되는 투명 배경(Alpha) 방송 HTML 모션 그래픽을 JSON으로 작성해 주세요.",
    "",
    `[카메라 구도] ${preset.name} (${preset.description})`,
    `[지정 타깃 영역] ${zoneSpec?.label ?? options.zone} — 로컬 크기 ${pxW}×${pxH}px (0,0 기준, 바깥으로 넘치면 잘림)`,
    `[테마] ${options.styleTheme}`,
    options.styleBrief ? `[채널 스타일 브리프] ${options.styleBrief}` : "",
    options.instruction ? `[이번 그래픽 연출 지시] ${options.instruction}` : "",
    "",
    "[바인딩할 데이터 필드 (HTML에 data-field 속성으로 연결)]",
    `- badge: ${options.badge ?? ""}`,
    `- author: ${options.author ?? ""}`,
    `- headline: ${options.headline}`,
    `- subtext: ${options.subtext ?? ""}`,
    "",
    "[필수 런타임·보안 규칙]",
    '1. HTML은 body 내부 프래그먼트만 작성하고 data-field="headline" 등 속성을 사용하세요.',
    "2. 보안상 <script>, <iframe>, <link>, 인라인 on*= 이벤트, 외부 URL/CDN/@import는 절대 금지합니다.",
    "3. 폰트는 로컬 내장 'WebCG Preview', sans-serif 를 사용하고 배경은 transparent 로 유지하세요.",
    "4. JS는 ES 모듈 export default (graphic) => ({ prepare, settle, show, update, out, dispose }) 형태로 WAAPI IN/OUT 모션을 구현하세요.",
    "",
    "[응답 JSON 규격 (코드블록 없이 JSON만 출력)]",
    JSON.stringify(
      {
        html: '<section class="cg"><h1 data-field="headline"></h1><p data-field="subtext"></p></section>',
        css: ":host{font-family:'WebCG Preview',sans-serif;} html,body{margin:0;width:100%;height:100%;background:transparent;} ...",
        js: "export default (graphic) => ({ show: async ({ signal }) => {}, out: async ({ signal }) => {}, settle: () => {} });",
        note: "모션 요약 (선택)",
      },
      null,
      2,
    ),
  ]
    .filter(Boolean)
    .join("\n");
}
