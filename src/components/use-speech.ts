"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

// 瀏覽器內建的語音辨識（Web Speech API）。Chrome／Edge 會把聲音送到 Google 辨識，Safari 用 Apple 的；Firefox 不支援。

type Alternative = { transcript: string };
type Result = { isFinal: boolean; 0: Alternative; length: number };
type ResultEvent = { resultIndex: number; results: { length: number; [i: number]: Result } };
type ErrorEvent = { error: string };
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: ResultEvent) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};
type RecognitionCtor = new () => Recognition;

function getCtor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const ERRORS: Record<string, string> = {
  "not-allowed": "沒有麥克風權限，請在瀏覽器的網站設定允許使用麥克風",
  "service-not-allowed": "這個瀏覽器不允許語音辨識",
  "audio-capture": "找不到麥克風",
  network: "語音辨識需要網路連線",
  "no-speech": "沒有聽到聲音，請再試一次",
  "language-not-supported": "這個瀏覽器不支援中文語音辨識",
};

const noop = () => () => {};

/**
 * 語音辨識：start 之後說的話，每一段確定的文字會交給 onFinal；還沒確定的放在 interim 顯示。
 * supported 在伺服器端一律是 false（避免 hydration 不一致），到瀏覽器才判斷。
 */
export function useSpeech(onFinal: (text: string) => void, lang = "zh-TW") {
  const supported = useSyncExternalStore(
    noop,
    () => getCtor() !== null,
    () => false,
  );
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [error, setError] = useState<string | null>(null);
  const recRef = useRef<Recognition | null>(null);
  const onFinalRef = useRef(onFinal);
  useEffect(() => {
    onFinalRef.current = onFinal;
  }, [onFinal]);

  const stop = useCallback(() => {
    recRef.current?.stop();
  }, []);

  const start = useCallback(() => {
    const Ctor = getCtor();
    if (!Ctor || recRef.current) return;
    const rec = new Ctor();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let pending = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        const text = r[0]?.transcript ?? "";
        if (r.isFinal) {
          if (text.trim()) onFinalRef.current(text.trim());
        } else pending += text;
      }
      setInterim(pending);
    };
    rec.onerror = (e) => {
      // 使用者按停止時會收到 aborted，不算錯誤
      if (e.error !== "aborted") setError(ERRORS[e.error] ?? `語音辨識發生錯誤（${e.error}）`);
    };
    rec.onend = () => {
      recRef.current = null;
      setListening(false);
      setInterim("");
    };
    setError(null);
    try {
      rec.start();
      recRef.current = rec;
      setListening(true);
    } catch {
      setError("無法開始語音辨識，請按 🎤 再試一次");
    }
  }, [lang]);

  // 離開頁面時停止
  useEffect(() => () => recRef.current?.abort(), []);

  return { supported, listening, interim, error, start, stop };
}
