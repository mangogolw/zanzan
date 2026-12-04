'use strict';
/* PWA：localhost/https 下注册离线缓存（file:// 打开时静默跳过） */
if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
  navigator.serviceWorker.register('sw.js').catch(function () {});
}

/* 攒攒 — 契约打卡原型
   领域模型（Ledger 统一账本的简化实现）：
   items   配置：打卡项 earn（得币）/ 奖励项 spend（耗币），mode fixed=固定 / custom=每次输入
   days    { 'YYYY-MM-DD': { marks: { itemId: 'done'|'miss'|数值 } } }  数值=自定义项本次数值
   redemptions [{ d, r, name, cost }]  兑换流水（奖励不走 days，直接走流水）
   余额 = Σ marks 派生值 − Σ redemptions.cost，允许负数（欠币） */

const LS_KEY = 'zanzan.v1';
const $ = s => document.querySelector(s);

/* 图标选择器（打卡项 + 奖励项共用，>40 个） */
const EMOJI_CHOICES = [
  '📖', '✍️', '📚', '💻', '🧮', '🎓', '🖋️', '📝', '🧠', '🗣️',
  '🎹', '🎨', '🎵', '🎤', '🏃', '🤸', '🧘', '🚴', '🏊', '💪',
  '⚽', '🏀', '🏸', '🥊', '🚶', '💧', '🥗', '🍎', '🥦', '🥛',
  '☕', '🦷', '🚿', '🛏️', '⏰', '☀️', '🌙', '💊', '📵', '🧹',
  '🧺', '🛒', '💰', '🌱', '🐕', '🐈', '❤️', '🎮', '📺', '🎬',
  '🍿', '🍦', '🍭', '🍪', '🧋', '🍰', '🍕', '🎁', '🧸', '🚲',
  '🎡', '🏖️', '🎯', '🎈', '🛍️', '⭐'
];

/* 日历彩色文字标签（8 色按项目顺序循环）；夜空紫主题用暗底亮字配色 */
const CHIP_LIGHT = [
  ['#D7ECFB', '#1B6AA8'], ['#FCD5CE', '#B03A2E'], ['#EFD3F7', '#7D3C98'], ['#FFF0A8', '#9A7D0A'],
  ['#D4F0DC', '#1E8449'], ['#FFE0C7', '#B9770E'], ['#D1F2EB', '#148F77'], ['#FADBD8', '#943126']
];
const CHIP_NIGHT = [
  ['#2B3D63', '#A8C7F0'], ['#5E2F3A', '#F2A6B8'], ['#41306B', '#C9B2F5'], ['#5E5326', '#EFD98A'],
  ['#1F4D3A', '#8FE3BD'], ['#5E3E1F', '#FFC58A'], ['#153F3B', '#7ADBD0'], ['#54222B', '#F09CA8']
];

/* 主题：货币 emoji 连动切换 */
const THEMES = {
  mint: { coin: '🪙', fx: ['🪙', '✨', '💚', '🎉', '🌿'] },
  night: { coin: '🌟', fx: ['🌟', '✨', '💜', '🎉', '⭐'] }
};
/* 自定义货币（金色系在前）；存 meta.coin，空 = 跟随主题默认 */
const COIN_CHOICES = ['🥇', '🌕', '💰', '🪙', '🌟', '⭐', '💎', '🍬', '❤️', '🌿'];

const DEFAULT_EARN = [
  { id: 'read', name: '阅读', icon: '📖', kind: 'earn', mode: 'fixed', earn: { done: 2, miss: 0 } },
  { id: 'sport', name: '运动', icon: '🏃', kind: 'earn', mode: 'fixed', earn: { done: 3, miss: 0 } },
  { id: 'water', name: '喝水', icon: '💧', kind: 'earn', mode: 'fixed', earn: { done: 1, miss: 0 } }
];
const DEFAULT_SPEND = [
  { id: 'game', name: '打游戏', icon: '🎮', kind: 'spend', mode: 'fixed', spend: { cost: 20 } },
  { id: 'toy', name: '买玩具', icon: '🧸', kind: 'spend', mode: 'custom', spend: { cost: 10 } }
];

/* ---------- 日期工具 ---------- */
const pad = n => String(n).padStart(2, '0');
const fmtKey = (y, m, d) => y + '-' + pad(m) + '-' + pad(d);
function todayStr() { const t = new Date(); return fmtKey(t.getFullYear(), t.getMonth() + 1, t.getDate()); }
function currentMonth() { const t = new Date(); return { y: t.getFullYear(), m: t.getMonth() + 1 }; }
const WEEK_CN = '日一二三四五六';

/* ---------- 状态 ---------- */
let items = [];
let days = {};         /* { dateKey: { marks: {itemId: 'done'|'miss'|数值} } } */
let redemptions = [];
let meta = {};         /* { theme, lastExport } */
let view = currentMonth();
let selDate = todayStr();
let sheetOpen = null;  /* null | 'panel' | 'ledger' | 'settings' */
let settingsView = 'list'; /* list | editItem | editReward */
let draft = null;
let panelCtx = null;   /* { type:'earn'|'redeem', item, intent } */
let fxCtx = null;
let toastTimer = null;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

function sanitizeItems(arr) {
  return (Array.isArray(arr) ? arr : []).map(function (x) {
    const it = Object.assign({ mode: 'fixed' }, x);
    if (it.kind !== 'spend' && it.kind !== 'earn') it.kind = 'earn';
    if (it.mode !== 'custom' && it.mode !== 'fixed') it.mode = 'fixed';
    if (it.kind === 'earn') {
      const e = it.earn || {};
      it.earn = { done: clampInt(e.done, 1, 10, 1), miss: clampInt(e.miss, -10, 0, 0) };
      delete it.spend;
    } else {
      it.spend = { cost: clampInt((it.spend || {}).cost, 1, 999, 10) };
      delete it.earn;
    }
    return it;
  });
}
function clampInt(v, lo, hi, dft) { v = parseInt(v, 10); if (isNaN(v)) return dft; return Math.min(hi, Math.max(lo, v)); }

