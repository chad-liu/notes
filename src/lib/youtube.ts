// YouTube 內嵌：自成一段的 YouTube 網址，預覽時換成播放器

export type YouTubeVideo = {
  id: string;
  /** 開始秒數（網址的 t= 或 start=） */
  start?: number;
  /** 播放清單（網址的 list=） */
  list?: string;
  /** Shorts 是直式影片 */
  short: boolean;
};

const ID = /^[A-Za-z0-9_-]{11}$/;
const HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]);

/** t=90、t=90s、t=1m30s、t=1h2m3s → 秒數 */
function parseTime(value: string | null) {
  if (!value) return undefined;
  if (/^\d+s?$/.test(value)) return parseInt(value, 10) || undefined;
  const m = value.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (!m || !m[0]) return undefined;
  const seconds = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return seconds || undefined;
}

/** 認得 youtube.com/watch?v=、youtu.be/、/shorts/、/embed/、/live/ 等網址；不是 YouTube 影片就回傳 null */
export function parseYouTube(href: string): YouTubeVideo | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  const [first, second] = url.pathname.split("/").filter(Boolean);

  let id: string | null | undefined;
  let short = false;
  if (host === "youtu.be" || host === "www.youtu.be") {
    id = first;
  } else if (HOSTS.has(host)) {
    if (url.pathname === "/watch") id = url.searchParams.get("v");
    else if (first === "shorts") [id, short] = [second, true];
    else if (first === "embed" || first === "live" || first === "v") id = second;
  }
  if (!id || !ID.test(id)) return null;

  const list = url.searchParams.get("list");
  return {
    id,
    start: parseTime(url.searchParams.get("t") ?? url.searchParams.get("start")),
    list: list && /^[A-Za-z0-9_-]+$/.test(list) ? list : undefined,
    short,
  };
}

/** 內嵌播放器網址（用不留 cookie 的 youtube-nocookie.com） */
export function youTubeEmbedUrl(video: YouTubeVideo) {
  const params = new URLSearchParams();
  if (video.start) params.set("start", String(video.start));
  if (video.list) params.set("list", video.list);
  const query = params.toString();
  return `https://www.youtube-nocookie.com/embed/${video.id}${query ? `?${query}` : ""}`;
}

// ---- remark 外掛：段落裡只有一個 YouTube 連結時（貼上的網址，或 [標題](網址) 單獨一行），換成播放器 ----
// 句子中間的 YouTube 連結維持一般連結。

type MdNode = {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
  data?: Record<string, unknown>;
};

const text = (node: MdNode): string =>
  node.type === "text" || node.type === "inlineCode" ? (node.value ?? "") : (node.children ?? []).map(text).join("");

export function remarkYouTube() {
  const walk = (node: MdNode) => {
    if (node.type === "paragraph") {
      const children = (node.children ?? []).filter((c) => !(c.type === "text" && !c.value?.trim()));
      const link = children.length === 1 && children[0].type === "link" ? children[0] : null;
      const video = link?.url ? parseYouTube(link.url) : null;
      if (link && video) {
        const label = text(link).trim();
        // 直接改成 hast：外層 div 裝播放器，下面附原本的連結（可以到 YouTube 開啟）
        node.data = {
          hName: "div",
          hProperties: { className: video.short ? ["youtube-embed", "youtube-embed-short"] : ["youtube-embed"] },
          hChildren: [
            {
              type: "element",
              tagName: "div",
              properties: {
                className: video.short
                  ? ["not-prose", "mx-auto", "aspect-[9/16]", "max-w-xs", "overflow-hidden", "rounded-lg", "bg-black"]
                  : ["not-prose", "aspect-video", "w-full", "overflow-hidden", "rounded-lg", "bg-black"],
              },
              children: [
                {
                  type: "element",
                  tagName: "iframe",
                  properties: {
                    src: youTubeEmbedUrl(video),
                    title: label && label !== link.url ? label : "YouTube 影片",
                    className: ["h-full", "w-full"],
                    allow:
                      "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share",
                    allowFullScreen: true,
                    loading: "lazy",
                    // YouTube 播放器需要知道是哪個網站嵌入的；只送網域，不送網址（分享頁的 token 在路徑裡）
                    referrerPolicy: "strict-origin-when-cross-origin",
                  },
                  children: [],
                },
              ],
            },
            {
              type: "element",
              tagName: "a",
              properties: { href: link.url, className: ["youtube-embed-link"] },
              children: [{ type: "text", value: label && label !== link.url ? label : "在 YouTube 開啟" }],
            },
          ],
        };
        return;
      }
    }
    if (node.type === "code" || node.type === "html") return;
    node.children?.forEach(walk);
  };
  return (tree: MdNode) => walk(tree);
}
