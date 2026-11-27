// app.js — 首頁與查詢頁共用的前端工具：時間格式、帶重試的 JSON 抓取、我的路線收藏、AI 摘要、彈窗可及性。
'use strict';

const API_BASE = '/api';
const SEL_STORAGE_KEY = 'bustop.myRoutes.v1';
const AI_PREF_KEY = 'bustop.ai.v1';
const AI_TIMEOUT_MS = 15000; // 推理型模型較慢，給寬一點；逾時就當作沒有建議

// 四個分類的共用定義：首頁用 color（色條／tab），查詢頁用 text／card／badge（站卡）
const GROUPS = [
  { id: 'work', label: '上班', icon: 'ph-briefcase', color: 'blue', text: 'text-blue-600', card: 'bg-blue-50', badge: 'bg-blue-200 border-blue-400 text-blue-900' },
  { id: 'home', label: '回家', icon: 'ph-house', color: 'emerald', text: 'text-emerald-600', card: 'bg-emerald-50', badge: 'bg-emerald-200 border-emerald-400 text-emerald-900' },
  { id: 'out', label: '外出', icon: 'ph-person-simple-walk', color: 'violet', text: 'text-violet-600', card: 'bg-violet-50', badge: 'bg-violet-200 border-violet-400 text-violet-900' },
  { id: 'misc', label: '其它', icon: 'ph-question', color: 'rose', text: 'text-rose-600', card: 'bg-rose-50', badge: 'bg-rose-200 border-rose-400 text-rose-900' }
];

// 帶遞增 backoff 重試的 JSON 抓取（ETA 上游偶發不穩）。
// 只重試「可能自己好返」的錯誤：網絡錯、逾時、5xx、429；4xx（例如站號錯 404）即時拋出，
// 免得使用者為一個打錯的網址白等幾秒。
async function fetchJson(url, attempts = 3) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!res.ok) {
        const err = new Error('HTTP ' + res.status);
        err.status = res.status;
        throw err;
      }
      return await res.json();
    } catch (e) {
      lastErr = e;
      const status = e && e.status;
      const retryable = typeof status !== 'number' || status >= 500 || status === 429;
      if (!retryable || i === attempts - 1) break;
      await new Promise(r => setTimeout(r, 1200 * (i + 1)));
    }
  }
  throw lastErr;
}