function loadState() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      if (s && s.v === 1 && Array.isArray(s.items) && s.days && typeof s.days === 'object') {
        const clean = {};
        for (const k of Object.keys(s.days)) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) continue;
          clean[k] = { marks: (s.days[k] && s.days[k].marks) || {} };
        }
        return {
          items: sanitizeItems(s.items),
          days: clean,
          redemptions: Array.isArray(s.redemptions) ? s.redemptions : [],
          meta: s.meta || {}
        };
      }
    }
  } catch (e) { /* 损坏时静默重置 */ }
  return {
    items: DEFAULT_EARN.concat(DEFAULT_SPEND).map(x => JSON.parse(JSON.stringify(x))),
    days: {}, redemptions: [], meta: {}
  };
}
function persist() {
  try { localStorage.setItem(LS_KEY, JSON.stringify({ v: 1, items: items, days: days, redemptions: redemptions, meta: meta })); } catch (e) { /* 忽略配额错误 */ }
}

/* ---------- 派生：余额 / 账本 / 连续履约 ---------- */
function markValue(it, m) {
  /* 单条标记对余额的贡献 */
  if (it.kind === 'spend') return -(typeof m === 'number' ? m : (it.spend ? it.spend.cost : 0));
  if (m === 'done') return it.earn.done;
  if (m === 'miss') return it.earn.miss;
  if (typeof m === 'number') return m;
  return 0;
}
function findItem(id) { for (const it of items) if (it.id === id) return it; return null; }

function deriveBalance(state) {
  const st = state || { items: items, days: days, redemptions: redemptions };
  let sum = 0;
  for (const k of Object.keys(st.days)) {
    const marks = st.days[k].marks || {};
    for (const id of Object.keys(marks)) {
      const it = st.items ? st.items.find(x => x.id === id) : findItem(id);
      if (it) sum += markValue(it, marks[id]);
    }
  }
  for (const r of st.redemptions || []) sum -= (r.cost || 0);
  return sum;
}
function dayNet(key) {
  const rec = days[key];
  if (!rec) return 0;
  let sum = 0;
  const marks = rec.marks || {};
  for (const id of Object.keys(marks)) {
    const it = findItem(id);
    if (it) sum += markValue(it, marks[id]);
  }
  return sum;
}
function checkinCount() {
  let n = 0;
  for (const k of Object.keys(days)) n += Object.keys(days[k].marks || {}).length;
  return n;
}
/* 连续履约：从今天（或昨天）往前的自然日连续有任意打卡记录 */
function streakOf() {
  const has = key => { const r = days[key]; return !!(r && r.marks && Object.keys(r.marks).length); };
  const d = new Date();
  if (!has(fmtKey(d.getFullYear(), d.getMonth() + 1, d.getDate()))) d.setDate(d.getDate() - 1);
  let s = 0;
  while (s < 3650 && has(fmtKey(d.getFullYear(), d.getMonth() + 1, d.getDate()))) { s++; d.setDate(d.getDate() - 1); }
  return s;
}
/* 某项最近一次自定义数值（预填用） */
function lastMarkOf(id) {
  const ks = Object.keys(days).sort().reverse();
  for (const k of ks) {
    const m = (days[k].marks || {})[id];
    if (typeof m === 'number') return m;
  }
  return null;
}
function lastRedeemCost(id) {
  for (let i = redemptions.length - 1; i >= 0; i--) if (redemptions[i].r === id) return redemptions[i].cost;
  return null;
}

/* ---------- 主题 ---------- */
function themeName() { return meta.theme === 'night' ? 'night' : 'mint'; }
function coinEmoji() { return meta.coin || THEMES[themeName()].coin; }
function chipColors() { return themeName() === 'night' ? CHIP_NIGHT : CHIP_LIGHT; }
function applyThemeDom() {
  if (themeName() === 'night') document.documentElement.setAttribute('data-theme', 'night');
  else document.documentElement.removeAttribute('data-theme');
  const mc = document.querySelector('meta[name="theme-color"]');
  if (mc) mc.setAttribute('content', themeName() === 'night' ? '#141130' : '#F3FAF6');
}
function setTheme(t) {
  meta.theme = t;
  applyThemeDom();
  persist();
  renderAll();
}

/* ---------- 渲染 ---------- */
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function fmtN(n) { return n > 0 ? '+' + n : String(n); }

function renderAll() {
  renderCoin();
  renderCalendar();
  renderDaySection();
  renderRewards();
  renderFoot();
  if (sheetOpen === 'ledger') renderLedgerBody();
  if (sheetOpen === 'settings') renderSettingsBody();
  if (sheetOpen === 'panel') { $('#panelBal').textContent = deriveBalance(); }
  feedback();
}
function renderCoin() {
  const b = deriveBalance();
  $('#coinNum').textContent = b < 0 ? '欠 ' + (-b) : b;
  $('#coinIcon').textContent = coinEmoji();
  $('#coinChip').classList.toggle('owe', b < 0);
}

