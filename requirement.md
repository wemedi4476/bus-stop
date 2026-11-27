# 需求文件 requirement.md — 巴士站查詢與實時到站系統（Cloudflare 托管）

> 文件版本：1.7
> 反映目前實作（靜態資料無資料庫，Cloudflare Pages 托管；行動裝置優先的緊湊版面）

---

## 1. 專案概述

一套**九巴 (KMB) 巴士站與實時到站查詢系統**，多頁靜態前端 +（雲端）靜態資料托管。

- **資料來源**：[data.gov.hk](https://data.gov.hk/) 的 eTA 開放資料（九巴 KMB）
- **資料形式**：唯讀**靜態 JSON**，預先由本機建置腳本產生，由 Cloudflare Pages/R2 CDN 服務（**不建雲端資料庫**）。
- **實時 ETA**：由一個 Cloudflare Pages Function 代理 data.gov.hk（瀏覽器有 CORS 限制）。
- **前端**：Tailwind CSS + Alpine.js（CDN）
- **主要頁面**：主頁「我的路線」、巴士站查詢（含站卡「實時到站」popup）

---

## 2. 名詞定義

| 詞彙 | 定義 |
|---|---|
| 車站 (Stop / STOP ID) | 獨一無二的站點識別碼 |
| 路線 (Route) | 巴士路線編號 |
| 方向 (Bound / Dir) | `O`（出程）/ `I`（回程） |
| 途經路線 | 某車站所有會停靠的路線 |
| 我的路線 | 使用者選擇收藏的路線清單（localStorage 持久化） |
| 實時到站 (ETA) | 來自 data.gov.hk 的即時預計到站時間 |

---

## 3. 整體架構（靜態資料無資料庫）

```
data.gov.hk eTA API（/stop /route /route-stop /stop-eta）
        │  ① scripts/build-static.js（下載 → 直接整理成靜態 JSON）
        ▼
      public/data/stops.json         （全部車站 + 每站途經路線）
      public/data/routes_full.json   （route|bound → 完整站序）
        │  ② 托管 / 部署
        ▼
      Cloudflare Pages
        ├── index.html    主頁「我的路線」
        ├── search.html   巴士站查詢（含站卡「實時到站」popup）
        └── /api/eta/:id  僅需此一 Function（代理 data.gov.hk）
```

前端以**相對路徑**讀 `data/*.json` 與 `/api/eta/:id`，本機（`bun run dev:pages`）與 Cloudflare 皆可跑。

**為何不用雲端資料庫**：全量資料為唯讀且僅 ~4.5MB（raw），匯出成靜態 JSON 用 CDN 提供最簡單、零 DB 成本與查詢限制。

---

## 4. 功能需求

### 4.1 雲端後端（Cloudflare Pages Function）

| 路徑 | 需求 |
|---|---|
| `GET /api/eta/:id` | 代理 data.gov.hk `/stop-eta/:id` 的實時到站（避免瀏覽器 CORS），自動重試、失敗回 502；成功回應帶 15 秒快取 |
| `POST /api/ai` | 代理 Cloudflare Workers AI（binding `env.AI`）；請求 `{ messages }`（可選 `model`，預設由 `AI_MODEL` 環境變數決定，未設時為 `@cf/mistralai/mistral-small-3.1-24b-instruct`），回應 `{ model, response }`；跨站 `Origin` 回 403、過量呼叫回 429、訊息過長回 413；未配置時回 501 |

> 其餘資料查詢（搜尋、站詳情、路線站序）皆由前端直接讀靜態 JSON，無需雲端 API/DB。

### 4.2 主頁「我的路線」（index.html）

1. **主頁即我的路線**：進入 `/` 即顯示收藏的所有路線。
2. **實時到站**：每條顯示**接下來 3 班**的預計到站，含距離（X 分鐘／即將到站／已開出）、時刻（HH:MM）、車號、方向、站名。3 班以**固定 3 等分一行**排列（窄螢幕也不換行）；「最早／已開出」文字標籤僅在寬螢幕（≥1024px）顯示，窄螢幕以紅色實底 + 外框標示最早一班。
3. **單筆移除**：每條路線右側的 ✕ 只移除**該條路線**（同站其他路線保留；該站路線清空後卡片即消失）；另有 ↻ 重新整理與資料時間顯示。
4. **空狀態**：無收藏時顯示引導並提供「前往巴士站查詢」。
5. **資料取得**：收藏存於 localStorage；ETA 即時資料以 STOP ID 走 `/api/eta/:id`（每條收藏各發一次請求，取該路線前 3 班）。
6. **AI 通勤摘要**：頁頂以**一次呼叫**總結當前分類（上班／回家／外出／其它）的到站狀況（只計**還會到站**的班次，已開出者不納入）。班次數字一律由前端算好再交給模型，模型只負責措辭，嚴禁編造班次；AI 在背景執行不阻塞到站顯示，**失敗時於同位置顯示簡短原因**（未配置 501 則自動關閉開關、整行不出現）。可用「AI 摘要：開／關」切換（存 `bustop.ai.v1`），以分類與實際到站時刻為簽名避免重複提問。頁尾顯示最近一次摘要實際使用的模型名（短名，去掉 `@cf/<vendor>/` 前綴）與資料來源。
7. **完整站序 popup**：點路線列開啟深色 modal，顯示該路線的完整站序（延遲載入 `data/routes_full.json`），並可直接設定上車／落車站（見第 9 點）。
8. **票價**：每條路線在車號／目的地旁顯示票價（`data/route_fares.json`，由 `bun run build-fares` 產生）；查不到時顯示「票價不詳」。
9. **路線 popup（分類／上車站／落車站）**：點路線列開站序 popup，版面與查詢頁統一——上方一列**分類按鈕**（上班／回家／外出／其它，預設為這筆收藏目前的分類），下方「上車站／落車站」兩格。點下方站即填入選中的格，**兩格各點一次**才套用並關閉；套用時一併寫入分類、上車站（改掉這筆收藏的站、`key` 一併更新；若新組合已收藏則併入該筆）與落車站。設定後卡片顯示「上車站 → 落車站 · 相隔 N 站」（站序差，用 `data/routes_full.json` 算）；三者與收藏同存 `bustop.myRoutes.v1`。

### 4.3 巴士站查詢（search.html）

1. **站名搜尋**：前端直接由 `data/stops.json` 依繁/簡/英站名模糊比對（大小寫不敏感、包含比對）。
2. **顯示途經路線**：每站顯示所有途經路線及「往」的方向（路由資料內嵌於 stops.json）。
3. **路線完整站序 popup**：點路線顯示完整站序（資料延遲載入 `data/routes_full.json`，多 service_type 分組，以站數最多為主要走線）。
4. **收藏路線**：popup 內先選「上班／回家／外出／其它」，再點站序設定**上車站與落車站**（兩格各點一次，都不預設）；已在收藏中則切換分類並更新落車站。寫入 localStorage 與主頁共享，並自動關閉 popup、捲回該站卡片。popup 內不提供移除。
5. **提示列**：顯示已收藏數量並指引到主頁。
6. **結果筆數**：符合站名的筆數全部計數，但只渲染**前 40 筆**；超過時於筆數後顯示「（共 N 筆，只列前 40）」。
7. **位置資訊**：站名本身即 Google Maps 連結（點擊在新視窗開啟地圖，`📍站名 ↗`）；**不顯示座標**。
8. **記憶搜尋字串**：站名／車號／上車到落車**各自記憶**自己的輸入，並記住**上次使用的模式**。輸入時（debounce）寫入 `localStorage`（`bustop.search.v2`，形如 `{ mode, stop, route, od: { oq, dq } }`）；下次進頁還原模式與該模式的輸入並立即搜尋（上車到落車自動重跑）。「清除」只清畫面、不動記錄（無「忘記」機制）。
9. **已加入標示**：已加入的站卡以「已加入」分類標示（上班藍／回家綠／外出紫／其它玫瑰；**跨多個分類則中性灰**）＋分類色淡底標示；已加入的路線 chip 亦標示所屬分類。不影響結果排序與 40 筆上限。
10. **車號查詢**：搜尋框上方有「車號／站名／上車到落車」切換。車號模式以**前綴**比對全部車號（列出前 10 個），結果為一排 **chip（車號＋往 X，樣式同站卡的路線 chip）**，每個方向一顆、整顆可點；點擊即開該方向的完整站序 popup（與站名查詢同一套：先選「上班／回家／外出／其它」，再點站設定上車／落車站）。
11. **上車到落車**：第三個模式。上車／落車各一個文字框，以**部分比對**（繁／簡／英）找出相符的車站，**相符的全部當作條件**（免點選）。系統掃描 `data/routes_full.json` 全部路線站序，找出「同一車號、某上車站在某落車站之前」的**直達**路線，依相隔站數由少到多列出（前 20 個）。結果為**兩行 chip**（第一行：車號＋往 X＋相隔站數＋票價；第二行：上車站 → 落車站，站名加深加粗），整顆可點即以命中的**上車站**開 popup（先選「上班／回家／外出／其它」）加入；chip 內的站名另為 **Google Maps 連結**（點連結不會觸發加入），且**不顯示站名末尾的站牌編號**（如「(YT545)」；中間的地點括號如「(大坑東)」保留）。票價取自 `data/route_fares.json`（九巴絕大多數路線為單一票價，故不隨上下車站改變）。

### 4.4 實時到站（`search.html` 站卡 popup）

1. 在站卡按「實時到站」→ 開獨立 popup（深色 modal），顯示**該站所有途經路線**的實時到站；**每次開啟都重打** `/api/eta/:id`。
2. 顯示路線、方向（出程／回程）、目的地、未來數班「X 分鐘」與時間、備註、資料時間。
3. 空狀態與錯誤提示；載入中顯示提示。純展示，popup 內**不可**加入收藏。

---

## 5. 跨頁面共享 —— 「我的路線」收藏機制

- **儲存**：瀏覽器 `localStorage`（key `bustop.myRoutes.v1`），存靜態欄位（key、STOP ID、站名、車號、方向、目的地、落車站），**不存**過期 ETA。
- **寫入**：查詢頁選「上班／回家／外出／其它」加入或切換分類時寫入；主頁按單一路線的 ✕ 移除該路線時寫入。
- **讀取**：主頁載入時讀回並重新查詢 ETA；查詢頁載入時讀回以便 chip 顯示「★」。
- 重新整理或跨頁面後收藏不消失。
- **另一把 key**：`bustop.ai.v1`（`'1'`／`'0'`）存主頁「AI 摘要」開關；未配置 Workers AI（501）時會自動寫成 `'0'`。

---

## 6. 靜態資料產物（取代資料庫）

| 檔案 | 內容 | 用途 |
|---|---|---|
| `public/data/stops.json` | 全部車站（id/繁/簡/英/經緯度）+ 每站途經路線（含目的地） | 搜尋 + 站詳情 |
| `public/data/routes_full.json` | `route\|bound` → 站序（service_type + 依 seq 排序，含站名） | 路線 popup |
| `public/data/route_fares.json` | 車號 → 全程票價（港元） | 票價顯示 |

> 產生指令：`bun run build-data`（下載原始資料並直接寫出 JSON）。
> 目前規模：6744 站、30434「站-路線」配對、1281 個 route|bound 站序。

---

## 7. 非功能需求

- **效能**：靜態 JSON 由 CDN 服務；搜尋在前端對 6.7k 站做包含比對，已足夠快速。
- **可重續下載**：`build-data` 對 `data/raw/` 已存在檔案略過，可斷點續跑。
- **容錯**：ETA 代理（Function）與前端 fetch 皆含重試。
- **跨來源**：后端回應含 `Access-Control-Allow-Origin: *`。
- **安全標頭**：`public/_headers` 為全站加 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy`、`Permissions-Policy`（不設 CSP，因 CDN Tailwind／Alpine 需要放寬）。
- **可及性**：彈窗有 `role="dialog"`／`aria-modal`／`aria-label`、開關時鎖背景捲動並還原焦點、Tab 限制在彈窗內、Esc 關閉；自製按鈕（首頁路線列、上車到落車 chip）支援 Enter／空白鍵。
- **版面（行動裝置優先）**：各頁共用緊湊間距與字級（頁面 `px-3 py-3`、卡片 `p-2`～`p-3`、輔助文字 `text-[11px]`／`text-xs`），導航列可換行；輸入框維持 `text-base`（16px）以免 iOS 聚焦時自動放大頁面。
- **頁面文案**：使用者可見文字只描述前端所見（靜態 JSON 資料），不出現「資料庫」字樣。
- **AI（選用）**：`/api/ai` 走 Cloudflare Workers AI（預設由 `AI_MODEL` 環境變數決定，未設時為 `@cf/mistralai/mistral-small-3.1-24b-instruct`，免費層可用，實測約 1.4 秒）。前端每次刷新只對「當前分類」發 **1 次**請求，以分類＋實際到站時刻作簽名去重；未配置（501）時自動關閉開關，其餘失敗顯示簡短原因，不影響 ETA 顯示。
- **成本**：Cloudflare Pages 免費額度即可；本方案**不需 D1/R2 付費**。AI 用量另計（計入你的 Cloudflare 帳號）。

---

## 8. 部署

```bash
bun run build-data
bun run dev:pages                                    # 本機預覽 Pages + Functions（含 AI binding）
bunx wrangler pages deploy public --project-name=bus # 上線
```

設定：`wrangler.toml`（`pages_build_output_dir = "public"`）。

---

## 9. 限制與注意事項

- 僅涵蓋**九巴 (KMB)**；城巴/新巴或港鐵接駁需另接 API。
- data.gov.hk 即時 API 偶發不穩，代理有重試與錯誤回應。
- `data/`、`public/data/*.json` 為建置產物，`.gitignore` 排除（遠端以建置流程產生）。
- 收藏存於瀏覽器各網域（origin），由本機移至雲端網域後既有收藏不會自動帶過去。

---

## 10. 快速開始（本機）

```bash
bun run build-data    # ① 下載並產生靜態 JSON 到 public/data
bun run dev:pages     # ② 本機預覽 Pages + Functions（埠 8788）

瀏覽器開啟 http://localhost:8788
```
