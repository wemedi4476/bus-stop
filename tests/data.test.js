'use strict';
// 資料形狀不變量 —— 只讀 public/data 的匯出產物，不碰網絡。
// 未 build 過時自動 skip，避免新 clone 一跑測試就紅。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const DATA = path.join(__dirname, '..', 'public', 'data');
const has = (f) => fs.existsSync(path.join(DATA, f));
const read = (f) => JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
const SKIP_BUILD = '先跑 bun run build-data';

test('stops.json：欄位齊全、規模合理、每站有途經路線', { skip: !has('stops.json') && SKIP_BUILD }, () => {
  const stops = read('stops.json');
  assert.ok(Array.isArray(stops), 'stops.json 應為陣列');
  assert.ok(stops.length > 6000, `站數只有 ${stops.length}`);

  const first = stops[0];
  for (const k of ['s', 'tc', 'sc', 'en', 'lat', 'lng', 'routes']) {
    assert.ok(k in first, `缺欄位 ${k}`);
  }
  assert.ok(first.s.length > 0, 'stop id 不應為空');
  assert.ok(Array.isArray(first.routes) && first.routes.length > 0, '首站應有途經路線');

  for (const st of stops) {
    for (const r of st.routes || []) {
      assert.ok(r.r && (r.b === 'O' || r.b === 'I'), `站 ${st.s} 的路線鍵不合法：${JSON.stringify(r)}`);
    }
  }
});

test('stops.routes 的每個 route|bound 都存在於 routes_full', { skip: !(has('stops.json') && has('routes_full.json')) && SKIP_BUILD }, () => {
  const stops = read('stops.json');
  const full = read('routes_full.json');
  const missing = new Set();
  for (const st of stops) {
    for (const r of st.routes || []) {
      const key = r.r + '|' + r.b;
      if (!(key in full)) missing.add(key);
    }
  }
  assert.deepStrictEqual([...missing].slice(0, 10), [], `有 ${missing.size} 個 route|bound 不在 routes_full.json`);
});

test('routes_full：站序遞增、欄位齊全', { skip: !has('routes_full.json') && SKIP_BUILD }, () => {
  const full = read('routes_full.json');
  const keys = Object.keys(full);
  assert.ok(keys.length > 1000, `route|bound 只有 ${keys.length} 個`);

  for (const key of keys) {
    const variants = full[key];
    assert.ok(Array.isArray(variants) && variants.length > 0, `${key} 沒有走線`);
    for (const v of variants) {
      assert.ok(Array.isArray(v.stops) && v.stops.length > 0, `${key} 有空的站序`);
      let prev = -Infinity;
      for (const p of v.stops) {
        for (const k of ['q', 's', 'tc']) assert.ok(k in p, `${key} 的站缺 ${k}`);
        assert.ok(p.q > prev, `${key} 站序未遞增（${prev} → ${p.q}）`);
        prev = p.q;
      }
    }
  }
});

test('route_fares：票價為正數', { skip: !has('route_fares.json') && '先跑 npm run build-fares' }, () => {
  const fares = read('route_fares.json');
  const routes = Object.keys(fares);
  assert.ok(routes.length > 500, `票價只有 ${routes.length} 條`);
  for (const r of routes) {
    assert.equal(typeof fares[r], 'number', `${r} 票價型別`);
    assert.ok(fares[r] > 0 && fares[r] < 100, `${r} 票價不合理：${fares[r]}`);
  }
});
