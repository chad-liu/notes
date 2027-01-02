"use client";

import { useState, useSyncExternalStore } from "react";
import { notificationsSupported } from "./notify";

type State = "unsupported" | NotificationPermission | null;

const noop = () => () => {};

/** 「開啟瀏覽器通知」：還沒決定時顯示按鈕，被封鎖時告訴使用者去哪裡改 */
export default function NotificationPermission({ compact = false }: { compact?: boolean }) {
  // 伺服器端不知道權限，先不顯示（null），避免 hydration 不一致
  const initial = useSyncExternalStore<State>(
    noop,
    () => (notificationsSupported() ? Notification.permission : "unsupported"),
    () => null,
  );
  const [asked, setAsked] = useState<State>(null);
  const state = asked ?? initial;

  if (state === null || state === "granted") return null;
  if (state === "unsupported") {
    return compact ? null : (
      <p className="text-xs text-stone-500">這個瀏覽器不支援通知；時間到了會在 App 畫面上提醒。</p>
    );
  }
  if (state === "denied") {
    return (
      <p className="text-xs text-stone-500">
        瀏覽器通知已被封鎖，時間到了只會在 App 畫面上提醒。想收到通知的話，請在網址列左邊的網站設定裡允許「通知」。
      </p>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-stone-600">
      <span>開啟通知後，App 開著但在背景時也會跳出系統通知。</span>
      <button
        type="button"
        onClick={async () => setAsked(await Notification.requestPermission())}
        className="rounded-full bg-brand-600 px-3 py-1 font-medium text-white hover:bg-brand-700"
      >
        🔔 開啟通知
      </button>
    </div>
  );
}
