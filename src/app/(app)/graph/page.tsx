import type { Metadata } from "next";
import { loadGraph } from "@/lib/graph";
import { requireUser } from "@/lib/supabase/server";
import NoteGraph from "@/components/note-graph";

export const metadata: Metadata = { title: "筆記關聯圖" };

export default async function GraphPage({ searchParams }: PageProps<"/graph">) {
  const { focus } = await searchParams;
  const { supabase } = await requireUser();
  const graph = await loadGraph(supabase);

  return (
    <div className="mx-auto max-w-6xl p-4 md:p-8">
      <h1 className="mb-1 text-2xl font-bold">🕸️ 筆記關聯圖</h1>
      <p className="mb-4 text-sm text-stone-500">用 [[筆記標題]] 互相連結的筆記會連成一張網，越多連結的點越大。</p>
      <NoteGraph graph={graph} initialFocus={typeof focus === "string" ? focus : undefined} />
    </div>
  );
}