/* ---------- 日历：iOS 周列表 + 彩色文字标签 ---------- */
function itemChip(id, mark) {
  const it = findItem(id);
  if (!it) return '';
  const idx = items.findIndex(x => x.id === id);
  const c = chipColors()[(idx < 0 ? 0 : idx) % chipColors().length];
  if (mark === 'miss') return '<span class="chip chip-miss">' + esc(it.name) + '</span>';
  let label = esc(it.name);
  if (typeof mark === 'number') label += ' ' + fmtN(mark);
  return '<span class="chip" style="background:' + c[0] + ';color:' + c[1] + '">' + label + '</span>';
}
function renderCalendar() {
  $('#monthLabel').textContent = view.y + '年' + view.m + '月';
  const first = new Date(view.y, view.m - 1, 1);
  const offset = (first.getDay() + 6) % 7; /* 周一开头 */
  const dim = new Date(view.y, view.m, 0).getDate();
  const dimPrev = new Date(view.y, view.m - 1, 0).getDate();
  const total = offset + dim;
  const rows = Math.ceil(total / 7);
  const today = todayStr();
  let h = '';
  for (let r = 0; r < rows; r++) {
    h += '<div class="weekrow">';
    for (let c = 0; c < 7; c++) {
      const cell = r * 7 + c - offset + 1; /* 当月几号，<=0 或 >dim 为邻月 */
      if (cell < 1) {
        const pd = dimPrev + cell;
        h += '<span class="dcell pad"><span class="dnum">' + pd + '</span></span>';
      } else if (cell > dim) {
        h += '<span class="dcell pad"><span class="dnum">' + (cell - dim) + '</span></span>';
      } else {
        const key = fmtKey(view.y, view.m, cell);
        const rec = days[key];
        const marks = rec ? (rec.marks || {}) : {};
        const cls = ['dcell'];
        if (key === today) cls.push('is-today');
        if (key === selDate) cls.push('sel');
        if (key > today) cls.push('future');
        let inner = '<span class="dnum">' + cell + '</span>';
        for (const it of items) if (marks[it.id] != null) inner += itemChip(it.id, marks[it.id]);
        h += '<button type="button" class="' + cls.join(' ') + '" data-date="' + key + '" aria-label="' + view.m + '月' + cell + '日">' + inner + '</button>';
      }
    }
    h += '</div>';
  }
  $('#calGrid').innerHTML = h;
  const tb = $('#todayBtn');
  if (selDate === todayStr()) tb.classList.add('active'); else tb.classList.remove('active');
}

/* ---------- 今日任务宫格 ---------- */
function renderDaySection() {
  const parts = selDate.split('-');
  const d = new Date(+parts[0], +parts[1] - 1, +parts[2]);
  const isToday = selDate === todayStr();
  const isFuture = selDate > todayStr();
  $('#dayLabel').textContent = '📅 ' + (+parts[1]) + '月' + (+parts[2]) + '日 周' + WEEK_CN[d.getDay()] + (isToday ? ' · 今天' : ' · 补打卡');
  const net = dayNet(selDate);
  $('#dayGain').innerHTML = Object.keys((days[selDate] || {}).marks || {}).length
    ? '当日 <b>' + fmtN(net) + '</b> ' + coinEmoji() : '';
  const earnItems = items.filter(it => it.kind === 'earn');
  const marks = (days[selDate] || {}).marks || {};
  const grid = $('#itemGrid');
  grid.innerHTML = earnItems.map(it => {
    const m = marks[it.id];
    const stateCls = it.mode === 'fixed'
      ? (m === 'done' ? ' done' : (m === 'miss' ? ' missed' : ''))
      : (typeof m === 'number' ? (m >= 0 ? ' done' : ' missed') : '');
    const doneLabel = it.mode === 'fixed' ? '✓' + fmtN(it.earn.done) : '✓';
    const missLabel = it.mode === 'fixed' ? '✗' + fmtN(it.earn.miss) : '✗';
    const showMiss = it.mode !== 'fixed' || it.earn.miss !== 0;
    let badge = '';
    if (typeof m === 'number' && m !== 0) badge = '<span class="badge' + (m < 0 ? ' neg' : '') + '">' + fmtN(m) + '</span>';
    return '<div class="ckcell' + stateCls + '" data-id="' + it.id + '">' + badge +
      '<span class="ico">' + it.icon + '</span><span class="nm">' + esc(it.name) + '</span>' +
      '<span class="acts">' +
      '<button type="button" class="act' + (it.mode === 'fixed' && m === 'done' ? ' is-done' : '') + '" data-id="' + it.id + '" data-m="done" aria-label="' + esc(it.name) + '完成">' + doneLabel + '</button>' +
      (showMiss ? '<button type="button" class="act' + (it.mode === 'fixed' && m === 'miss' ? ' is-miss' : '') + '" data-id="' + it.id + '" data-m="miss" aria-label="' + esc(it.name) + '未完成">' + missLabel + '</button>' : '') +
      '</span></div>';
  }).join('') || '<p class="grid-empty">还没有打卡项，去 ⚙️ 里添加吧</p>';
}

/* ---------- 兑换奖励 ---------- */
function rewardHintLine(b) {
  const spendItems = items.filter(it => it.kind === 'spend');
  if (!spendItems.length) return '';
  const lacks = spendItems.filter(r => r.mode === 'fixed' && b < (r.spend ? r.spend.cost : 0));
  if (b < 0) return '欠 <b style="color:var(--miss)">' + (-b) + '</b> 枚，先攒回来';
  if (lacks.length) {
    const nearest = lacks.reduce((a, r) => (r.spend.cost < a.spend.cost ? r : a));
    return '再攒 <b>' + (nearest.spend.cost - b) + '</b> 枚可兑 ' + nearest.icon + ' ' + esc(nearest.name);
  }
  return '<b>全部奖励可兑换</b> 🎉';
}
function renderRewards() {
  const b = deriveBalance();
  $('#rewardHint').innerHTML = rewardHintLine(b);
  const spendItems = items.filter(it => it.kind === 'spend');
  const grid = $('#rewardGrid');
  grid.innerHTML = spendItems.map(r => {
    const cost = r.spend ? r.spend.cost : 0;
    const ok = r.mode === 'custom' || b >= cost;
    const costLine = r.mode === 'custom' ? '自定义' : cost + ' ' + coinEmoji();
    return '<button type="button" class="rwcard' + (ok ? ' ok' : ' dim') + '" data-id="' + r.id + '">' +
      '<span class="ico">' + r.icon + '</span><span class="nm">' + esc(r.name) + '</span>' +
      '<span class="cost">' + costLine + '</span></button>';
  }).join('') || '<p class="grid-empty">还没有奖励，去 ⚙️ 里添加吧</p>';
}
function renderFoot() {
  $('#footHint').textContent = '🔥 连续履约 ' + streakOf() + ' 天 · 累计打卡 ' + checkinCount() + ' 次 · 数据仅存本机';
}

