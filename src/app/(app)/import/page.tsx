import type { Metadata } from "next";
import Link from "next/link";
import { importMarkdownNotes } from "@/app/actions/import";
import { requireUser } from "@/lib/supabase/server";
import ImportManager from "@/components/import-manager";

export const metadata: Metadata = { title: "匯入筆記" };

export default async function ImportPage() {
  const { supabase, userId } = await requireUser();
  const { data: notebooks } = await supabase.from("notebooks").select("id, name").order("name");

  return (
    <div className="mx-auto max-w-3xl p-4 md:p-8">
      <h1 className="mb-1 text-2xl font-bold">⬆️ 匯入筆記</h1>
      <p className="mb-6 text-sm text-stone-500">
        一次選多個 Markdown 檔（.md）、zip 檔或整個資料夾，每個 Markdown
        檔變成一則筆記，筆記裡的圖片和附件會一起匯入。檔案開頭有 front matter（例如從{" "}
        <Link href="/export" className="text-accent hover:underline">
          匯出備份
        </Link>
        下載的檔案）時，會保留標題、類型、標籤、筆記本和日期；沒有的話，用開頭的「# 標題」或檔名當標題。
      </p>
      <ImportManager
        userId={userId}
        notebooks={(notebooks ?? []) as { id: string; name: string }[]}
        onImport={importMarkdownNotes}
      />
    </div>
  );
}
