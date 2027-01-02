"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { clearReminder, completeReminder, setReminder } from "@/app/actions/reminders";
import { formatReminder, reminderGroup, snoozePresets, type ActiveReminder } from "@/lib/reminders";
import { typeIcon, type NoteType } from "@/lib/types";
import { useNow } from "./use-now";

type Done = ActiveReminder & { done_at: string | null };

const GROUPS = [
  { key: "overdue", label: "已到期" },
  { key: "today", label: "今天" },
  { key: "later", label: "之後" },
] as const;

/** 提醒總覽：依到期、今天、之後分組，可以完成、延後、移除；下方是最近完成的 */
export default function ReminderList({
  reminders,
  done,
  serverNow,
}: {
  reminders: ActiveReminder[];
  done: Done[];
  serverNow: number;
}) {
  const now = useNow(serverNow);
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [snoozing, setSnoozing] = useState<string | null>(null);

  const run = (id: string, action: () => Promise<{ ok: boolean; error?: string }>) =>
    start(async () => {
      setBusy(id);
      setError(null);
      const res = await action();
      start(() => {
        setBusy(null);
        setSnoozing(null);
        if (!res.ok) setError(res.error ?? "操作失敗");
      });
    });

  if (!reminders.length && !done.length) {
    return (
      <p className="rounded-xl border border-dashed border-stone-300 p-6 text-center text-stone-500">
        還沒有提醒。打開一則筆記，按上方的「⏰ 提醒」就能設定。
      </p>
    );
  }

  const groups = GROUPS.map((g) => ({
    ...g,
    items: reminders.filter((r) => reminderGroup(r.remind_at, now) === g.key),
  })).filter((g) => g.items.length);

  return (
    <div className="space-y-6">
      {error && (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">
          {error}
        </p>
      )}
      {!reminders.length && <p className="text-sm text-stone-500">沒有待處理的提醒 🎉</p>}
      {groups.map((g) => (
        <section key={g.key} aria-label={g.label}>
          <h2 className={`mb-2 text-sm font-semibold ${g.key === "overdue" ? "text-red-600" : "text-stone-500"}`}>
            {g.label}（{g.items.length}）
          </h2>
          <ul className="space-y-2">
            {g.items.map((r) => (
              <li
                key={r.note_id}
                className={`rounded-xl border bg-surface p-3 text-sm ${
                  g.key === "overdue" ? "border-red-600/40" : "border-stone-200"
                } ${busy === r.note_id ? "opacity-50" : ""}`}
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <Link
                    href={`/notes/${r.note_id}`}
                    className="min-w-0 flex-1 break-words font-medium hover:text-accent"
                  >
                    {typeIcon(r.type as NoteType)} {r.title}
                  </Link>
                  <span className={`text-xs ${g.key === "overdue" ? "text-red-600" : "text-stone-500"}`}>
                    {formatReminder(r.remind_at, now)}
                  </span>
                  <div className="flex gap-1 text-xs">
                    <button
                      disabled={pending}
                      onClick={() => run(r.note_id, () => completeReminder(r.note_id))}
                      className="rounded-full bg-brand-600 px-2.5 py-1 font-medium text-white hover:bg-brand-700 disabled:opacity-50"
                    >
                      ✓ 完成
                    </button>
                    <button
                      disabled={pending}
                      onClick={() => setSnoozing(snoozing === r.note_id ? null : r.note_id)}
                      aria-expanded={snoozing === r.note_id}
                      className="rounded-full px-2.5 py-1 ring-1 ring-stone-200 hover:bg-stone-50 disabled:opacity-50"
                    >
                      延後
                    </button>
                    <button
                      disabled={pending}
                      onClick={() => run(r.note_id, () => clearReminder(r.note_id))}
                      aria-label={`移除「${r.title}」的提醒`}
                      className="rounded-full px-2 py-1 text-stone-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                    >
                      ✕
                    </button>
                  </div>
                </div>
                {snoozing === r.note_id && (
                  <div className="mt-2 flex flex-wrap items-center gap-1 text-xs">
                    <span className="text-stone-500">延後到：</span>
                    {snoozePresets(now).map((p) => (
                      <button
                        key={p.label}
                        disabled={pending}
                        onClick={() => run(r.note_id, () => setReminder(r.note_id, p.at))}
                        className="rounded-full px-2.5 py-1 ring-1 ring-stone-200 hover:bg-stone-50 disabled:opacity-50"
                      >
                        {p.label}
                      </button>
                    ))}
                    <Link href={`/notes/${r.note_id}`} className="ml-1 text-accent hover:underline">
                      其他時間…
                    </Link>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}

      {done.length > 0 && (
        <section aria-label="最近完成">
          <h2 className="mb-2 text-sm font-semibold text-stone-500">最近完成</h2>
          <ul className="divide-y divide-stone-200 rounded-xl border border-stone-200 bg-surface text-sm">
            {done.map((r) => (
              <li
                key={r.note_id}
                className={`flex items-center gap-3 px-3 py-2 ${busy === r.note_id ? "opacity-50" : ""}`}
              >
                <span aria-hidden className="text-brand-600">
                  ✓
                </span>
                <Link
                  href={`/notes/${r.note_id}`}
                  className="min-w-0 flex-1 truncate text-stone-500 line-through hover:text-accent"
                >
                  {r.title}
                </Link>
                <span className="text-xs text-stone-400">{formatReminder(r.remind_at, now)}</span>
                <button
                  disabled={pending}
                  onClick={() => run(r.note_id, () => clearReminder(r.note_id))}
                  aria-label={`刪除「${r.title}」的提醒紀錄`}
                  className="text-stone-400 hover:text-red-600 disabled:opacity-50"
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
