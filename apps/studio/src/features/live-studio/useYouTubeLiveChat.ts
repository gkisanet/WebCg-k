import {
  type LiveProposal,
  parseYouTubeVideoId,
  type YouTubeLiveMessage,
  youtubeLiveMessageSchema,
  youtubeMessagesToLiveProposals,
} from "@webcg/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

export type YouTubeConnectorMode = "youtube-api" | "rehearsal";
export type YouTubeConnectorStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "error";

type RehearsalSeed = {
  author: string;
  text: string;
  isSuperChat?: boolean;
  amountDisplay?: string;
};

const REHEARSAL_WAVES: RehearsalSeed[][] = [
  [
    {
      author: "별빛관측자",
      text: "제임스 웹 망원경은 허블과 달리 왜 태양 반대편 L2 궤도에 있나요?",
    },
    {
      author: "라이브팬",
      text: "오늘 방송 화질이랑 자막 너무 깔끔하네요!",
    },
  ],
  [
    {
      author: "과학후원자",
      text: "금리 인하가 환율에 미치는 영향도 다음 파트에서 짚어주세요!",
      isSuperChat: true,
      amountDisplay: "₩10,000",
    },
    {
      author: "우주공학도",
      text: "극저온 적외선 냉각 장치는 수명이 몇 년 정도인가요?",
    },
  ],
  [
    {
      author: "궁금한시청자",
      text: "외계 행성 대기 성분은 빛의 스펙트럼만으로 어떻게 구분할까요?",
    },
  ],
];

type YouTubeApiVideoResponse = {
  items?: Array<{
    liveStreamingDetails?: {
      activeLiveChatId?: string;
    };
  }>;
  error?: { message?: string };
};

type YouTubeApiChatResponse = {
  nextPageToken?: string;
  pollingIntervalMillis?: number;
  items?: Array<{
    id?: string;
    snippet?: {
      type?: string;
      displayMessage?: string;
      publishedAt?: string;
      superChatDetails?: {
        amountDisplayString?: string;
      };
    };
    authorDetails?: {
      displayName?: string;
    };
  }>;
  error?: { message?: string };
};

/**
 * Real-time YouTube Live Chat polling & zero-key rehearsal stream connector.
 * Security:
 * - Video ID is strictly allow-listed to youtube.com / youtu.be hosts.
 * - API key is held ephemerally in React memory state only (never persisted to storage).
 * - All incoming chat messages enter the AI Confirm Inbox (status="pending"), never ON AIR.
 */
