# 巴士站 STOP ID 查詢工具 + 實時到站（我的路線）

多頁靜態前端（Tailwind CSS + Alpine.js）。可跑在本機 Node 或以 **Cloudflare Pages** 托管

- 資料來源：[data.gov.hk](https://data.gov.hk/) 的 eTA 開放資料（九巴 KMB）
- 資料以**唯讀靜態 JSON** 預先算好，放到 Pages/R2 由 CDN 提供
- 實時 ETA 與 AI 各由一個 Pages Function 代理：`/api/eta/:id` 代理 data.gov.hk（瀏覽器有 CORS 限制）、`/api/ai` 走 Cloudflare Workers AI。
- 技術：Node（零第三方依賴）建置腳本 + Tailwind + Alpine.js（CDN），部署用 `wrangler`（Cloudflare）。
  指令一律用 **Bun**（`bun run …`／`bunx …`）；腳本本身由 Node 執行。

## 特色
- **🏠 主頁「我的路線」**：收藏的巴士路線 + 每條**接下來 3 班**實時到站（幾分鐘後到站）。
- **🧭 AI 通勤摘要**（選用）：頁頂用**一句**總結當前分類（上班／回家／外出／其它）的到站狀況（例如「最快 3 分鐘後有車，其餘路線約 9 分鐘」）。只計還會到站的班次（**已開出的不納入建議**），每次刷新只呼叫 AI 一次（不逐站問），不編造班次；失敗時在同位置顯示簡短原因（未配置 501 則自動關閉開關）。
- **🚏 巴士站查詢**：**站名**（繁/簡/英）、**車號**（前綴）或**上車到落車**三種模式 → 點路線看**完整站序 popup**（選分類並設定上車／落車站加入）；每個站卡另有「**實時到站**」按鈕。
- **🕒 實時到站 popup**：在站卡點「實時到站」即開 popup，顯示該站**所有途經路線**的實時到站（車號、出程/回程、各班分鐘＋時刻、已開出、備註）；每次開啟都重打 `/api/eta/:id`，純展示。
- 收藏存於瀏覽器 `localStorage`（`bustop.myRoutes.v1`），跨頁面共享、重新整理不消失。

## 架構

```
data.gov.hk eTA API（/stop /route /route-stop /stop-eta）
        │  ① bun run build-data       （下載 → 直接整理成靜態 JSON）
        ▼
      public/data/stops.json         （全部車站 + 每站途經路線）
      public/data/routes_full.json   （route|bound → 完整站序）
        │  ② 托管 / 部署
        ▼
      Cloudflare Pages（public/ 靜態資產 + Functions）
        ├── index.html    我的路線
        ├── search.html   巴士站查詢（前端直接讀靜態 JSON 搜尋/站序；站卡「實時到站」popup）
        ├── /api/eta/:id  functions/api/eta/[id].js（代理 data.gov.hk）
        └── /api/ai       functions/api/ai.js（Cloudflare Workers AI，binding env.AI）
```

> 前端以**相對路徑**讀 `data/*.json` 與 `/api/eta/:id`，本機與 Cloudflare 皆可跑。

## 快速開始（本機）

```bash
bun run build-data      # ① 下載並產生 static JSON 到 public/data/
bun run build-fares     # ② 選用：下載車費資料產生 route_fares.json（缺了只顯示「票價不詳」）
bun run test            # 選用：node --test（資料形狀 + app.js 工具）
bun run dev:pages       # ③ 本機預覽 Pages + Functions（wrangler，預設埠 8788）
# 瀏覽器 → http://localhost:8788
```

> 需要 Node ≥ 18 與 Bun；`bun run` 會 spawn `node` 執行腳本，`wrangler` 由 `bunx` 即時取得。

## 部署到 Cloudflare Pages

```bash
bun run build-data
bun run deploy   # build-data + bunx wrangler pages deploy public --project-name=bus
```

設定檔：`wrangler.toml`（`pages_build_output_dir = "public"`）。

## 檔案結構

```
public/                 # Pages 靜態資產
  index.html            # 主頁「我的路線」
  search.html           # 巴士站查詢
  app.js                # 首頁／查詢頁共用前端工具（fetch 重試／時間格式／收藏存取／彈窗可及性）
  data/stops.json       # 全部車站 + 每站途經路線
  data/routes_full.json # 每路線完整站序
  data/route_fares.json # 車號 → 票價（build-fares 產生）
  _headers              # Pages 回應標頭（/data/* 長快取）
functions/api/eta/[id].js  # Pages Function：代理 data.gov.hk 實時 ETA
functions/api/ai.js     # Pages Function：Cloudflare Workers AI（binding env.AI）
scripts/build-static.js # 下載原始資料 → 靜態 JSON
scripts/build-fares.js  # 運輸署收費 GeoJSON → 車號票價
tests/                  # node:test：資料形狀／app.js 工具／_headers
wrangler.toml           # Cloudflare Pages 設定
```

## 目前資料規模
6744 個站、30434 條「站-路線」配對、1281 個 route|bound 站序。

## 注意

- 僅涵蓋**九巴 (KMB)**；城巴/新巴或港鐵接駁需另接 API。
- data.gov.hk 即時 API 偶發不穩，Function 與前端 fetch 皆有重試。
- `data/`、`public/data/*.json` 為產物，`.gitignore` 排除（遠端部署可用建置流程產生）。
- 站表／站序預設沿用 `data/raw/` 快取（`bun run build-data` 會印快取年齡）；要抓最新資料用 `bun run build-data -- --refresh`。
- **費用/限制**：Cloudflare Pages 免費額度即可負荷；本方案不需 D1（D1 有 5M rows/day 讀取上限）。`/api/ai` 用的是 Cloudflare Workers AI，按用量計費：預設模型由環境變數 `AI_MODEL`（`wrangler.toml` 的 `[vars]`）決定，未設時用 `@cf/mistralai/mistral-small-3.1-24b-instruct`（免費層可用，10,000 Neurons/日；實測 1.4 秒、約 10 Neurons 一次）。舊預設 `@cf/qwen/qwen3-30b-a3b-fp8` 已於 2026-11-20 deprecated；想要更強的中文與推理可改用 DeepSeek v4.x（如 `@cf/deepseek-ai/deepseek-v4.1-flash-1017`，需 Workers Paid；改 `AI_MODEL` 或請求帶 `model`）。推理型模型（如 `glm-4.7-flash`）單次實測 56 秒，會超過前端 15 秒逾時，不適合這個短摘要。本機開發執行模型一樣會計入你的帳號用量。
