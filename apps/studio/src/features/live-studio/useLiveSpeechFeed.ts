import { useCallback, useEffect, useRef, useState } from "react";

type SpeechRecognitionResultLike = {
  isFinal: boolean;
  0?: { transcript?: string };
};

type SpeechRecognitionEventLike = {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
};

type SpeechRecognitionErrorEventLike = {
  error?: string;
};

type SpeechRecognitionInstance = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

function getSpeechCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/**
 * Browser-native live microphone STT hook (Web Speech API).
 * Accumulates finalized spoken sentences and feeds them cleanly to the
 * AI proposal pipeline (Confirm Gate) without external API keys.
 */
export function useLiveSpeechFeed({
  onFlushText,
}: {
  onFlushText: (text: string) => void;
}) {
  const supported = getSpeechCtor() !== null;
  const [listening, setListening] = useState(false);
  const [language, setLanguage] = useState<"ko-KR" | "en-US">("ko-KR");
  const [autoPropose, setAutoPropose] = useState(true);
  const [interimText, setInterimText] = useState("");
  const [bufferLines, setBufferLines] = useState<string[]>([]);
  const [error, setError] = useState("");

  const recRef = useRef<SpeechRecognitionInstance | null>(null);
  const shouldRestartRef = useRef(false);
  const autoProposeRef = useRef(autoPropose);
  autoProposeRef.current = autoPropose;
  const onFlushRef = useRef(onFlushText);
  onFlushRef.current = onFlushText;

  const stop = useCallback(() => {
    shouldRestartRef.current = false;
    try {
      recRef.current?.stop();
    } catch {}
    recRef.current = null;
    setListening(false);
    setInterimText("");
  }, []);

  useEffect(() => {
    return () => {
      shouldRestartRef.current = false;
      try {
        recRef.current?.stop();
      } catch {}
    };
  }, []);

  const flushToProposals = useCallback(() => {
    setBufferLines((prev) => {
      if (!prev.length) return prev;
      const joined = prev.join("\n");
      queueMicrotask(() => onFlushRef.current(joined));
      return [];
    });
  }, []);

  const clearBuffer = useCallback(() => {
    setBufferLines([]);
    setInterimText("");
  }, []);

  const start = useCallback(() => {
    const Ctor = getSpeechCtor();
    if (!Ctor) {
      setError(
        "이 브라우저는 Web Speech 음성 인식을 지원하지 않습니다. (Chrome·Edge 데스크탑 권장)",
      );
      return;
    }
    stop();
    setError("");
    const rec = new Ctor();
    rec.lang = language;
    rec.continuous = true;
    rec.interimResults = true;

    rec.onresult = (event) => {
      let interim = "";
      const finalized: string[] = [];
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i];
        const transcript = res?.[0]?.transcript?.trim() ?? "";
        if (!transcript) continue;
        if (res?.isFinal) finalized.push(transcript);
        else interim += `${transcript} `;
      }
      setInterimText(interim.trim());
      if (finalized.length > 0) {
        setBufferLines((prev) => {
          const next = [...prev, ...finalized].slice(-30);
          if (autoProposeRef.current && next.length >= 2) {
            const payload = next.join("\n");
            queueMicrotask(() => onFlushRef.current(payload));
            return [];
          }
          return next;
        });
      }
    };

    rec.onerror = (event) => {
      const code = event.error ?? "unknown";
      if (code === "not-allowed" || code === "service-not-allowed") {
        shouldRestartRef.current = false;
        setListening(false);
        setError(
          "마이크 권한이 거부되었습니다. 브라우저 권한을 허용해 주세요.",
        );
      } else if (code !== "no-speech" && code !== "aborted") {
        setError(`음성 인식 오류: ${code}`);
      }
    };

    rec.onend = () => {
      if (shouldRestartRef.current) {
        try {
          rec.start();
          return;
        } catch {}
      }
      setListening(false);
    };

    try {
      shouldRestartRef.current = true;
      recRef.current = rec;
      rec.start();
      setListening(true);
    } catch {
      shouldRestartRef.current = false;
      setListening(false);
      setError("마이크 음성 인식을 시작하지 못했습니다.");
    }
  }, [language, stop]);

  return {
    supported,
    listening,
    language,
    setLanguage,
    autoPropose,
    setAutoPropose,
    interimText,
    bufferLines,
    error,
    start,
    stop,
    clearBuffer,
    flushToProposals,
  };
}
