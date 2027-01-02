# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

個人版 Evernote 風格的筆記 App（筆記、速記、日誌月曆、RSS 新聞與網頁剪藏、附件、`[[筆記連結]]` 與關聯圖、全文檢索、標籤與筆記本管理、待辦總覽、垃圾桶、版本紀錄、唯讀分享連結、筆記範本、PWA、Markdown 匯出）。使用 Next.js 16 App Router + Supabase（Auth、Postgres、Storage），部署在 Vercel。介面文字與程式註解都是繁體中文，新增的介面文字和註解請維持同樣語言。

## 常用指令

```bash
npm run dev            # 本機開發伺服器（需要 .env.local，參考 .env.example）
npm run build          # 正式版建置（Turbopack）
npm run lint           # ESLint（flat config）
npx tsc --noEmit       # 型別檢查
npx next typegen       # 新增或改名路由後，重新產生路由型別（PageProps<"/route">、RouteContext、LayoutProps）
```

專案裡沒有測試套件或測試執行器。修改後用 `tsc`、`lint`、`build` 驗證，並實際操作 App（本機 Supabase 環境或 Vercel 預覽部署）。

`NEXT_PUBLIC_SUPABASE_URL` 與 `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`（或 `NEXT_PUBLIC_SUPABASE_ANON_KEY`，見 `src/lib/supabase/env.ts`）會在建置時寫進程式：在 Vercel 修改後必須重新部署。URL 只能是專案網址本身（不要加 `/rest/v1`）。

## 資料庫 migration

`supabase/migrations/000N_*.sql` 是在 Supabase SQL Editor **手動**執行（或用 `supabase db push`），部署時不會自動跑。因此：

- 每個 migration 都必須可以重複執行（`create or replace`、`if not exists`、`drop policy if exists`），因為執行到一半失敗時使用者會整份重跑。
- 新增 migration 的 PR 必須提醒使用者在**合併之前**先執行，因為程式碼一合併就會部署。
- 不要假設 extension 所在的 schema：`pg_trgm` 依專案不同可能在 `public` 或 `extensions`（0003 會動態查詢）。
- 後面的 migration 會用到前面建立的函式（0004 用到 0003 的 `search_text`、`like_pattern`、`search_snippet`）。
- 批次修改筆記又不想更新「最後修改時間」時（例如 0005 的 `replace_tag`），在函式內 `set_config('notes.keep_updated_at', 'on', true)`，`touch_updated_at` 觸發器就會保留原值。

## 架構

**登入與路由。** Next 16 把 middleware 改名為 `src/proxy.ts`，它呼叫 `src/lib/supabase/proxy.ts` 的 `updateSession` 更新 Supabase session，並把未登入的使用者導到 `/login?next=…`（`lib/format.ts` 的 `safeNextPath` 只允許站內路徑）。matcher 會略過靜態檔、圖片副檔名、`sw.js`、`manifest.webmanifest` 與 `/offline`，所以這些路徑必須在沒有 session 時也能用；落在被略過路徑下的 route handler（例如 `/files/*.png`）要自己檢查登入。`src/app/(app)/` 底下的頁面共用側邊欄 layout，並呼叫 `requireUser()`（`lib/supabase/server.ts`）取得伺服器端 Supabase client 與使用者 id。

**資料模型。** 所有種類的筆記都放在同一張 `notes` 表，用 `type`（`note | quick | journal | news`）區分；日誌每個 `(user_id, journal_date)` 只有一則。其他表：`notebooks`、`feeds`、`note_versions`（0007）、`note_shares`（0009）、`note_templates`（0010）、`note_reminders`（0013）。RLS 一律以 `auth.uid() = user_id` 為基礎，但有幾張更嚴：`notes` 另外要求 `deleted_at is null`，`note_versions` 用戶端只能讀，`note_shares` 只能讀和刪；這些表的寫入都走 `security definer` 函式。`notes.search_text` 是儲存型的產生欄位（標題 + 標籤 + 去掉 Markdown 的純文字），供搜尋與反向連結使用。

