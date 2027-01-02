"use server";

import { revalidatePath } from "next/cache";
import { hashMcpToken, newMcpToken } from "@/lib/mcp-token";
import { requireUser } from "@/lib/supabase/server";

export type CreateTokenResult = { ok: true; token: string } | { ok: false; error: string };

/** 建立連接器金鑰：完整金鑰只回傳這一次，資料庫只存雜湊 */
export async function createMcpToken(name: string, canWrite = false): Promise<CreateTokenResult> {
  const clean = name.trim().slice(0, 100) || "Claude";
  const { supabase } = await requireUser();
  const token = newMcpToken();
  const { error } = await supabase
    .from("mcp_tokens")
    .insert({ name: clean, token_hash: hashMcpToken(token), can_write: canWrite === true });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/connector");
  return { ok: true, token };
}

/** 撤銷：用這把金鑰的連接器立刻失效 */
export async function revokeMcpToken(id: string): Promise<{ ok: boolean; error?: string }> {
  const { supabase } = await requireUser();
  const { error } = await supabase.from("mcp_tokens").delete().eq("id", id);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/connector");
  return { ok: true };
}

/** 切換能不能寫入（新增筆記、補充內容）；網址不變，Claude 那邊不用重新設定 */
export async function setMcpTokenWrite(id: string, canWrite: boolean): Promise<{ ok: boolean; error?: string }> {
  const { supabase } = await requireUser();
  const { error } = await supabase
    .from("mcp_tokens")
    .update({ can_write: canWrite === true })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/connector");
  return { ok: true };
}