/* ---------- 打卡与兑换动作 ---------- */
function setMark(key, itemId, mark) {
  const rec = days[key] || { marks: {} };
  const marks = Object.assign({}, rec.marks);
  if (mark == null) delete marks[itemId]; else marks[itemId] = mark;
  if (Object.keys(marks).length) days[key] = { marks: marks };
  else delete days[key];
}
function toggleFixed(it, want) {
  const marks = (days[selDate] || {}).marks || {};
  const cur = marks[it.id];
  const next = cur === want ? null : want;
  setMark(selDate, it.id, next);
  if (next == null) fxCtx = { kind: 'clear' };
  else {
    const v = markValue(it, next);
    fxCtx = { kind: 'earn', v: v, item: it };
  }
  persist();
  renderAll();
}
function redeemFixed(r) {
  const cost = r.spend ? r.spend.cost : 0;
  const b = deriveBalance();
  if (b < cost) { toast(coinEmoji() + ' 余额不够：现有 ' + b + '，需要 ' + cost); return; }
  redemptions.push({ d: todayStr(), r: r.id, name: r.name, cost: cost });
  fxCtx = { kind: 'redeem', name: r.name, cost: cost, icon: r.icon };
  persist();
  renderAll();
}

/* ---------- 数量面板（自定义打卡 / 自定义兑换） ---------- */
function openPanel(type, item, intent) {
  /* 先开弹层（openSheet 内部会清掉上一次的 panelCtx），再挂本次上下文 */
  openSheet('panel');
  panelCtx = { type: type, item: item, intent: intent || 'done' };
  const bal = deriveBalance();
  $('#panelBal').textContent = bal;
  document.querySelectorAll('.coin-txt').forEach(el => { el.textContent = coinEmoji(); });
  const input = $('#panelAmount');
  input.value = '';
  if (type === 'earn') {
    $('#panelTitle').textContent = item.icon + ' ' + item.name + ' · 本次数值';
    $('#panelLabel').textContent = '本次得多少枚（可负数扣币）';
    $('#panelHint').textContent = '预填上次的数值；填 0 表示不记录，余额允许负数。';
    input.min = -99; input.max = 99;
    const last = lastMarkOf(item.id);
    input.value = last != null ? last : (intent === 'miss' ? item.earn.miss : item.earn.done);
  } else {
    $('#panelTitle').textContent = item.icon + ' ' + item.name + ' · 本次兑换';
    $('#panelLabel').textContent = '本次用多少枚';
    $('#panelHint').textContent = '预填上次的用量；余额不足会被拦下，先去打卡攒币。';
    input.min = 1; input.max = 999;
    const last = lastRedeemCost(item.id);
    if (last != null) input.value = last;
    else input.placeholder = '输入本次数量';
  }
  setTimeout(function () { input.focus(); }, 300);
}
function closePanel() {
  panelCtx = null;
  closeSheets();
}
function confirmPanel() {
  const ctx = panelCtx;
  if (!ctx) return;
  const v = parseInt($('#panelAmount').value, 10);
  if (isNaN(v)) { toast('请输入数值'); return; }
  if (ctx.type === 'earn') {
    const it = ctx.item;
    const amount = clampInt(v, -99, 99, 0);
    if (amount === 0) {
      setMark(selDate, it.id, null);
      fxCtx = { kind: 'clear' };
    } else {
      setMark(selDate, it.id, amount);
      fxCtx = { kind: 'earn', v: amount, item: it };
    }
    closePanel();
    persist();
    renderAll();
  } else {
    if (v < 1) { toast('请输入大于 0 的数量'); return; }
    const r = ctx.item;
    const cost = clampInt(v, 1, 999, 1);
    const b = deriveBalance();
    if (b < cost) { toast(coinEmoji() + ' 余额不够：现有 ' + b + '，需要 ' + cost); return; }
    redemptions.push({ d: todayStr(), r: r.id, name: r.name, cost: cost });
    fxCtx = { kind: 'redeem', name: r.name, cost: cost, icon: r.icon };
    closePanel();
    persist();
    renderAll();
  }
}

/* ---------- 账本 ---------- */
function buildLedger() {
  const entries = [];
  for (const k of Object.keys(days)) {
    const marks = days[k].marks || {};
    for (const it of items) {
      const m = marks[it.id];
      if (m == null) continue;
      entries.push({ d: k, icon: it.icon, name: it.name, amt: markValue(it, m), kind: it.kind === 'spend' ? 'spend' : (typeof m === 'number' ? 'custom' : (m === 'miss' ? 'miss' : 'earn')) });
    }
  }
  for (const r of redemptions) {
    const it = findItem(r.r);
    entries.push({ d: r.d, icon: it ? it.icon : '🎁', name: r.name, amt: -(r.cost || 0), kind: 'redeem' });
  }
  entries.sort(function (a, b) { return a.d < b.d ? 1 : (a.d > b.d ? -1 : 0); });
  return entries;
}
function renderLedgerBody() {
  const box = $('#ledgerBody');
  const es = buildLedger();
  if (!es.length) { box.innerHTML = '<p class="ledger-empty">还没有记录，去打个卡攒第一枚吧</p>'; return; }
  let h = '';
  let lastD = null;
  for (const e of es) {
    if (e.d !== lastD) {
      lastD = e.d;
      const p = e.d.split('-');
      const wd = new Date(+p[0], +p[1] - 1, +p[2]).getDay();
      const net = dayNet(e.d);
      h += '<p class="ledger-day">' + (+p[1]) + '月' + (+p[2]) + '日 周' + WEEK_CN[wd] + ' · 当日 ' + fmtN(net) + '</p>';
    }
    const cls = e.amt > 0 ? 'pos' : (e.amt < 0 ? 'neg' : 'zero');
    const tag = e.kind === 'redeem' ? '<span class="l-tag">兑换</span>' : (e.kind === 'custom' ? '<span class="l-tag">自定义</span>' : '');
    h += '<div class="ledger-row"><span class="l-ico">' + e.icon + '</span><span class="l-name">' + esc(e.name) + '</span>' + tag +
      '<span class="l-amt ' + cls + '">' + (e.amt === 0 ? '±0' : fmtN(e.amt)) + '</span></div>';
  }
  box.innerHTML = h;
}

