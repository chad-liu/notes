import { createClient } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { handleMcpBody } from "@/lib/mcp";
import { hashMcpToken, isMcpToken } from "@/lib/mcp-token";
import { supabaseKey, supabaseUrl } from "@/lib/supabase/env";

/**
 * 筆記連接器（MCP）端點：/api/mcp/<金鑰>。
 * 沒有登入 session，靠網址裡的金鑰辨識使用者；資料庫函式（0011、0012 的 mcp_*）會再驗一次金鑰，
 * 寫入函式還會檢查這把金鑰有沒有開「允許寫入」。
 */
export async function POST(request: NextRequest, ctx: RouteContext<"/api/mcp/[token]">) {
  const { token } = await ctx.params;
  const notFound = () => NextResponse.json({ error: "找不到這個連接器，金鑰可能已撤銷" }, { status: 404 });
  if (!isMcpToken(token)) return notFound();

  const supabase = createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const tokenHash = hashMcpToken(token);
  // 'write'、'read'，無效是 null
  const { data: access, error } = await supabase.rpc("mcp_token_access", { p_token_hash: tokenHash });
  if (error) {
    console.error("mcp_token_access 失敗：", error);
    return NextResponse.json({ error: "暫時無法使用，請稍後再試" }, { status: 503 });
  }
  if (access !== "read" && access !== "write") return notFound();

  const result = await handleMcpBody(
    {
      rpc: async (fn, args) => {
        const { data, error } = await supabase.rpc(fn, args);
        return { data, error };
      },
      tokenHash,
      canWrite: access === "write",
      origin: request.nextUrl.origin,
    },
    await request.text(),
  );
  // 全部都是通知時回 202
  if (!result) return new NextResponse(null, { status: 202 });
  return NextResponse.json(result.json, { status: result.status, headers: { "Cache-Control": "no-store" } });
}

// 無狀態模式：不提供伺服器推播串流，也沒有 session 可以結束
const notAllowed = () => new NextResponse(null, { status: 405, headers: { Allow: "POST" } });
export const GET = notAllowed;
export const DELETE = notAllowed;