export function useYouTubeLiveChat({
  onProposals,
}: {
  onProposals: (proposals: LiveProposal[]) => void;
}) {
  const [mode, setMode] = useState<YouTubeConnectorMode>("rehearsal");
  const [status, setStatus] = useState<YouTubeConnectorStatus>("idle");
  const [videoInput, setVideoInput] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [questionsOnly, setQuestionsOnly] = useState(true);
  const [superChatFirst, setSuperChatFirst] = useState(true);
  const [receivedCount, setReceivedCount] = useState(0);
  const [error, setError] = useState("");

  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const onProposalsRef = useRef(onProposals);
  onProposalsRef.current = onProposals;
  const optionsRef = useRef({ questionsOnly, superChatFirst });
  optionsRef.current = { questionsOnly, superChatFirst };

  const stop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    clearTimeout(timerRef.current);
    timerRef.current = undefined;
    setStatus("idle");
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      clearTimeout(timerRef.current);
    };
  }, []);

  const ingestMessages = useCallback((rawMessages: YouTubeLiveMessage[]) => {
    const fresh: YouTubeLiveMessage[] = [];
    for (const msg of rawMessages) {
      if (seenIdsRef.current.has(msg.id)) continue;
      seenIdsRef.current.add(msg.id);
      if (seenIdsRef.current.size > 2000) {
        const first = seenIdsRef.current.values().next().value;
        if (first) seenIdsRef.current.delete(first);
      }
      fresh.push(msg);
    }
    if (!fresh.length) return;
    const proposals = youtubeMessagesToLiveProposals(
      fresh,
      optionsRef.current,
      () => crypto.randomUUID(),
      new Date().toISOString(),
    );
    if (proposals.length > 0) {
      setReceivedCount((count) => count + proposals.length);
      onProposalsRef.current(proposals);
    }
  }, []);

  const start = useCallback(async () => {
    stop();
    setError("");

    // Mode A: Zero-key live chat rehearsal stream (for studio rehearsal & automated E2E)
    if (mode === "rehearsal") {
      setStatus("connected");
      let waveIdx = 0;
      const emitWave = () => {
        const wave = REHEARSAL_WAVES[waveIdx % REHEARSAL_WAVES.length] ?? [];
        waveIdx += 1;
        const nowIso = new Date().toISOString();
        const messages = wave
          .map((seed, idx) =>
            youtubeLiveMessageSchema.safeParse({
              id: `sim-${Date.now()}-${waveIdx}-${idx}`,
              author: seed.author,
              text: seed.text,
              publishedAt: nowIso,
              isSuperChat: Boolean(seed.isSuperChat),
              amountDisplay: seed.amountDisplay,
            }),
          )
          .filter((r) => r.success)
          .map((r) => r.data);
        ingestMessages(messages);
        if (waveIdx < REHEARSAL_WAVES.length) {
          timerRef.current = setTimeout(emitWave, 3500);
        }
      };
      emitWave();
      return;
    }

    // Mode B: Real YouTube Data API v3 live chat polling
    const videoId = parseYouTubeVideoId(videoInput);
    if (!videoId) {
      setStatus("error");
      setError("올바른 YouTube 라이브 URL 또는 11자리 영상 ID를 입력하세요.");
      return;
    }
    const cleanKey = apiKey.trim();
    if (cleanKey.length < 20) {
      setStatus("error");
      setError("YouTube Data API v3 키를 입력해 주세요.");
      return;
    }

    const abort = new AbortController();
    abortRef.current = abort;
    setStatus("connecting");

    try {
      // 1단계: 영상 ID로부터 현재 활성화된 activeLiveChatId를 조회합니다.
      const videoUrl = new URL("https://www.googleapis.com/youtube/v3/videos");
      videoUrl.searchParams.set("part", "liveStreamingDetails");
      videoUrl.searchParams.set("id", videoId);
      videoUrl.searchParams.set("key", cleanKey);

      const videoRes = await fetch(videoUrl.toString(), {
        credentials: "omit",
        cache: "no-store",
        signal: abort.signal,
      });
      const videoJson = (await videoRes.json()) as YouTubeApiVideoResponse;
      if (!videoRes.ok) {
        throw new Error(
          videoJson.error?.message ||
            "YouTube 영상 정보를 불러오지 못했습니다.",
        );
      }
      const liveChatId =
        videoJson.items?.[0]?.liveStreamingDetails?.activeLiveChatId;
      if (!liveChatId) {
        throw new Error(
          "현재 활성화된 라이브 채팅을 찾을 수 없습니다. 방송 중 상태인지 확인하세요.",
        );
      }

      if (abort.signal.aborted) return;
      setStatus("connected");

      // 2단계: Google의 권장 pollingIntervalMillis를 지키며 채팅을 반복 수집합니다.
      let pageToken = "";
      const pollOnce = async () => {
        if (abort.signal.aborted) return;
        try {
          const chatUrl = new URL(
            "https://www.googleapis.com/youtube/v3/liveChat/messages",
          );
          chatUrl.searchParams.set("liveChatId", liveChatId);
          chatUrl.searchParams.set("part", "snippet,authorDetails");
          chatUrl.searchParams.set("key", cleanKey);
          if (pageToken) chatUrl.searchParams.set("pageToken", pageToken);

          const chatRes = await fetch(chatUrl.toString(), {
            credentials: "omit",
            cache: "no-store",
            signal: abort.signal,
          });
          const chatJson = (await chatRes.json()) as YouTubeApiChatResponse;
          if (!chatRes.ok) {
            throw new Error(
              chatJson.error?.message || "라이브 채팅 폴링에 실패했습니다.",
            );
          }
          if (chatJson.nextPageToken) pageToken = chatJson.nextPageToken;
          const validated: YouTubeLiveMessage[] = [];
          for (const item of chatJson.items ?? []) {
            const parsed = youtubeLiveMessageSchema.safeParse({
              id: item.id ?? "",
              author: item.authorDetails?.displayName ?? "시청자",
              text: item.snippet?.displayMessage ?? "",
              publishedAt:
                item.snippet?.publishedAt ?? new Date().toISOString(),
              isSuperChat:
                item.snippet?.type === "superChatEvent" ||
                Boolean(item.snippet?.superChatDetails),
              amountDisplay:
                item.snippet?.superChatDetails?.amountDisplayString,
            });
            if (parsed.success) validated.push(parsed.data);
          }
          ingestMessages(validated);

          const interval = Math.max(
            3000,
            Math.min(30_000, chatJson.pollingIntervalMillis ?? 5000),
          );
          timerRef.current = setTimeout(() => void pollOnce(), interval);
        } catch (cause) {
          if (abort.signal.aborted) return;
          setStatus("error");
          setError(
            cause instanceof Error
              ? cause.message
              : "채팅 연결 중 오류가 발생했습니다.",
          );
        }
      };

      void pollOnce();
    } catch (cause) {
      if (abort.signal.aborted) return;
      setStatus("error");
      setError(
        cause instanceof Error
          ? cause.message
          : "YouTube 라이브 채팅 연결에 실패했습니다.",
      );
    }
  }, [apiKey, ingestMessages, mode, stop, videoInput]);

  return {
    mode,
    setMode,
    status,
    videoInput,
    setVideoInput,
    apiKey,
    setApiKey,
    questionsOnly,
    setQuestionsOnly,
    superChatFirst,
    setSuperChatFirst,
    receivedCount,
    error,
    start,
    stop,
  };
}
