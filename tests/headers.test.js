'use strict';
// public/_headers 的內容（Pages 只認 path 行 + 縮排的 "Name: value"，寫錯會靜默失效）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const TEXT = fs.readFileSync(path.join(__dirname, '..', 'public', '_headers'), 'utf8');

test('_headers：路徑與標頭格式正確', () => {
  // 縮排行必須是 Name: value（路徑行以 / 開頭，其餘留空），否則 Pages 會靜默忽略
  for (const line of TEXT.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#') || !/^\s/.test(line)) continue;
    assert.match(line, /^\s+[A-Za-z][A-Za-z0-9-]*:\s*\S.*$/, `格式錯：${line}`);
  }

  const rules = TEXT.split(/\r?\n(?=\/)/);
  const site = rules.find((r) => r.startsWith('/*'));
  const data = rules.find((r) => r.startsWith('/data/*'));
  assert.ok(site && data, '應有 /* 與 /data/* 兩條規則');
  assert.match(site, /X-Content-Type-Options: nosniff/);
  assert.match(site, /X-Frame-Options: DENY/);
  assert.match(site, /Referrer-Policy:/);
  assert.match(site, /Permissions-Policy:/);
  assert.match(data, /Cache-Control: public, max-age=3600, stale-while-revalidate=86400/);
});
