"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/supabase/server";

type Result = { ok: true } | { ok: false; error: string };

const UUID = /^[0-9a-f-]{36}$/i;
const MISSING = "找不到提醒資料表，請先在 Supabase 執行 0013_reminders.sql";

function friendly(error: { code?: string; message: string }) {
  if (error.code === "PGRST205" || error.code === "42P01") return MISSING;
  if (error.code === "42501") return "找不到這則筆記（可能在垃圾桶裡）";
  return error.message;
}

/** 設定（或改）提醒時間；同時清掉「已完成」 */
export async function setReminder(noteId: string, remindAt: string): Promise<Result> {
  if (!UUID.test(noteId)) return { ok: false, error: "筆記 id 不正確" };
  const ms = Date.parse(remindAt);
  if (Number.isNaN(ms)) return { ok: false, error: "時間格式不正確" };
  if (ms < Date.now() - 60_000) return { ok: false, error: "這個時間已經過了" };
  if (ms > Date.now() + 10 * 366 * 86400_000) return { ok: false, error: "時間太遠了（最多 10 年）" };

  const { supabase } = await requireUser();
  const { error } = await supabase
    .from("note_reminders")
    .upsert({ note_id: noteId, remind_at: new Date(ms).toISOString(), done_at: null }, { onConflict: "note_id" });
  if (error) return { ok: false, error: friendly(error) };
  revalidatePath("/", "layout");
  return { ok: true };
}

/** 標成完成（留在「已完成」清單） */
export async function completeReminder(noteId: string): Promise<Result> {
  if (!UUID.test(noteId)) return { ok: false, error: "筆記 id 不正確" };
  const { supabase } = await requireUser();
  const { error } = await supabase
    .from("note_reminders")
    .update({ done_at: new Date().toISOString() })
    .eq("note_id", noteId);
  if (error) return { ok: false, error: friendly(error) };
  revalidatePath("/", "layout");
  return { ok: true };
}

/** 移除提醒 */
export async function clearReminder(noteId: string): Promise<Result> {
  if (!UUID.test(noteId)) return { ok: false, error: "筆記 id 不正確" };
  const { supabase } = await requireUser();
  const { error } = await supabase.from("note_reminders").delete().eq("note_id", noteId);
  if (error) return { ok: false, error: friendly(error) };
  revalidatePath("/", "layout");
  return { ok: true };
}
