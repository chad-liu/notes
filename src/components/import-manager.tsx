"use client";

import Link from "next/link";
import { useRef, useState, type DragEvent } from "react";
import { MAX_IMPORT_FILE_BYTES, decodeText, parseMarkdownFile, type ImportNote } from "@/lib/import";
import type { ImportResult, NotebookChoice } from "@/lib/import-server";
import { NOTE_TYPES } from "@/lib/types";

type Item = { key: string; note: ImportNote | null; error?: string; selected: boolean; size: number };
type Props = {
  notebooks: { id: string; name: string }[];
  onImport: (notes: ImportNote[], options: { notebook: NotebookChoice; extraTags: string }) => Promise<ImportResult>;
};

const EXT = /\.(md|markdown|mdown|mkd|txt)$/i;
/** 每批送出的上限（伺服器限制 4 MB，留一些空間） */
const BATCH_BYTES = 3 * 1024 * 1024;
const BATCH_COUNT = 50;
const encoder = new TextEncoder();
const typeLabel = (t: string) => NOTE_TYPES.find((x) => x.type === t)?.label ?? t;
const kb = (n: number) =>
  n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${Number((n / 1024 / 1024).toFixed(1))} MB`;

/** 依大小與數量分批 */
function batches(notes: ImportNote[]) {
  const out: ImportNote[][] = [];
  let cur: ImportNote[] = [];
  let bytes = 0;
  for (const n of notes) {
    const size = encoder.encode(JSON.stringify(n)).length;
    if (cur.length && (bytes + size > BATCH_BYTES || cur.length >= BATCH_COUNT)) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(n);
    bytes += size;
  }
  if (cur.length) out.push(cur);
  return out;
}

export default function ImportManager({ notebooks, onImport }: Props) {
  const [items, setItems] = useState<Item[]>([]);
  const [notebook, setNotebook] = useState("file");
  const [extraTags, setExtraTags] = useState("");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);

  const addFiles = async (list: FileList | File[]) => {
    const files = [...list].filter((f) => EXT.test(f.name));
    const added = await Promise.all(
      files.map(async (f): Promise<Item> => {
        const name = f.webkitRelativePath || f.name;
        const key = `${name}:${f.size}:${f.lastModified}`;
        if (f.size > MAX_IMPORT_FILE_BYTES) {
          return {
            key,
            note: null,
            error: `檔案太大，超過 ${kb(MAX_IMPORT_FILE_BYTES)} 上限`,
            selected: false,
            size: f.size,
          };
        }
        const text = decodeText(await f.arrayBuffer());
        const empty = !text.trim();
        const note = parseMarkdownFile(name, text);
        return {
          key,
          note: empty ? null : note,
          error: empty ? "檔案是空的" : undefined,
          selected: !empty,
          size: f.size,
        };
      }),
    );
    setResult(null);
    setItems((prev) => {
      const seen = new Set(prev.map((i) => i.key));
      return [...prev, ...added.filter((i) => !seen.has(i.key))];
    });
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void addFiles(e.dataTransfer.files);
  };

  const selected = items.filter((i) => i.selected && i.note).map((i) => i.note!);

  const run = async () => {
    const choice: NotebookChoice =
      notebook === "file"
        ? { mode: "file" }
        : notebook === "none"
          ? { mode: "none" }
          : { mode: "notebook", id: notebook };
    const all: ImportResult = { created: [], failed: [] };
    const groups = batches(selected);
    setProgress({ done: 0, total: selected.length });
    for (const group of groups) {
      try {
        const res = await onImport(group, { notebook: choice, extraTags });
        all.created.push(...res.created);
        all.failed.push(...res.failed);
      } catch (e) {
        all.failed.push(...group.map((n) => ({ file: n.file, error: (e as Error).message || "匯入失敗" })));
      }
      setProgress((p) => p && { ...p, done: p.done + group.length });
    }
    setProgress(null);
    setResult(all);
    setItems([]);
  };

  if (result) {
    const remarks = result.created.filter((c) => c.note);
    return (
      <div className="space-y-4">
        <p role="status" className="rounded-lg bg-brand-100 px-4 py-3 text-accent">
          ✅ 已匯入 {result.created.length} 則筆記{result.failed.length ? `，${result.failed.length} 個檔案失敗` : ""}
        </p>
        {result.failed.length > 0 && (
          <div className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-600">
            <p className="mb-1 font-medium">沒有匯入的檔案：</p>
            <ul className="list-disc pl-5">
              {result.failed.map((f, i) => (
                <li key={i}>
                  {f.file}：{f.error}
                </li>
              ))}
            </ul>
          </div>
        )}
        {remarks.length > 0 && (
          <div className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800">
            <ul className="list-disc pl-5">
              {remarks.map((c) => (
                <li key={c.id}>
                  {c.file}：{c.note}
                </li>
              ))}
            </ul>
          </div>
        )}
        <ul className="max-h-96 divide-y divide-stone-200 overflow-y-auto rounded-xl border border-stone-200 bg-surface text-sm">
          {result.created.map((c) => (
            <li key={c.id} className="px-4 py-2">
              <Link href={`/notes/${c.id}`} className="font-medium text-accent hover:underline">
                {c.title}
              </Link>
              <span className="ml-2 text-xs text-stone-400">{c.file}</span>
            </li>
          ))}
        </ul>
        <button
          onClick={() => setResult(null)}
          className="rounded-full px-4 py-1.5 text-sm text-stone-600 ring-1 ring-stone-200 hover:bg-stone-100"
        >
          匯入其他檔案
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`rounded-xl border-2 border-dashed p-6 text-center text-sm ${
          dragging ? "border-brand-500 bg-brand-100" : "border-stone-300 bg-surface"
        }`}
      >
        <p className="mb-3 text-stone-500">把 .md 檔拖曳到這裡，或</p>
        <div className="flex flex-wrap justify-center gap-2">
          <button
            onClick={() => fileRef.current?.click()}
            className="rounded-full bg-brand-600 px-4 py-1.5 font-medium text-white hover:bg-brand-700"
          >
            選擇檔案（可多選）
          </button>
          <button
            onClick={() => folderRef.current?.click()}
            className="rounded-full px-4 py-1.5 text-stone-600 ring-1 ring-stone-200 hover:bg-stone-100"
          >
            選擇資料夾
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          multiple
          accept=".md,.markdown,.mdown,.mkd,.txt,text/markdown,text/plain"
          hidden
          aria-label="選擇 Markdown 檔"
          onChange={(e) => {
            if (e.target.files) void addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <input
          ref={folderRef}
          type="file"
          hidden
          aria-label="選擇資料夾"
          {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
          onChange={(e) => {
            if (e.target.files) void addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <p className="mt-3 text-xs text-stone-400">
          支援 .md、.markdown、.txt；每個檔案最大 {kb(MAX_IMPORT_FILE_BYTES)}。
        </p>
      </div>

      {items.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <label className="flex items-center gap-2">
              <span className="text-stone-600">筆記本</span>
              <select
                value={notebook}
                onChange={(e) => setNotebook(e.target.value)}
                className="rounded-md border border-stone-300 bg-surface px-2 py-1"
              >
                <option value="file">依檔案設定（沒有就不放）</option>
                <option value="none">都不放筆記本</option>
                {notebooks.map((nb) => (
                  <option key={nb.id} value={nb.id}>
                    全部放到「{nb.name}」
                  </option>
                ))}
              </select>
            </label>
            <label className="flex min-w-48 flex-1 items-center gap-2">
              <span className="shrink-0 text-stone-600">加上標籤</span>
              <input
                value={extraTags}
                onChange={(e) => setExtraTags(e.target.value)}
                placeholder="例如：匯入（可留空）"
                className="min-w-0 flex-1 rounded-md border border-stone-300 bg-surface px-2 py-1 outline-none focus:border-brand-500"
              />
            </label>
          </div>

          <div className="flex items-center gap-2 text-sm">
            <span className="text-stone-500">
              共 {items.length} 個檔案，已選 {selected.length} 個
            </span>
            <button
              onClick={() => setItems((p) => p.map((i) => ({ ...i, selected: !!i.note })))}
              className="text-xs text-accent hover:underline"
            >
              全選
            </button>
            <button
              onClick={() => setItems((p) => p.map((i) => ({ ...i, selected: false })))}
              className="text-xs text-stone-500 hover:underline"
            >
              全不選
            </button>
            <button onClick={() => setItems([])} className="ml-auto text-xs text-stone-500 hover:text-red-600">
              清除列表
            </button>
          </div>

          <ul className="max-h-[28rem] divide-y divide-stone-200 overflow-y-auto rounded-xl border border-stone-200 bg-surface text-sm">
            {items.map((i) => (
              <li key={i.key}>
                <label className={`flex items-start gap-3 px-4 py-2 ${i.note ? "cursor-pointer" : "opacity-60"}`}>
                  <input
                    type="checkbox"
                    checked={i.selected}
                    disabled={!i.note}
                    onChange={(e) =>
                      setItems((p) => p.map((x) => (x.key === i.key ? { ...x, selected: e.target.checked } : x)))
                    }
                    className="mt-1 accent-brand-600"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{i.note?.title ?? i.key.split(":")[0]}</span>
                    <span className="block truncate text-xs text-stone-500">
                      {i.error ? (
                        <span className="text-red-600">{i.error}</span>
                      ) : (
                        [
                          typeLabel(i.note!.type) + (i.note!.journal_date ? ` ${i.note!.journal_date}` : ""),
                          i.note!.notebook && `📓${i.note!.notebook}`,
                          i.note!.tags.length && i.note!.tags.map((t) => `#${t}`).join(" "),
                          kb(i.size),
                          i.note!.file,
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      )}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>

          <button
            onClick={run}
            disabled={!selected.length || !!progress}
            className="rounded-full bg-brand-600 px-5 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {progress ? `匯入中… ${progress.done} / ${progress.total}` : `匯入 ${selected.length} 則筆記`}
          </button>
        </>
      )}
    </div>
  );
}
