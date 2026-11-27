'use strict';
/*
 * 產生 public/data/route_fares.json —— 車號 → 票價（港元）
 *
 * 來源：運輸署「巴士路線及收費」GeoJSON
 *       https://static.data.gov.hk/td/routes-fares-geojson/JSON_BUS.json（約 78MB）
 * 輸出：{ "1": 6.7, "5": 6.7, ... }
 *
 * 註：
 *  - 九巴絕大多數路線為單一票價（上車拍卡付全費），車費不隨上下車站改變；
 *    同一車號若有多個走線票價（目前僅 108/91M/64K/290A），取全程（最高）那個。
 *  - 只取 companyCode 含 KMB 或 LWB 者（含 KMB+CTB 聯營線的九巴班次；龍運 A/E/N/NA/S/X 線
 *    在 eTA 資料中同樣以 co=KMB 回傳，站表也有，不收錄就會顯示「票價不詳」）。
 *  - 站名與站序本專案用不到，故不匯出。
 */
const fs = require('fs');
const path = require('path');

const SRC = 'https://static.data.gov.hk/td/routes-fares-geojson/JSON_BUS.json';
const OUT_DIR = path.join(__dirname, '..', 'public', 'data');
const OUT_FILE = path.join(OUT_DIR, 'route_fares.json');

// 只重試「可能自己好返」的錯誤：網絡錯、逾時、5xx、429；4xx 即時失敗
function retryable(e) {
  const status = e && e.status;
  if (typeof status !== 'number') return true;
  return status >= 500 || status === 429;
}

// 檔案大（~78MB），給寬一點的下載逾時與較少次重試
async function fetchText(url, attempts = 4, timeoutMs = 300000) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: ctrl.signal });
        if (!res.ok) {
          const err = new Error('HTTP ' + res.status);
          err.status = res.status;
          throw err;
        }
        const text = await res.text();
        return text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;   // 去 BOM（否則 JSON.parse 失敗）
      } finally {
        clearTimeout(timer);
      }
    } catch (e) {
      lastErr = e;
      if (!retryable(e) || i === attempts - 1) break;
      console.log(`  [retry ${i + 1}] ${e.message}`);
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
  throw lastErr;
}

async function main() {
  console.log('下載運輸署巴士收費資料…');
  const text = await fetchText(SRC);
  console.log(`  已下載 ${(text.length / 1048576).toFixed(1)} MB，解析中…`);

  const json = JSON.parse(text);
  const fares = {};
  let rows = 0;
  for (const fe of (json.features || [])) {
    const p = fe && fe.properties;
    if (!p || typeof p.companyCode !== 'string' || !/KMB|LWB/.test(p.companyCode)) continue;
    if (typeof p.routeNameE !== 'string' || typeof p.fullFare !== 'number') continue;
    rows++;
    const cur = fares[p.routeNameE];
    if (cur === undefined || p.fullFare > cur) fares[p.routeNameE] = p.fullFare;   // 多走線取全程
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  // 原子寫入：先 .tmp 再 rename，避免中斷留下半截 JSON
  const tmp = OUT_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(fares));
  fs.renameSync(tmp, OUT_FILE);
  console.log(`  ${rows} 筆 KMB 站點資料 → ${Object.keys(fares).length} 條車號票價`);
  console.log(`  public/data/route_fares.json  ${fs.statSync(OUT_FILE).size} bytes`);
}

main().catch((e) => {
  console.error('build-fares 失敗：' + (e && e.message));
  process.exit(1);
});
