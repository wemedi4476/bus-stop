#!/usr/bin/env node
/**
 * build-static.js — 下載 data.gov.hk 九巴 (KMB) 原始資料，直接產生前端用的靜態 JSON。
 *
 *  階段 1 (fetch)：下載 /stop /route /route-stop，落盤 data/raw/（帶重試，可離線重跑）。
 *  階段 2 (build)：由原始資料整理出
 *                    public/data/stops.json       車站 + 每站途經路線
 *                    public/data/routes_full.json route|bound → 站序 variants
 *
 *  用法： node scripts/build-static.js            （沿用 data/raw 快取）
 *        node scripts/build-static.js --refresh   （強制重新下載）
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const API = 'https://data.etabus.gov.hk/v1/transport/kmb';
const ROOT = path.join(__dirname, '..');
const RAW_DIR = path.join(ROOT, 'data', 'raw');
const OUT_DIR = path.join(ROOT, 'public', 'data');

const ENDPOINTS = ['/stop', '/route', '/route-stop'];

// 只重試「可能自己好返」的錯誤：網絡錯、5xx、429；4xx 即時失敗。
// 例外：data.gov.hk 前面的 WAF 會對連續請求回 403，等幾秒重試通常會過，所以 403 也重試（等久一點）。
function retryable(e) {
  const status = e && e.status;
  if (typeof status !== 'number') return true;
  return status >= 500 || status === 429 || status === 403;
}

async function fetchJson(pathname, attempts = 6) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(API + pathname, { headers: { Accept: 'application/json' } });
      if (!res.ok) {
        const err = new Error('HTTP ' + res.status);
        err.status = res.status;
        throw err;
      }
      return await res.json();
    } catch (e) {
      lastErr = e;
      if (!retryable(e) || i === attempts - 1) break;
      const wait = e && e.status === 403 ? Math.min(60000, 6000 * (i + 1)) : 3000;
      console.log(`  [retry ${i + 1}] ${pathname}: ${e.message}（${Math.round(wait / 1000)}s 後重試）`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw lastErr;
}

// 快取是否可用：能被 JSON.parse、且 data 是非空陣列（半截檔會被視為不可用）
function usableRaw(file) {
  if (!fs.existsSync(file)) return false;
  try {
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(json.data) && json.data.length > 0;
  } catch {
    return false;
  }
}

const REFRESH = process.argv.includes('--refresh');

function cacheAgeHours(file) {
  return (Date.now() - fs.statSync(file).mtimeMs) / 3600000;
}

async function fetchStage() {
  fs.mkdirSync(RAW_DIR, { recursive: true });
  if (REFRESH) console.log('--refresh: 重新下載原始資料');

  const todo = [];
  for (const ep of ENDPOINTS) {
    const file = path.join(RAW_DIR, ep.replace('/', '') + '.json');
    const cached = usableRaw(file);
    if (cached && !REFRESH) {
      console.log(`skip ${ep} (cached ${cacheAgeHours(file).toFixed(1)}h ago, ${fs.statSync(file).size} bytes)`);
      continue;
    }
    if (cached) console.log(`  --refresh: re-downloading ${path.basename(file)}`);
    else if (fs.existsSync(file)) console.log(`  cached ${path.basename(file)} is unusable, re-downloading`);
    todo.push(ep);
  }
  if (!todo.length) return;

  // 先全部下載成功才落盤：避免中途失敗留下「新 stop.json + 舊 route-stop.json」的混合快取
  const fetched = [];
  for (const ep of todo) {
    console.log(`downloading ${ep} ...`);
    fetched.push({ ep, json: await fetchJson(ep) });
  }
  for (const { ep, json } of fetched) {
    const file = path.join(RAW_DIR, ep.replace('/', '') + '.json');
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(json));
    fs.renameSync(tmp, file);
    console.log(`  saved ${path.basename(file)} (${(json.data || []).length} records, ${fs.statSync(file).size} bytes)`);
  }
}

// 原子寫入：先 .tmp 再 rename，中斷不會留下半截 JSON 給 CDN 派發
function writeJson(name, data) {
  const file = path.join(OUT_DIR, name);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
  console.log(`  public/data/${name}  ${fs.statSync(file).size} bytes`);
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function buildStage() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const load = (name) => JSON.parse(fs.readFileSync(path.join(RAW_DIR, name), 'utf8')).data || [];
  const stops = load('stop.json');
  const routes = load('route.json');
  const routeStops = load('route-stop.json');

  const stopById = new Map(stops.map((s) => [s.stop, s]));
  const routeMeta = new Map(routes.map((r) => [r.route + '|' + r.bound + '|' + r.service_type, r]));

  // 每個 variant 的總站數（跨全線），用嚟在「同一站、同一 route|bound」揀主要 variant
  const variantN = new Map();
  for (const x of routeStops) {
    const k = x.route + '|' + x.bound + '|' + x.service_type;
    variantN.set(k, (variantN.get(k) || 0) + 1);
  }

  // 每站每 route|bound 只留一個 variant：站數最多，同站數取較細 service_type。
  // 這一步必須帶 service_type：同一個 route|bound 可以有 2–3 個 variant（短途／特別班次），
  // 各有不同總站；只按 route|bound 併會令站顯示其他 variant 的總站（實測舊版 289 行）。
  const picked = new Map();   // stop|route|bound → { stop, route, bound, dest_tc, dest_en, n, st }
  let orphans = 0;
  for (const x of routeStops) {
    const rk = x.route + '|' + x.bound + '|' + x.service_type;
    const meta = routeMeta.get(rk);
    if (!stopById.has(x.stop) || !meta) { orphans++; continue; }
    const key = x.stop + '|' + x.route + '|' + x.bound;
    const cand = {
      stop: x.stop, route: x.route, bound: x.bound,
      dest_tc: meta.dest_tc || '', dest_en: meta.dest_en || '',
      n: variantN.get(rk), st: Number(x.service_type)
    };
    const cur = picked.get(key);
    if (!cur || cand.n > cur.n || (cand.n === cur.n && cand.st < cur.st)) picked.set(key, cand);
  }

  // stops.json：全部車站 + 內嵌途經路線
  const byStop = new Map();
  for (const s of stops) {
    byStop.set(s.stop, {
      s: s.stop, tc: s.name_tc, sc: s.name_sc, en: s.name_en, lat: s.lat, lng: s.long, routes: []
    });
  }
  for (const c of picked.values()) {
    byStop.get(c.stop).routes.push({ r: c.route, b: c.bound, d: c.dest_tc, de: c.dest_en });
  }
  for (const rec of byStop.values()) {
    rec.routes.sort((a, b) => cmp(a.r, b.r) || cmp(a.b, b.b));
  }
  const stopsArr = [...byStop.values()].sort((a, b) => cmp(a.s, b.s));

  // routes_full.json：route|bound → 各 service_type 走線（站序已排序，站數最多者排第一）
  const full = {};
  const ordered = [...routeStops].sort((a, b) =>
    cmp(a.route, b.route) || cmp(a.bound, b.bound) ||
    (a.service_type - b.service_type) || (Number(a.seq) - Number(b.seq)));
  for (const x of ordered) {
    const s = stopById.get(x.stop);
    if (!s) continue;   // 與 stops.json 一致：未知車站不出現
    const key = x.route + '|' + x.bound;
    const st = Number(x.service_type);
    if (!full[key]) full[key] = [];
    let v = full[key].find((g) => g.st === st);
    if (!v) { v = { st, stops: [] }; full[key].push(v); }
    v.stops.push({ q: Number(x.seq), s: x.stop, tc: s.name_tc });
  }
  for (const k of Object.keys(full)) full[k].sort((a, b) => b.stops.length - a.stops.length);

  console.log('writing static JSON ...');
  writeJson('stops.json', stopsArr);
  writeJson('routes_full.json', full);
  if (orphans) console.log(`  warning: ${orphans} 筆 route_stops 引用未知車站／路線，已略過`);
  console.log(`DONE. ${stopsArr.length} 站、${Object.keys(full).length} 個 route|bound、${picked.size} 組站-路線`);
}

(async () => {
  try {
    await fetchStage();
    buildStage();
  } catch (e) {
    console.error('FAILED:', e.message);
    process.exit(1);
  }
})();