/* ---------- 设置 ---------- */
function coinLine(it) {
  if (it.kind === 'earn') {
    return it.mode === 'custom' ? '自定义数值' : (it.earn.miss ? '✓' + fmtN(it.earn.done) + ' · ✗' + fmtN(it.earn.miss) : '✓' + fmtN(it.earn.done));
  }
  return it.mode === 'custom' ? '自定义用量' : it.spend.cost + ' ' + coinEmoji();
}
function renderSettingsBody() {
  const box = $('#settingsBody');
  const doneBtn = $('#settingsDoneBtn');
  if (doneBtn) doneBtn.style.display = settingsView === 'list' ? '' : 'none';
  if (settingsView === 'list') {
    const earnItems = items.filter(it => it.kind === 'earn');
    const spendItems = items.filter(it => it.kind === 'spend');
    const li = (it, act) => '<button type="button" class="item-li" data-act="' + act + '" data-id="' + it.id + '">' +
      '<span class="il-ico">' + it.icon + '</span><span class="il-name">' + esc(it.name) + '</span>' +
      '<span class="il-sum">' + coinLine(it) + '</span></button>';
    let h = '<p class="group-cap">外观主题</p><div class="theme-row">' +
      '<button type="button" class="theme-card' + (themeName() === 'mint' ? ' sel' : '') + '" data-act="theme" data-theme="mint">' +
      '<span class="t-name"><span class="t-dot" style="background:#2FB98B"></span>薄荷奶油</span><span class="t-sub">🪙 金币 · 清爽日间</span></button>' +
      '<button type="button" class="theme-card' + (themeName() === 'night' ? ' sel' : '') + '" data-act="theme" data-theme="night">' +
      '<span class="t-name"><span class="t-dot" style="background:#8F7BFF"></span>夜空紫</span><span class="t-sub">🌟 星星 · 深色模式</span></button></div>';
    const curCoin = meta.coin || '';
    h += '<p class="group-cap">货币图标（默认跟随主题）</p><div class="coin-grid">' +
      '<button type="button" class="ic wide' + (!curCoin ? ' sel' : '') + '" data-act="coin" data-coin="">默认</button>' +
      COIN_CHOICES.map(e => '<button type="button" class="ic' + (curCoin === e ? ' sel' : '') + '" data-act="coin" data-coin="' + e + '">' + e + '</button>').join('') +
      '</div>';
    h += '<p class="group-cap">打卡项（✓ 得币 / ✗ 扣币）</p>';
    h += earnItems.map(it => li(it, 'editItem')).join('');
    h += '<button type="button" class="item-li add" data-act="add"><span class="il-ico">＋</span><span class="il-name">添加打卡项</span></button>';
    h += '<p class="group-cap">兑换奖励（耗币）</p>';
    h += spendItems.map(it => li(it, 'editReward')).join('');
    h += '<button type="button" class="item-li add" data-act="addReward"><span class="il-ico">＋</span><span class="il-name">添加奖励</span></button>';
    h += '<p class="hint">删除项目后历史记录保留，但不再计入余额。</p>';
    h += '<div class="row2"><button type="button" class="mini-btn" data-act="export">📤 导出数据</button>' +
      '<button type="button" class="mini-btn" data-act="import">📥 导入数据</button></div>' +
      '<input type="file" id="importFile" accept=".json,application/json" hidden>';
    h += '<p class="hint">数据只存在本机（localStorage），换设备前记得导出 JSON 备份。</p>';
    box.innerHTML = h;
    const f = $('#importFile');
    if (f) f.addEventListener('change', function () { if (this.files && this.files[0]) importData(this.files[0]); this.value = ''; });
    return;
  }
  /* 编辑视图 */
  const isReward = settingsView === 'editReward';
  const d = draft;
  let h = '<button type="button" class="back-li" data-act="back">← 返回列表</button>';
  h += '<div class="ic-grid">';
  for (const e of EMOJI_CHOICES) h += '<button type="button" class="ic' + (e === d.icon ? ' sel' : '') + '" data-act="icon" data-icon="' + e + '">' + e + '</button>';
  h += '</div>';
  h += '<div class="field"><label for="itemNameInput">名称</label><input id="itemNameInput" type="text" maxlength="8" value="' + esc(d.name) + '" placeholder="' + (isReward ? '如：看电影' : '如：练琴') + '"></div>';
  h += '<div class="mode-seg">' +
    '<button type="button" data-act="mode-fixed"' + (d.mode !== 'custom' ? ' class="active"' : '') + '>固定数量</button>' +
    '<button type="button" data-act="mode-custom"' + (d.mode === 'custom' ? ' class="active"' : '') + '>每次自定义</button></div>';
  if (!isReward && d.mode !== 'custom') {
    h += '<div class="stepper-row"><span class="sr-label">✓ 打卡得</span><div class="stepper">' +
      '<button type="button" data-act="done-dec" aria-label="减少">−</button><input id="doneVal" class="step-val" type="number" inputmode="numeric" min="1" max="10" value="' + d.earn.done + '"><button type="button" data-act="done-inc" aria-label="增加">＋</button></div></div>';
    h += '<div class="stepper-row"><span class="sr-label">✗ 未打卡（负数=扣币）</span><div class="stepper">' +
      '<button type="button" data-act="miss-dec" aria-label="减少">−</button><input id="missVal" class="step-val" type="number" inputmode="numeric" min="-10" max="0" value="' + d.earn.miss + '"><button type="button" data-act="miss-inc" aria-label="增加">＋</button></div></div>';
  }
  if (isReward && d.mode !== 'custom') {
    h += '<div class="stepper-row"><span class="sr-label">兑换需要</span><div class="stepper">' +
      '<button type="button" data-act="cost-dec" aria-label="减少">−</button><input id="costVal" class="step-val" type="number" inputmode="numeric" min="1" max="999" value="' + d.spend.cost + '"><button type="button" data-act="cost-inc" aria-label="增加">＋</button></div></div>';
  }
  h += '<p class="hint">' + (isReward
    ? (d.mode === 'custom' ? '每次自定义：点奖励卡牌后输入本次用量，预填上次数值。' : '固定数量：点卡牌直接扣除，余额不足会拦截。')
    : (d.mode === 'custom' ? '每次自定义：点 ✓/✗ 后输入本次数值，可负数，0=不记录。' : '固定数量：点 ✓ 立即得币，点 ✗ 记一次未完成。')) + '</p>';
  h += '<div class="row2 full"><button type="button" class="done-btn" data-act="save">保存</button>';
  h += d.isNew ? '<span></span>' : '<button type="button" class="danger-btn" data-act="del">删除</button>';
  h += '</div>';
  box.innerHTML = h;
  const nameInput = $('#itemNameInput');
  if (nameInput) nameInput.addEventListener('input', function () { draft.name = this.value; });
  bindStepVal('doneVal', n => { d.earn.done = clampInt(n, 1, 10, 1); });
  bindStepVal('missVal', n => { d.earn.miss = clampInt(n, -10, 0, 0); });
  bindStepVal('costVal', n => { d.spend.cost = clampInt(n, 1, 999, 10); });
}
function bindStepVal(id, apply) {
  const el = $('#' + id);
  if (!el) return;
  el.addEventListener('change', function () {
    const n = parseInt(this.value, 10);
    if (isNaN(n)) { renderSettingsBody(); return; }
    apply(n);
    renderSettingsBody();
  });
}
function openEditor(kind, id) {
  const isReward = kind === 'editReward';
  if (id) {
    const src = findItem(id);
    if (!src) return;
    draft = JSON.parse(JSON.stringify(src));
    draft.isNew = false;
  } else {
    draft = isReward
      ? { id: 'i' + Date.now().toString(36), name: '', icon: '🎁', kind: 'spend', mode: 'fixed', spend: { cost: 20 }, isNew: true }
      : { id: 'i' + Date.now().toString(36), name: '', icon: '⭐', kind: 'earn', mode: 'fixed', earn: { done: 1, miss: 0 }, isNew: true };
  }
  settingsView = isReward ? 'editReward' : 'editItem';
  renderSettingsBody();
}
function saveDraft() {
  if (!draft.name.trim()) draft.name = draft.kind === 'spend' ? '新奖励' : '新打卡项';
  const rec = draft.kind === 'spend'
    ? { id: draft.id, name: draft.name.trim(), icon: draft.icon, kind: 'spend', mode: draft.mode, spend: { cost: clampInt(draft.spend.cost, 1, 999, 20) } }
    : { id: draft.id, name: draft.name.trim(), icon: draft.icon, kind: 'earn', mode: draft.mode, earn: { done: clampInt(draft.earn.done, 1, 10, 1), miss: clampInt(draft.earn.miss, -10, 0, 0) } };
  const idx = items.findIndex(x => x.id === draft.id);
  if (draft.isNew || idx < 0) items.push(rec);
  else items[idx] = rec;
  settingsView = 'list';
  fxCtx = { kind: 'config' };
  persist();
  renderAll();
}
function deleteDraft() {
  if (!confirm('删除「' + draft.name + '」？其历史记录保留但不再计入余额。')) return;
  items = items.filter(x => x.id !== draft.id);
  settingsView = 'list';
  fxCtx = { kind: 'config' };
  persist();
  renderAll();
}

