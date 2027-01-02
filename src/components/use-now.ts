import { useSyncExternalStore } from "react";

// ---- 目前時間：每 15 秒更新一次、切回分頁時立刻更新。所有元件共用一個計時器 ----

const listeners = new Set<() => void>();
let current = 0;
let timer: ReturnType<typeof setInterval> | undefined;

function tick() {
  current = Date.now();
  for (const l of listeners) l();
}
function onVisible() {
  if (document.visibilityState === "visible") tick();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    current = Date.now();
    timer = setInterval(tick, 15_000);
    document.addEventListener("visibilitychange", onVisible);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    }
  };
}

/**
 * 目前時間（毫秒）。伺服器端與 hydration 時用 serverNow（由伺服器傳入），
 * 避免兩邊算出的「今天／已過期」不同造成 hydration 不一致。
 */
export function useNow(serverNow: number) {
  return useSyncExternalStore(
    subscribe,
    () => current || serverNow,
    () => serverNow,
  );
}
