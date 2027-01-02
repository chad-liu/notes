// 匯入 Markdown：解析檔案（含本 App 匯出的 front matter）。瀏覽器（預覽）和伺服器（再驗一次）共用。

import { parseTags } from "./format";
import { NOTE_TYPES, type NoteType } from "./types";

export type ImportNote = {
  /** 原始檔名（顯示用） */
  file: string;
  /** 瀏覽器先產生的筆記 id（附件要先上傳到這則筆記的資料夾）；沒有就由資料庫產生 */
  id?: string | null;
  title: string;
  content: string;
  type: NoteType;
  tags: string[];
  notebook: string | null;
  journal_date: string | null;
  source_url: string | null;
  pinned: boolean;
  created_at: string | null;
  updated_at: string | null;
};

/** 單一檔案上限（Vercel 一次請求最多約 4.5 MB） */
export const MAX_IMPORT_FILE_BYTES = 3 * 1024 * 1024;
export const MAX_TITLE = 500;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** 真的存在的日期（JS 會把 2024-02-30 當成 3/1，資料庫則會拒絕，所以要來回比對） */
export function isRealDate(s: string) {
  if (!ISO_DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** 先當 UTF-8 解碼，不是合法 UTF-8 就當 Big5（舊的繁體中文檔案）；去掉 BOM */
export function decodeText(bytes: ArrayBuffer | Uint8Array) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    text = new TextDecoder("big5").decode(buf);
  }
  return text.replace(/^\uFEFF/, "");
}

/** front matter 的值：去掉引號（JSON 字串也算） */
function scalar(raw: string): string {
  const v = raw.trim();
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
    try {
      return String(JSON.parse(v));
    } catch {
      return v.slice(1, -1);
    }
  }
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

/** 解析簡單的 YAML front matter：key: value、key: [a, b]、以及 key: 後面接 - 項目 的清單 */
function parseFrontMatter(block: string) {
  const data: Record<string, string | string[]> = {};
  let listKey: string | null = null;
  for (const line of block.split(/\r?\n/)) {
    const item = line.match(/^\s*-\s+(.*)$/);
    if (item && listKey) {
      (data[listKey] as string[]).push(scalar(item[1]));
      continue;
    }
    const m = line.match(/^([A-Za-z_\u4e00-\u9fff][\w\u4e00-\u9fff-]*)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (value === "") {
      data[key] = [];
      listKey = key;
    } else if (value.startsWith("[") && value.endsWith("]")) {
      const inner = value.slice(1, -1).trim();
      data[key] = inner
        ? (inner.match(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,]+/g) ?? []).map(scalar).filter(Boolean)
        : [];
      listKey = null;
    } else {
      data[key] = scalar(value);
      listKey = null;
    }
  }
  return data;
}

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

function toType(v: string): NoteType | null {
  const s = v.trim().toLowerCase();
  const found = NOTE_TYPES.find((t) => t.type === s || t.label === v.trim());
  if (found) return found.type;
  if (s === "journal" || v.includes("日記")) return "journal";
  return null;
}

function toIso(v: string): string | null {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** 檔名去掉副檔名和資料夾 */
export function baseName(fileName: string) {
  return (fileName.split(/[\\/]/).pop() ?? fileName).replace(/\.(md|markdown|mdown|mkd|txt)$/i, "").trim();
}

/**
 * 解析一個 Markdown 檔：
 * - 有 front matter（--- 開頭）就讀 title、type、notebook、tags、date、source、pinned、created、updated
 * - 沒有 title 時，用開頭的「# 標題」（並從內容拿掉那一行），再沒有就用檔名
 * - 檔名是 YYYY-MM-DD 且沒有指定類型時，當成那天的日誌
 */
export function parseMarkdownFile(fileName: string, text: string): ImportNote {
  let body = text.replace(/^\uFEFF/, "");
  let fm: Record<string, string | string[]> = {};
  const m = body.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (m) {
    fm = parseFrontMatter(m[1]);
    body = body.slice(m[0].length);
  }

  let title = first(fm.title);
  if (!title) {
    const h = body.match(/^\s*#[ \t]+(.+?)[ \t#]*(?:\r?\n|$)/);
    if (h) {
      title = h[1].trim();
      body = body.slice(h.index! + h[0].length);
    }
  }
  const name = baseName(fileName);
  if (!title) title = name || "(未命名)";

  let type = toType(first(fm.type)) ?? "note";
  let journal = first(fm.date) || first(fm.journal_date);
  if (!first(fm.type) && isRealDate(name)) {
    type = "journal";
    journal ||= name;
  }
  const journal_date = isRealDate(journal) ? journal : null;
  if (type === "journal" && !journal_date) type = "note";

  const rawTags = fm.tags ?? fm.tag;
  const tags = parseTags(Array.isArray(rawTags) ? rawTags.join(",") : (rawTags ?? ""));
  const source = first(fm.source) || first(fm.source_url) || first(fm.url);

  return {
    file: fileName,
    title: title.slice(0, MAX_TITLE),
    content: body.replace(/^(\s*\r?\n)+/, "").replace(/\s+$/, ""),
    type,
    tags: tags.slice(0, 50),
    notebook: first(fm.notebook) || null,
    journal_date: type === "journal" ? journal_date : null,
    source_url: /^https?:\/\//i.test(source) ? source.slice(0, 2000) : null,
    pinned: first(fm.pinned).toLowerCase() === "true",
    created_at: toIso(first(fm.created) || first(fm.created_at)),
    updated_at: toIso(first(fm.updated) || first(fm.updated_at)),
  };
}

/** 伺服器收到的資料不可信：逐欄檢查、截斷，不合格就回傳 null */
export function normalizeImportNote(input: unknown): ImportNote | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  const s = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  const type = NOTE_TYPES.some((t) => t.type === o.type) ? (o.type as NoteType) : "note";
  const date = s(o.journal_date, 10);
  const journal_date = type === "journal" && isRealDate(date) ? date : null;
  const iso = (v: unknown) =>
    typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null;
  const content = s(o.content, MAX_IMPORT_FILE_BYTES);
  const title = s(o.title, MAX_TITLE).trim();
  if (!title && !content.trim()) return null;
  const source = s(o.source_url, 2000);
  const id = s(o.id, 36).toLowerCase();
  return {
    file: s(o.file, 300),
    id: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) ? id : null,
    title: title || "(未命名)",
    content,
    type: journal_date || type !== "journal" ? type : "note",
    tags: Array.isArray(o.tags) ? parseTags(o.tags.filter((t) => typeof t === "string").join(",")).slice(0, 50) : [],
    notebook: s(o.notebook, 100).trim() || null,
    journal_date,
    source_url: /^https?:\/\//i.test(source) ? source : null,
    pinned: o.pinned === true,
    created_at: iso(o.created_at),
    updated_at: iso(o.updated_at),
  };
}
