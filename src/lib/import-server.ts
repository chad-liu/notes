import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ImportNote } from "./import";

export type NotebookChoice = { mode: "file" } | { mode: "none" } | { mode: "notebook"; id: string };
export type ImportOptions = { notebook: NotebookChoice; extraTags: string[] };
export type ImportResult = {
  created: { file: string; id: string; title: string; note?: string }[];
  failed: { file: string; error: string }[];
};

/** 匯入需要的資料庫操作（正式環境用 Supabase，測試時可以換成記憶體裡的假資料庫） */
export type ImportDb = {
  listNotebooks(): Promise<{ id: string; name: string }[]>;
  createNotebook(name: string): Promise<string>;
  /** 這些日期裡已經有日誌的 */
  existingJournalDates(dates: string[]): Promise<string[]>;
  /** 新增筆記，依序回傳每則的 id（失敗丟出錯誤） */
  insertNotes(rows: Record<string, unknown>[]): Promise<{ id: string; title: string }[]>;
};

export function supabaseImportDb(supabase: SupabaseClient): ImportDb {
  return {
    async listNotebooks() {
      const { data, error } = await supabase.from("notebooks").select("id, name");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    async createNotebook(name) {
      const { data, error } = await supabase.from("notebooks").insert({ name }).select("id").single();
      if (error) throw new Error(error.message);
      return data.id;
    },
    async existingJournalDates(dates) {
      if (!dates.length) return [];
      const { data, error } = await supabase
        .from("notes")
        .select("journal_date")
        .eq("type", "journal")
        .in("journal_date", dates);
      if (error) throw new Error(error.message);
      return (data ?? []).map((r) => r.journal_date as string);
    },
    async insertNotes(rows) {
      // defaultToNull: false：有些列沒給 id 時用資料庫預設值，而不是 null
      const { data, error } = await supabase.from("notes").insert(rows, { defaultToNull: false }).select("id, title");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  };
}

/**
 * 匯入一批筆記：
 * - 筆記本：依檔案的 notebook（找不到同名的就建立，名稱不分大小寫）、全部放同一本、或都不放
 * - 日誌：那天已經有日誌（或這批裡重複）就改存成一般筆記，避免撞到「每天一篇」
 * - 一次新增失敗時改成逐則新增，找出是哪個檔案有問題
 */
export async function importNotes(db: ImportDb, notes: ImportNote[], options: ImportOptions): Promise<ImportResult> {
  const result: ImportResult = { created: [], failed: [] };
  if (!notes.length) return result;

  // 筆記本
  const notebooks = await db.listNotebooks();
  const byName = new Map(notebooks.map((nb) => [nb.name.trim().toLowerCase(), nb.id]));
  let fixedNotebook: string | null = null;
  if (options.notebook.mode === "notebook") {
    const id = options.notebook.id;
    if (!notebooks.some((nb) => nb.id === id)) throw new Error("找不到選擇的筆記本，請重新整理頁面");
    fixedNotebook = id;
  }
  const notebookFor = async (name: string | null) => {
    if (options.notebook.mode === "none") return null;
    if (options.notebook.mode === "notebook") return fixedNotebook;
    if (!name) return null;
    const key = name.trim().toLowerCase();
    let id = byName.get(key);
    if (!id) {
      id = await db.createNotebook(name.trim().slice(0, 100));
      byName.set(key, id);
    }
    return id;
  };

  // 日誌日期衝突
  const dates = [...new Set(notes.filter((n) => n.type === "journal" && n.journal_date).map((n) => n.journal_date!))];
  const usedDates = new Set(await db.existingJournalDates(dates));

  const prepared: { note: ImportNote; row: Record<string, unknown>; remark?: string }[] = [];
  for (const n of notes) {
    let type = n.type;
    let journal_date = n.journal_date;
    let remark: string | undefined;
    if (type === "journal" && journal_date) {
      if (usedDates.has(journal_date)) {
        remark = `${journal_date} 已經有日誌，改存成一般筆記`;
        type = "note";
        journal_date = null;
      } else usedDates.add(journal_date);
    }
    let notebook_id: string | null;
    try {
      notebook_id = await notebookFor(n.notebook);
    } catch (e) {
      result.failed.push({ file: n.file, error: `建立筆記本失敗：${(e as Error).message}` });
      continue;
    }
    const row: Record<string, unknown> = {
      ...(n.id ? { id: n.id } : {}),
      title: n.title,
      content: n.content,
      type,
      tags: [...new Set([...n.tags, ...options.extraTags])].slice(0, 50),
      notebook_id,
      journal_date,
      source_url: n.source_url,
      pinned: n.pinned,
    };
    // 保留原本的建立／修改時間（例如從本 App 匯出的檔案）
    if (n.created_at) row.created_at = n.created_at;
    if (n.updated_at) row.updated_at = n.updated_at;
    prepared.push({ note: n, row, remark });
  }

  const record = (p: (typeof prepared)[number], inserted: { id: string; title: string }) =>
    result.created.push({ file: p.note.file, id: inserted.id, title: inserted.title, note: p.remark });

  try {
    const inserted = await db.insertNotes(prepared.map((p) => p.row));
    prepared.forEach((p, i) => record(p, inserted[i]));
  } catch {
    for (const p of prepared) {
      try {
        const [inserted] = await db.insertNotes([p.row]);
        record(p, inserted);
      } catch (e) {
        result.failed.push({ file: p.note.file, error: (e as Error).message });
      }
    }
  }
  return result;
}
