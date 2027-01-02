// 筆記關聯圖：從所有筆記的 [[標題]] 算出「誰連到誰」。
// 純函式（buildGraph）與讀資料庫（loadGraph）分開，方便測試。

import type { SupabaseClient } from "@supabase/supabase-js";
import type { NoteType } from "./types";
import { extractWikiTitles, titleKey } from "./wikilinks";

export type GraphNode = { id: string; title: string; type: NoteType; degree: number };
/** 無向邊（a < b），同一對筆記只算一次 */
export type GraphEdge = { a: string; b: string };
export type Graph = { nodes: GraphNode[]; edges: GraphEdge[] };

type Row = { id: string; title: string; type: NoteType; content: string; updated_at: string };

const PAGE = 1000; // PostgREST 一次最多 1000 筆

/** 程式碼裡的 [[…]] 不算連結（跟預覽顯示一致） */
const stripCode = (md: string) =>
  md.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*$|(?![\s\S]))/gm, "").replace(/`[^`\n]+`/g, "");

export function buildGraph(rows: Row[]): Graph {
  // 同名的筆記連到最近修改的那一則（跟 resolve_note_titles 一樣）
  const byTitle = new Map<string, string>();
  for (const r of [...rows].sort((x, y) => (x.updated_at < y.updated_at ? 1 : -1))) {
    const key = titleKey(r.title);
    if (key && !byTitle.has(key)) byTitle.set(key, r.id);
  }

  const seen = new Set<string>();
  const edges: GraphEdge[] = [];
  const degree = new Map<string, number>();
  for (const r of rows) {
    for (const title of extractWikiTitles(stripCode(r.content))) {
      const target = byTitle.get(titleKey(title));
      if (!target || target === r.id) continue;
      const [a, b] = r.id < target ? [r.id, target] : [target, r.id];
      const key = `${a}|${b}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ a, b });
      degree.set(a, (degree.get(a) ?? 0) + 1);
      degree.set(b, (degree.get(b) ?? 0) + 1);
    }
  }
  return {
    nodes: rows.map((r) => ({ id: r.id, title: r.title || "(未命名)", type: r.type, degree: degree.get(r.id) ?? 0 })),
    edges,
  };
}

/** 讀出使用者所有筆記（不含垃圾桶，RLS 已經排除）並算出關聯圖 */
export async function loadGraph(supabase: SupabaseClient): Promise<Graph> {
  const rows: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("notes")
      .select("id, title, type, content, updated_at")
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as Row[]));
    if (!data || data.length < PAGE) break;
  }
  return buildGraph(rows);
}