// 以 Object.assign(bustop, {...}) 併入各頁 Alpine component，方法內用 this.* 取用
const bustop = {
  GROUPS,

  formatTime(dt) {
    return (dt instanceof Date && !isNaN(dt))
      ? dt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
      : '';
  },

  saveSelection() {
    try {
      // 只存靜態欄位，不存每次刷新後的 etas/loading/error
      const slim = this.selection.map(it => ({
        key: it.key, stop: it.stop, stopName: it.stopName,
        route: it.route, bound: it.bound, dest_tc: it.dest_tc, group: it.group,
        destStop: it.destStop || '', destStopName: it.destStopName || ''
      }));
      localStorage.setItem(SEL_STORAGE_KEY, JSON.stringify(slim));
    } catch (e) { /* 忽略：儲存失敗不阻斷 */ }
  },

  restoreSelection() {
    try {
      const raw = localStorage.getItem(SEL_STORAGE_KEY);
      if (!raw) return;
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return;
      // 舊資料無 group 欄位，預設歸入「上班」
      this.selection = arr.map(s => Object.assign({}, s, {
        group: (s.group === 'work' || s.group === 'home' || s.group === 'out' || s.group === 'misc') ? s.group : 'work',
        destStop: s.destStop || '', destStopName: s.destStopName || '',   // 舊資料沒有這兩個欄位
        etas: [], loading: false, error: ''
      }));
    } catch (e) { /* 忽略 */ }
  },

  // ---- 站序資料（首頁 popup 與查詢頁路線 popup 共用） ----
  async ensureRoutesFull() {
    if (!this.routesFull) {
      this.routesFull = await (await fetch('data/routes_full.json', { headers: { Accept: 'application/json' } })).json();
    }
    return this.routesFull;
  },

  // route|bound → [{ service_type, stops: [{ seq, stop, name_tc }] }]
  variantsOf(route, bound) {
    return ((this.routesFull && this.routesFull[route + '|' + bound]) || []).map(v => ({
      service_type: v.st,
      stops: v.stops.map(p => ({ seq: p.q, stop: p.s, name_tc: p.tc }))
    }));
  },

  // 兩站選取：上車、落車各點一次；兩格齊了回 true（由 caller 決定套用還係加入）
  pickStop(st, p) {
    if (st.target === 'to') st.pickTo = { stop: p.stop, name_tc: p.name_tc };
    else st.pickFrom = { stop: p.stop, name_tc: p.name_tc };
    st.picks = (st.picks || 0) + 1;
    if (st.picks >= 2 && st.pickFrom && st.pickTo) return true;
    st.target = (st.target === 'to') ? 'from' : 'to';
    return false;
  },

  // ---- AI 摘要（Workers AI，走 /api/ai） ----
  // 設計：數字（班次分鐘／時刻）一律由前端算好再交給模型，模型只負責措辭與取捨，
  // 避免模型編造班次；AI 失敗或未配置時完全靜默，實時到站不受影響。

  aiEnabled: true,   // 使用者開關（存 localStorage）；上游不可用時會自動關掉

  loadAiPref() {
    try {
      if (localStorage.getItem(AI_PREF_KEY) === '0') this.aiEnabled = false;
    } catch (e) { /* 忽略 */ }
  },

  saveAiPref() {
    try {
      localStorage.setItem(AI_PREF_KEY, this.aiEnabled ? '1' : '0');
    } catch (e) { /* 忽略 */ }
  },

  // ---- 彈窗可及性小工具（Alpine 只用核心版，沒載 focus plugin）----
  // 開彈窗時鎖背景捲動、記住觸發元素；關閉時還原焦點
  lockScroll(on) {
    document.body.style.overflow = on ? 'hidden' : '';
  },

  rememberFocus() {
    this._prevFocus = document.activeElement;
  },

  restoreFocus() {
    const el = this._prevFocus;
    this._prevFocus = null;
    if (el && typeof el.focus === 'function' && document.contains(el)) el.focus();
  },

  // 讓自製 role="button" 的元素支援 Enter／空白鍵。
  // 只處理「焦點就在該元素」的情況，免得內部按鈕／連結的按鍵冒泡觸發整列。
  keyActivate(e, fn) {
    if (e.target !== e.currentTarget) return;
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    fn();
  },

  // 把 Tab / Shift+Tab 限制在彈窗內（focus 在容器本身時先送進第一個／最後一個可聚焦元素）
  trapTab(e, root) {
    if (!root) return;
    const sel = 'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';
    const items = Array.from(root.querySelectorAll(sel)).filter((el) => el.offsetParent !== null);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (active === root) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    } else if (e.shiftKey && active === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  },

  // POST /api/ai（{ messages } → { text, model }）。失敗丟出 Error，status 為 HTTP 碼（501＝未配置）
  async askAi(messages) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), AI_TIMEOUT_MS);
    try {
      const res = await fetch(API_BASE + '/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ messages }),
        signal: ctrl.signal
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const err = new Error((data && data.error) || ('HTTP ' + res.status));
        err.status = res.status;
        throw err;
      }
      const text = typeof (data && data.response) === 'string' ? data.response.trim() : '';
      if (!text) throw new Error('AI 回應為空');
      // 一併帶回實際使用的模型名（後端回應的 model 欄位），供畫面顯示
      return { text, model: (data && typeof data.model === 'string') ? data.model : '' };
    } finally {
      clearTimeout(timer);
    }
  }
};
