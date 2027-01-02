// 匯入時的附件：找出 Markdown 裡指向 zip（或所選資料夾）中其他檔案的連結，上傳後換成 /files/… 連結。
// 支援 ![說明](images/a.png)、[檔案](<附件/報告 1.pdf>)、本 App 匯出的 ../attachments/…，以及 Obsidian 的 ![[a.png]]。

import { decodeText } from "./import";

export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif|heic|heif|ico)$/i;
const MARKDOWN_EXT = /\.(md|markdown|mdown|mkd)$/i;

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  avif: "image/avif",
  heic: "image/heic",
  heif: "image/heif",
  ico: "image/x-icon",
  pdf: "application/pdf",
  txt: "text/plain",
  csv: "text/csv",
  json: "application/json",
  zip: "application/zip",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export const mimeFor = (path: string) =>
  MIME[path.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() ?? ""] ?? "application/octet-stream";

export const fileName = (path: string) => path.split("/").pop() ?? path;

/** 路徑正規化：反斜線換成 /、處理 . 與 ..；跑出根目錄就回傳 null */
export function normalizePath(path: string): string | null {
  const out: string[] = [];
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!out.length) return null;
      out.pop();
    } else out.push(part);
  }
  return out.join("/");
}

const dirName = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** 不該匯入的檔案：macOS 的 __MACOSX、.DS_Store、._ 開頭的資源檔 */
export const isJunkPath = (path: string) =>
  /(^|\/)__MACOSX\//.test(path) || /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(path) || /(^|\/)\._/.test(path);

/**
 * zip 裡沒標 UTF-8 的檔名（例如 Windows 內建壓縮的中文檔名）會被當成 Latin-1 讀進來變亂碼：
 * 把它還原成位元組，再試 UTF-8、Big5。只在結果看起來正常（有中文、沒有無法解碼的字）時才採用。
 */
export function fixZipName(name: string) {
  if (!/[\u0080-\u00ff]/.test(name) || /[^\u0000-\u00ff]/.test(name)) return name;
  const bytes = Uint8Array.from(name, (c) => c.charCodeAt(0));
  const fixed = decodeText(bytes);
  return /[\u3000-\u9fff\uff00-\uffef]/.test(fixed) && !fixed.includes("\ufffd") ? fixed : name;
}

/** 可以拿來比對的檔案清單 */
export class AssetIndex {
  private exact = new Set<string>();
  private lower = new Map<string, string | null>();
  private byName = new Map<string, string | null>();

  constructor(paths: Iterable<string>) {
    for (const p of paths) {
      this.exact.add(p);
      const l = p.toLowerCase();
      this.lower.set(l, this.lower.has(l) ? null : p);
      const n = fileName(p).toLowerCase();
      this.byName.set(n, this.byName.has(n) ? null : p); // 重複的檔名不拿來猜
    }
  }

  /** 從 Markdown 檔所在位置解析連結目標；找不到回傳 null */
  resolve(target: string, fromFile: string, { byNameFallback = false } = {}): string | null {
    const dir = dirName(fromFile);
    const candidates = [normalizePath(dir ? `${dir}/${target}` : target), normalizePath(target)];
    for (const c of candidates) {
      if (!c) continue;
      if (this.exact.has(c)) return c;
      const l = this.lower.get(c.toLowerCase());
      if (l) return l;
    }
    if (byNameFallback) return this.byName.get(fileName(target).toLowerCase()) ?? null;
    return null;
  }
}

export type AssetRef = {
  /** 在內容中的位置（整個 ![…](…) 或 ![[…]]） */
  start: number;
  end: number;
  /** 對應到的檔案路徑 */
  path: string;
  image: boolean;
  /** 顯示文字（圖片的說明、連結文字） */
  label: string;
  /** Markdown 連結的原始寫法，用來換掉網址時保留格式 */
  kind: "markdown" | "wiki";
  /** markdown：連結目標在內容中的位置 */
  targetStart?: number;
  targetEnd?: number;
};