**`security definer` 函式刻意繞過 RLS。** 搜尋與連結（`search_notes`、`resolve_note_titles`、`note_backlinks`、`rename_note_links`）這樣做是因為在 RLS 下 Postgres 無法對 `ILIKE` 這類非 leakproof 運算子使用 trigram 索引；垃圾桶、版本還原、筆記本合併／刪除、分享的函式則是為了做用戶端被 RLS 禁止的寫入。它們都自行篩選 `user_id = auth.uid()`。它們用 PL/pgSQL 的 `EXECUTE … USING`，讓每次呼叫都依實際搜尋字詞規劃查詢（一般 SQL 函式會用通用計畫而略過索引）。新增這類函式時必須保留明確的 `auth.uid()` 篩選、在它為 null 時不回傳任何資料，並 `revoke … from public, anon`。搜尋是子字串比對（`pg_trgm`）而不是 `tsvector`，因為 Postgres 全文檢索無法斷中文詞。

**筆記連結解析**（`lib/note-links.ts` 的 `resolveNoteTitles`）先呼叫 `resolve_note_titles`；函式出錯（會寫進伺服器 log）或有標題對不到時，會直接查 `notes` 表並在 JS 用 `titleKey` 比對，因為 SQL 的 `btrim` 去不掉全形空白、不換行空白。筆記頁與 `/notes/link` 都走這個函式。

**垃圾桶**（0006）：`notes.deleted_at` 不是 null 就在垃圾桶裡。notes 的 RLS 只讓一般存取看到、改到 `deleted_at is null` 的筆記，所以新的查詢不需要自己排除垃圾桶；但 `security definer` 函式不受 RLS 限制，新寫的必須自己加 `deleted_at is null`。移到垃圾桶、還原、列出、永久刪除都走 `trash_note`／`restore_note`／`trashed_notes`／`purge_notes`（`lib/trash.ts`、`app/actions/trash.ts`），用戶端無法直接改 `deleted_at`。永久刪除會一併刪附件；超過 30 天的在打開 `/trash` 時清掉（沒有排程）。日誌「每天一篇」的唯一索引只算不在垃圾桶裡的。

**版本紀錄**（0007）：`note_versions` 由 notes 的 AFTER UPDATE 觸發器 `snapshot_note_version` 寫入（標題或內容改變時存「修改前」的內容；不是每次自動儲存都存，規則在 migration 開頭的註解），用戶端只能讀。還原走 `restore_note_version`，它用 `set_config('notes.force_version', 'on', true)` 強制先存下目前內容。任何會改 `title`／`content` 的 UPDATE（包含 `rename_note_links`、待辦勾選）都會經過這個觸發器。頁面在 `/notes/[id]/history`（`lib/versions.ts`、`components/text-diff.tsx` 用 `diff` 套件逐行比較）。

**待辦**：沒有獨立的資料表，就是筆記內容裡的 GFM task list。解析與改寫都用 `lib/todos.ts`（`parseTasks`、`setTaskChecked`，行號從 0 開始，略過程式碼區塊），`/todos` 總覽與筆記預覽的勾選（`Markdown` 的 `onToggleTask`，用 li 的原始碼行號對應）共用。總覽的 `toggleTodo` 是「讀內容 → 改一行 → 寫回」，寫入時加上 `updated_at` 相同的條件、衝突就重讀重試，否則同時勾同一則筆記的不同項目會互相覆蓋。

**筆記本**（0008）：筆記數用 `notebook_counts()`（`lib/notebooks.ts`，key `"none"` 是未分類；列表頁用 `/notes?notebook=none`）。合併與刪除走 `merge_notebook`／`delete_notebook`，不要直接刪 notebooks 列：外鍵 `on delete set null` 會觸發 `touch_updated_at`，讓整本筆記的修改時間都變成現在。筆記本名稱不分大小寫不能重複（`app/actions/notebooks.ts` 檢查）。

**分享**（0009）：`/s/<token>` 不需要登入（`lib/supabase/proxy.ts` 放行 `/s/` 開頭，注意不是 `/s`，否則 `/share`、`/search` 也會被放行）。訪客只能透過 `shared_note(token)` 讀那一則筆記，讀不到 `note_shares`；附件走 `/s/<token>/files/…`，route 檢查檔案屬於被分享的筆記後簽名，Storage 另有 `attachments: read shared` 規則（`note_folder_is_shared`）。token 在 `app/actions/shares.ts` 用 `randomBytes(24)` 產生；每則筆記一個連結，換新就覆蓋、停止就刪列。分享頁用 `Markdown` 的 `shareToken`：附件改走分享路徑、站內連結（`[[…]]`）改成純文字。頁面設了 noindex 與 `referrer: no-referrer`，避免 token 外流。