/* ---------- 导出 / 导入 ---------- */
function stateSnapshot() {
  return { v: 1, savedAt: todayStr() + ' ' + new Date().toTimeString().slice(0, 5), items: items, days: days, redemptions: redemptions, meta: meta };
}
function exportData() {
  const data = JSON.stringify(Object.assign({ exportedAt: new Date().toISOString() }, stateSnapshot()));
  const name = '攒攒备份-' + todayStr() + '.json';
  const markDone = function () { meta.lastExport = todayStr(); persist(); toast('📤 已导出，记得存网盘或发给自己'); };
  try {
    const file = new File([data], name, { type: 'application/json' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: name }).then(markDone).catch(function () {});
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    markDone();
  } catch (e) { toast('❌ 导出失败'); }
}
function importData(fileOrText) {
  const apply = function (text) {
    try {
      const s = JSON.parse(text);
      if (!s || s.v !== 1 || !Array.isArray(s.items) || !s.days || typeof s.days !== 'object') { toast('❌ 文件格式不对，确认是导出的备份'); return; }
      if (!confirm('导入会覆盖当前数据（当前数据先自动留存一份）。确定导入？')) return;
      try { localStorage.setItem('zanzan.preImport', JSON.stringify(stateSnapshot())); } catch (e) { /* 忽略 */ }
      items = sanitizeItems(s.items);
      days = s.days;
      redemptions = Array.isArray(s.redemptions) ? s.redemptions : [];
      meta = s.meta || {};
      applyThemeDom();
      persist();
      settingsView = 'list';
      renderAll();
      toast('✅ 导入完成，数据已恢复');
    } catch (e) { toast('❌ 文件读不出来，确认是备份 JSON'); }
  };
  if (typeof fileOrText === 'string') { apply(fileOrText); return; }
  const rd = new FileReader();
  rd.onload = function () { apply(rd.result); };
  rd.onerror = function () { toast('❌ 文件读不出来'); };
  rd.readAsText(fileOrText);
}

