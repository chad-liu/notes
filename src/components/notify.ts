// 瀏覽器通知（App 開著時使用；關閉 App 後的推播之後再做）

export const notificationsSupported = () => typeof window !== "undefined" && "Notification" in window;

/**
 * 顯示系統通知。優先交給 Service Worker：Android 的 Chrome 不允許在頁面裡 new Notification()，
 * 而且用 Service Worker 顯示的通知點下去可以由 sw.js 打開對應的筆記。
 */
export async function showSystemNotification(title: string, body: string, url: string, tag: string) {
  if (!notificationsSupported() || Notification.permission !== "granted") return false;
  const options: NotificationOptions = {
    body,
    tag,
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    data: { url },
  };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) {
      await reg.showNotification(title, options);
      return true;
    }
  } catch {
    // 改用下面的方式
  }
  try {
    const n = new Notification(title, options);
    n.onclick = () => {
      window.focus();
      window.location.assign(url);
      n.close();
    };
    return true;
  } catch {
    return false;
  }
}
