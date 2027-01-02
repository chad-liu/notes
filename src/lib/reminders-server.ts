import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ActiveReminder, Reminder } from "./reminders";

type Row = {
  note_id: string;
  remind_at: string;
  done_at: string | null;
  notes: { title: string; type: string } | null;
};

const flatten = (r: Row) => ({
  note_id: r.note_id,
  remind_at: r.remind_at,
  done_at: r.done_at,
  title: r.notes?.title || "(未命名)",
  type: r.notes?.type ?? "note",
});

/** 這則筆記的提醒（沒有就是 null；還沒執行 0013 時也是 null），加上伺服器的目前時間 */
export async function loadReminder(
  supabase: SupabaseClient,
  noteId: string,
): Promise<{ reminder: Reminder | null; now: number }> {
  const { data, error } = await supabase
    .from("note_reminders")
    .select("note_id, remind_at, done_at")
    .eq("note_id", noteId)
    .maybeSingle();
  if (error) console.error("讀取提醒失敗：", error);
  return { reminder: (data as Reminder | null) ?? null, now: Date.now() };
}

/**
 * 還沒完成的提醒（側邊欄數字與到期通知用）。垃圾桶裡的筆記 RLS 讀不到，inner join 會排除。
 * 同時回傳伺服器的目前時間，讓用戶端 hydration 時用同一個時間判斷是否到期。
 */
export async function loadActiveReminders(
  supabase: SupabaseClient,
): Promise<{ reminders: ActiveReminder[]; now: number }> {
  const { data, error } = await supabase
    .from("note_reminders")
    .select("note_id, remind_at, done_at, notes!inner(title, type)")
    .is("done_at", null)
    .order("remind_at")
    .limit(500);
  if (error) console.error("讀取提醒列表失敗：", error);
  const reminders = ((data ?? []) as unknown as Row[]).map((r) => {
    const { note_id, remind_at, title, type } = flatten(r);
    return { note_id, remind_at, title, type };
  });
  return { reminders, now: Date.now() };
}

/** 提醒頁：還沒完成的全部，加上最近完成的 30 個 */
export async function loadReminderPage(supabase: SupabaseClient) {
  const [active, done] = await Promise.all([
    loadActiveReminders(supabase),
    supabase
      .from("note_reminders")
      .select("note_id, remind_at, done_at, notes!inner(title, type)")
      .not("done_at", "is", null)
      .order("done_at", { ascending: false })
      .limit(30),
  ]);
  if (done.error) console.error("讀取已完成的提醒失敗：", done.error);
  return {
    ...active,
    done: ((done.data ?? []) as unknown as Row[]).map(flatten),
  };
}
