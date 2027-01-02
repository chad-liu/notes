"use client";

import { startTransition, useState, useTransition } from "react";
import { createMcpToken, revokeMcpToken, setMcpTokenWrite } from "@/app/actions/mcp";
import { formatDateTime } from "@/lib/format";

export type TokenRow = {
  id: string;
  name: string;
  created_at: string;
  last_used_at: string | null;
  can_write: boolean;
};

export default function ConnectorManager({ tokens }: { tokens: TokenRow[] }) {
  const [name, setName] = useState("Claude");
  const [canWrite, setCanWrite] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();

  const create = () =>
    start(async () => {
      setError(null);
      const res = await createMcpToken(name, canWrite);
      // await 之後的更新要再包一次 transition，才會跟伺服器送來的新列表一起顯示
      startTransition(() => {
        if (!res.ok) return setError(res.error);
        setCreated(`${window.location.origin}/api/mcp/${res.token}`);
        setCopied(false);
      });
    });

  const copy = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created);
      setCopied(true);
    } catch {
      (document.getElementById("connector-url") as HTMLInputElement | null)?.select();
    }
  };

  const toggleWrite = (t: TokenRow) => {
    const next = !t.can_write;
    if (next && !confirm(`讓「${t.name}」可以寫入？Claude 將能新增筆記、在筆記或日誌後面補充內容（不能刪除）。`))
      return;
    start(async () => {
      const res = await setMcpTokenWrite(t.id, next);
      startTransition(() => (res.ok ? setError(null) : setError(res.error ?? "切換失敗")));
    });
  };

  const revoke = (t: TokenRow) => {
    if (!confirm(`撤銷「${t.name}」？用這個網址的連接器會立刻失效。`)) return;
    start(async () => {
      const res = await revokeMcpToken(t.id);
      startTransition(() => (res.ok ? setError(null) : setError(res.error ?? "撤銷失敗")));
    });
  };

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-stone-200 bg-surface p-5">
        <h2 className="mb-2 font-semibold">1. 建立連接器網址</h2>
        {created ? (
          <div className="space-y-2 text-sm">
            <p className="text-amber-800">
              ⚠️ 這個網址只會顯示這一次，請現在複製。拿到網址的人就能讀你的筆記，不要分享給別人。
            </p>
            <div className="flex gap-2">
              <input
                id="connector-url"
                readOnly
                value={created}
                aria-label="連接器網址"
                onFocus={(e) => e.target.select()}
                className="min-w-0 flex-1 rounded-md border border-stone-300 bg-stone-50 px-2 py-1.5 font-mono text-xs"
              />
              <button
                onClick={copy}
                className="rounded-full bg-brand-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-brand-700"
              >
                {copied ? "已複製 ✓" : "複製"}
              </button>
            </div>
            <button onClick={() => setCreated(null)} className="text-xs text-stone-500 hover:text-accent">
              完成
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={100}
              aria-label="連接器名稱"
              placeholder="名稱（例如：Claude 手機）"
              className="min-w-0 flex-1 rounded-md border border-stone-300 bg-surface px-3 py-1.5 outline-none focus:border-brand-500"
            />
            <button
              onClick={create}
              disabled={busy}
              className="rounded-full bg-brand-600 px-4 py-1.5 font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {busy ? "建立中…" : "建立網址"}
            </button>
            <label className="flex basis-full items-center gap-2 text-stone-600">
              <input
                type="checkbox"
                checked={canWrite}
                onChange={(e) => setCanWrite(e.target.checked)}
                className="accent-brand-600"
              />
              允許寫入（讓 Claude 新增筆記、在筆記或日誌後面補充內容；不能刪除）
            </label>
          </div>
        )}
        {error && (
          <p role="alert" className="mt-2 text-sm text-red-600">
            {error}
          </p>
        )}
      </section>

      <section className="rounded-xl border border-stone-200 bg-surface p-5 text-sm">
        <h2 className="mb-2 font-semibold">2. 加到 Claude</h2>
        <ol className="list-decimal space-y-1 pl-5 text-stone-600">
          <li>在 Claude（網頁版或桌面版）打開「設定」→「連接器」。</li>
          <li>選「新增自訂連接器」，名稱填「我的筆記」，網址貼上剛剛複製的連接器網址。</li>
          <li>在對話裡啟用這個連接器，然後直接問，例如：「請整理有關滾石唱片的筆記的大綱」。</li>
        </ol>
        <p className="mt-2 text-xs text-stone-500">
          Claude 可以用的功能：搜尋筆記、讀取筆記全文、依類型／標籤／筆記本列出筆記、查看筆記概覽；
          允許寫入時還能新增筆記、在筆記後面補充內容、寫進日誌。切換「允許寫入」不用在 Claude
          重新設定，但要開新對話才會看到新的功能。
        </p>
      </section>

      <section>
        <h2 className="mb-2 font-semibold text-stone-600">已建立的連接器</h2>
        {tokens.length ? (
          <ul className="divide-y divide-stone-200 rounded-xl border border-stone-200 bg-surface">
            {tokens.map((t) => (
              <li key={t.id} aria-label={t.name} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
                <div className="min-w-0 flex-1 basis-48">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium">{t.name}</span>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${
                        t.can_write ? "bg-amber-50 text-amber-800" : "bg-stone-100 text-stone-500"
                      }`}
                    >
                      {t.can_write ? "可寫入" : "唯讀"}
                    </span>
                  </div>
                  <div className="text-xs text-stone-500">
                    建立於 {formatDateTime(t.created_at)} ·{" "}
                    {t.last_used_at ? `最後使用 ${formatDateTime(t.last_used_at)}` : "還沒使用過"}
                  </div>
                </div>
                <button
                  onClick={() => toggleWrite(t)}
                  disabled={busy}
                  className="rounded-md px-2 py-1 text-xs text-stone-600 hover:bg-stone-100 disabled:opacity-50"
                >
                  {t.can_write ? "改成唯讀" : "允許寫入"}
                </button>
                <button
                  onClick={() => revoke(t)}
                  disabled={busy}
                  className="rounded-md px-2 py-1 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50"
                >
                  撤銷
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="rounded-xl border border-dashed border-stone-300 p-6 text-center text-sm text-stone-500">
            還沒有建立連接器
          </p>
        )}
      </section>
    </div>
  );
}
