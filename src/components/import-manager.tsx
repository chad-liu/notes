"use client";

import Link from "next/link";
import { unzipSync } from "fflate";
import { useMemo, useRef, useState, type DragEvent } from "react";
import { ATTACHMENTS_BUCKET, MAX_ATTACHMENT_BYTES, storagePath } from "@/lib/attachments";
import { MAX_IMPORT_FILE_BYTES, decodeText, parseMarkdownFile, type ImportNote } from "@/lib/import";
import {
  AssetIndex,
  findAssetRefs,
  fileName,
  fixZipName,
  isJunkPath,
  mimeFor,
  rewriteAssetRefs,
  type AssetRef,
} from "@/lib/import-assets";
import type { ImportResult, NotebookChoice } from "@/lib/import-server";
import { createClient } from "@/lib/supabase/client";
import { NOTE_TYPES } from "@/lib/types";

type Item = { key: string; note: ImportNote | null; error?: string; selected: boolean; size: number };
/** 可以當附件的檔案（zip 裡的或選取的），路徑 → 讀取方式 */
type PoolEntry = { size: number; read: () => Promise<Blob> };
type Props = {
  userId: string;
  notebooks: { id: string; name: string }[];
  onImport: (notes: ImportNote[], options: { notebook: NotebookChoice; extraTags: string }) => Promise<ImportResult>;
};

