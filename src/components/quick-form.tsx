"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { useFormStatus } from "react-dom";
import { createQuickNote } from "@/app/actions/notes";
import { useSpeech } from "./use-speech";

/** 接在前文後面時要不要補空白：中文、標點或換行後面不用 */
const needsSpace = (before: string) =>
  before !== "" && !/[\s\u3000-\u303f\u4e00-\u9fff\uff00-\uffef，。！？、；：]$/.test(before);

function Submit() {
  const { pending } = useFormStatus();
  return (
    <button
      disabled={pending}
      className="rounded-lg bg-brand-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-60"
    >
      {pending ? "儲存中…" : "記下來"}
    </button>
  );
}

export default function QuickForm({
  defaultValue,
  afterSave,
  autoVoice,
}: {
  defaultValue?: string;
  /** 儲存後前往的頁面（例如從分享進來時回到速記列表） */
  afterSave?: string;
  /** 一打開就開始語音輸入（主畫面捷徑「語音速記」） */
  autoVoice?: boolean;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const router = useRouter();

  // 辨識出的文字插在游標位置（textarea 不受 React 控制，直接改 DOM 即可）
  const speech = useSpeech((text) => {
    const ta = textareaRef.current;
    if (!ta) return;
    const at = ta.selectionStart ?? ta.value.length;
    const before = ta.value.slice(0, at);
    const insert = (needsSpace(before) ? " " : "") + text;
    ta.value = before + insert + ta.value.slice(ta.selectionEnd ?? at);
    const pos = at + insert.length;
    ta.setSelectionRange(pos, pos);
  });

  const { supported, start } = speech;
  useEffect(() => {
    if (autoVoice && supported) start();
  }, [autoVoice, supported, start]);
  return (
    <form
      ref={formRef}
      action={async (fd) => {
        speech.stop();
        await createQuickNote(fd);
        formRef.current?.reset();
        if (afterSave) router.push(afterSave);
      }}
      className="rounded-xl border border-stone-200 bg-surface p-3 focus-within:border-brand-500"
    >
      <textarea
        ref={textareaRef}
        name="content"
        required
        rows={3}
        defaultValue={defaultValue}
        autoFocus
        placeholder="隨手記一下…（Ctrl/⌘ + Enter 送出）"
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            formRef.current?.requestSubmit();
          }
        }}
        className="w-full resize-y bg-transparent outline-none"
      />
      {speech.listening && (
        <p aria-live="polite" className="mb-2 min-h-5 text-sm text-stone-400">
          {speech.interim || "正在聽…請說話"}
        </p>
      )}
      {speech.error && (
        <p role="alert" className="mb-2 text-sm text-red-600">
          {speech.error}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        {supported ? (
          <button
            type="button"
            onClick={() => (speech.listening ? speech.stop() : speech.start())}
            aria-pressed={speech.listening}
            title={speech.listening ? "停止語音輸入" : "用說的記下來"}
            className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ring-1 ${
              speech.listening
                ? "bg-red-50 text-red-600 ring-red-600"
                : "bg-surface text-stone-600 ring-stone-200 hover:bg-stone-50"
            }`}
          >
            {speech.listening ? (
              <>
                <span className="size-2 animate-pulse rounded-full bg-red-600" aria-hidden />
                停止
              </>
            ) : (
              <>🎤 語音</>
            )}
          </button>
        ) : (
          <span className="mr-auto text-xs text-stone-400">這個瀏覽器不支援語音輸入，可以用手機鍵盤上的 🎤</span>
        )}
        <Submit />
      </div>
    </form>
  );
}
