"use server";

import { revalidatePath } from "next/cache";
import { parseTags } from "@/lib/format";
import { normalizeImportNote } from "@/lib/import";
import { importNotes, supabaseImportDb, type ImportResult, type NotebookChoice } from "@/lib/import-server";
import { requireUser } from "@/lib/supabase/server";

const MAX_NOTES_PER_CALL = 100;

/** 匯入一批 Markdown 筆記（瀏覽器端已經解析好、分批送來） */
export async function importMarkdownNotes(
  notes: unknown[],
  options: { notebook: NotebookChoice; extraTags: string },
): Promise<ImportResult> {
  const { supabase } = await requireUser();
  if (!Array.isArray(notes) || notes.length > MAX_NOTES_PER_CALL) throw new Error("一次最多匯入 100 則");
  const clean = notes.map(normalizeImportNote);
  const failed = clean.flatMap((n, i) =>
    n ? [] : [{ file: String((notes[i] as { file?: unknown })?.file ?? `第 ${i + 1} 個檔案`), error: "檔案是空的" }],
  );
  const notebook: NotebookChoice =
    options?.notebook?.mode === "notebook" && typeof options.notebook.id === "string"
      ? { mode: "notebook", id: options.notebook.id }
      : options?.notebook?.mode === "none"
        ? { mode: "none" }
        : { mode: "file" };
  const result = await importNotes(
    supabaseImportDb(supabase),
    clean.filter((n) => n !== null),
    { notebook, extraTags: parseTags(String(options?.extraTags ?? "")).slice(0, 10) },
  );
  revalidatePath("/", "layout");
  return { created: result.created, failed: [...failed, ...result.failed] };
}
