import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    // 匯入 Markdown 時一批送多個檔案（Vercel 單次請求上限約 4.5 MB，瀏覽器端每批控制在 3 MB 內）
    serverActions: { bodySizeLimit: "4mb" },
  },
  async headers() {
    return [
      {
        // Service Worker 不能被 HTTP 快取，否則手機會一直用舊版
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
        ],
      },
    ];
  },
};

export default nextConfig;
