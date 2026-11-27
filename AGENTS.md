# bustop — 九巴巴士站 STOP ID 查詢 + 實時到站

KMB 巴士站查詢與「我的路線」實時到站工具。多頁靜態前端（Tailwind + Alpine.js + Phosphor Icons duotone 全走 CDN），
資料由 data.gov.hk 預處理成唯讀靜態 JSON 托管於 Cloudflare Pages（無 DB）；只有兩個 Pages Function：
實時 ETA 代理與 Cloudflare Workers AI 代理。

## Project
- Stack：Node（**零第三方依賴**）建置腳本 + 靜態 HTML 前端 + Cloudflare Pages。
  指令一律用 **Bun**（`bun run …`／`bunx …`）；`bun run` 會 spawn `node`，腳本本身仍是 Node。
- 資料來源：[data.etabus.gov.hk/v1/transport/kmb](https://data.etabus.gov.hk/v1/transport/kmb)（九巴 KMB only）。
- 架構（靜態無 DB）：`build-data` 下載原始資料 → 直接寫 `public/data/*.json` → Pages。
- 入口：前端 `public/index.html`；本機用 `bun run dev:pages` 預覽 Pages + Functions（wrangler，預設 8788）。

## Commands
- `bun run build-data` — 下載 `/stop`、`/route`、`/route-stop` 到 `data/raw/`，直接整理出 `public/data/stops.json` 與 `routes_full.json`。
  冪等：每次都重寫 JSON；預設沿用 `data/raw/` 快取並印出快取年齡（可離線重跑），要最新資料用 `bun run build-data -- --refresh`
  （三個檔全部下載成功才落盤，避免新舊混合）。data.gov.hk 背後的 WAF 會對連續請求回 `403`，腳本會退避重試。
- `bun run build-fares` — 下載運輸署「巴士路線及收費」GeoJSON（約 78MB）→ 抽 KMB 車號票價 → `public/data/route_fares.json`。需網路。
- `bun run dev:pages` — `bunx wrangler pages dev public --ai AI`：本機預覽 Pages + Functions，AI 走 `env.AI` binding，毋須 token。
- 部署：`bunx wrangler pages deploy public --project-name=bus`（見 `wrangler.toml`，name = `bus`）。
- `bun run test` — Node 內建 `node --test`（零額外依賴）：`tests/data.test.js` 驗匯出形狀（站序遞增、`route|bound` 對得上、票價為正數），
  `tests/app.test.js` 以 vm 載入 `app.js` 測 `formatTime`／收藏存取／`fetchJson` 4xx 不重試／`keyActivate`／`trapTab`，
  `tests/headers.test.js` 驗 `_headers` 格式與安全標頭。未 build 過資料自動 skip。
- **無 linter / 無 bundler**。其餘驗證靠 `build-data` 成功 + 手動開頁（首頁／查詢頁各走一次搜尋與 popup）。

## Architecture

```
data.gov.hk（/stop /route /route-stop /stop-eta）
        │ ① bun run build-data：下載 → data/raw/*.json → 直接整理
        ▼
  public/data/stops.json・routes_full.json・route_fares.json
        │ ② 靜態托管（Cloudflare Pages；本機用 wrangler pages dev）
        ▼
  index.html（我的路線）・search.html（巴士站查詢；站卡「實時到站」popup）
  /api/eta/:id（Function 代理 data.gov.hk）・/api/ai（Function → Workers AI）
```

- `scripts/build-static.js` — 兩階段：fetch（帶重試，落盤 `data/raw/`；快取先驗證 JSON 才沿用，下載以 `.tmp` → rename 原子落盤）→ build（直接把原始資料整理成兩個 JSON，`.tmp` → rename 原子寫入）。
  站-路線配對**必須帶 `service_type`**：同一站有多個 variant 停靠時取站數最多者作終點（舊 `MAX(dest_tc)` 會配到其他 variant 的總站）；
  上游若有 `route_stops` 引用不存在的站／路線，會略過並印 warning（免得出現上游有、`stops.json` 沒有的落差）。
- `scripts/build-fares.js` — 去 BOM、只取 `companyCode` 含 `KMB`／`LWB` 者（龍運線在 eTA 亦標 `co=KMB`，不收錄就會「票價不詳」）、同車號多走線取最高（全程）票價。
- `functions/api/eta/[id].js` — Pages Function，代理 `/stop-eta/:id`；`AbortController` 逾時 8 秒、重試 5 次（間隔 1.2 秒），失敗 `502`；
  成功回應帶 15 秒快取（錯誤不快取）。
- `functions/api/ai.js` — Pages Function；先擋跨站 `Origin`（`403`）與「每 IP 每 10 分鐘 60 次」的粗略限流（`429`，isolate 記憶體、best-effort），
  訊息過多／過長回 `413`，之後才 `env.AI.run(model, { messages })`；binding 缺 → `501`。請求 `{ messages: [{role, content}] }`，
  可選 `model`（預設 `env.AI_MODEL`，再退回 `@cf/mistralai/mistral-small-3.1-24b-instruct`），回應 `{ model, response }`。
- `public/app.js` — 首頁／查詢頁共用：`fetchJson`（3 次、`1200×(i+1)` ms；只重試 5xx／429／網絡錯，4xx 即時拋）、`formatTime`、`saveSelection`/`restoreSelection`、
  `askAi`（15 秒逾時，`POST /api/ai`，回 `{ text, model }`，錯誤帶 `err.status`）、`loadAiPref`/`saveAiPref`。以 `Object.assign({…}, bustop)` 併入各頁 component。
- `public/_headers` — Cloudflare Pages 標頭：`/data/*` 給 `max-age=3600, stale-while-revalidate=86400`；HTML 不設（維持平台預設）。
  另對全站加 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy`、`Permissions-Policy`；**刻意不設 CSP**
  （CDN Tailwind 是 runtime JIT、Alpine 要 `unsafe-eval`，勉強寫只會弄壞頁面）。純交付層，改完要部署後以 `curl -sSI` 驗證。

### 靜態 JSON 形狀（前端直接依賴，改動即破版）
```js
// stops.json — 全部車站 + 內嵌途經路線（鍵名刻意短）
[{ s: 'STOP_ID', tc, sc, en, lat, lng, routes: [{ r: '1A', b: 'O' | 'I', d: dest_tc, de: dest_en }] }]

// routes_full.json — route|bound → 各 service_type 走線（stops 已依 q 排序，站數最多者排第一）
{ '1|I': [{ st: 1, stops: [{ q: 1, s: 'STOP_ID', tc: '站名' }] }] }

// route_fares.json — 車號 → 全程票價（HKD）
{ '1A': 6.7 }
```

### 資料規模
6,744 站、35,786 筆 route_stops、30,434 組「站-路線」、770 個車號、1,281 個 route|bound、725 條票價（覆蓋 720/770 個車號）。

## 前端行為（改動前先看）
- **我的路線（`index.html`，`myRoutes()`）**：標題與說明在頁頂（頁尾只留 AI 模型與資料來源）。四個分類 `work`（上班，藍）／`home`（回家，綠）／`out`（外出，紫）／`misc`（其它，玫瑰）；
  tabs 一次只顯示一個分類，依「分類 → 同站」分組，站內按最早到站排序；同一個站的多條路線共用一次 `/api/eta` 請求（按站分組、同時最多 4 站）。
  每條路線顯示接下來 3 班（灰色 = 已開出，紅色 = 最早會到站並帶 `animate-flash`，藍色 = 其餘），
  票價取自 `route_fares.json`（缺漏顯示「票價不詳」），「上車 → 落車 · 相隔 N 站」由 `routes_full.json` 的 seq 差計算。
  點路線列開站序 popup：先選分類，再先後點「上車站」「落車站」各一次才套用（`applySeqEdit`，`key` 一併更新；若新組合已存在則併入該筆並移除本筆）。
- **AI 通勤摘要（`index.html`）**：每次刷新只呼叫 **1 次** `/api/ai`，只總結「當前分類」且 `arrivingEtas`（`mins >= 0`）非空的路線；
  簽名 = 分類 + 這些班次的時刻（`summarySig`）避免重複提問。數字與措辭分離：前端算好分鐘／時刻，模型只負責 1–2 句繁體中文（≤70 字）。
  失敗時 `501` 自動關閉開關並寫 `bustop.ai.v1 = '0'`，其他錯誤在摘要列顯示原因；同一次刷新若無「還會到站」的班次就整行不出現。
- **巴士站查詢（`search.html`，`stopFinder()`）**：三種模式：
  `route` 車號（前綴比對，最多 10 個車號、每個方向一顆 chip）、
  `stop` 站名（繁／簡／英包含比對，結果最多渲染 40 筆，`matchCount` 顯示總數）、
  `od` 上車到落車（兩個關鍵字以部分比對找出「所有相符車站」當條件，掃描全部 `routes_full.json`，找同向且上車在前、取相隔站數最少的一對，
  依站數排序最多 20 個；chip 兩行：車號＋往＋相隔站數＋票價／上車站 → 落車站，站名為 Google Maps 連結且去掉末尾站牌編號如 `(YT545)`）。
  站卡有「實時到站」按鈕與路線 chip；已加入的站卡依分類上色（跨分類則中性灰）並顯示「已加入」徽章。
- **兩個深色 modal（`search.html`）**：站序 popup（`tip.*`，先選分類再點兩站加入，寫入後關閉並 `scrollIntoView` 回該站卡；內不可移除）與
  實時到站 popup（`eta.*`，每次開啟都重打 `/api/eta/:id`，用 `eta.stop` 作 token 丟棄過期回應，只顯示 KMB，分組鍵 `route|dir|service_type`）。
  兩個 modal 與首頁站序 popup 都有 `role="dialog"`／`aria-modal`／`aria-label`，開關時鎖背景捲動、收放焦點，`trapTab` 把 Tab 限制在彈窗內；
  自製按鈕（首頁路線列、od 結果 chip）用 `keyActivate` 支援 Enter／空白鍵。
- **localStorage**：`bustop.myRoutes.v1`（收藏，只存靜態欄位 key/stop/stopName/route/bound/dest_tc/group/destStop/destStopName）、
  `bustop.ai.v1`（`'1'`/`'0'`）、`bustop.search.v2`（`{ mode, stop, route, od:{ oq, dq } }`）。
- **收藏項 key**：`stop|route|bound`；路線站序鍵：`route|bound`；ETA 分組鍵：`route|dir|service_type`。
- **動態內容提示**：首頁／查詢頁狀態列（`role="status"`）、首頁 AI 摘要、查詢頁 ETA popup 都有 `aria-live="polite"`。

## Conventions
- **前端**：Tailwind + Alpine.js + Phosphor（duotone）全 CDN，沒有建置步驟；單頁一個 Alpine component 函數（`x-data`）＋頁尾內聯 `<script>`；
  共用工具放 `public/app.js`；相對路徑讀 `data/*.json` 與 `/api`；輸入框維持 `text-base`（iOS 不縮放）。
- **後端／腳本**：`'use strict'` CommonJS（Functions 為 ESM）；重試一律 attempt 次數 + 遞增 backoff，且只重試 5xx／429／網絡錯（4xx 即時失敗）；
  上游錯誤 4xx/5xx 先於伺服器設定檢查（錯誤分類才準）。
- **文字**：註解與使用者可見文字用**繁體中文（香港用字）**；頁面文案不可出現「資料庫」。另有歷史註記「SQLite」只可出現在註解。
- **產物**（`data/`、`public/data/`、`node_modules/`、`.reasonix/`、`.wrangler/`）皆 gitignore，勿提交；
  `.dev.vars`、`.env` 同樣 gitignore。
- AI 模型設定只改 `wrangler.toml` 的 `[vars] AI_MODEL`：推理型模型（如 `glm-4.7-flash`）會先吐 1000+ reasoning tokens、
  單次逾 15 秒而爆前端逾時；免費層用 mistral-small；DeepSeek v4.x 需 Workers Paid；舊預設 `qwen3-30b-a3b-fp8` 已於 2026-11-20 deprecated。

## Notes
- `requirement.md`（v1.7）是功能規格；README／requirement／本檔的資料規模已對齊現況（6744 站、30434 組站-路線、1281 個 route|bound）。
- 票價覆蓋 720/770 個車號；仍缺的 50 個多為馬場／特別路線（`R`、`SP`、`X`、`PB`）等不在運輸署一般收費檔內的服務。
- `stop_routes` 終點按「真正停該站的 variant（站數最多者）」選定；舊 `MAX(dest_tc)` 曾令 289 行顯示非停站 variant 的總站（例：108 光明台顯示銅鑼灣）。
- 圖示用 Phosphor **duotone**（`ph-duotone` + `ph-<name>`；`duotone/style.css` 226 KB + 字型 161 KB，比 regular 的 76 + 144 KB 重）；
  只為約 18 個圖示，長遠可考慮改成 inline SVG sprite 減重。
- 資料快取：`/data/*` 一小時 → 部署新資料後回訪者最多 1 小時才看到；急件可用內容雜湊檔名（見 `_headers` 註解）。
- 在受限沙箱（如 DSH 的 workspace-write）內，`public/` 對子進程可能唯讀，`build-data` 會寫不進去；
  改在正常 shell 跑 `node scripts/build-static.js`（已實測重跑結果與舊輸出 byte-identical：6744 站、1281 個 route|bound）。
- 舊工具（Reasonix）留下的 `reasonix.toml` 與 `.reasonix/` 已清除；`.gitignore` 仍保留 `.reasonix/` 一行作保險。