const EXT = /\.(md|markdown|mdown|mkd|txt)$/i;
/** zip 要整個讀進記憶體，太大的手機會撐不住 */
const MAX_ZIP_BYTES = 500 * 1024 * 1024;
const UPLOAD_CONCURRENCY = 4;
/** 每批送出的上限（伺服器限制 4 MB，留一些空間） */
const BATCH_BYTES = 3 * 1024 * 1024;
const BATCH_COUNT = 50;
const encoder = new TextEncoder();
const typeLabel = (t: string) => NOTE_TYPES.find((x) => x.type === t)?.label ?? t;
const kb = (n: number) =>
  n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${Number((n / 1024 / 1024).toFixed(1))} MB`;

/** 同時最多跑 limit 個 */
async function runLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]);
    }),
  );
}

/** 解析一個文字檔成匯入項目；每則先給好 id，附件才能先上傳到它的資料夾 */
function toItem(path: string, key: string, size: number, bytes: Uint8Array | ArrayBuffer | null): Item {
  if (!bytes || size > MAX_IMPORT_FILE_BYTES) {
    return { key, note: null, error: `檔案太大，超過 ${kb(MAX_IMPORT_FILE_BYTES)} 上限`, selected: false, size };
  }
  const text = decodeText(bytes);
  if (!text.trim()) return { key, note: null, error: "檔案是空的", selected: false, size };
  return { key, note: { ...parseMarkdownFile(path, text), id: crypto.randomUUID() }, selected: true, size };
}

/** 展開 zip：文字檔直接解析，其他檔案放進附件清單（用到時才解壓縮） */
async function expandZip(file: File): Promise<{ items: Item[]; pool: [string, PoolEntry][]; error?: string }> {
  if (file.size > MAX_ZIP_BYTES) return { items: [], pool: [], error: `「${file.name}」太大，zip 最大 500 MB` };
  const buf = new Uint8Array(await file.arrayBuffer());
  const prefix = file.name.replace(/\.zip$/i, "");
  const entries: { raw: string; path: string; size: number }[] = [];
  let texts: Record<string, Uint8Array>;
  try {
    texts = unzipSync(buf, {
      filter: (f) => {
        if (f.name.endsWith("/")) return false;
        const path = `${prefix}/${fixZipName(f.name).replace(/\\/g, "/")}`;
        if (isJunkPath(path)) return false;
        entries.push({ raw: f.name, path, size: f.originalSize });
        // 匯出備份裡的 backup.json 與附件說明不是筆記
        const isNote = EXT.test(path) && !/\/attachments\//i.test(path);
        return isNote && f.originalSize <= MAX_IMPORT_FILE_BYTES;
      },
    });
  } catch {
    return { items: [], pool: [], error: `「${file.name}」不是有效的 zip 檔` };
  }
  const items: Item[] = [];
  const pool: [string, PoolEntry][] = [];
  for (const e of entries) {
    if (EXT.test(e.path) && !/\/attachments\//i.test(e.path)) {
      items.push(toItem(e.path, `${e.path}:${e.size}`, e.size, texts[e.raw] ?? null));
    } else {
      pool.push([
        e.path,
        {
          size: e.size,
          read: async () => {
            const out = unzipSync(buf, { filter: (f) => f.name === e.raw })[e.raw];
            if (!out) throw new Error("zip 裡找不到這個檔案");
            return new Blob([out as Uint8Array<ArrayBuffer>]);
          },
        },
      ]);
    }
  }
  return { items, pool };
}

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

export default function ImportManager({ userId, notebooks, onImport }: Props) {
  const [items, setItems] = useState<Item[]>([]);
  const [pool, setPool] = useState<Map<string, PoolEntry>>(new Map());
  const [addError, setAddError] = useState<string | null>(null);
  const [notebook, setNotebook] = useState("file");
  const [extraTags, setExtraTags] = useState("");
  const [progress, setProgress] = useState<{ done: number; total: number; files: number; filesTotal: number } | null>(
    null,
  );
  const [result, setResult] = useState<ImportResult | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);

  const addFiles = async (list: FileList | File[]) => {
    const added: Item[] = [];
    const addedPool: [string, PoolEntry][] = [];
    const errors: string[] = [];
    for (const f of [...list]) {
      const path = (f.webkitRelativePath || f.name).replace(/\\/g, "/");
      if (isJunkPath(path)) continue;
      if (/\.zip$/i.test(f.name)) {
        const z = await expandZip(f);
        if (z.error) errors.push(z.error);
        added.push(...z.items);
        addedPool.push(...z.pool);
      } else if (EXT.test(f.name)) {
        const key = `${path}:${f.size}:${f.lastModified}`;
        added.push(toItem(path, key, f.size, f.size > MAX_IMPORT_FILE_BYTES ? null : await f.arrayBuffer()));
      } else {
        // 圖片等其他檔案：筆記裡有連到它才會上傳
        addedPool.push([path, { size: f.size, read: async () => f }]);
      }
    }
    setResult(null);
    setAddError(
      errors.length
        ? errors.join("；")
        : !added.length && !addedPool.length
          ? "沒有可以匯入的檔案（支援 .md、.txt、.zip）"
          : null,
    );
    setPool((prev) => new Map([...prev, ...addedPool]));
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

  // 每則筆記連到的附件（zip 或所選檔案裡找得到的）
  const refsByFile = useMemo(() => {
    const index = new AssetIndex(pool.keys());
    const map = new Map<string, AssetRef[]>();
    for (const i of items) if (i.note) map.set(i.note.file, findAssetRefs(i.note.content, i.note.file, index));
    return map;
  }, [items, pool]);
  const assetCount = (file: string) => new Set((refsByFile.get(file) ?? []).map((r) => r.path)).size;
  const selectedAssets = selected.reduce((n, note) => n + assetCount(note.file), 0);

  /** 上傳這批筆記用到的附件，回傳換好連結的筆記、每則上傳的檔案、警告 */
  const uploadAssets = async (group: ImportNote[]) => {
    const supabase = createClient();
    const uploaded = new Map<string, string[]>();
    const warnings = new Map<string, string[]>();
    const urls = new Map<string, Map<string, string>>();
    const warn = (file: string, msg: string) => warnings.set(file, [...(warnings.get(file) ?? []), msg]);
    const jobs = group.flatMap((note) =>
      [...new Set((refsByFile.get(note.file) ?? []).map((r) => r.path))].map((path) => ({ note, path })),
    );
    await runLimited(jobs, UPLOAD_CONCURRENCY, async ({ note, path }) => {
      const entry = pool.get(path);
      const name = fileName(path);
      try {
        if (!entry) throw new Error("找不到檔案");
        if (entry.size > MAX_ATTACHMENT_BYTES) throw new Error("超過 25 MB");
        const blob = await entry.read();
        const target = storagePath(userId, note.id!, name);
        const { error } = await supabase.storage
          .from(ATTACHMENTS_BUCKET)
          .upload(target, blob, { contentType: mimeFor(path), upsert: false });
        if (error) throw new Error(error.message);
        uploaded.set(note.id!, [...(uploaded.get(note.id!) ?? []), target]);
        const m = urls.get(note.id!) ?? new Map<string, string>();
        m.set(path, `/files/${target}`);
        urls.set(note.id!, m);
      } catch (e) {
        warn(note.file, `附件「${name}」沒有匯入（${(e as Error).message}）`);
      } finally {
        setProgress((p) => p && { ...p, files: p.files + 1 });
      }
    });
    const notes = group.map((note) => {
      const refs = refsByFile.get(note.file) ?? [];
      const m = urls.get(note.id!);
      return refs.length && m ? { ...note, content: rewriteAssetRefs(note.content, refs, m) } : note;
    });
    return { notes, uploaded, warnings };
  };

  /** 筆記沒建立成功時，把已經上傳的附件刪掉 */
  const removeUploads = async (paths: string[]) => {
    if (paths.length) await createClient().storage.from(ATTACHMENTS_BUCKET).remove(paths);
  };

  const run = async () => {
    const choice: NotebookChoice =
      notebook === "file"
        ? { mode: "file" }
        : notebook === "none"
          ? { mode: "none" }
          : { mode: "notebook", id: notebook };
    const all: ImportResult = { created: [], failed: [] };
    const groups = batches(selected);
    setProgress({ done: 0, total: selected.length, files: 0, filesTotal: selectedAssets });
    for (const group of groups) {
      const { notes, uploaded, warnings } = await uploadAssets(group);
      try {
        const res = await onImport(notes, { notebook: choice, extraTags });
        for (const c of res.created) {
          const w = warnings.get(c.file);
          all.created.push(w ? { ...c, note: [c.note, ...w].filter(Boolean).join("；") } : c);
        }
        all.failed.push(...res.failed);
        const failedFiles = new Set(res.failed.map((f) => f.file));
        await removeUploads(notes.filter((n) => failedFiles.has(n.file)).flatMap((n) => uploaded.get(n.id!) ?? []));
      } catch (e) {
        all.failed.push(...group.map((n) => ({ file: n.file, error: (e as Error).message || "匯入失敗" })));
        await removeUploads([...uploaded.values()].flat());
      }
      setProgress((p) => p && { ...p, done: p.done + group.length });
    }
    setProgress(null);
    setResult(all);
    setItems([]);
    setPool(new Map());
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
        <p className="mb-3 text-stone-500">把 .md 檔、zip 檔或整個資料夾拖曳到這裡，或</p>
        <div className="flex flex-wrap justify-center gap-2">
          <button
            onClick={() => fileRef.current?.click()}
            className="rounded-full bg-brand-600 px-4 py-1.5 font-medium text-white hover:bg-brand-700"
          >
            選擇檔案（.md、.zip，可多選）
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
          hidden
          aria-label="選擇 Markdown 或 zip 檔"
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
          支援 .md、.markdown、.txt，以及包含它們的 .zip（例如「匯出備份」下載的檔案）；每則筆記最大{" "}
          {kb(MAX_IMPORT_FILE_BYTES)}。筆記裡連到的圖片和附件（在 zip 或所選資料夾裡）會一起上傳，每個最大 25 MB。
        </p>
      </div>
      {addError && (
        <p role="alert" className="rounded-lg bg-red-50 px-4 py-2 text-sm text-red-600">
          {addError}
        </p>
      )}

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
              {selectedAssets > 0 && `（含 ${selectedAssets} 個附件）`}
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
            <button
              onClick={() => {
                setItems([]);
                setPool(new Map());
              }}
              className="ml-auto text-xs text-stone-500 hover:text-red-600"
            >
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
                          assetCount(i.note!.file) > 0 && `🖼️ ${assetCount(i.note!.file)} 個附件`,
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
            {progress
              ? `匯入中… ${progress.done} / ${progress.total} 則${
                  progress.filesTotal ? `（附件 ${progress.files} / ${progress.filesTotal}）` : ""
                }`
              : `匯入 ${selected.length} 則筆記${selectedAssets ? `與 ${selectedAssets} 個附件` : ""}`}
          </button>
        </>
      )}
    </div>
  );
}
