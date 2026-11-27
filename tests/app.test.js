'use strict';
// public/app.js 的純前端工具（不用瀏覽器）：formatTime、收藏存取、重試策略、鍵盤輔助。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CODE = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const KEY = 'bustop.myRoutes.v1';

function load() {
  const store = new Map();
  const ctx = {
    console,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    document: { activeElement: null, body: { style: {} }, contains: () => true },
    setTimeout,
    clearTimeout,
    AbortController,
  };
  vm.createContext(ctx);
  // 頂層 const 不會掛到 global，補一段只為測試取出引用
  vm.runInContext(CODE + '\n;globalThis.__bustop = bustop; globalThis.__fetchJson = fetchJson;', ctx);
  return { ctx, store };
}

test('formatTime：補零、無效輸入回空字串', () => {
  const { ctx } = load();
  const out = vm.runInContext(`[
    __bustop.formatTime(new Date(2026, 0, 2, 9, 5)),
    __bustop.formatTime(new Date(2026, 0, 2, 23, 59)),
    __bustop.formatTime('not a date')
  ]`, ctx);
  assert.deepStrictEqual([...out], ['09:05', '23:59', '']);
});

test('restoreSelection：舊資料補 group／destStop，且清空即時欄位', () => {
  const { ctx, store } = load();
  store.set(KEY, JSON.stringify([{ key: 'S|1A|O', stop: 'S', route: '1A', bound: 'O' }]));
  const first = vm.runInContext('(function () { const o = { selection: [] }; __bustop.restoreSelection.call(o); return o.selection[0]; })()', ctx);
  assert.equal(first.group, 'work');
  assert.equal(first.destStop, '');
  assert.deepStrictEqual([...first.etas], []);
  assert.equal(first.loading, false);

  // 合法的 group 要保留
  store.set(KEY, JSON.stringify([{ key: 'S|1A|O', group: 'home' }]));
  const second = vm.runInContext('(function () { const o = { selection: [] }; __bustop.restoreSelection.call(o); return o.selection[0]; })()', ctx);
  assert.equal(second.group, 'home');
});

test('saveSelection：只存靜態欄位（不存 etas／loading／error）', () => {
  const { ctx, store } = load();
  vm.runInContext(`(function () {
    const o = { selection: [{ key: 'S|1A|O', stop: 'S', stopName: '站', route: '1A', bound: 'O', dest_tc: '總站',
      group: 'work', destStop: '', destStopName: '', etas: [{ mins: 3 }], loading: true, error: 'x' }] };
    __bustop.saveSelection.call(o);
  })()`, ctx);
  const saved = JSON.parse(store.get(KEY));
  assert.equal(saved.length, 1);
  for (const k of ['etas', 'loading', 'error']) assert.ok(!(k in saved[0]), `不應存 ${k}`);
  assert.equal(saved[0].key, 'S|1A|O');
});

test('fetchJson：4xx 只試一次並帶 status', async () => {
  const { ctx } = load();
  let calls = 0;
  ctx.fetch = async () => { calls++; return { ok: false, status: 404 }; };
  await assert.rejects(
    () => vm.runInContext('__fetchJson("/api/eta/x", 3)', ctx),
    (err) => err.status === 404
  );
  assert.equal(calls, 1);
});

test('keyActivate：Enter／空白鍵觸發，其他鍵與冒泡不觸發', () => {
  const { ctx } = load();
  const out = vm.runInContext(`(function () {
    let n = 0, prevented = 0;
    const self = (key) => { const e = { key, preventDefault() { prevented++; } }; e.target = e; e.currentTarget = e; return e; };
    __bustop.keyActivate(self('Enter'), () => { n++; });
    __bustop.keyActivate(self(' '), () => { n++; });
    __bustop.keyActivate(self('a'), () => { n++; });
    const bubbled = { key: 'Enter', preventDefault() { prevented++; } };
    bubbled.target = {};           // 事件來自內部按鈕
    bubbled.currentTarget = bubbled;
    __bustop.keyActivate(bubbled, () => { n++; });
    return { n, prevented };
  })()`, ctx);
  assert.deepStrictEqual({ ...out }, { n: 2, prevented: 2 });
});

test('trapTab：Tab 在最後一個元素時回到第一個', () => {
  const { ctx } = load();
  const out = vm.runInContext(`(function () {
    const mk = () => ({ offsetParent: {}, focused: false, focus() { this.focused = true; } });
    const first = mk(), last = mk();
    const root = { querySelectorAll: () => [first, last] };
    let prevented = 0;
    document.activeElement = last;
    __bustop.trapTab({ shiftKey: false, preventDefault() { prevented++; } }, root);
    return { firstFocused: first.focused, prevented };
  })()`, ctx);
  assert.deepStrictEqual({ ...out }, { firstFocused: true, prevented: 1 });
});

test('pickStop：上車、落車各點一次才完成', () => {
  const { ctx } = load();
  const out = vm.runInContext(`(function () {
    const st = { target: 'from', pickFrom: null, pickTo: null, picks: 0 };
    const first = __bustop.pickStop(st, { stop: 'A', name_tc: 'A 站' });
    const second = __bustop.pickStop(st, { stop: 'B', name_tc: 'B 站' });
    return { first, second, from: st.pickFrom.stop, to: st.pickTo.stop, picks: st.picks };
  })()`, ctx);
  assert.deepStrictEqual({ ...out }, { first: false, second: true, from: 'A', to: 'B', picks: 2 });
});