const MD_LINK = /(!?)\[((?:[^\]\\\n]|\\.)*)\]\(\s*(<[^>\n]+>|[^)\s]+)(\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g;
const WIKI = /(!?)\[\[([^[\]|\n]+?)(?:\|([^[\]\n]*))?\]\]/g;

function codeRanges(content: string) {
  const ranges: [number, number][] = [];
  for (const m of content.matchAll(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*$|(?![\s\S]))/gm)) {
    ranges.push([m.index!, m.index! + m[0].length]);
  }
  for (const m of content.matchAll(/`[^`\n]+`/g)) ranges.push([m.index!, m.index! + m[0].length]);
  return ranges;
}

function decodeTarget(raw: string) {
  let t = raw.startsWith("<") ? raw.slice(1, -1) : raw;
  t = t.replace(/[?#].*$/, "");
  try {
    t = decodeURIComponent(t);
  } catch {
    // 不是合法的百分比編碼就照原樣
  }
  return t;
}

/** 找出內容裡指向清單中檔案的連結（略過程式碼、網址、站內路徑、其他 Markdown 檔） */
export function findAssetRefs(content: string, fromFile: string, index: AssetIndex): AssetRef[] {
  const code = codeRanges(content);
  const inCode = (i: number) => code.some(([s, e]) => i >= s && i < e);
  const refs: AssetRef[] = [];

  for (const m of content.matchAll(MD_LINK)) {
    if (inCode(m.index!)) continue;
    const raw = m[3];
    if (/^([a-z][a-z0-9+.-]*:|\/|#)/i.test(raw)) continue; // 網址、mailto、/files/…、錨點
    const target = decodeTarget(raw);
    if (!target || MARKDOWN_EXT.test(target)) continue;
    const path = index.resolve(target, fromFile);
    if (!path) continue;
    const targetStart = m.index! + m[0].indexOf(raw, m[1].length + m[2].length + 2);
    refs.push({
      start: m.index!,
      end: m.index! + m[0].length,
      path,
      image: m[1] === "!",
      label: m[2],
      kind: "markdown",
      targetStart,
      targetEnd: targetStart + raw.length,
    });
  }

  for (const m of content.matchAll(WIKI)) {
    if (inCode(m.index!)) continue;
    const target = m[2].trim();
    if (!/\.[a-z0-9]{1,8}$/i.test(target) || MARKDOWN_EXT.test(target)) continue; // 沒副檔名的是筆記連結
    const path = index.resolve(target, fromFile, { byNameFallback: true });
    if (!path) continue;
    const alias = m[3]?.trim();
    refs.push({
      start: m.index!,
      end: m.index! + m[0].length,
      path,
      // Obsidian 的 ![[圖|300]] 是寬度，不是說明文字
      image: m[1] === "!" && IMAGE_EXT.test(path),
      label: alias && !/^\d+(x\d+)?$/.test(alias) ? alias : fileName(path).replace(/\.[^.]+$/, ""),
      kind: "wiki",
    });
  }
  return refs.sort((a, b) => a.start - b.start);
}

const escapeLabel = (s: string) => s.replace(/[[\]\\]/g, "\\$&");

/** 把連結換成上傳後的網址（urls：檔案路徑 → /files/…）；沒有網址的保持原樣 */
export function rewriteAssetRefs(content: string, refs: AssetRef[], urls: Map<string, string>) {
  let out = "";
  let pos = 0;
  for (const r of refs) {
    const url = urls.get(r.path);
    if (!url || r.start < pos) continue;
    const name = fileName(r.path);
    const link = r.image ? url : `${url}?download=${encodeURIComponent(name)}`;
    if (r.kind === "markdown") {
      // 只換網址，保留原本的說明文字與 title
      out += content.slice(pos, r.targetStart) + link;
      pos = r.targetEnd!;
    } else {
      out += content.slice(pos, r.start);
      out += r.image ? `![${escapeLabel(r.label)}](${link})` : `[📎 ${escapeLabel(r.label)}](${link})`;
      pos = r.end;
    }
  }
  return out + content.slice(pos);
}
