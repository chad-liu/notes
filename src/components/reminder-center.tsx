"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, useSyncExternalStore, useTransition } from "react";
import { completeReminder, setReminder } from "@/app/actions/reminders";
import { formatReminder, isOverdue, type ActiveReminder } from "@/lib/reminders";
import { typeIcon, type NoteType } from "@/lib/types";
import { showSystemNotification } from "./notify";
import { useNow } from "./use-now";

// 「看過」與「已送出系統通知」的提醒記在 localStorage（key 含時間，改時間後會重新提醒），多個分頁共用
const SEEN = "reminders:seen";
const NOTIFIED = "reminders:notified";
/** 打開 App 時，只替最近 10 分鐘內到期的補送系統通知，更早的只在畫面上顯示 */
const NOTIFY_WINDOW = 10 * 60_000;

const keyOf = (r: ActiveReminder) => `${r.note_id}@${r.remind_at}`;

const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}
const readList = (key: string): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
function writeList(key: string, list: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(list.slice(-500)));
  } catch {
    // 無痕模式等存不進去時，只是重新整理後會再提醒一次
  }
  for (const l of listeners) l();
}

/**
 * 放在 App 版面裡：提醒時間到了就在畫面角落（手機在上方、電腦在右下）顯示（可以完成、延後、打開筆記），
 * 分頁在背景時另外送系統通知。
 */
export default function ReminderCenter({ reminders, serverNow }: { reminders: ActiveReminder[]; serverNow: number }) {
  const now = useNow(serverNow);
  // 伺服器端與 hydration 時是 null：不顯示，等讀到 localStorage 再說
  const seenRaw = useSyncExternalStore(
    subscribe,
    () => localStorage.getItem(SEEN) ?? "[]",
    () => null,
  );
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const due = useMemo(() => reminders.filter((r) => isOverdue(r.remind_at, now)), [reminders, now]);
  const seen = new Set<string>(seenRaw ? readList(SEEN) : []);
  const showing = seenRaw === null ? [] : due.filter((r) => !seen.has(keyOf(r)));

  // 系統通知：每個提醒只送一次
  useEffect(() => {
    const sent = new Set(readList(NOTIFIED));
    const fresh = due.filter((r) => !sent.has(keyOf(r)));
    if (!fresh.length) return;
    writeList(NOTIFIED, [...sent, ...fresh.map(keyOf)]);
    // 正在看這個分頁時，畫面上的提示就夠了
    if (document.visibilityState === "visible" && document.hasFocus()) return;
    for (const r of fresh) {
      if (now - new Date(r.remind_at).getTime() > NOTIFY_WINDOW) continue;
      void showSystemNotification(
        `⏰ ${r.title}`,
        `提醒時間：${formatReminder(r.remind_at, now)}`,
        `/notes/${r.note_id}`,
        `reminder-${r.note_id}`,
      );
    }
  }, [due, now]);

  const markSeen = (items: ActiveReminder[]) => writeList(SEEN, [...readList(SEEN), ...items.map(keyOf)]);

  const act = (r: ActiveReminder, run: () => Promise<{ ok: boolean; error?: string }>) =>
    start(async () => {
      setError(null);
      const res = await run();
      start(() => {
        if (res.ok) markSeen([r]);
        else setError(res.error ?? "操作失敗");
      });
    });

  if (!showing.length) return null;
  const list = showing.slice(0, 3);
  const more = showing.length - list.length;

  return (
    <div
      role="status"
      aria-label="到期的提醒"
      className="fixed inset-x-4 top-4 z-50 mx-auto max-w-sm space-y-2 md:top-auto md:bottom-4 md:left-auto md:right-4 md:mx-0"
    >
      {list.map((r) => (
        <div key={keyOf(r)} className="rounded-xl bg-surface p-3 text-sm shadow-lg ring-1 ring-stone-200">
          <div className="flex items-start gap-2">
            <span aria-hidden>⏰</span>
            <div className="min-w-0 flex-1">
              <Link
                href={`/notes/${r.note_id}`}
                onClick={() => markSeen([r])}
                className="block break-words font-medium hover:text-accent"
              >
                {typeIcon(r.type as NoteType)} {r.title}
              </Link>
              <p className="text-xs text-stone-500">{formatReminder(r.remind_at, now)}</p>
            </div>
            <button onClick={() => markSeen([r])} aria-label="關閉提醒" className="text-stone-400 hover:text-stone-600">
              ✕
            </button>
          </div>
          <div className="mt-2 flex gap-2 text-xs">
            <button
              disabled={pending}
              onClick={() => act(r, () => completeReminder(r.note_id))}
              className="rounded-full bg-brand-600 px-3 py-1 font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              ✓ 完成
            </button>
            <button
              disabled={pending}
              onClick={() => act(r, () => setReminder(r.note_id, new Date(Date.now() + 600_000).toISOString()))}
              className="rounded-full px-3 py-1 ring-1 ring-stone-200 hover:bg-stone-50 disabled:opacity-50"
            >
              10 分鐘後再提醒
            </button>
          </div>
        </div>
      ))}
      {(more > 0 || error) && (
        <div className="flex items-center gap-2 rounded-xl bg-surface px-3 py-2 text-xs shadow-lg ring-1 ring-stone-200">
          {error ? (
            <span role="alert" className="text-red-600">
              {error}
            </span>
          ) : (
            <Link href="/reminders" className="text-accent hover:underline">
              還有 {more} 個到期的提醒
            </Link>
          )}
          <button onClick={() => markSeen(showing)} className="ml-auto text-stone-500 hover:underline">
            全部關閉
          </button>
        </div>
      )}
    </div>
  );
}

/** 側邊欄「⏰ 提醒」旁的到期數字 */
export function ReminderBadge({ reminders, serverNow }: { reminders: ActiveReminder[]; serverNow: number }) {
  const now = useNow(serverNow);
  const count = reminders.filter((r) => isOverdue(r.remind_at, now)).length;
  if (!count) return null;
  return (
    <span
      aria-label={`${count} 個到期`}
      className="ml-1 rounded-full bg-red-600 px-1.5 text-xs font-semibold text-white"
    >
      {count}
    </span>
  );
}
