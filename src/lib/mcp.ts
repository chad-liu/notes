// 筆記連接器：MCP（Model Context Protocol）伺服器，讓 Claude 唯讀地搜尋、讀取筆記。
// 走 Streamable HTTP 的無狀態模式：每個 POST 是一則（或一批）JSON-RPC 訊息，直接回 JSON。
// 資料庫存取由呼叫端傳入的 rpc 負責（正式環境是 Supabase，測試時可以換成假的）。

import { formatDateTime, parseTags, todayISO } from "./format";
import { isRealDate } from "./import";
import { parseQuery } from "./search";
import { NOTE_TYPES, type NoteType } from "./types";

export type Rpc = (
  fn: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string } | null }>;

export type McpContext = {
  rpc: Rpc;
  /** 連接器金鑰的 SHA-256 */
  tokenHash: string;
  /** 這個連接器能不能寫入（新增筆記、補充內容） */
  canWrite: boolean;
  /** App 網址（給筆記連結用） */
  origin: string;
};

type JsonRpcMessage = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};
type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
};

const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_CONTENT = 30_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPES = NOTE_TYPES.map((t) => t.type);

const typeLabel = (t: string) => NOTE_TYPES.find((x) => x.type === t)?.label ?? t;
const date = (iso: string | null | undefined) => (iso ? formatDateTime(iso).slice(0, 10) : "");
const tagText = (tags: string[] | null | undefined) => (tags?.length ? tags.map((t) => `#${t}`).join(" ") : "");

const instructions = (
  canWrite: boolean,
) => `這是使用者個人筆記 App「我的筆記」的連接器（繁體中文）${canWrite ? "，可以讀取，也可以新增筆記、在筆記後面補充內容（不能刪除或覆蓋）" : "，唯讀"}。
筆記類型：筆記(note)、速記(quick)、日誌(journal)、新聞剪藏(news)。內容是 Markdown，[[標題]] 是連到其他筆記的連結。
建議流程：先用 search_notes 找相關筆記（或用 list_notes、get_overview 瀏覽），再用 get_notes 讀全文後整理。
回答時可以附上筆記的連結，讓使用者點回 App。${
  canWrite
    ? "\n寫入時：只有使用者要求時才新增或修改筆記；補充內容前先用 get_notes 確認是哪一則；完成後附上筆記連結。"
    : ""
}`;

const READ_TOOLS = [
  {
    name: "search_notes",
    title: "搜尋筆記",
    description:
      "全文搜尋筆記（標題、內容、標籤，支援中文），依相關度排序並附摘要。" +
      '語法：空白分隔的多個詞都要出現、-詞 排除、"完整片語"、#標籤 只搜該標籤。回傳 id，可再用 get_notes 讀全文。',
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "搜尋字串，例如：滾石唱片、李宗盛 -演唱會、#音樂 專輯" },
        type: {
          type: "string",
          enum: TYPES,
          description: "只搜某一類：note 筆記、quick 速記、journal 日誌、news 新聞",
        },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "最多回傳幾則（預設 20）" },
      },
      required: ["query"],
    },
  },
  {
    name: "get_notes",
    title: "讀取筆記全文",
    description: "依 id 讀取筆記的完整內容（Markdown）、標籤、筆記本、日期。一次最多 10 則。",
    inputSchema: {
      type: "object",
      properties: {
        ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 10, description: "筆記 id" },
      },
      required: ["ids"],
    },
  },
  {
    name: "list_notes",
    title: "列出筆記",
    description: "列出筆記（釘選的在前，其餘依最後修改時間），可依類型、標籤、筆記本篩選，附內容開頭。",
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", enum: TYPES, description: "note 筆記、quick 速記、journal 日誌、news 新聞" },
        tag: { type: "string", description: "標籤名稱（不含 #）" },
        notebook: { type: "string", description: "筆記本名稱" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "最多幾則（預設 20）" },
        offset: { type: "integer", minimum: 0, description: "略過前幾則（分頁用）" },
      },
    },
  },
  {
    name: "get_overview",
    title: "筆記概覽",
    description: "各類型筆記數、所有筆記本（含筆記數）、常用標籤。適合先了解有哪些筆記。",
    inputSchema: { type: "object", properties: {} },
  },
].map((t) => ({ ...t, annotations: { title: t.title, readOnlyHint: true, openWorldHint: false } }));