**範本**（0010）：內建範本寫在 `lib/templates.ts`（id 是 `builtin:<key>`，不在資料庫），自訂範本在 `note_templates`（一般 RLS）。`fillTemplate` 把 `{{日期}}`／`{{時間}}`／`{{星期}}`（或英文 key）換成台北時間的值，編輯器套用（內容空白時顯示「從範本開始」）和 `createNoteFromTemplate` 共用。

**Claude 連接器**（0011）：`/api/mcp/<金鑰>` 是 MCP 伺服器（Streamable HTTP 無狀態模式，`lib/mcp.ts` 自己處理 JSON-RPC，只回 JSON、不開 SSE），提供讀取工具 `search_notes`／`get_notes`／`list_notes`／`get_overview`；金鑰開了「允許寫入」（`mcp_tokens.can_write`，0012）時再加上 `create_note`／`append_to_note`／`append_to_journal`（`tools/list` 依權限決定列出哪些）。寫入只能新增或接在最後面，不能刪除或覆蓋，每個寫入函式都用 `mcp_token_writer` 再檢查一次權限，並明確寫入 `user_id`（security definer 裡 `auth.uid()` 是 null，欄位預設值沒用）。請求沒有登入 session：`proxy.ts` 放行 `/api/mcp/`，route 用 anon key 呼叫 `mcp_*` 函式，每個函式都先用金鑰雜湊（`mcp_tokens.token_hash`，`lib/mcp-token.ts`）找出使用者，找不到就不回傳。`mcp_search_notes` 在交易內暫時把 `request.jwt.claims` 設成金鑰主人再呼叫 `search_notes`，查完換回來。新增工具時不要加入刪除或覆蓋內容的能力，並記得排除 `deleted_at` 不是 null 的筆記。金鑰在 `/connector` 建立（完整金鑰只顯示一次）與撤銷。

**標籤**存在 `notes.tags`（text[]）。統計用 `tag_counts()`（`lib/tags.ts` 的 `loadTagCounts`，側邊欄、`/tags`、編輯器的標籤建議共用），改名／合併／刪除用 `replace_tag`（`app/actions/tags.ts`）。標籤名稱的規則以 `parseTags` 為準（不能有空白或逗號）。

**資料變更**都是 `src/app/actions/` 裡的 Server Actions，通常會 `revalidatePath("/", "layout")` 讓側邊欄（筆記本、標籤）更新。筆記編輯器（`components/note-editor.tsx`）透過 debounce 的修改佇列呼叫 `updateNote` 自動儲存；每次儲存後伺服器端 props（`links`、`backlinks`）會更新，本地的編輯狀態則保留。

**附件。** 檔案由瀏覽器直接上傳到私有 Storage bucket（`attachments`，路徑 `<user_id>/<note_id>/<uuid>.<副檔名>`，見 `lib/attachments.ts`），不經過伺服器，因為 Vercel 與 Server Actions 有請求大小上限。筆記以 `/files/<路徑>` 引用附件；`src/app/files/[...path]/route.ts` 檢查 session 後轉址到 1 小時有效的簽名網址，所以連結不會過期、bucket 也保持私有。附件在筆記永久刪除時（`lib/trash.ts` 的 `purgeTrash`）一併刪除，移到垃圾桶時會保留。

**抓取使用者提供的網址。** 伺服器端抓取任何使用者提供的網址（RSS、網頁剪藏）都必須經過 `lib/safe-fetch.ts`：它會解析 DNS，並在每一次轉址都用 `net.BlockList` 擋掉私有／保留位址，限制回應大小，並解碼 Big5/GBK。`lib/clip.ts` 用 Mozilla Readability（跑在 linkedom 上）擷取文章，再用 turndown 轉成 Markdown。