/* ---------- 反馈：toast / 撒花 ---------- */
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('show');
  void t.offsetWidth;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2200);
}
function coinFly(emo) {
  if (reduceMotion) return;
  const b = document.createElement('b');
  b.textContent = emo;
  b.style.left = (30 + Math.random() * 40) + '%';
  b.style.top = '55%';
  b.style.fontSize = '30px';
  b.addEventListener('animationend', function () { b.remove(); });
  $('#fx').append(b);
}
function confetti() {
  if (reduceMotion) return;
  const emos = THEMES[themeName()].fx;
  for (let i = 0; i < 16; i++) {
    const b = document.createElement('b');
    b.className = 'confetti';
    b.textContent = emos[i % emos.length];
    b.style.left = (8 + Math.random() * 84) + '%';
    b.style.top = '30%';
    b.style.fontSize = (17 + Math.random() * 14) + 'px';
    b.style.setProperty('--dx', (Math.random() * 170 - 85) + 'px');
    b.style.setProperty('--rt', (Math.random() * 360 - 180) + 'deg');
    b.style.animationDuration = (0.9 + Math.random() * 0.6) + 's';
    b.addEventListener('animationend', function () { b.remove(); });
    $('#fx').append(b);
  }
}
function feedback() {
  const ctx = fxCtx;
  fxCtx = null;
  if (!ctx) return;
  if (ctx.kind === 'earn') {
    if (ctx.v >= 5) { confetti(); toast(coinEmoji() + ' 大丰收 +' + ctx.v + '，离奖励更近啦'); }
    else if (ctx.v >= 0) { coinFly(coinEmoji()); toast('+' + ctx.v + ' ' + coinEmoji() + '，攒到啦'); }
    else { toast(ctx.item ? ctx.item.icon + ' ' + ctx.item.name + ' ' + fmtN(ctx.v) : fmtN(ctx.v) + '，下次补回来'); }
  } else if (ctx.kind === 'clear') {
    toast('已清除该天此项');
  } else if (ctx.kind === 'redeem') {
    confetti();
    toast('🎉 兑换成功，' + (ctx.icon || '') + ' ' + ctx.name + ' −' + ctx.cost + '，开心去吧！');
  } else if (ctx.kind === 'config') {
    toast('已保存，余额已按新配置重算');
  }
}

/* ---------- 弹层管理 ---------- */
const SHEET_IDS = { panel: '#panelSheet', ledger: '#ledgerSheet', settings: '#settingsSheet' };
function openSheet(name) {
  closeSheets(true);
  sheetOpen = name;
  const bd = $('#backdrop');
  bd.hidden = false;
  const sh = $(SHEET_IDS[name]);
  sh.hidden = false;
  requestAnimationFrame(function () {
    bd.classList.add('open');
    sh.classList.add('open');
  });
}
function closeSheets(instant) {
  const wasOpen = sheetOpen !== null;
  sheetOpen = null;
  panelCtx = null;
  $('#backdrop').classList.remove('open');
  for (const k of Object.keys(SHEET_IDS)) $(SHEET_IDS[k]).classList.remove('open');
  const hide = function () {
    $('#backdrop').hidden = true;
    for (const k of Object.keys(SHEET_IDS)) $(SHEET_IDS[k]).hidden = true;
  };
  if (instant || !wasOpen) hide();
  else setTimeout(hide, 280);
}

/* ---------- 演示数据（仅 ?demo 参数时使用，不写入 localStorage） ---------- */
function makeDemoState() {
  const its = DEFAULT_EARN.concat(DEFAULT_SPEND).map(x => JSON.parse(JSON.stringify(x)));
  const ds = {};
  const t = new Date();
  for (let i = 0; i < 24; i++) {
    const d = new Date(t); d.setDate(d.getDate() - i);
    const key = fmtKey(d.getFullYear(), d.getMonth() + 1, d.getDate());
    const marks = {};
    if (i % 9 !== 5) marks.read = 'done';
    if (i % 3 !== 2) marks.sport = 'done'; else marks.sport = 'miss';
    if (i % 4 !== 3) marks.water = 'done';
    if (Object.keys(marks).length) ds[key] = { marks: marks };
  }
  const dstr = back => { const d = new Date(t); d.setDate(d.getDate() - back); return fmtKey(d.getFullYear(), d.getMonth() + 1, d.getDate()); };
  const rs = [
    { d: dstr(2), r: 'toy', name: '买玩具', cost: 15 },
    { d: dstr(6), r: 'game', name: '打游戏', cost: 20 },
    { d: dstr(14), r: 'game', name: '打游戏', cost: 20 }
  ];
  return { items: its, days: ds, redemptions: rs, meta: {} };
}

/* ---------- 事件绑定 ---------- */
$('#itemGrid').addEventListener('click', function (ev) {
  const btn = ev.target.closest('.act');
  const cell = ev.target.closest('.ckcell');
  if (!btn && !cell) return;
  const el = btn || cell;
  const it = findItem(el.dataset.id);
  if (!it || it.kind !== 'earn') return;
  if (it.mode === 'custom') { openPanel('earn', it, btn ? btn.dataset.m : 'done'); return; }
  toggleFixed(it, btn && btn.dataset.m === 'miss' ? 'miss' : 'done');
});
$('#rewardGrid').addEventListener('click', function (ev) {
  const card = ev.target.closest('.rwcard');
  if (!card) return;
  const r = findItem(card.dataset.id);
  if (!r || r.kind !== 'spend') return;
  if (r.mode === 'custom') { openPanel('redeem', r); return; }
  redeemFixed(r);
});
$('#calGrid').addEventListener('click', function (ev) {
  const cell = ev.target.closest('.dcell');
  if (!cell || cell.classList.contains('pad') || cell.classList.contains('future')) return;
  selDate = cell.dataset.date;
  renderCalendar();
  renderDaySection();
});
$('#prevM').addEventListener('click', function () {
  let y = view.y, m = view.m - 1;
  if (m < 1) { m = 12; y--; }
  view = { y: y, m: m };
  renderCalendar();
});
$('#nextM').addEventListener('click', function () {
  let y = view.y, m = view.m + 1;
  if (m > 12) { m = 1; y++; }
  view = { y: y, m: m };
  renderCalendar();
});
$('#todayBtn').addEventListener('click', function () {
  view = currentMonth(); selDate = todayStr();
  renderCalendar(); renderDaySection();
});
$('#ledgerBtn').addEventListener('click', function () { renderLedgerBody(); openSheet('ledger'); });
$('#settingsBtn').addEventListener('click', function () {
  settingsView = 'list';
  renderSettingsBody();
  openSheet('settings');
});
$('#backdrop').addEventListener('click', function () { closeSheets(); });
document.querySelectorAll('.sheet-close').forEach(function (b) { b.addEventListener('click', function () { closeSheets(); }); });
document.querySelectorAll('.sheet-close2').forEach(function (b) { b.addEventListener('click', function () { closePanel(); }); });
$('#panelGo').addEventListener('click', confirmPanel);
$('#panelAmount').addEventListener('keydown', function (ev) { if (ev.key === 'Enter') confirmPanel(); });
document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') closeSheets(); });