const WRITE_TOOLS = [
  {
    name: "create_note",
    title: "新增筆記",
    description:
      "新增一則筆記（或速記），內容用 Markdown。可以加標籤、放進筆記本（名稱不存在會自動建立）。回傳新筆記的 id 與連結。",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "標題" },
        content: { type: "string", description: "內容（Markdown）" },
        tags: {
          type: "array",
          items: { type: "string" },
          maxItems: 20,
          description: "標籤（不含 #，不能有空白或逗號）",
        },
        notebook: { type: "string", description: "筆記本名稱（可省略）" },
        type: { type: "string", enum: ["note", "quick"], description: "note 筆記（預設）、quick 速記" },
      },
      required: ["title", "content"],
    },
  },
  {
    name: "append_to_note",
    title: "在筆記後面補充內容",
    description:
      "在一則現有筆記的最後面加上內容（空一行接在後面），原本的內容不會被改動。修改前的版本會保留在 App 的版本紀錄。",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "筆記 id（用 search_notes 或 list_notes 取得）" },
        content: { type: "string", description: "要加上的內容（Markdown）" },
      },
      required: ["id", "content"],
    },
  },
  {
    name: "append_to_journal",
    title: "寫進日誌",
    description: "把內容加到某一天的日誌最後面；那天還沒有日誌就建立一篇。日期預設是今天（台北時間）。",
    inputSchema: {
      type: "object",
      properties: {
        content: { type: "string", description: "要加上的內容（Markdown）" },
        date: { type: "string", description: "日期，格式 YYYY-MM-DD（省略就是今天）" },
      },
      required: ["content"],
    },
  },
].map((t) => ({
  ...t,
  annotations: {
    title: t.title,
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
}));

const toolsFor = (canWrite: boolean) => (canWrite ? [...READ_TOOLS, ...WRITE_TOOLS] : READ_TOOLS);
const NO_WRITE =
  "這個連接器是唯讀的。要讓 Claude 寫入，請到 App 的「🤖 Claude 連接器」頁，打開這個連接器的「允許寫入」。";

class ToolError extends Error {}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const int = (v: unknown, fallback: number, min: number, max: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(Math.max(Math.trunc(v), min), max) : fallback;
const noteType = (v: unknown) => {
  const t = str(v);
  if (!t) return null;
  if (!TYPES.includes(t as NoteType)) throw new ToolError(`type 只能是 ${TYPES.join("、")}`);
  return t;
};

async function call<T>(ctx: McpContext, fn: string, args: Record<string, unknown>) {
  const { data, error } = await ctx.rpc(fn, { p_token_hash: ctx.tokenHash, ...args });
  if (error) {
    console.error(`${fn} 失敗：`, error);
    throw new ToolError("存取筆記時發生錯誤，請稍後再試。");
  }
  return data as T;
}

type SearchRow = {
  id: string;
  type: string;
  title: string;
  tags: string[];
  updated_at: string;
  snippet: string;
  total: number;
};
type NoteRow = {
  id: string;
  type: string;
  title: string;
  content: string;
  tags: string[];
  notebook: string | null;
  journal_date: string | null;
  source_url: string | null;
  created_at: string;
  updated_at: string;
};
type ListRow = {
  id: string;
  type: string;
  title: string;
  tags: string[];
  notebook: string | null;
  journal_date: string | null;
  updated_at: string;
  excerpt: string | null;
};

async function runTool(ctx: McpContext, name: string, args: Record<string, unknown>): Promise<string> {
  const link = (id: string) => `${ctx.origin}/notes/${id}`;

  if (name === "search_notes") {
    const query = str(args.query);
    const q = parseQuery(query);
    if (!q.terms.length && !q.tags.length) throw new ToolError("請提供搜尋關鍵字或 #標籤。");
    const rows = await call<SearchRow[]>(ctx, "mcp_search_notes", {
      terms: q.terms,
      excluded: q.excluded,
      p_tags: q.tags,
      p_type: noteType(args.type),
      p_limit: int(args.limit, 20, 1, 50),
    });
    if (!rows?.length) return `找不到符合「${query}」的筆記。`;
    const total = Number(rows[0].total ?? rows.length);
    const lines = rows.map(
      (r, i) =>
        `${i + 1}. **${r.title || "(未命名)"}**（${typeLabel(r.type)}${r.tags?.length ? ` · ${tagText(r.tags)}` : ""} · ${date(r.updated_at)}）\n` +
        `   id: ${r.id} · ${link(r.id)}\n` +
        (r.snippet ? `   摘要：${r.snippet}\n` : ""),
    );
    return `搜尋「${query}」找到 ${total} 則${total > rows.length ? `（顯示前 ${rows.length} 則）` : ""}：\n\n${lines.join("\n")}`;
  }

  if (name === "get_notes") {
    const ids = Array.isArray(args.ids) ? args.ids.map(str).filter((id) => UUID.test(id)) : [];
    if (!ids.length) throw new ToolError("請提供筆記 id（可以先用 search_notes 或 list_notes 取得）。");
    if (ids.length > 10) throw new ToolError("一次最多讀取 10 則筆記。");
    const rows = await call<NoteRow[]>(ctx, "mcp_get_notes", { p_ids: ids });
    const found = new Set((rows ?? []).map((r) => r.id));
    const missing = ids.filter((id) => !found.has(id));
    const parts = (rows ?? []).map((n) => {
      const meta = [
        `id: ${n.id}`,
        `類型：${typeLabel(n.type)}`,
        n.notebook && `筆記本：${n.notebook}`,
        n.tags?.length && `標籤：${tagText(n.tags)}`,
        n.journal_date && `日期：${n.journal_date}`,
        `建立：${date(n.created_at)}`,
        `更新：${date(n.updated_at)}`,
        n.source_url && `原文：${n.source_url}`,
        `連結：${link(n.id)}`,
      ].filter(Boolean);
      const content =
        n.content.length > MAX_CONTENT
          ? `${n.content.slice(0, MAX_CONTENT)}\n\n（內容太長，只顯示前 ${MAX_CONTENT} 字）`
          : n.content || "（沒有內容）";
      return `# ${n.title || "(未命名)"}\n${meta.map((m) => `- ${m}`).join("\n")}\n\n${content}`;
    });
    if (missing.length) parts.push(`找不到這些筆記（可能已刪除）：${missing.join("、")}`);
    return parts.join("\n\n---\n\n");
  }

  if (name === "list_notes") {
    const limit = int(args.limit, 20, 1, 100);
    const offset = int(args.offset, 0, 0, 100_000);
    const rows = await call<ListRow[]>(ctx, "mcp_list_notes", {
      p_type: noteType(args.type),
      p_tag: str(args.tag).replace(/^#/, "") || null,
      p_notebook: str(args.notebook) || null,
      p_limit: limit,
      p_offset: offset,
    });
    if (!rows?.length) return offset ? "沒有更多筆記了。" : "沒有符合條件的筆記。";
    const lines = rows.map(
      (r, i) =>
        `${offset + i + 1}. **${r.title || "(未命名)"}**（${typeLabel(r.type)}${r.notebook ? ` · 📓${r.notebook}` : ""}${
          r.tags?.length ? ` · ${tagText(r.tags)}` : ""
        } · ${r.journal_date ?? date(r.updated_at)}）\n   id: ${r.id}${r.excerpt ? `\n   ${r.excerpt}` : ""}`,
    );
    const more = rows.length === limit ? `\n\n（可能還有更多，用 offset=${offset + limit} 看下一頁）` : "";
    return lines.join("\n") + more;
  }

  if (name === "get_overview") {
    const o = await call<{
      types: Record<string, number>;
      notebooks: { name: string; count: number }[];
      tags: { tag: string; count: number }[];
    } | null>(ctx, "mcp_overview", {});
    if (!o) throw new ToolError("讀取概覽失敗。");
    const types = TYPES.map((t) => `${typeLabel(t)} ${o.types[t] ?? 0} 則`).join("、");
    const notebooks = o.notebooks.length ? o.notebooks.map((n) => `${n.name}（${n.count}）`).join("、") : "（沒有）";
    const tags = o.tags.length ? o.tags.map((t) => `#${t.tag}（${t.count}）`).join(" ") : "（沒有）";
    return `筆記數：${types}\n筆記本：${notebooks}\n常用標籤：${tags}`;
  }

  // ---- 寫入（toolsFor 已經確認這個連接器可以寫入） ----
  const text = (v: unknown, label: string) => {
    const t = typeof v === "string" ? v.replace(/\s+$/, "") : "";
    if (!t.trim()) throw new ToolError(`請提供${label}。`);
    return t;
  };

  if (name === "create_note") {
    const title = str(args.title);
    const content = typeof args.content === "string" ? args.content : "";
    if (!title && !content.trim()) throw new ToolError("請提供標題或內容。");
    const tags = Array.isArray(args.tags) ? parseTags(args.tags.filter((t) => typeof t === "string").join(",")) : [];
    const rows = await call<{ id: string; title: string }[]>(ctx, "mcp_create_note", {
      p_title: title || "(未命名)",
      p_content: content,
      p_tags: tags.slice(0, 20),
      p_notebook: str(args.notebook) || null,
      p_type: args.type === "quick" ? "quick" : "note",
    });
    if (!rows?.length) throw new ToolError(NO_WRITE);
    return `已新增筆記「${rows[0].title}」\nid: ${rows[0].id}\n連結：${link(rows[0].id)}`;
  }

  if (name === "append_to_note") {
    const id = str(args.id);
    if (!UUID.test(id)) throw new ToolError("請提供正確的筆記 id（可以先用 search_notes 取得）。");
    const rows = await call<{ id: string; title: string }[]>(ctx, "mcp_append_note", {
      p_id: id,
      p_text: text(args.content, "要加上的內容"),
    });
    if (!rows?.length) throw new ToolError("找不到這則筆記（可能已刪除或在垃圾桶裡），或這個連接器沒有寫入權限。");
    return `已在「${rows[0].title}」後面補充內容\n連結：${link(rows[0].id)}`;
  }

  if (name === "append_to_journal") {
    const date = str(args.date) || todayISO();
    if (!isRealDate(date)) throw new ToolError("日期格式要是 YYYY-MM-DD，而且必須是存在的日期。");
    const rows = await call<{ id: string; title: string; created: boolean }[]>(ctx, "mcp_append_journal", {
      p_date: date,
      p_text: text(args.content, "要寫進日誌的內容"),
    });
    if (!rows?.length) throw new ToolError(NO_WRITE);
    return `${rows[0].created ? "已建立" : "已寫進"}「${rows[0].title}」\n連結：${link(rows[0].id)}`;
  }

  throw new ToolError(`沒有這個工具：${name}`);
}

async function handleOne(ctx: McpContext, msg: JsonRpcMessage): Promise<JsonRpcResponse | null> {
  // 沒有 id 的是通知（例如 notifications/initialized），不用回覆
  if (msg.id === undefined || msg.id === null) return null;
  const reply = (result: unknown): JsonRpcResponse => ({ jsonrpc: "2.0", id: msg.id!, result });
  const fail = (code: number, message: string): JsonRpcResponse => ({
    jsonrpc: "2.0",
    id: msg.id!,
    error: { code, message },
  });

  switch (msg.method) {
    case "initialize": {
      const requested = str(msg.params?.protocolVersion);
      return reply({
        protocolVersion: SUPPORTED_VERSIONS.includes(requested) ? requested : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "notes", title: "我的筆記", version: "1.0.0" },
        instructions: instructions(ctx.canWrite),
      });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: toolsFor(ctx.canWrite) });
    case "tools/call": {
      const name = str(msg.params?.name);
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      if (!toolsFor(ctx.canWrite).some((t) => t.name === name)) {
        // 唯讀連接器被叫用寫入工具：回一般的工具錯誤，讓 Claude 能把原因告訴使用者
        if (WRITE_TOOLS.some((t) => t.name === name)) {
          return reply({ content: [{ type: "text", text: NO_WRITE }], isError: true });
        }
        return fail(-32602, `沒有這個工具：${name}`);
      }
      try {
        return reply({ content: [{ type: "text", text: await runTool(ctx, name, args) }] });
      } catch (e) {
        const message = e instanceof ToolError ? e.message : "發生錯誤，請稍後再試。";
        if (!(e instanceof ToolError)) console.error("MCP 工具錯誤：", e);
        return reply({ content: [{ type: "text", text: message }], isError: true });
      }
    }
    case "resources/list":
      return reply({ resources: [] });
    case "prompts/list":
      return reply({ prompts: [] });
    default:
      return fail(-32601, `不支援的方法：${msg.method}`);
  }
}

/** 處理一個 POST 的內容；回傳 null 表示全部都是通知（回 202） */
export async function handleMcpBody(ctx: McpContext, body: string): Promise<{ status: number; json: unknown } | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { status: 400, json: { jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON 格式錯誤" } } };
  }
  const batch = Array.isArray(parsed);
  const messages = (batch ? parsed : [parsed]) as JsonRpcMessage[];
  if (!messages.length || messages.some((m) => !m || typeof m !== "object")) {
    return { status: 400, json: { jsonrpc: "2.0", id: null, error: { code: -32600, message: "無效的請求" } } };
  }
  const responses = (await Promise.all(messages.map((m) => handleOne(ctx, m)))).filter((r) => r !== null);
  if (!responses.length) return null;
  return { status: 200, json: batch ? responses : responses[0] };
}