**Markdown 顯示**（`components/markdown.tsx`）：react-markdown + remark-gfm + remark-breaks（單一換行就顯示成換行，不必照標準 Markdown 空一行或行尾加兩個空白）+ `lib/wikilinks.ts` 的 `remarkWikiLinks` 外掛，把 `[[標題]]`／`[[標題|文字]]` 轉成連結（略過程式碼）。傳入 `links` 對照表（`titleKey(title)` → 筆記 id，由 `lib/note-links.ts` 產生）才會標示不存在的目標。站內連結用 `next/link`；外部連結與 `/files/` 會開新分頁。表格標籤會去掉空白文字節點，避免 hydration 不一致。自成一段的 YouTube 網址（貼上的網址或單獨一行的 `[標題](網址)`）由 `lib/youtube.ts` 的 `remarkYouTube` 換成 youtube-nocookie 播放器；句子中間的連結不動。iframe 的 `referrerPolicy` 設成 `strict-origin-when-cross-origin`，因為 YouTube 收不到 referrer 會拒絕播放，而分享頁整頁是 `no-referrer`。

**可編輯的預覽**（`components/editable-preview.tsx`，只用在筆記的「預覽」模式）：`Markdown` 傳入 `onEditBlock` 時，`rehypeSourceRange` 會在最外層每個區塊標上 `data-source-start/end`（原始內容的字元位置），點區塊就把那段換成 textarea，前後內容分成兩個 `Markdown` 照常顯示（用 `sourceOffset`／`lineOffset` 讓位置與待辦行號對回完整內容）。點連結、勾選框、iframe 等互動元素不會進入編輯；區塊清空就整段刪掉。編輯中直接點另一個區塊時，`onMouseDown` 會阻止輸入框失焦（否則輸入框收起、版面上移，點擊會落空），改由 `open` 直接切換。輸入框和編輯器共用 `useWikiAutocomplete`（`[[` 建議，清單是 `wiki-suggestions.tsx`）與 `useAttachmentUpload`（貼上／拖曳上傳）：預覽傳入只操作該區塊的 `getContent`／`setContent`，上傳則用 `insertText`／`replaceText` 依位置同步調整編輯範圍。分享、版本紀錄、垃圾桶頁不傳 `onEditBlock`，維持唯讀。

**匯出**（`lib/export.ts`、`/export/download`）：用 fflate 串流產生 zip。筆記每頁讀 1000 筆，因為 PostgREST 單次請求有筆數上限；其他要讀「全部資料」的查詢也要同樣分頁。

**匯入**（`/import`）：瀏覽器讀檔並用 `lib/import.ts` 的 `parseMarkdownFile` 解析（front matter、`# 標題`、檔名；`decodeText` 先試 UTF-8 再退回 Big5），再分批（每批 ≤ 3 MB、≤ 50 則）送給 `app/actions/import.ts`。伺服器用 `normalizeImportNote` 重新驗證，`lib/import-server.ts` 的 `importNotes` 處理筆記本（依名稱找或建立）與日誌同日衝突（改存成一般筆記），並在整批失敗時逐則重試。`next.config.ts` 把 Server Action 的 `bodySizeLimit` 設成 4 MB（Vercel 單次請求上限約 4.5 MB）。日期要用 `isRealDate` 檢查：JS 的 `Date.parse` 會把 2024-02-30 當成 3/1，資料庫則會拒絕。 zip 在瀏覽器用 fflate 解開（`import-manager.tsx` 的 `expandZip`，沒標 UTF-8 的中文檔名用 `fixZipName` 還原）；筆記裡指向 zip 或所選資料夾中檔案的連結由 `lib/import-assets.ts` 找出（相對路徑、`../attachments/…`、Obsidian `![[…]]`，略過程式碼），每則筆記先在瀏覽器產生 id，附件直接上傳到 `<user_id>/<該 id>/`，換好 `/files/…` 連結後才建立筆記（`importNotes` 用這個 id，插入時 `defaultToNull: false`）；筆記建立失敗就刪掉它的附件。

**筆記關聯圖**（`/graph`、`lib/graph.ts`、`components/note-graph.tsx`）：伺服器分頁讀出所有筆記，用 `extractWikiTitles` 算出 `[[…]]` 連結（略過程式碼、自己連自己與找不到的標題，同名連到最近修改的，跟 `resolve_note_titles` 一致），只把 id／標題／類型／連結數送到瀏覽器。畫面用 `d3-force` 模擬、自己畫在 canvas 上（每個 tick 直接重畫，不經過 React state），支援拖曳、滾輪／雙指縮放、類型篩選、搜尋，選取後可只看 1／2 層鄰近筆記；`/graph?focus=<id>` 從筆記頁的反向連結區塊進來。顏色從 CSS 變數讀取，`data-theme` 改變時重畫。

