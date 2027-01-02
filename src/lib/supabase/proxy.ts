import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { hasSupabaseEnv, supabaseKey, supabaseUrl } from "./env";

const PUBLIC_PATHS = ["/login", "/auth"];

export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });
  if (!hasSupabaseEnv) return response;

  const supabase = createServerClient(supabaseUrl, supabaseKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options),
        );
        Object.entries(headers ?? {}).forEach(([key, value]) =>
          response.headers.set(key, value),
        );
      },
    },
  });

  // 必須緊接在建立 client 之後呼叫，以刷新過期的 token
  const { data } = await supabase.auth.getClaims();
  const path = request.nextUrl.pathname;
  // /s/<token> 是分享給沒有帳號的人看的筆記（注意不能寫成 "/s"，會連 /share、/search 都放行）
  // /api/mcp/<金鑰> 是 Claude 的筆記連接器，用網址裡的金鑰辨識，不需要登入
  const isPublic =
    PUBLIC_PATHS.some((p) => path.startsWith(p)) || path.startsWith("/s/") || path.startsWith("/api/mcp/");

  if (!data?.claims && !isPublic) {
    // 記住原本要去的頁面（例如從手機分享進來），登入後回到那裡
    const url = request.nextUrl.clone();
    const next = request.nextUrl.pathname + request.nextUrl.search;
    url.pathname = "/login";
    url.search = next === "/" ? "" : `?next=${encodeURIComponent(next)}`;
    return NextResponse.redirect(url);
  }

  return response;
}
