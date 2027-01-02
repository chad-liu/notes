import type { Metadata } from "next";
import { requireUser } from "@/lib/supabase/server";
import ConnectorManager, { type TokenRow } from "@/components/connector-manager";

export const metadata: Metadata = { title: "Claude 連接器" };

export default async function ConnectorPage() {
  const { supabase } = await requireUser();
  const { data, error } = await supabase
    .from("mcp_tokens")
    .select("id, name, created_at, last_used_at, can_write")
    .order("created_at", { ascending: false });
  if (error) console.error("讀取連接器金鑰失敗：", error);

  return (
    <div className="mx-auto max-w-2xl p-4 md:p-8">
      <h1 className="mb-1 text-2xl font-bold">🤖 Claude 連接器</h1>
      <p className="mb-6 text-sm text-stone-500">
        把筆記接到 Claude：在 Claude 的對話裡就能說「整理有關滾石唱片的筆記大綱」，Claude 會搜尋、讀取你的筆記再回答。
        連接器預設<b>只能讀</b>；打開「允許寫入」後，Claude
        也能新增筆記、在筆記或日誌後面補充內容，但不能刪除或覆蓋原本的內容。 垃圾桶裡的筆記讀不到也改不到。
      </p>
      <ConnectorManager tokens={(data ?? []) as TokenRow[]} />
    </div>
  );
}