**提醒**（0013，`lib/reminders.ts`、`lib/reminders-server.ts`、`app/actions/reminders.ts`）：`note_reminders` 每則筆記最多一列（`note_id` 是主鍵，設定時 upsert 並清掉 `done_at`），放在獨立的表，所以設定提醒不會動到筆記的 `updated_at` 或產生版本。RLS 的 with check 要求筆記屬於自己且不在垃圾桶；列表用 `notes!inner(…)`，垃圾桶裡的筆記自然被排除，永久刪除時 cascade。時間一律以台北時間計算（`reminderPresets`、`fromLocalInput` 把 datetime-local 當成 UTC+8）。App 版面的 `ReminderCenter` 拿到所有未完成的提醒，用 `components/use-now.ts`（共用的 15 秒計時器，hydration 時用伺服器傳來的 `serverNow`）判斷到期：在畫面角落顯示（看過的記在 localStorage，key 含提醒時間，延後後會再提醒），分頁在背景時用 Service Worker 的 `showNotification` 送系統通知（`sw.js` 的 `notificationclick` 打開筆記）。目前只有 App 開著時會提醒，沒有伺服器推播。

**語音速記**（`components/use-speech.ts`、`quick-form.tsx`）：用瀏覽器的 Web Speech API（`SpeechRecognition`／`webkitSpeechRecognition`，`zh-TW`、continuous、interim），確定的文字直接插進 textarea 的游標位置（textarea 不受 React 控制）。`supported` 用 `useSyncExternalStore` 在伺服器端固定為 false，避免 hydration 不一致；不支援（例如 Firefox）時改顯示提示。`/quick?voice=1`（manifest 捷徑「語音速記」）會自動開始。

**主題。** 深色模式是在 `globals.css` 的 `html[data-theme="dark"]` 底下覆寫 CSS 變數（`stone` 色階反轉），而不是用 `dark:` class。請用語意化的 `bg-surface`（卡片）和 `text-accent`（綠色文字連結），不要用 `bg-white`／`text-brand-700`，否則深色模式會壞掉。`app/layout.tsx` 裡的 inline script 會在畫面繪製前設定 `data-theme`。

**PWA。** `public/sw.js` 絕不快取頁面或 `/files`，只快取帶 hash 的 `/_next/static` 資源、圖示與 `/offline` 離線頁。修改快取行為時要調高它的 `VERSION`。manifest（`app/manifest.ts`）宣告了分享目標，由 `(app)/share` 處理。

## 注意事項

- 日期請用 `formatDateTime`（`lib/format.ts`）格式化，它用 `formatToParts` 組字串：Node 和 Chrome 的 ICU 在 `Intl.DateTimeFormat.format` 輸出的空白字元不同，會造成 hydration 不一致。日期以 `Asia/Taipei` 顯示。
- 用程式在編輯器 textarea 插入文字並移動游標時，要用 `flushSync` 更新並同步設定選取範圍；若用 `requestAnimationFrame` 移動游標，期間打的字會亂掉。
- 編輯器的鍵盤處理在輸入法組字時必須忽略按鍵（`nativeEvent.isComposing`／keyCode 229）；Enter 和方向鍵是注音／拼音選字在用的。
- Client component 在 `startTransition(async () => …)` 裡 `await` Server Action 之後再更新 state，要再包一層 `startTransition`，不然提示訊息會比伺服器送來的新資料早一步顯示（React 19 的行為）。
- ESLint 的 `react-hooks/purity` 不允許在 component（包含 Server Component 頁面）渲染時呼叫 `Date.now()`；需要「現在時間」的計算放到 `lib/` 的函式裡（例如 `lib/trash.ts` 的 `daysLeft`、`lib/shares.ts` 的 `loadAllShares`）。
- `Content-Disposition` 的下載檔名只能用 ASCII；部分 Chromium 會忽略 UTF-8 的 `filename*`，把檔案命名成「download」。
