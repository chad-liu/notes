"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { clearReminder, completeReminder, setReminder } from "@/app/actions/reminders";
import {
  formatReminder,
  fromLocalInput,
  isOverdue,
  reminderPresets,
  toLocalInput,
  type Reminder,
} from "@/lib/reminders";
import NotificationPermission from "./notification-permission";
import { useNow } from "./use-now";

/** 筆記工具列的「⏰ 提醒」：顯示目前的提醒時間，點開可以設定、完成或移除 */
export default function ReminderButton({
  noteId,
  initial,
  serverNow,
}: {
  noteId: string;
  initial: Reminder | null;
  serverNow: number;
}) {
  const now = useNow(serverNow);
  const [reminder, setLocal] = useState(initial);
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  const active = reminder && !reminder.done_at ? reminder : null;
  const overdue = active ? isOverdue(active.remind_at, now) : false;

  const run = (action: () => Promise<{ ok: boolean; error?: string }>, next: Reminder | null) =>
    start(async () => {
      setError(null);
      const res = await action();
      start(() => {
        if (!res.ok) return setError(res.error ?? "操作失敗");
        setLocal(next);
        setOpen(false);
      });
    });

  const schedule = (iso: string) =>
    run(() => setReminder(noteId, iso), { note_id: noteId, remind_at: iso, done_at: null });

  const openDialog = () => {
    setError(null);
    setCustom(active ? toLocalInput(active.remind_at) : "");
    setOpen(true);
  };

  return (
    <>
      <button
        onClick={openDialog}
        title={active ? `提醒：${formatReminder(active.remind_at, now)}` : "設定提醒"}
        className={`rounded-lg px-2 py-1 ring-1 ring-stone-200 ${
          overdue ? "bg-red-50 text-red-600" : active ? "bg-brand-100 text-accent" : "bg-surface hover:bg-stone-50"
        }`}
      >
        ⏰<span className="hidden sm:inline"> {active ? formatReminder(active.remind_at, now) : "提醒"}</span>
      </button>
      <dialog
        ref={ref}
        onClose={() => setOpen(false)}
        onClick={(e) => e.target === ref.current && setOpen(false)}
        aria-labelledby="reminder-title"
        className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-2xl bg-surface p-0 text-stone-900 shadow-xl backdrop:bg-black/40"
      >
        {open && (
          <div className="space-y-4 p-5 text-sm">
            <div className="flex items-center">
              <h2 id="reminder-title" className="text-lg font-semibold">
                ⏰ 提醒
              </h2>
              <button onClick={() => setOpen(false)} aria-label="關閉" className="ml-auto text-stone-400">
                ✕
              </button>
            </div>

            {active && (
              <div className={`rounded-lg px-3 py-2 ${overdue ? "bg-red-50 text-red-600" : "bg-brand-50 text-accent"}`}>
                {overdue ? "已到期：" : "目前設定："}
                {formatReminder(active.remind_at, now)}
              </div>
            )}

            <div>
              <p className="mb-2 text-xs font-semibold text-stone-500">{active ? "改成" : "什麼時候提醒你？"}</p>
              <div className="grid grid-cols-2 gap-2">
                {reminderPresets(now).map((p) => (
                  <button
                    key={p.label}
                    disabled={pending}
                    onClick={() => schedule(p.at)}
                    className="rounded-lg px-3 py-2 text-left ring-1 ring-stone-200 hover:bg-stone-50 disabled:opacity-50"
                  >
                    <span className="block font-medium">{p.label}</span>
                    <span className="text-xs text-stone-500">{formatReminder(p.at, now)}</span>
                  </button>
                ))}
              </div>
            </div>

            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const iso = fromLocalInput(custom);
                if (!iso) return setError("請選擇日期和時間");
                schedule(iso);
              }}
            >
              <label htmlFor="reminder-custom" className="text-xs font-semibold text-stone-500">
                自訂
              </label>
              <input
                id="reminder-custom"
                type="datetime-local"
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                className="min-w-0 flex-1 rounded-md border border-stone-300 bg-surface px-2 py-1 outline-none focus:border-brand-500"
              />
              <button
                disabled={pending || !custom}
                className="rounded-full bg-brand-600 px-3 py-1 font-medium text-white hover:bg-brand-700 disabled:opacity-50"
              >
                設定
              </button>
            </form>

            {error && (
              <p role="alert" className="text-red-600">
                {error}
              </p>
            )}

            <NotificationPermission compact />

            {active && (
              <div className="flex gap-2 border-t border-stone-200 pt-3">
                <button
                  disabled={pending}
                  onClick={() => run(() => completeReminder(noteId), { ...active, done_at: new Date().toISOString() })}
                  className="rounded-full bg-brand-600 px-3 py-1 font-medium text-white hover:bg-brand-700 disabled:opacity-50"
                >
                  ✓ 完成
                </button>
                <button
                  disabled={pending}
                  onClick={() => run(() => clearReminder(noteId), null)}
                  className="rounded-full px-3 py-1 text-red-600 ring-1 ring-stone-200 hover:bg-red-50 disabled:opacity-50"
                >
                  移除提醒
                </button>
              </div>
            )}
          </div>
        )}
      </dialog>
    </>
  );
}