$('#settingsBody').addEventListener('click', function (ev) {
  const btn = ev.target.closest('[data-act]');
  if (!btn) return;
  const act = btn.dataset.act;
  if (act === 'theme') { setTheme(btn.dataset.theme === 'night' ? 'night' : 'mint'); }
  else if (act === 'coin') { if (btn.dataset.coin) meta.coin = btn.dataset.coin; else delete meta.coin; persist(); renderAll(); }
  else if (act === 'editItem') openEditor('editItem', btn.dataset.id);
  else if (act === 'editReward') openEditor('editReward', btn.dataset.id);
  else if (act === 'add') openEditor('editItem', null);
  else if (act === 'addReward') openEditor('editReward', null);
  else if (act === 'export') exportData();
  else if (act === 'import') { const f = $('#importFile'); if (f) f.click(); }
  else if (act === 'back') { settingsView = 'list'; renderSettingsBody(); }
  else if (act === 'icon') { draft.icon = btn.dataset.icon; renderSettingsBody(); }
  else if (act === 'mode-fixed') { draft.mode = 'fixed'; renderSettingsBody(); }
  else if (act === 'mode-custom') { draft.mode = 'custom'; renderSettingsBody(); }
  else if (act === 'done-dec') { draft.earn.done = clampInt(draft.earn.done - 1, 1, 10, 1); renderSettingsBody(); }
  else if (act === 'done-inc') { draft.earn.done = clampInt(draft.earn.done + 1, 1, 10, 1); renderSettingsBody(); }
  else if (act === 'miss-dec') { draft.earn.miss = clampInt(draft.earn.miss - 1, -10, 0, 0); renderSettingsBody(); }
  else if (act === 'miss-inc') { draft.earn.miss = clampInt(draft.earn.miss + 1, -10, 0, 0); renderSettingsBody(); }
  else if (act === 'cost-dec') { draft.spend.cost = clampInt(draft.spend.cost - 1, 1, 999, 20); renderSettingsBody(); }
  else if (act === 'cost-inc') { draft.spend.cost = clampInt(draft.spend.cost + 1, 1, 999, 20); renderSettingsBody(); }
  else if (act === 'save') saveDraft();
  else if (act === 'del') deleteDraft();
});

/* ---------- 截图/评审辅助：?demo 预置演示数据（不落盘） / ?shot 打开指定界面 ---------- */
function applyUrlParams() {
  const q = new URLSearchParams(location.search);
  return q;
}

/* ---------- 启动 ---------- */
(function init() {
  const q = applyUrlParams();
  let s;
  if (q.has('demo')) {
    s = makeDemoState(); /* 演示模式：内存态，不写 localStorage */
  } else {
    s = loadState();
  }
  items = s.items;
  days = s.days;
  redemptions = s.redemptions;
  meta = s.meta || {};
  view = currentMonth();
  selDate = todayStr();
  applyThemeDom();
  renderAll();
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* 忽略 */ }

  const shot = q.get('shot');
  if (shot === 'settings') { settingsView = 'list'; renderSettingsBody(); openSheet('settings'); }
  else if (shot === 'ledger') { renderLedgerBody(); openSheet('ledger'); }
  else if (shot === 'panel') { const r = findItem('toy'); if (r) openPanel('redeem', r); }
  else if (shot === 'editor') { openSheet('settings'); openEditor('editItem', 'read'); }
  else if (shot === 'night') setTheme('night');
  const mv = parseInt(q.get('month'), 10);
  if (!isNaN(mv) && mv !== 0) { /* 视图月份偏移，用于查看上月彩色标签 */
    let y = view.y, m = view.m + mv;
    while (m < 1) { m += 12; y--; }
    while (m > 12) { m -= 12; y++; }
    view = { y: y, m: m };
    renderCalendar();
  }

  /* 测试钩子：仅 ?test=1 时暴露内部函数供自动化断言 */
  if (q.has('test')) {
    window.ZZTest = {
      balance: function () { return deriveBalance(); },
      state: function () { return { items: items, days: days, redemptions: redemptions, meta: meta }; },
      streak: streakOf,
      ledger: buildLedger,
      toggleFixed: toggleFixed,
      redeemFixed: redeemFixed,
      openPanel: openPanel,
      confirmPanel: confirmPanel,
      openEditor: openEditor,
      saveDraft: saveDraft,
      draftPatch: function (obj) { if (draft) Object.assign(draft, obj); },
      deleteDraftForce: function () { if (draft && !draft.isNew) { items = items.filter(x => x.id !== draft.id); settingsView = 'list'; persist(); renderAll(); } },
      setMark: setMark,
      setSelDate: function (d) { selDate = d; renderAll(); },
      setTheme: setTheme,
      findItem: findItem
    };
  }
})();
