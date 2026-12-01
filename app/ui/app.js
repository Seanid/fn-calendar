/* ============================================================
   fn-calendar — macOS 日历风格前端逻辑
   ============================================================ */

'use strict';

/* ---------------- 常量 ---------------- */

const WEEKDAY_CN = ['日', '一', '二', '三', '四', '五', '六'];
const WEEKDAY_FULL = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const MONTH_CN = ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'];

const COLORS = {
  blue:   '#1e88e5',
  green:  '#43a047',
  red:    '#e53935',
  orange: '#fb8c00',
  purple: '#8e24aa',
  teal:   '#00897b',
  yellow: '#c0a30f',
  gray:   '#757575',
};

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_H = 56; // 每小时的像素高度，与 CSS --hour-h 保持一致

/* 小屏（手机）断点：与 styles.css 中 body.is-mobile 的样式对应。
   命中后整套界面切换为手机布局（底部标签栏 / 抽屉侧栏 / 整页待办 / 整页弹窗）。 */
const MOBILE_MQ = '(max-width: 760px)';
const mobileQuery = window.matchMedia(MOBILE_MQ);

/* ---------------- 状态 ---------------- */

const state = {
  view: 'month',            // year | month | week | day
  year: new Date().getFullYear(),
  month: new Date().getMonth() + 1,
  selected: new Date(),     // 选中的日期（去时分秒）
  today: new Date(),
  monthData: null,          // 月网格数据（含农历/事件）
  events: [],               // 当前可见区间的日程
  editing: null,            // { mode: 'create'|'edit'|'view', date, event }
  calendars: [],            // 远程日历源
  remoteEvents: [],         // 远程日历缓存事件
  hiddenCals: new Set(JSON.parse(localStorage.getItem('fnCalHidden') || '[]')),
  syncedThisSession: false,
  dragEv: null,             // 正在拖拽改期的日程
  dragGrabMin: 0,           // 按住点相对事件块顶部的分钟偏移（还原抓取位置）
  todos: [],                // 右侧待办任务（本地）
  feishuTodos: [],          // 飞书任务（与日历共用授权 token）
  feishuTodoError: '',
  todoFilter: 'active',     // active | done | all
  todoSource: 'all',        // all | local | feishu —— 来源筛选
  todoPage: 1,              // 当前页（每页 20 条）
  todoEditId: null,         // 正在进行行内编辑的待办 id
  todoNoticeTimer: null,
  mobile: false,            // 当前是否为手机界面（窄屏）
  tlScroll: {},             // 移动端时间轴的滚动位置（切换/重绘后保持）
};

const TODO_PAGE_SIZE = 20;

/* ---------------- API 助手 ---------------- */

function apiBase() {
  let p = location.pathname;
  if (p.endsWith('/')) p = p.slice(0, -1);
  p = p.replace(/\/index\.html$/, '');
  if (p === '/index.html') p = '';
  return p;
}

async function apiGet(path, query) {
  const qs = query ? '?' + new URLSearchParams(query).toString() : '';
  const res = await fetch(apiBase() + path + qs);
  if (!res.ok) throw new Error('请求失败: ' + res.status);
  return res.json();
}

async function apiSend(method, path, body) {
  const res = await fetch(apiBase() + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '请求失败');
  return data;
}

/* ---------------- 日期工具 ---------------- */

function fmtDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function fmtDT(d) {
  const p = (n) => String(n).padStart(2, '0');
  return fmtDate(d) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function parseDate(s) {
  if (!s) return null;
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3]);
}

function parseDT(s) {
  if (!s) return null;
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

function startOfWeek(d) {
  const r = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  r.setDate(r.getDate() - r.getDay()); // 周日为一周开始
  return r;
}

function addDays(d, n) {
  const r = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  r.setDate(r.getDate() + n);
  return r;
}

function isSameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function pad2(n) { return String(n).padStart(2, '0'); }

function fmtTime(s) {
  const d = parseDT(s);
  if (!d) return '';
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function minutesOf(s) {
  const d = parseDT(s);
  if (!d) return 0;
  return d.getHours() * 60 + d.getMinutes();
}

/* ---------------- DOM 工具 ---------------- */

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function clear(node) { node.textContent = ''; }

/** 内联 SVG 图标：stroke 跟随 currentColor，替代 → / ✎ / × 等字符，避免字体造成的粗细不一 */
function icon(paths, size) {
  const NS = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 16 16');
  s.setAttribute('width', size || 13);
  s.setAttribute('height', size || 13);
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.7');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  s.setAttribute('aria-hidden', 'true');
  (Array.isArray(paths) ? paths : [paths]).forEach((d) => {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    s.appendChild(p);
  });
  return s;
}
const ICON_ARROW = 'M2.6 8h10.2M9.4 4.4 13 8l-3.6 3.6';
const ICON_PENCIL = ['M2.9 13.1l.7-2.9 7.4-7.4 2.2 2.2-7.4 7.4z', 'M9.9 3.9l2.2 2.2'];
const ICON_CLOSE = 'M4.3 4.3 11.7 11.7M11.7 4.3 4.3 11.7';
const ICON_CHECK = 'M3.6 8.4 6.5 11.3 12.4 5.2';

/* ---------------- 数据加载 ---------------- */

async function refreshAll() {
  const tasks = [loadCalendars(), loadToday(), loadTodos(), loadFeishuTodos(false)];
  if (state.view === 'month') {
    tasks.push(loadMonth());
  } else if (state.view === 'year') {
    tasks.push(loadYearData());
  } else {
    tasks.push(loadWeekRangeEvents());
  }
  await Promise.all(tasks);
  render();
}

/* 当前视图覆盖的日期区间（含月视图网格溢出部分） */
function viewRange() {
  if (state.view === 'month' && state.monthData && state.monthData.cells.length) {
    const cs = state.monthData.cells;
    return { start: new Date(cs[0].year, cs[0].month - 1, cs[0].day), end: new Date(cs[cs.length - 1].year, cs[cs.length - 1].month - 1, cs[cs.length - 1].day) };
  }
  if (state.view === 'year') {
    return { start: new Date(state.year, 0, 1), end: new Date(state.year, 11, 31) };
  }
  if (state.view === 'week' || state.view === 'day') {
    // 日视图只渲染一天，但也加载整周：表头农历、迷你月历圆点、切回周视图都不必再请求
    const s = startOfWeek(state.selected);
    return { start: s, end: addDays(s, 6) };
  }
  return { start: state.selected, end: state.selected };
}

async function loadMonth() {
  const data = await apiGet('/api/months/' + state.year + '/' + state.month);
  state.monthData = data;
  state.events = data.cells.flatMap((c) => c.events);
  await loadRemoteEvents();
}

async function loadWeekRangeEvents() {
  // 周/日视图：统一加载整周（此前日视图按「周首日~周首日」取数，导致非周日的日视图里看不到任何日程）
  const start = startOfWeek(state.selected);
  const end = addDays(start, 6);
  state.events = await apiGet('/api/events', { start: fmtDate(start), end: fmtDate(end) });
  // 同时取该周的农历信息（用于表头显示）
  state.monthData = null;
  const lunar = await apiGet('/api/dates', { start: fmtDate(start), end: fmtDate(end) });
  state.lunarMap = {};
  lunar.forEach((d) => { state.lunarMap[d.today] = d; });
  await loadRemoteEvents();
}

async function loadYearData() {
  const start = new Date(state.year, 0, 1);
  const end = new Date(state.year, 11, 31);
  state.events = await apiGet('/api/events', { start: fmtDate(start), end: fmtDate(end) });
  state.lunarMap = {};
  const lunar = await apiGet('/api/dates', { start: fmtDate(start), end: fmtDate(end) });
  lunar.forEach((d) => { state.lunarMap[d.today] = d; });
  await loadRemoteEvents();
}

/* ---------------- 远程日历源（CalDAV / ICS） ---------------- */

async function loadCalendars() {
  try {
    state.calendars = await apiGet('/api/calendars');
  } catch (e) {
    state.calendars = [];
  }
}

async function loadRemoteEvents() {
  // 防止与 loadCalendars 并发时的竞态：日历列表尚未就绪（如首次导入后）则先补齐
  if (!state.calendars.length) await loadCalendars();
  if (!state.calendars.length) { state.remoteEvents = []; return; }
  const r = viewRange();
  try {
    state.remoteEvents = await apiGet('/api/calendars/events', { start: fmtDate(r.start), end: fmtDate(r.end) });
  } catch (e) {
    state.remoteEvents = [];
  }
}

/** 首次加载时后台同步一次远程日历（不阻塞界面） */
function backgroundSync() {
  if (state.syncedThisSession || !state.calendars.length) return;
  state.syncedThisSession = true;
  apiSend('POST', '/api/calendars/sync').then(() => {
    return Promise.all([loadCalendars(), loadRemoteEvents()]);
  }).then(() => render()).catch(() => {});
}

/** 本地 + 可见远程事件的合并列表（按 id 去重） */
function visibleEvents() {
  const list = state.events.concat(
    state.remoteEvents.filter((ev) => !state.hiddenCals.has(ev.calendarId))
  );
  // 月视图接口会把跨天日程放进它覆盖的每一天的 cell 里，扁平化后会重复出现；
  // 不在这里去重的话，单日内会被渲染成多个重复条目（重复日程实例的 id 唯一，不受影响）。
  const seen = new Set();
  return list.filter((ev) => {
    const key = (ev.remote ? 'r:' : 'l:') + ev.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function evColor(ev) {
  if (ev.remote) return COLORS[ev.calendarColor] || COLORS.purple;
  return COLORS[ev.color] || COLORS.blue;
}

async function loadToday() {
  try {
    state.todayInfo = await apiGet('/api/today');
  } catch (e) {
    state.todayInfo = null;
  }
}

/* ---------------- 渲染入口 ---------------- */

function render() {
  closeMorePop(); // 重绘会销毁锚点，先收起「+N 更多」悬浮面板
  renderToolbar();
  renderSidebar();
  renderTodoPanel();
  syncMobileShell();
  const area = document.getElementById('mainArea');
  clear(area);
  if (state.view === 'month') {
    if (state.mobile) renderMobileMonthView(area); else renderMonthView(area);
  } else if (state.view === 'week' || state.view === 'day') {
    if (state.mobile) renderMobileTimeline(area);
    else if (state.view === 'week') renderWeekView(area);
    else renderDayView(area);
  } else {
    renderYearView(area);
  }
}

function renderToolbar() {
  let title;
  if (state.view === 'year') title = state.year + '年';
  else if (state.view === 'month') title = state.year + '年' + state.month + '月';
  else if (state.view === 'week') {
    const s = startOfWeek(state.selected);
    const e = addDays(s, 6);
    title = state.mobile
      ? (s.getMonth() + 1) + '月' + s.getDate() + '日 – ' + (e.getMonth() + 1) + '月' + e.getDate() + '日'
      : s.getFullYear() + '年' + (s.getMonth() + 1) + '月' + s.getDate() + '日 — ' + e.getMonth() + '月' + e.getDate() + '日';
  } else {
    title = state.year + '年' + state.month + '月' + state.selected.getDate() + '日';
  }
  document.getElementById('viewTitle').textContent = title;

  document.querySelectorAll('#viewSwitcher button').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === state.view);
  });
}

function renderSidebar() {
  renderTodayCard();
  renderMiniCalendar();
  const count = state.events.length;
  document.getElementById('calCount').textContent = count || '';
  renderRemoteCalList();
}

function renderRemoteCalList() {
  const wrap = document.getElementById('remoteCalList');
  if (!wrap) return;
  clear(wrap);
  state.calendars.forEach((cal) => {
    const item = el('div', 'cal-item remote-cal' + (state.hiddenCals.has(cal.id) ? '' : ' checked'));
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = !state.hiddenCals.has(cal.id);
    cb.addEventListener('change', () => {
      if (cb.checked) state.hiddenCals.delete(cal.id);
      else state.hiddenCals.add(cal.id);
      localStorage.setItem('fnCalHidden', JSON.stringify([...state.hiddenCals]));
      render();
    });
    const dot = el('span', 'color-dot');
    dot.style.background = COLORS[cal.color] || COLORS.purple;
    const name = el('span', 'cal-name', cal.name);
    if (cal.lastError) {
      name.classList.add('cal-error');
      name.title = '同步失败：' + cal.lastError;
    }
    const count = el('span', 'cal-count', cal.eventCount || '');
    count.title = '共 ' + (cal.eventCount || 0) + ' 个日程';
    item.append(cb, dot, name, count);

    const actions = el('span', 'cal-actions');
    const infoBtn = el('button', 'cal-btn', '✎');
    infoBtn.title = '查看 / 修改日历信息';
    infoBtn.addEventListener('click', (e) => {
      e.preventDefault();
      openCalModal(cal);
    });
    const syncBtn = el('button', 'cal-btn', '⟳');
    syncBtn.title = '立即同步';
    syncBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      syncBtn.disabled = true;
      try {
        await apiSend('POST', '/api/calendars/' + cal.id + '/sync');
        await loadCalendars();
        await loadRemoteEvents();
        render();
      } catch (ex) {
        alert('同步失败：' + ex.message);
      }
      syncBtn.disabled = false;
    });
    const delBtn = el('button', 'cal-btn', '×');
    delBtn.title = '删除此日历';
    delBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      if (!confirm('删除日历「' + cal.name + '」？该操作不影响源服务器上的数据。')) return;
      try {
        await apiSend('DELETE', '/api/calendars/' + cal.id);
        state.hiddenCals.delete(cal.id);
        await loadCalendars();
        await loadRemoteEvents();
        render();
      } catch (ex) {
        alert('删除失败：' + ex.message);
      }
    });
    actions.append(infoBtn, syncBtn, delBtn);
    item.appendChild(actions);
    wrap.appendChild(item);
  });
}

/* ---------------- 右侧待办栏 ---------------- */

async function loadTodos() {
  try {
    state.todos = await apiGet('/api/todos');
  } catch (e) {
    state.todos = [];
  }
}

/** 飞书任务：与日历共用 user_access_token，后端 60 秒内走缓存，⟳ 可强制刷新 */
async function loadFeishuTodos(force) {
  try {
    const r = await apiGet('/api/todos/feishu' + (force ? '?refresh=1' : ''));
    state.feishuTodos = Array.isArray(r.tasks) ? r.tasks : [];
    state.feishuTodoError = r.error || '';
  } catch (e) {
    state.feishuTodos = [];
    state.feishuTodoError = e.message;
  }
}

async function refreshFeishuTodos() {
  const btn = document.getElementById('btnFeishuTaskRefresh');
  if (btn) { btn.disabled = true; btn.classList.add('spinning'); }
  await loadFeishuTodos(true);
  render();
  showTodoNotice(state.feishuTodoError ? '飞书任务刷新失败：' + state.feishuTodoError : '飞书任务已刷新');
  if (btn) { btn.disabled = false; btn.classList.remove('spinning'); }
}

function showTodoNotice(msg) {
  const n = document.getElementById('todoNotice');
  if (!n) return;
  n.textContent = msg;
  n.hidden = false;
  if (state.todoNoticeTimer) clearTimeout(state.todoNoticeTimer);
  state.todoNoticeTimer = setTimeout(() => { n.hidden = true; }, 5000);
}

function applyTodoVisibility(show, remember) {
  const panel = document.getElementById('todoPanel');
  if (!panel) return;
  panel.hidden = !show;
  const btn = document.getElementById('btnTodoToggle');
  if (btn) btn.classList.toggle('btn-primary', !show); // 收起时高亮按钮，提示可点开
  if (remember) localStorage.setItem('fnCalTodoVisible', show ? '1' : '0');
  if (state.mobile) {
    closeDrawer();
    if (show) state.todoPage = state.todoPage || 1;
  }
  syncMobileShell();
}

function toggleTodoPanel() {
  const panel = document.getElementById('todoPanel');
  applyTodoVisibility(!!panel.hidden, true);
}

function visibleTodos() {
  // 本地待办与飞书任务同列展示：未完成优先 → 截止日期近的优先，同日本地在前
  const all = state.todos.concat(state.feishuTodos || []);
  return all.filter((t) => {
    const src = t.source === 'feishu' ? 'feishu' : 'local';
    if (state.todoSource !== 'all' && src !== state.todoSource) return false;
    if (state.todoFilter === 'active') return !t.done;
    if (state.todoFilter === 'done') return !!t.done;
    return true;
  }).sort((a, b) => {
    if (!!a.done !== !!b.done) return a.done ? 1 : -1;
    const ad = a.due || '9999-12-31';
    const bd = b.due || '9999-12-31';
    if (ad !== bd) return ad.localeCompare(bd);
    if (!!a.source !== !!b.source) return a.source ? 1 : -1;
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });
}

function renderTodoPanel() {
  const listEl = document.getElementById('todoList');
  if (!listEl) return;
  const active = state.todos.concat(state.feishuTodos || []).filter((t) => !t.done).length;
  const countEl = document.getElementById('todoCount');
  if (countEl) {
    countEl.textContent = active ? String(active) : '';
    countEl.hidden = !active;
  }
  // 移动端底部标签栏上的未完成数量角标
  const mBadge = document.getElementById('mTodoBadge');
  if (mBadge) {
    mBadge.textContent = active ? String(active) : '';
    mBadge.hidden = !active;
  }
  document.querySelectorAll('#todoFilters button').forEach((b) => {
    b.classList.toggle('active', b.dataset.filter === state.todoFilter);
  });
  document.querySelectorAll('#todoSourceFilters button').forEach((b) => {
    b.classList.toggle('active', b.dataset.source === state.todoSource);
  });
  const sourceNote = document.getElementById('todoSourceNote');
  if (sourceNote) {
    if (state.feishuTodoError) {
      sourceNote.hidden = false;
      sourceNote.classList.toggle('err', /飞书接口错误|无法连接/.test(state.feishuTodoError));
      sourceNote.textContent = '飞书任务：' + String(state.feishuTodoError).slice(0, 110);
    } else if (state.feishuTodos.length) {
      sourceNote.hidden = false;
      sourceNote.classList.remove('err');
      const cap = state.feishuTodos.length >= 100 ? '，已达单次上限 100 条' : '';
      sourceNote.textContent = '已接入飞书任务 ' + state.feishuTodos.length + ' 项' + cap + '（可勾选完成，未完成的可转日程）';
    } else {
      sourceNote.hidden = true;
    }
  }
  clear(listEl);
  const todos = visibleTodos();
  // 分页：每页 20 条；筛选变化或删除后页码自动收敛到有效范围
  const totalPages = Math.max(1, Math.ceil(todos.length / TODO_PAGE_SIZE));
  if (state.todoPage > totalPages) state.todoPage = totalPages;
  if (state.todoPage < 1) state.todoPage = 1;
  const pageStart = (state.todoPage - 1) * TODO_PAGE_SIZE;
  const pageTodos = todos.slice(pageStart, pageStart + TODO_PAGE_SIZE);
  const pager = document.getElementById('todoPager');
  if (pager) {
    pager.hidden = totalPages <= 1;
    const info = document.getElementById('todoPageInfo');
    if (info) info.textContent = state.todoPage + ' / ' + totalPages;
    const prev = document.getElementById('btnTodoPrev');
    const next = document.getElementById('btnTodoNext');
    if (prev) prev.disabled = state.todoPage <= 1;
    if (next) next.disabled = state.todoPage >= totalPages;
  }
  if (!todos.length) {
    const box = el('div', 'todo-empty');
    const ico = el('div', 'todo-empty-ico');
    ico.appendChild(icon(ICON_CHECK, 18));
    box.appendChild(ico);
    const filtered = state.todoFilter !== 'active' || state.todoSource !== 'all';
    box.appendChild(el('div', 'todo-empty-title', filtered ? '没有符合条件的任务' : '暂无待办'));
    box.appendChild(el('div', 'todo-empty-sub', filtered
      ? '试试切换上方的筛选条件'
      : '在上方输入框添加，或点「飞书」创建飞书任务'));
    listEl.appendChild(box);
    return;
  }
  const todayStr = fmtDate(new Date());
  const tomorrowStr = fmtDate(new Date(Date.now() + 86400000));
  pageTodos.forEach((t) => {
    if (state.todoEditId === t.id) {
      listEl.appendChild(buildTodoEditRow(t));
      return;
    }
    const isRemote = t.source === 'feishu';
    const item = el('div', 'todo-item' + (t.done ? ' done' : '') + (isRemote ? ' remote' : ''));
    const row = el('div', 'todo-row');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.className = 'todo-check';
    cb.checked = !!t.done;
    if (isRemote) {
      cb.title = t.done ? '在飞书中标记为未完成' : '在飞书中标记为已完成';
      cb.addEventListener('change', () => feishuTodoSetDone(t.id, cb.checked));
    } else {
      cb.title = t.done ? '标记为未完成' : '标记为已完成';
      cb.addEventListener('change', () => todoSetDone(t.id, cb.checked));
    }
    const body = el('div', 'todo-body');
    const text = el('div', 'todo-text', t.title);
    if (isRemote) {
      text.title = t.title;
    } else {
      text.title = t.title + '（点击编辑）';
      text.addEventListener('click', () => todoStartEdit(t.id));
    }
    body.appendChild(text);
    const meta = el('div', 'todo-meta');
    if (isRemote) meta.appendChild(el('span', 'todo-src-badge', '飞书'));
    if (t.due) {
      const overdue = !t.done && t.due < todayStr;
      const days = Math.round((new Date(todayStr + 'T00:00:00') - new Date(t.due + 'T00:00:00')) / 86400000);
      const label = t.due === todayStr ? '今天'
        : t.due === tomorrowStr ? '明天'
        : overdue ? '逾期 ' + days + ' 天'
        : t.due.slice(5);
      const cls = 'todo-due'
        + (overdue ? ' overdue' : '')
        + (!t.done && t.due === todayStr ? ' today' : '');
      const due = el('span', cls, label);
      due.title = '截止日期：' + t.due;
      meta.appendChild(due);
    }
    if (t.done && t.eventId) {
      const conv = el('span', 'todo-conv', '✓ 已转日程');
      conv.title = '已关联日程，可在日历中查看';
      meta.appendChild(conv);
    }
    if (meta.childElementCount) body.appendChild(meta);

    const actions = el('div', 'todo-actions');
    if (isRemote) {
      if (!t.done) {
        const convBtn = el('button', 'todo-btn todo-btn-convert');
        convBtn.appendChild(icon(ICON_ARROW, 14));
        convBtn.title = '转为日程并删除飞书任务';
        convBtn.addEventListener('click', () => todoConvert(t.id, true));
        actions.appendChild(convBtn);
      }
      const delBtn = el('button', 'todo-btn todo-btn-del');
      delBtn.appendChild(icon(ICON_CLOSE, 13));
      delBtn.title = '删除飞书任务（同时删除飞书中的原任务）';
      delBtn.addEventListener('click', () => feishuTodoDelete(t));
      actions.appendChild(delBtn);
    } else {
      if (!t.done) {
        const convBtn = el('button', 'todo-btn todo-btn-convert');
        convBtn.appendChild(icon(ICON_ARROW, 14));
        convBtn.title = '转为日程';
        convBtn.addEventListener('click', () => todoConvert(t.id));
        actions.appendChild(convBtn);
      }
      const editBtn = el('button', 'todo-btn');
      editBtn.appendChild(icon(ICON_PENCIL, 13));
      editBtn.title = '编辑待办';
      editBtn.addEventListener('click', () => todoStartEdit(t.id));
      const delBtn = el('button', 'todo-btn todo-btn-del');
      delBtn.appendChild(icon(ICON_CLOSE, 13));
      delBtn.title = '删除待办';
      delBtn.addEventListener('click', () => todoDelete(t));
      actions.append(editBtn, delBtn);
    }
    row.append(cb, body, actions);
    item.appendChild(row);
    listEl.appendChild(item);
  });
}

function buildTodoEditRow(t) {
  const item = el('div', 'todo-item editing');
  const title = el('input', 'input todo-edit-title');
  title.value = t.title;
  title.maxLength = 200;
  const due = el('input', 'input todo-edit-due');
  due.type = 'date';
  due.value = t.due || '';
  const err = el('div', 'todo-error');
  const actions = el('div', 'todo-edit-actions');
  const save = el('button', 'btn btn-primary btn-sm', '保存');
  const cancel = el('button', 'btn btn-sm', '取消');
  save.addEventListener('click', async () => {
    const v = title.value.trim();
    if (!v) { err.textContent = '请输入待办标题'; return; }
    save.disabled = true;
    try {
      await apiSend('PUT', '/api/todos/' + encodeURIComponent(t.id), { title: v, due: due.value || '' });
      state.todoEditId = null;
      await loadTodos();
      render();
    } catch (ex) { err.textContent = ex.message; save.disabled = false; }
  });
  cancel.addEventListener('click', () => { state.todoEditId = null; render(); });
  title.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') save.click();
    if (e.key === 'Escape') cancel.click();
  });
  actions.append(cancel, save);
  item.append(title, due, err, actions);
  setTimeout(() => title.focus(), 0);
  return item;
}

async function todoAdd(toFeishu) {
  const input = document.getElementById('todoInput');
  const dueEl = document.getElementById('todoDue');
  const err = document.getElementById('todoError');
  const title = input.value.trim();
  if (!title) { err.textContent = '请输入待办标题'; input.focus(); return; }
  const btn = document.getElementById(toFeishu ? 'btnTodoAddFeishu' : 'btnTodoAdd');
  btn.disabled = true; err.textContent = '';
  try {
    if (toFeishu) {
      await apiSend('POST', '/api/todos/feishu', { title, due: dueEl.value || '' });
      input.value = ''; dueEl.value = '';
      state.todoFilter = 'active';
      state.todoPage = 1;
      await loadFeishuTodos(true);
      render();
      input.focus();
      showTodoNotice('已创建飞书任务「' + title + '」');
    } else {
      await apiSend('POST', '/api/todos', { title, due: dueEl.value || '' });
      input.value = ''; dueEl.value = '';
      state.todoFilter = 'active';
      state.todoPage = 1;
      state.todoEditId = null;
      await loadTodos();
      render();
      input.focus();
    }
  } catch (ex) { err.textContent = ex.message; }
  btn.disabled = false;
}

/** 删除飞书任务：同步删除飞书侧原任务，成功后强制刷新列表 */
async function feishuTodoDelete(t) {
  if (!confirm('删除飞书任务「' + t.title + '」？会同时删除飞书中的原任务。')) return;
  try {
    await apiSend('DELETE', '/api/todos/feishu/' + encodeURIComponent(t.id));
    await loadFeishuTodos(true);
    render();
    showTodoNotice('飞书任务「' + t.title + '」已删除');
  } catch (ex) { alert('删除飞书任务失败：' + ex.message); }
}

/** 勾选/取消勾选飞书任务：写回飞书 completed_at，成功后强制刷新列表保持与服务端一致 */
async function feishuTodoSetDone(id, done) {
  try {
    await apiSend('PUT', '/api/todos/feishu/' + encodeURIComponent(id), { done });
    await loadFeishuTodos(true);
    render();
    showTodoNotice(done ? '飞书任务已标记完成' : '飞书任务已恢复未完成');
  } catch (ex) {
    alert('更新飞书任务失败：' + ex.message);
    render(); // 失败时用 state 里的真实状态回滚勾选框
  }
}

async function todoSetDone(id, done) {
  try {
    await apiSend('PUT', '/api/todos/' + encodeURIComponent(id), { done });
    await loadTodos();
    render();
  } catch (ex) { alert('更新待办失败：' + ex.message); }
}

async function todoDelete(t) {
  if (!confirm('删除待办「' + t.title + '」？')) return;
  try {
    await apiSend('DELETE', '/api/todos/' + encodeURIComponent(t.id));
    if (state.todoEditId === t.id) state.todoEditId = null;
    await loadTodos();
    render();
  } catch (ex) { alert('删除待办失败：' + ex.message); }
}

function todoStartEdit(id) { state.todoEditId = id; render(); }

/** 待办/飞书任务转日程：打开日程编辑弹窗并预填（全天、截止日）；飞书任务保存后同时删除飞书侧任务 */
function todoConvert(id, isRemote) {
  const t = isRemote
    ? (state.feishuTodos || []).find((x) => x.id === id)
    : state.todos.find((x) => x.id === id);
  if (!t) return;
  const due = parseDate(t.due) || state.selected;
  openEditor('create', due, undefined, Object.assign({}, t, { source: isRemote ? 'feishu' : 'local' }));
}

function renderTodayCard() {
  const t = state.todayInfo;
  const num = document.getElementById('todayDayNum');
  const ymd = document.getElementById('todayYmd');
  const lunar = document.getElementById('todayLunar');
  const tags = document.getElementById('todayTags');
  const gz = document.getElementById('todayGanzhi');

  if (!t) {
    num.textContent = state.today.getDate();
    ymd.textContent = fmtDate(state.today);
    lunar.textContent = '';
    return;
  }

  num.textContent = t.day;
  const wd = WEEKDAY_FULL[t.weekday];
  ymd.textContent = t.year + '年' + t.month + '月' + t.day + '日 ' + wd;

  const L = t.lunar;
  let lunarText = '农历' + L.monthCn + '月' + L.dayCn;
  if (L.jieQi) lunarText = '今日节气 · ' + L.jieQi;
  lunar.textContent = lunarText;

  clear(tags);
  if (L.jieQi) tags.appendChild(el('span', 'tag tag-jieqi', L.jieQi));
  (L.festivals || []).forEach((f) => tags.appendChild(el('span', 'tag tag-holiday', f)));
  if (L.holiday) {
    tags.appendChild(el('span', 'tag', (L.holiday.work ? '调休上班' : '休') + ' · ' + L.holiday.name));
  }

  gz.textContent = '干支 ' + L.ganZhiYear + ' · 生肖' + L.shengXiao;
  const yi = (L.dayYi || []).slice(0, 4).join('、');
  const ji = (L.dayJi || []).slice(0, 4).join('、');
  gz.textContent += (yi ? '\n宜 ' + yi : '') + (ji ? '\n忌 ' + ji : '');
  gz.style.whiteSpace = 'pre-line';
}

/* ---------------- 迷你月历 ---------------- */

function renderMiniCalendar() {
  const wrap = document.getElementById('miniCalendar');
  clear(wrap);

  const head = el('div', 'mini-head');
  const prev = el('button', '', '‹');
  const next = el('button', '', '›');
  prev.title = '上个月'; next.title = '下个月';
  const nav = el('div', 'mini-nav');
  nav.appendChild(prev);
  nav.appendChild(next);

  const mc = { y: state.selected.getFullYear(), m: state.selected.getMonth() + 1 };
  const mTitle = el('div', 'mini-title', mc.y + '年' + mc.m + '月');
  head.appendChild(mTitle);
  head.appendChild(nav);
  wrap.appendChild(head);

  const wk = el('div', 'mini-week');
  WEEKDAY_CN.forEach((w, i) => wk.appendChild(el('span', '', w)));
  wrap.appendChild(wk);

  const grid = el('div', 'mini-grid');
  const first = new Date(mc.y, mc.m - 1, 1);
  const start = addDays(first, -first.getDay());
  const cells = state.monthData ? state.monthData.cells : [];
  const cellMap = {};
  cells.forEach((c) => { cellMap[fmtDate(new Date(c.year, c.month - 1, c.day))] = c; });

  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i);
    const key = fmtDate(d);
    const c = cellMap[key];
    const cell = el('div', 'mini-cell', String(d.getDate()));
    if (d.getMonth() + 1 !== mc.m) cell.classList.add('out');
    if (isSameDay(d, state.today)) cell.classList.add('today');
    if (isSameDay(d, state.selected)) cell.classList.add('selected');
    // 彩色圆点：本地日程蓝色，远程按日历颜色；同一天多事件显示最多 3 个不同颜色
    const dotColors = [];
    for (const ev of eventsOfDay(d)) {
      const col = evColor(ev);
      if (!dotColors.includes(col)) dotColors.push(col);
      if (dotColors.length >= 3) break;
    }
    if (dotColors.length) {
      const dots = el('span', 'dots');
      dotColors.forEach((col) => {
        const p = el('span', 'dot');
        p.style.background = col;
        dots.appendChild(p);
      });
      cell.appendChild(dots);
    }
    cell.title = c ? c.lunar.monthCn + '月' + c.lunar.dayCn : '';
    cell.addEventListener('click', () => selectDate(d));
    grid.appendChild(cell);
  }
  wrap.appendChild(grid);

  prev.addEventListener('click', () => shiftMini(-1));
  next.addEventListener('click', () => shiftMini(1));
}

function shiftMini(delta) {
  const d = new Date(state.selected.getFullYear(), state.selected.getMonth() + delta, 1);
  state.selected = d;
  // 迷你月历独立导航，仅更新选中月份，视图不变
  if (state.view === 'month') {
    state.year = d.getFullYear();
    state.month = d.getMonth() + 1;
    loadMonth().then(render);
  } else {
    loadWeekRangeEvents().then(render);
  }
}

/* ---------------- 月视图 ---------------- */

function renderMonthView(area) {
  if (!state.monthData) {
    area.appendChild(el('div', 'empty-hint', '加载中…'));
    return;
  }
  const view = el('div', 'month-view');

  const head = el('div', 'month-head');
  WEEKDAY_FULL.forEach((w, i) => head.appendChild(el('span', i === 0 ? 'sun' : '', w)));
  view.appendChild(head);

  const grid = el('div', 'month-grid');
  const cells = state.monthData.cells;
  const cols = 7;
  const rows = cells.length / cols;
  grid.style.gridTemplateRows = 'repeat(' + rows + ', minmax(84px, 1fr))';

  cells.forEach((c) => {
    grid.appendChild(buildDayCell(c));
  });
  view.appendChild(grid);
  area.appendChild(view);
}

/* ---------------- 月视图「+N 更多」悬浮面板 ---------------- */

let morePopEl = null;
let morePopTimer = null;
let morePopAnchor = null;

/** 日程的悬停提示文案（月格 pill 与更多面板共用） */
function eventTip(ev) {
  const remote = ev.remote
    ? isFeishuEvent(ev)
      ? (isRecurringInstance(ev) ? '（' + ev.calendarName + '·重复系列，可编辑整体系列）' : '（' + ev.calendarName + '，可编辑/拖拽）')
      : '（' + ev.calendarName + '，只读订阅）'
    : '';
  return ev.title + remote + (ev.allDay ? '' : ' ' + fmtTime(ev.start) + '-' + fmtTime(ev.end));
}

function closeMorePop() {
  if (morePopTimer) { clearTimeout(morePopTimer); morePopTimer = null; }
  if (morePopEl) { morePopEl.remove(); morePopEl = null; }
  morePopAnchor = null;
}

function scheduleCloseMorePop() {
  if (morePopTimer) clearTimeout(morePopTimer);
  morePopTimer = setTimeout(() => {
    morePopTimer = null;
    if (morePopEl) { morePopEl.remove(); morePopEl = null; }
    morePopAnchor = null;
  }, 160);
}

/** 把面板摆到锚点下方（放不下则翻到上方），并夹在视口内 */
function placeMorePop(pop, anchor) {
  const r = anchor.getBoundingClientRect();
  const pad = 8;
  const pw = pop.offsetWidth;
  const ph = pop.offsetHeight;
  let left = r.left;
  if (left + pw > window.innerWidth - pad) left = window.innerWidth - pw - pad;
  if (left < pad) left = pad;
  let top = r.bottom + 6;
  if (top + ph > window.innerHeight - pad) top = r.top - ph - 6; // 下方不够 → 向上翻
  if (top < pad) top = pad;
  pop.style.left = Math.round(left) + 'px';
  pop.style.top = Math.round(top) + 'px';
}

/** 滚动/缩放后：指针仍停在「更多」上就跟着走，否则收起（避免面板浮在错位置） */
function followMorePop() {
  if (!morePopEl || !morePopAnchor) return;
  if (!morePopAnchor.isConnected || !morePopAnchor.matches(':hover')) { closeMorePop(); return; }
  const r = morePopAnchor.getBoundingClientRect();
  if (r.bottom < 0 || r.top > window.innerHeight) { closeMorePop(); return; }
  placeMorePop(morePopEl, morePopAnchor);
}

/** 悬浮展开当天全部日程；锚点上方/下方自动翻转，避免超出视口 */
function openMorePop(events, day, anchor) {
  closeMorePop();
  if (!anchor || !anchor.isConnected) return;
  const pop = el('div', 'ev-more-pop');
  pop.setAttribute('role', 'dialog');
  pop.appendChild(
    el('div', 'ev-more-head', (day.getMonth() + 1) + '月' + day.getDate() + '日 周' + WEEKDAY_CN[day.getDay()] + ' · 共 ' + events.length + ' 项')
  );
  events.forEach((ev) => {
    const row = el('div', 'ev-more-row');
    row.tabIndex = 0;
    const bar = el('span', 'ev-more-bar');
    bar.style.background = evColor(ev);
    const time = el('span', 'ev-more-time', ev.allDay ? '全天' : fmtTime(ev.start));
    const title = el('span', 'ev-more-title' + (ev.remote ? ' remote' : ''), ev.title);
    row.appendChild(bar);
    row.appendChild(time);
    row.appendChild(title);
    row.title = eventTip(ev);
    const go = (e) => {
      e.stopPropagation();
      closeMorePop();
      openEvent(ev);
    };
    row.addEventListener('click', go);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(e); }
    });
    pop.appendChild(row);
  });
  // 鼠标从「更多」移入面板时不能关闭
  pop.addEventListener('mouseenter', () => {
    if (morePopTimer) { clearTimeout(morePopTimer); morePopTimer = null; }
  });
  pop.addEventListener('mouseleave', scheduleCloseMorePop);
  document.body.appendChild(pop);
  morePopEl = pop;
  morePopAnchor = anchor;
  placeMorePop(pop, anchor);
}

function bindMorePopover(anchor, events, day) {
  anchor.addEventListener('mouseenter', () => {
    if (morePopTimer) { clearTimeout(morePopTimer); morePopTimer = null; }
    // 轻微延迟：鼠标快速划过格子时不弹面板
    morePopTimer = setTimeout(() => {
      morePopTimer = null;
      openMorePop(events, day, anchor);
    }, 130);
  });
  anchor.addEventListener('mouseleave', scheduleCloseMorePop);
}

function buildDayCell(c) {
  const cell = el('div', 'day-cell');
  const key = fmtDate(new Date(c.year, c.month - 1, c.day));
  if (!c.inMonth) cell.classList.add('out-month');
  if (c.isToday) cell.classList.add('today-cell');
  if (isSameDay(new Date(c.year, c.month - 1, c.day), state.selected)) cell.classList.add('selected');

  const num = el('span', 'day-num', String(c.day));
  cell.appendChild(num);

  const L = c.lunar;
  let lunarText;
  let cls = 'day-lunar';
  if (L.jieQi) { lunarText = L.jieQi; cls += ' jieqi'; }
  else if (L.festivals && L.festivals.length) { lunarText = L.festivals[0]; cls += ' fest'; }
  else lunarText = L.monthCn === '正' && L.dayCn === '初一' ? '春节' : L.monthCn + '月' + L.dayCn;
  const lc = el('div', cls, lunarText);
  cell.appendChild(lc);

  const evWrap = el('div', 'day-events');
  const cellEvents = eventsOfDay(new Date(c.year, c.month - 1, c.day));
  const visible = cellEvents.slice(0, 3);
  visible.forEach((ev) => {
    let cls = 'ev-pill' + (ev.remote ? ' remote' : '');
    if (isRecurringInstance(ev)) cls += ' recur';
    else if (isFeishuEvent(ev)) cls += ' writable-remote';
    const pill = el('div', cls, ev.title);
    pill.style.background = evColor(ev);
    pill.title = eventTip(ev);
    pill.addEventListener('click', (e) => {
      e.stopPropagation();
      openEvent(ev);
    });
    setupDragSource(pill, ev);
    evWrap.appendChild(pill);
  });
  if (cellEvents.length > 3) {
    const more = el('div', 'ev-more', '＋' + (cellEvents.length - 3) + ' 更多');
    more.addEventListener('click', (e) => {
      e.stopPropagation();
      closeMorePop();
      const d = new Date(c.year, c.month - 1, c.day);
      state.selected = d;
      state.view = 'day';
      refreshAll();
    });
    // 鼠标悬停即展开当天全部日程（点击仍按原逻辑跳到日视图）
    bindMorePopover(more, cellEvents, new Date(c.year, c.month - 1, c.day));
    evWrap.appendChild(more);
  }
  cell.appendChild(evWrap);

  // 点击选中
  cell.addEventListener('click', () => {
    selectDate(new Date(c.year, c.month - 1, c.day));
  });
  // 双击新建日程
  cell.addEventListener('dblclick', () => {
    openEditor('create', new Date(c.year, c.month - 1, c.day));
  });
  // 拖拽落点：把日程改期到该日
  bindDayCellDrop(cell, new Date(c.year, c.month - 1, c.day));
  return cell;
}

/* ---------------- 周 / 日视图 ---------------- */

function renderWeekView(area) {
  area.appendChild(buildTimeline('week'));
}

function renderDayView(area) {
  area.appendChild(buildTimeline('day'));
}

function buildTimeline(type) {
  const view = el('div', type === 'week' ? 'week-view' : 'day-view');
  const start = type === 'week' ? startOfWeek(state.selected) : new Date(state.selected.getFullYear(), state.selected.getMonth(), state.selected.getDate());
  const days = [];
  for (let i = 0; i < (type === 'week' ? 7 : 1); i++) days.push(addDays(start, i));

  /* 表头 */
  const head = el('div', 'week-head');
  if (type === 'week') head.appendChild(el('div', 'time-gutter'));
  days.forEach((d) => {
    const col = el('div', 'col');
    if (isSameDay(d, state.today)) col.classList.add('today');
    if (d.getDay() === 0) col.classList.add('sun');
    col.appendChild(el('div', 'wd', WEEKDAY_FULL[d.getDay()]));
    col.appendChild(el('div', 'dd', String(d.getDate())));
    const li = state.lunarMap && state.lunarMap[fmtDate(d)];
    if (li) {
      let txt = li.lunar.jieQi || (li.lunar.monthCn + '月' + li.lunar.dayCn);
      col.appendChild(el('div', 'lunar', txt));
    }
    head.appendChild(col);
  });
  view.appendChild(head);

  /* 全天日程行 */
  const adr = el('div', 'all-day-row');
  adr.appendChild(el('div', 'all-day-label', '全天'));
  const adCols = el('div', 'all-day-cols');
  days.forEach((d) => {
    const col = el('div', 'col');
    eventsOfDay(d).filter((ev) => ev.allDay).forEach((ev) => {
      let cls = 'ev-pill' + (ev.remote ? ' remote' : '');
      if (isRecurringInstance(ev)) cls += ' recur';
      else if (isFeishuEvent(ev)) cls += ' writable-remote';
      const pill = el('div', cls, ev.title);
      pill.style.background = evColor(ev);
      pill.title = ev.title + (ev.remote
        ? (isFeishuEvent(ev)
          ? (isRecurringInstance(ev) ? '（' + ev.calendarName + '·重复系列，可编辑整体系列）' : '（' + ev.calendarName + '，可编辑/拖拽）')
          : '（' + ev.calendarName + '，只读订阅）')
        : '');
      pill.addEventListener('click', () => openEvent(ev));
      setupDragSource(pill, ev);
      col.appendChild(pill);
    });
    if (col.childElementCount === 0) {
      col.addEventListener('dblclick', () => openEditor('create', d));
    }
    // 全天行作为拖拽落点：定时/全天日程拖入 → 视为移动到该日（时间不变；日历语义一致）
    bindDayCellDrop(col, d);
    adCols.appendChild(col);
  });
  adr.appendChild(adCols);
  view.appendChild(adr);

  /* 时间网格 */
  const wrap = el('div', 'time-grid-wrap');
  const grid = el('div', 'time-grid');

  const gutter = el('div', 'time-gutter');
  for (let h = 0; h < 24; h++) {
    const label = el('div', 'time-label', (h === 0 ? '0时' : pad2(h) + ':00'));
    label.style.top = (h * HOUR_H) + 'px';
    gutter.appendChild(label);
  }
  grid.appendChild(gutter);

  const cols = el('div', 'week-cols');
  days.forEach((d) => {
    const col = el('div', 'col');
    if (d.getDay() === 0 || d.getDay() === 6) col.classList.add('weekend');
    if (isSameDay(d, state.today)) col.classList.add('today-col');
    for (let h = 0; h < 24; h++) {
      const line = el('div', 'hour-line');
      line.style.top = (h * HOUR_H) + 'px';
      col.appendChild(line);
      const half = el('div', 'half-line');
      half.style.top = ((h + 0.5) * HOUR_H) + 'px';
      col.appendChild(half);
    }
    // 事件
    eventsOfDay(d).filter((ev) => !ev.allDay).forEach((ev) => {
      const block = buildEvBlock(ev, d);
      if (block) col.appendChild(block);
    });
    // 双击空白新建
    col.addEventListener('dblclick', (e) => {
      if (e.target !== col && e.target !== grid && e.target !== wrap) return;
      const d2 = new Date(d);
      const y = e.offsetY;
      const mins = Math.floor(y / HOUR_H * 60);
      openEditor('create', d2, mins);
    });
    // 拖拽落点：按列内纵向位置改期（定时/全天日程均可落）
    bindTimeColDrop(col, d);
    cols.appendChild(col);
  });
  grid.appendChild(cols);

  /* 当前时间线 */
  const now = new Date();
  if (isSameDay(now, state.today) && days.some((d) => isSameDay(d, now))) {
    const nl = el('div', 'now-line');
    const mins = now.getHours() * 60 + now.getMinutes();
    nl.style.top = (mins / 60 * HOUR_H) + 'px';
    nl.style.left = '52px';
    grid.appendChild(nl);
  }

  wrap.appendChild(grid);
  view.appendChild(wrap);
  return view;
}

/* ---------------- 远程日程可编辑性 & 拖拽改期 ---------------- */

/** 按 id 找日历源（本地事件无 calendarId） */
function findCal(calId) {
  return state.calendars.find((c) => c.id === calId) || null;
}

/** 远程事件的 id 含 '#' 表示是重复日程展开的某次实例（见后端 feishuSeriesId） */
function isRecurringInstance(ev) {
  return !!(ev && ev.remote && typeof ev.id === 'string' && ev.id.indexOf('#') > 0);
}

/** 事件是否来自飞书日历（可写远程） */
function isFeishuEvent(ev) {
  if (!ev || !ev.remote) return false;
  const c = findCal(ev.calendarId);
  return !!(c && c.type === 'feishu');
}

/** 事件是否可编辑/拖拽：本地日程恒可；远程仅飞书日历的非重复实例可写 */
function isEventWritable(ev) {
  if (!ev) return false;
  if (ev.remote) return isFeishuEvent(ev) && !isRecurringInstance(ev);
  return true;
}

/** 打开日程：本地 / 飞书可写日程 → 编辑弹窗；只读订阅（ICS/CalDAV）→ 只读查看 */
function openEvent(ev) {
  if (ev.remote && !isFeishuEvent(ev)) return openViewer(ev);
  openEditor('edit', ev);
}

/* —— 拖拽改期 —— */

const DND_MIME = 'application/x-fncal';

function setupDragSource(node, ev) {
  node.draggable = isEventWritable(ev);
  if (!node.draggable) return;
  node.addEventListener('dragstart', (e) => {
    state.dragEv = ev;
    try {
      e.dataTransfer.setData(DND_MIME, JSON.stringify({
        id: ev.id, calendarId: ev.calendarId || '', remote: !!ev.remote, allDay: !!ev.allDay,
        start: ev.start, end: ev.end,
      }));
      e.dataTransfer.effectAllowed = 'move';
    } catch (err) { /* 忽略 setData 异常 */ }
    // 记录鼠标相对事件块顶部的偏移（分钟），落点据此还原
    const rect = node.getBoundingClientRect();
    state.dragGrabMin = (e.clientY - rect.top) / HOUR_H * 60;
    node.classList.add('drag-source');
  });
  node.addEventListener('dragend', () => {
    state.dragEv = null;
    state.dragGrabMin = 0;
    node.classList.remove('drag-source');
    document.querySelectorAll('.drop-target, .drop-line').forEach((n) => n.classList.remove('drop-target', 'drop-line'));
  });
}

function hasDndData(e) {
  if (!state.dragEv) return false;
  if (e.dataTransfer && e.dataTransfer.types && e.dataTransfer.types.length) {
    // types 可读时精确匹配自定义 MIME，避免响应外部拖入的文本/文件
    return Array.from(e.dataTransfer.types).indexOf(DND_MIME) >= 0;
  }
  return true; // 个别浏览器 dragover 阶段 types 为空：退化为信任当前拖拽状态
}

/** 计算拖拽改期后的 { start, end, allDay }：toDate 为目标所在日期，slotMin 为开始时刻（定时事件；undefined=保留原时分） */
function buildMovedTimes(ev, toDate, slotMin) {
  const allDay = !!ev.allDay;
  let s = allDay ? parseDate(ev.start) : parseDT(ev.start);
  let e = allDay ? parseDate(ev.end) : parseDT(ev.end);
  if (!s || !e) return null;
  const day0 = new Date(toDate.getFullYear(), toDate.getMonth(), toDate.getDate());
  if (allDay) {
    const days = Math.round((e.getTime() - s.getTime()) / DAY_MS);
    const ns = day0;
    const ne = addDays(day0, days);
    return { start: fmtDate(ns), end: fmtDate(ne), allDay: true };
  }
  const dur = e.getTime() - s.getTime();
  let min = slotMin;
  if (min === undefined) min = s.getHours() * 60 + s.getMinutes();
  const ns = new Date(day0.getTime() + min * 60000);
  const ne = new Date(ns.getTime() + (dur > 0 ? dur : 3600000));
  return { start: fmtDT(ns), end: fmtDT(ne), allDay: false };
}

/** 落点执行：把日程移动到新时间，并 PUT 写回（本地 / 飞书） */
async function applyMove(ev, times) {
  if (!times) return;
  const path = ev.remote
    ? '/api/calendars/' + encodeURIComponent(ev.calendarId) + '/events/' + encodeURIComponent(ev.id)
    : '/api/events/' + ev.id;
  await apiSend('PUT', path, { start: times.start, end: times.end, allDay: times.allDay });
  await refreshAll();
}

/** 供日/周视图 drop 绑定的处理器：按列内坐标计算目标分钟 */
function bindTimeColDrop(col, day) {
  col.addEventListener('dragover', (e) => {
    if (!hasDndData(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    col.classList.add('drop-target');
  });
  col.addEventListener('dragleave', () => col.classList.remove('drop-target'));
  col.addEventListener('drop', async (e) => {
    if (!hasDndData(e)) return;
    e.preventDefault();
    e.stopPropagation();
    col.classList.remove('drop-target');
    const rect = col.getBoundingClientRect();
    const y = e.clientY - rect.top;
    let min = Math.floor(y / HOUR_H * 60);
    if (state.dragGrabMin) min -= Math.round(state.dragGrabMin);
    min = Math.round(min / 5) * 5;
    min = Math.max(0, Math.min(23 * 60 + 55, min));
    const ev = state.dragEv;
    if (!ev) return;
    try {
      await applyMove(ev, buildMovedTimes(ev, day, min));
    } catch (ex) {
      alert('移动日程失败：' + ex.message);
    }
  });
}

/** 供月视图 day-cell 绑定的处理器：拖到该日（定时事件保留原时分） */
function bindDayCellDrop(cell, date) {
  cell.addEventListener('dragover', (e) => {
    if (!hasDndData(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    cell.classList.add('drop-target');
  });
  cell.addEventListener('dragleave', () => cell.classList.remove('drop-target'));
  cell.addEventListener('drop', async (e) => {
    if (!hasDndData(e)) return;
    e.preventDefault();
    e.stopPropagation();
    cell.classList.remove('drop-target');
    const ev = state.dragEv;
    if (!ev) return;
    try {
      await applyMove(ev, buildMovedTimes(ev, date, undefined));
    } catch (ex) {
      alert('移动日程失败：' + ex.message);
    }
  });
}

function eventsOfDay(d) {
  const key = fmtDate(d);
  return visibleEvents().filter((ev) => {
    if (ev.allDay) {
      const s = parseDate(ev.start), e = parseDate(ev.end);
      if (!s || !e) return false;
      return s <= d && new Date(e.getFullYear(), e.getMonth(), e.getDate() + 1) > d;
    }
    const s = parseDT(ev.start), e = parseDT(ev.end);
    if (!s || !e) return false;
    return s < new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1) && e > d;
  });
}

function buildEvBlock(ev, day) {
  const s = parseDT(ev.start), e = parseDT(ev.end);
  if (!s || !e) return null;
  const dayStart = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  const dayEnd = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  const sClipped = s < dayStart ? dayStart : s;
  const eClipped = e > dayEnd ? dayEnd : e;
  const top = (sClipped.getHours() * 60 + sClipped.getMinutes()) / 60 * HOUR_H;
  const height = Math.max((eClipped - sClipped) / (60 * 1000) / 60 * HOUR_H, 22);

  let cls = 'ev-block' + (ev.remote ? ' remote' : '');
  if (isRecurringInstance(ev)) cls += ' recur';
  else if (isFeishuEvent(ev)) cls += ' writable-remote';
  const block = el('div', cls);
  block.style.top = top + 'px';
  block.style.height = height + 'px';
  block.style.background = evColor(ev);
  block.appendChild(el('div', 't', ev.title));
  if (height > 34) {
    block.appendChild(el('div', 's', fmtTime(ev.start) + ' — ' + fmtTime(ev.end)));
  }
  const tipRemote = ev.remote
    ? isFeishuEvent(ev)
      ? (isRecurringInstance(ev) ? '（' + ev.calendarName + '·重复系列，可编辑整体系列）' : '（' + ev.calendarName + '，可编辑/拖拽）')
      : '（' + ev.calendarName + '，只读订阅）'
    : '';
  block.title = ev.title + tipRemote + ' ' + fmtTime(ev.start) + ' — ' + fmtTime(ev.end);
  block.addEventListener('click', (e) => {
    e.stopPropagation();
    openEvent(ev);
  });
  setupDragSource(block, ev);
  return block;
}

/* ---------------- 年视图 ---------------- */

function renderYearView(area) {
  const view = el('div', 'year-view');
  for (let m = 1; m <= 12; m++) {
    view.appendChild(buildYearMonth(m));
  }
  area.appendChild(view);
}

function buildYearMonth(m) {
  const box = el('div', 'year-month');
  box.appendChild(el('div', 'ym-title', MONTH_CN[m - 1]));

  const wk = el('div', 'ym-week');
  WEEKDAY_CN.forEach((w, i) => wk.appendChild(el('span', '', w)));
  box.appendChild(wk);

  const grid = el('div', 'ym-grid');
  const first = new Date(state.year, m - 1, 1);
  const start = addDays(first, -first.getDay());
  const daysInMonth = new Date(state.year, m, 0).getDate();

  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i);
    const cell = el('div', 'ym-cell', String(d.getDate()));
    if (d.getMonth() + 1 !== m) {
      cell.classList.add('out');
      grid.appendChild(cell);
      continue;
    }
    if (isSameDay(d, state.today)) cell.classList.add('today');
    const li = state.lunarMap && state.lunarMap[fmtDate(d)];
    if (li && li.lunar.jieQi) cell.classList.add('jieqi');
    else if (li && li.lunar.festivals && li.lunar.festivals.length) cell.classList.add('fest');
    const hasEv = visibleEvents().some((ev) => {
      if (ev.allDay) {
        const s = parseDate(ev.start), e = parseDate(ev.end);
        return s && e && s <= d && new Date(e.getFullYear(), e.getMonth(), e.getDate() + 1) > d;
      }
      const s = parseDT(ev.start), e = parseDT(ev.end);
      return s && e && s < new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1) && e > d;
    });
    if (hasEv) cell.appendChild(el('span', 'dot'));
    if (li && li.lunar.jieQi) cell.title = li.lunar.jieQi;
    grid.appendChild(cell);
  }
  box.appendChild(grid);

  box.addEventListener('click', () => {
    state.month = m;
    state.view = 'month';
    refreshAll();
  });
  return box;
}

/* ---------------- 选中与导航 ---------------- */

function selectDate(d) {
  state.selected = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  if (state.view === 'month') {
    state.year = state.selected.getFullYear();
    state.month = state.selected.getMonth() + 1;
  }
  if (state.mobile) closeDrawer(); // 抽屉里点了日期后自动收起，回到日历
  refreshAll();
}

function navigate(delta) {
  if (state.view === 'year') {
    state.year += delta;
    // 年视图下迷你月历跟随当前选中月份
    const day = Math.min(state.selected.getDate(), new Date(state.year, state.month, 0).getDate());
    state.selected = new Date(state.year, state.month - 1, day);
  } else if (state.view === 'month') {
    const d = new Date(state.year, state.month - 1 + delta, 1);
    state.year = d.getFullYear();
    state.month = d.getMonth() + 1;
    // 同步选中日（保持原“日”，超月末则收尾），迷你月历随主视图切换
    const day = Math.min(state.selected.getDate(), new Date(state.year, state.month, 0).getDate());
    state.selected = new Date(state.year, state.month - 1, day);
  } else if (state.view === 'week') {
    state.selected = addDays(state.selected, 7 * delta);
  } else {
    state.selected = addDays(state.selected, delta);
  }
  state.year = state.selected.getFullYear();
  state.month = state.selected.getMonth() + 1;
  refreshAll();
}

/* ---------------- 日程编辑弹窗 ---------------- */

/* 弹窗打开后的遮罩点击宽限期：双击日程时第一次 click 打开弹窗，遮罩会立刻盖住日程，
   第二次 click 便落在遮罩上、被误判为「点遮罩关闭」——表现为弹窗闪一下就没了、双击新增不稳定。
   打开后短暂忽略遮罩点击即可，不影响用户之后正常的点击关闭。 */
let modalGuardUntil = 0;
const MODAL_GUARD_MS = 500;

function openEditor(mode, arg, startMin, todo) {
  if (mode === 'edit') {
    // arg 为要编辑的日程对象；original 为打开时的快照（保存时用于判断是否变更了时间）
    state.editing = { mode, event: Object.assign({}, arg), original: Object.assign({}, arg) };
    renderEditor();
    return;
  }

  // create 模式：arg 为日期
  const base = arg || state.selected;
  const start = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 9, 0, 0);
  const end = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 10, 0, 0);
  if (startMin !== undefined) {
    const h = Math.floor(startMin / 60), mm = startMin % 60;
    start.setHours(h, mm, 0, 0);
    end.setHours(h + 1, mm, 0, 0);
  }

  const ev = {
    title: '',
    start: fmtDT(start),
    end: fmtDT(end),
    allDay: false,
    color: 'blue',
    notes: '',
  };
  // 由右侧待办转入：标题/备注预填，截止日作为全天日程的起止日（可在弹窗中继续修改）
  if (todo) {
    ev.title = todo.title || '';
    ev.notes = todo.notes || '';
    ev.allDay = true;
    ev.start = fmtDate(base);
    ev.end = fmtDate(base);
    ev.color = 'orange';
  }
  state.editing = {
    mode, date: base, event: ev,
    todoId: todo ? todo.id : null,
    todoTitle: todo ? todo.title : '',
    todoSource: todo ? (todo.source || 'local') : null,
  };
  renderEditor();
}

function renderEditor() {
  const ed = state.editing;
  if (!ed) return;
  const modal = document.getElementById('modalMask');
  const isEdit = ed.mode === 'edit';
  const isView = ed.mode === 'view';
  const ev = ed.event;

  document.getElementById('modalTitle').textContent = isView
    ? '日程详情（' + (ev.calendarName || '远程') + '）'
    : (isEdit ? (isRecurringInstance(ev) ? '编辑日程（作用于整个系列）' : '编辑日程') : (ed.todoId ? '由待办转为日程' : '新建日程'));
  document.getElementById('evTitle').value = ev.title || '';
  document.getElementById('evTitle').disabled = isView;
  document.getElementById('btnDelete').hidden = !isEdit;
  document.getElementById('btnSave').hidden = isView;
  document.getElementById('btnCancel').textContent = isView ? '关闭' : '取消';
  document.getElementById('formError').textContent = '';

  // 顶部提示条：重复系列实例只能改文本（时间/全天锁定），删除=删除整体系列
  const hint = document.getElementById('evHint');
  if (hint) {
    if (ed.todoId) {
      const hasFeishuCal = state.calendars.some((c) => c.type === 'feishu');
      const tail = hasFeishuCal ? '可在「日历」中选择写入本地或飞书日历。' : '';
      hint.textContent = (ed.todoSource === 'feishu'
        ? '由飞书任务「' + (ed.todoTitle || ev.title) + '」创建日程；保存后会同时删除该飞书任务。'
        : '由待办「' + (ed.todoTitle || ev.title) + '」创建日程；保存后该待办将从待办栏删除（手工勾选完成的待办仍会保留）。') + tail;
      hint.hidden = false;
    } else if (isEdit && isRecurringInstance(ev)) {
      hint.textContent = '这是重复系列中的其中一次：标题与备注会应用到整个系列；如需调整某一次的时间，请到飞书客户端操作。点击删除将移除整个系列。';
      hint.hidden = false;
    } else {
      hint.hidden = true;
    }
  }

  // 日历选择（新建与待办转日程）：本地「个人」或已导入的飞书日历
  // 待办转日程时若没有飞书日历，保持隐藏（固定写本地）
  const calRow = document.getElementById('evCalRow');
  const feishuCals = state.calendars.filter((c) => c.type === 'feishu');
  if (!isView && !isEdit && (!ed.todoId || feishuCals.length > 0)) {
    calRow.hidden = false;
    const sel = document.getElementById('evCalendar');
    clear(sel);
    const optLocal = document.createElement('option');
    optLocal.value = 'local';
    optLocal.textContent = '个人（本地）';
    sel.appendChild(optLocal);
    feishuCals.forEach((c) => {
      const o = document.createElement('option');
      o.value = 'cal:' + c.id;
      o.textContent = c.name + '（飞书）';
      sel.appendChild(o);
    });
    sel.value = 'local';
  } else {
    calRow.hidden = true;
  }

  // 只读模式禁用全部输入；重复系列实例只允许修改文本字段（时间/全天锁定）
  const lockTime = isView || (isEdit && isRecurringInstance(ev));
  ['evStartDate', 'evStartTime', 'evEndDate', 'evEndTime'].forEach((id) => {
    document.getElementById(id).disabled = lockTime;
  });
  document.getElementById('evNotes').disabled = isView;
  document.getElementById('evAllDay').style.pointerEvents = lockTime ? 'none' : '';

  // 全天开关
  const sw = document.getElementById('evAllDay');
  sw.classList.toggle('on', !!ev.allDay);
  const startDate = ev.allDay ? ev.start : fmtDate(parseDT(ev.start) || ed.date || new Date());
  const endDate = ev.allDay ? ev.end : fmtDate(parseDT(ev.end) || ed.date || new Date());
  document.getElementById('evStartDate').value = startDate;
  document.getElementById('evEndDate').value = endDate;
  document.getElementById('evStartTime').value = ev.allDay ? '09:00' : (parseDT(ev.start) ? fmtTime(ev.start) : '09:00');
  document.getElementById('evEndTime').value = ev.allDay ? '10:00' : (parseDT(ev.end) ? fmtTime(ev.end) : '10:00');
  document.getElementById('evNotes').value = isView
    ? (ev.location ? '地点：' + ev.location : '')
    : (ev.notes !== undefined ? ev.notes : (ev.description || ''));
  syncTimeVisibility();

  // 颜色（本地日程可改；远程/飞书日程颜色属于日历源，不可在此修改）
  const picker = document.getElementById('evColorPicker');
  picker.hidden = isView || !!ev.remote;
  clear(picker);
  Object.entries(COLORS).forEach(([name, color]) => {
    const s = el('span', 'color-swatch' + (ev.color === name ? ' active' : ''));
    s.style.background = color;
    s.addEventListener('click', () => {
      picker.querySelectorAll('.color-swatch').forEach((x) => x.classList.remove('active'));
      s.classList.add('active');
      ev.color = name;
    });
    picker.appendChild(s);
  });

  modal.hidden = false;
  modalGuardUntil = Date.now() + MODAL_GUARD_MS;
}

function syncTimeVisibility() {
  const allDay = document.getElementById('evAllDay').classList.contains('on');
  document.getElementById('evStartTime').style.display = allDay ? 'none' : '';
  document.getElementById('evEndTime').style.display = allDay ? 'none' : '';
}

function collectForm() {
  const ed = state.editing;
  const ev = ed.event;
  ev.title = document.getElementById('evTitle').value.trim();
  ev.notes = document.getElementById('evNotes').value.trim();
  ev.allDay = document.getElementById('evAllDay').classList.contains('on');
  const sd = document.getElementById('evStartDate').value;
  const edd = document.getElementById('evEndDate').value;
  if (ev.allDay) {
    ev.start = sd;
    ev.end = edd;
  } else {
    ev.start = sd + 'T' + document.getElementById('evStartTime').value;
    ev.end = edd + 'T' + document.getElementById('evEndTime').value;
  }
  return ev;
}

async function saveEditor() {
  if (state.editing && state.editing.mode === 'view') return;
  const ev = collectForm();
  const err = document.getElementById('formError');
  if (!ev.title) { err.textContent = '请输入日程标题'; return; }
  if (!ev.start || !ev.end) { err.textContent = '请选择开始和结束时间'; return; }

  const allDay = document.getElementById('evAllDay').classList.contains('on');
  const s = allDay ? parseDate(ev.start) : parseDT(ev.start);
  const e = allDay ? parseDate(ev.end) : parseDT(ev.end);
  if (!s || !e) { err.textContent = '时间格式无效'; return; }
  if (allDay ? s > e : s >= e) { err.textContent = '结束时间必须晚于开始时间'; return; }

  const btn = document.getElementById('btnSave');
  btn.disabled = true;
  try {
    if (state.editing.mode === 'edit') {
      if (ev.remote) {
        // 飞书日历写回：重复系列实例只提交文本字段（时间由后端锁定）；普通日程携带完整字段
        const path = '/api/calendars/' + encodeURIComponent(ev.calendarId) + '/events/' + encodeURIComponent(ev.id);
        const body = { title: ev.title, notes: ev.notes };
        if (!isRecurringInstance(ev)) {
          body.start = ev.start;
          body.end = ev.end;
          body.allDay = ev.allDay;
        }
        await apiSend('PUT', path, body);
      } else {
        await apiSend('PUT', '/api/events/' + ev.id, ev);
      }
    } else {
      // 待办/飞书任务转日程：后端创建本地日程并删除来源（弹窗中已可修改标题/时间）
      if (state.editing.todoId) {
        const todoTitle = state.editing.todoTitle || ev.title;
        const isFeishu = state.editing.todoSource === 'feishu';
        const calSel = document.getElementById('evCalendar');
        const calRowEl = document.getElementById('evCalRow');
        const picked = calSel && calRowEl && !calRowEl.hidden ? calSel.value : 'local';
        const calendarId = picked.indexOf('cal:') === 0 ? picked.slice(4) : '';
        const path = isFeishu
          ? '/api/todos/feishu/' + encodeURIComponent(state.editing.todoId) + '/convert'
          : '/api/todos/' + encodeURIComponent(state.editing.todoId) + '/convert';
        const result = await apiSend('POST', path, Object.assign({}, ev, calendarId ? { calendarId } : {}));
        closeEditor();
        await refreshAll();
        if (isFeishu) {
          await loadFeishuTodos(true);
          render();
        }
        if (result && result.warning) {
          showTodoNotice('「' + todoTitle + '」已转为日程，但飞书任务删除失败：' + result.warning);
        } else {
          const where = result && result.calendarId ? '飞书日历' : '本地日历';
          showTodoNotice('「' + todoTitle + '」已转为日程（' + where + '），' + (isFeishu ? '飞书任务已删除' : '待办已删除'));
        }
        return;
      }
      // 新建：按下拉「日历」选择路由 —— cal:<id> 写回飞书日历，local 写入本地
      const calSel = document.getElementById('evCalendar');
      const target = calSel ? calSel.value : 'local';
      if (target.indexOf('cal:') === 0) {
        const calId = target.slice(4);
        await apiSend('POST', '/api/calendars/' + encodeURIComponent(calId) + '/events', ev);
      } else {
        await apiSend('POST', '/api/events', ev);
      }
    }
    closeEditor();
    await refreshAll();
  } catch (ex) {
    err.textContent = ex.message;
    btn.disabled = false;
  }
}

async function deleteEvent() {
  const ev = state.editing.event;
  try {
    if (ev.remote) {
      // 飞书日历写回：删除重复系列的其中一次实例 → 移除整个系列（先明确确认）
      if (isRecurringInstance(ev)) {
        if (!confirm('该日程为重复系列的其中一次。删除将移除整个系列在飞书上的全部日程，且无法撤销。确定删除？')) return;
      }
      const delId = isRecurringInstance(ev) ? ev.id.split('#')[0] : ev.id;
      await apiSend('DELETE', '/api/calendars/' + encodeURIComponent(ev.calendarId) + '/events/' + encodeURIComponent(delId));
    } else {
      await apiSend('DELETE', '/api/events/' + ev.id);
    }
    closeEditor();
    await refreshAll();
  } catch (ex) {
    document.getElementById('formError').textContent = ex.message;
  }
}

function closeEditor() {
  document.getElementById('modalMask').hidden = true;
  // 复位只读模式对控件的改动
  ['evTitle', 'evStartDate', 'evStartTime', 'evEndDate', 'evEndTime', 'evNotes'].forEach((id) => {
    document.getElementById(id).disabled = false;
  });
  document.getElementById('evAllDay').style.pointerEvents = '';
  document.getElementById('btnSave').hidden = false;
  document.getElementById('btnSave').disabled = false; // 保存成功后复位，便于下次打开
  document.getElementById('btnCancel').textContent = '取消';
  document.getElementById('evColorPicker').hidden = false;
  state.editing = null;
}

/** 远程日程只读查看 */
function openViewer(ev) {
  state.editing = { mode: 'view', event: Object.assign({}, ev) };
  renderEditor();
}

/* ---------------- 添加日历源弹窗（公开订阅 / CalDAV / 飞书） ---------------- */

let calModalColor = 'purple';
let calModalType = 'ics'; // 弹窗当前类型（添加/编辑均可切换，随 setCalType 更新）
let calEditing = null;    // null=添加模式；否则为正在查看/修改的日历源对象
let feishuPicked = new Set(); // 添加飞书时勾选的日历（calendarId 集合）
let feishuAuthWindow = null;

/** 按日历源类型选择默认颜色（自动分配，保证多个飞书日历颜色不同） */
const PALETTE = ['blue', 'green', 'purple', 'orange', 'teal', 'red'];

function openCalModal(cal) {
  calEditing = cal || null;
  const isEdit = !!cal;
  feishuPicked = new Set();

  document.getElementById('calModalTitle').textContent = isEdit ? '日历信息' : '添加日历';
  document.getElementById('calName').value = isEdit ? (cal.name || '') : '';
  document.getElementById('calUrl').value = isEdit ? (cal.url || '') : '';
  document.getElementById('calUsername').value = isEdit ? (cal.username || '') : '';
  const pwdEl = document.getElementById('calPassword');
  pwdEl.value = '';
  pwdEl.placeholder = (isEdit && cal.hasPassword)
    ? '已保存应用专用密码，留空则不修改'
    : '密码 / 应用专用密码';
  document.getElementById('calError').textContent = '';
  document.getElementById('btnCalSave').disabled = false;

  // 同步状态信息（仅查看/修改模式展示）
  document.getElementById('calHint').hidden = isEdit;
  const metaEl = document.getElementById('calMeta');
  metaEl.hidden = !isEdit;
  if (isEdit) {
    document.getElementById('calMetaCount').textContent = cal.eventCount || 0;
    document.getElementById('calMetaSync').textContent = cal.lastSync
      ? new Date(cal.lastSync).toLocaleString()
      : '从未';
    const errEl = document.getElementById('calMetaErr');
    errEl.hidden = !cal.lastError;
    if (cal.lastError) errEl.textContent = '上次同步失败：' + cal.lastError;
    document.getElementById('btnCalSave').textContent = '保存';
  } else {
    document.getElementById('btnCalSave').textContent = '添加';
  }

  calModalColor = isEdit ? (cal.color || 'purple') : 'purple';
  setCalType(isEdit ? (cal.type === 'caldav' ? 'caldav' : (cal.type === 'feishu' ? 'feishu' : 'ics')) : 'ics');
  renderCalColorPicker();
  document.getElementById('calModalMask').hidden = false;
  setTimeout(() => {
    if (calModalType === 'feishu') refreshFeishuStatus();
    else document.getElementById('calName').focus();
  }, 50);
}

function closeCalModal() {
  document.getElementById('calModalMask').hidden = true;
  document.getElementById('btnCalSave').disabled = false; // 复位，便于下次打开
  calEditing = null;
}

function setCalType(t) {
  calModalType = (t === 'caldav') ? 'caldav' : (t === 'feishu') ? 'feishu' : 'ics';
  document.querySelectorAll('#calTypeSwitcher button').forEach((b) => {
    b.classList.toggle('active', b.dataset.type === calModalType);
  });
  const isFeishu = calModalType === 'feishu';
  const isEdit = !!calEditing;
  document.getElementById('calUrlRow').style.display = isFeishu ? 'none' : '';
  document.getElementById('calAuthRow').hidden = calModalType !== 'caldav';
  // 颜色：添加飞书时自动分配不展示；编辑飞书/ics/caldav 时展示
  document.getElementById('calColorRow').hidden = isFeishu && !isEdit;
  document.getElementById('calFeishuPanel').hidden = !isFeishu;
  if (isFeishu) {
    refreshFeishuStatus();
  }
}

/* -------- 飞书授权面板 -------- */

async function refreshFeishuStatus() {
  const panel = document.getElementById('calFeishuPanel');
  if (!panel || panel.hidden) return;
  const statusEl = document.getElementById('feishuStatus');
  const cfgRow = document.getElementById('feishuAppConfig');
  const tipEl = document.getElementById('feishuTip');
  const listEl = document.getElementById('feishuCalList');
  const redirectEl = document.getElementById('feishuRedirect');
  const btnAuth = document.getElementById('btnFeishuAuthorize');
  const btnRefresh = document.getElementById('btnFeishuRefresh');
  const tokenBox = document.getElementById('feishuTokenBox');
  const tokenLabel = document.getElementById('feishuTokenLabel');
  const btnClearToken = document.getElementById('btnFeishuClearToken');
  tipEl.hidden = true;
  redirectEl.hidden = true;
  listEl.hidden = true;
  tokenBox.hidden = true;
  btnAuth.hidden = true;
  btnRefresh.hidden = true;
  btnAuth.disabled = false;

  let st;
  try {
    st = await apiGet('/api/feishu/status');
  } catch (e) {
    statusEl.innerHTML = '<span class="st-err">无法读取飞书状态</span>';
    return;
  }

  if (!st.configured) {
    statusEl.innerHTML = '<span class="st-err">未配置飞书应用凭证</span>';
    cfgRow.hidden = false;
    tipEl.hidden = false;
    tipEl.textContent = '在飞书开放平台创建「企业自建应用」，开通权限 calendar:calendar 并发布版本，然后将 App ID / App Secret 填到此处。';
    return;
  }
  cfgRow.hidden = true;
  tokenBox.hidden = false;
  if (st.authorized) {
    let expTxt = '';
    const expAt = Number(st.tokenExpiresAt || 0);
    if (expAt) {
      const d = new Date(expAt);
      if (!isNaN(d.getTime())) {
        const p2 = (n) => String(n).padStart(2, '0');
        expTxt = '（有效至 ' + (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes()) + '）';
      }
    }
    tokenLabel.textContent = 'Token：' + (st.tokenPreview || '已保存') + expTxt;
    tokenLabel.title = '仅显示脱敏摘要，完整 token 不会回传';
    btnClearToken.hidden = false;
  } else {
    tokenLabel.textContent = 'Token：未设置';
    btnClearToken.hidden = true;
  }

  if (!st.authorized) {
    statusEl.innerHTML = '<span class="st-err">未授权 · 已保存应用凭证</span>';
    btnAuth.hidden = false;
    try {
      const au = await apiGet('/api/feishu/auth-url');
      document.getElementById('feishuRedirectUri').textContent = au.redirectUri;
      redirectEl.hidden = false;
      feishuRedirectUri = au; // 保存授权链接供按钮点击使用
    } catch (e) { /* 忽略 */ }
    return;
  }

  // 已授权
  const who = st.userName ? ('<b>' + st.userName + '</b>') : '飞书账号';
  statusEl.innerHTML = '<span class="st-ok">已授权 · ' + who + '</span>';
  btnRefresh.hidden = false;

  // 日历选择列表（添加模式才有意义；编辑模式只展示信息）
  const cals = st.calendars || [];
  const isEdit = !!calEditing;
  if (isEdit) {
    listEl.hidden = true;
    return;
  }
  if (!cals.length) {
    listEl.hidden = false;
    clear(listEl);
    listEl.appendChild(el('div', 'feishu-cal-item', '（未发现可导入的日历，点「刷新日历列表」重试）'));
    return;
  }
  listEl.hidden = false;
  clear(listEl);
  const imported = new Set(state.calendars.filter((c) => c.type === 'feishu').map((c) => c.feishuCalendarId));
  cals.forEach((c, i) => {
    const row = el('label', 'feishu-cal-item');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !imported.has(c.calendarId);
    if (imported.has(c.calendarId)) cb.disabled = true; // 已导入的不再重复添加
    cb.addEventListener('change', () => {
      if (cb.checked) feishuPicked.add(c.calendarId);
      else feishuPicked.delete(c.calendarId);
    });
    if (!imported.has(c.calendarId)) feishuPicked.add(c.calendarId);
    const name = el('span', 'fc-name', c.summary + (imported.has(c.calendarId) ? '（已导入）' : ''));
    const role = el('span', 'fc-role', c.role || '');
    row.append(cb, name, role);
    listEl.appendChild(row);
  });
}

let feishuRedirectUri = null;

async function authorizeFeishu() {
  if (!feishuRedirectUri) {
    try {
      feishuRedirectUri = await apiGet('/api/feishu/auth-url');
    } catch (e) {
      alert('获取授权链接失败：' + e.message);
      return;
    }
  }
  feishuAuthWindow = window.open(feishuRedirectUri.url, 'feishu_oauth', 'width=560,height=720');
  if (!feishuAuthWindow) alert('请允许浏览器弹出窗口以完成飞书授权');
}

async function saveFeishuToken() {
  const accessToken = document.getElementById('feishuAccessToken').value.trim();
  const refreshToken = document.getElementById('feishuRefreshToken').value.trim();
  const msg = document.getElementById('feishuTokenMsg');
  const btn = document.getElementById('btnFeishuSaveToken');
  msg.hidden = false;
  msg.classList.remove('tip-err');
  if (!accessToken) {
    msg.classList.add('tip-err');
    msg.textContent = '请填写 access token';
    return;
  }
  btn.disabled = true;
  msg.textContent = '保存中…';
  try {
    const r = await apiSend('POST', '/api/feishu/token', { accessToken, refreshToken });
    document.getElementById('feishuAccessToken').value = '';
    document.getElementById('feishuRefreshToken').value = '';
    if (r.warning) {
      msg.classList.add('tip-err');
      msg.textContent = r.warning;
    } else {
      msg.textContent = 'Token 已保存' + (r.userName ? '（' + r.userName + '）' : '');
      document.getElementById('feishuTokenForm').hidden = true;
    }
    await refreshFeishuStatus();
    await loadFeishuTodos(true);
    render();
  } catch (e) {
    msg.classList.add('tip-err');
    msg.textContent = '保存失败：' + e.message;
  }
  btn.disabled = false;
}

async function clearFeishuToken() {
  if (!confirm('清除飞书授权？已导入的飞书日历会暂停同步，重新授权后恢复。')) return;
  const msg = document.getElementById('feishuTokenMsg');
  msg.hidden = false;
  msg.classList.remove('tip-err');
  try {
    await apiSend('DELETE', '/api/feishu/token');
    msg.textContent = '已清除授权，可点「授权飞书」重新授权';
    document.getElementById('feishuTokenForm').hidden = true;
    await refreshFeishuStatus();
    await loadFeishuTodos(true);
    render();
  } catch (e) {
    msg.classList.add('tip-err');
    msg.textContent = '清除失败：' + e.message;
  }
}

async function saveFeishuApp() {
  const appId = document.getElementById('feishuAppId').value.trim();
  const appSecret = document.getElementById('feishuAppSecret').value.trim();
  const tipEl = document.getElementById('feishuTip');
  try {
    await apiSend('POST', '/api/feishu/app', { appId, appSecret });
    document.getElementById('feishuAppId').value = '';
    document.getElementById('feishuAppSecret').value = '';
    tipEl.textContent = '';
    await refreshFeishuStatus();
  } catch (e) {
    tipEl.hidden = false;
    tipEl.classList.add('tip-err');
    tipEl.textContent = e.message;
  }
}

async function refreshFeishuCals() {
  const btn = document.getElementById('btnFeishuRefresh');
  const listEl = document.getElementById('feishuCalList');
  btn.disabled = true;
  btn.textContent = '刷新中…';
  try {
    await apiSend('POST', '/api/feishu/refresh');
    await loadCalendars();
    await refreshFeishuStatus();
  } catch (e) {
    listEl.hidden = false;
    clear(listEl);
    listEl.appendChild(el('div', 'feishu-cal-item', '刷新失败：' + e.message));
  }
  btn.disabled = false;
  btn.textContent = '刷新日历列表';
}

/** 授权成功的跨窗口回调 */
function onFeishuAuthSuccess() {
  alert('飞书授权成功，正在加载日历列表…');
  feishuRedirectUri = null;
  refreshFeishuStatus().then(() => {
    if (calModalType === 'feishu' && !calEditing) {
      document.getElementById('calError').textContent = '';
    }
    loadFeishuTodos(true).then(render); // 新授权可能刚拿到 task:task:read，立即拉取任务
  });
}

/* -------- 渲染与保存 -------- */

function renderCalColorPicker() {
  const picker = document.getElementById('calColorPicker');
  clear(picker);
  Object.entries(COLORS).forEach(([name, color]) => {
    const s = el('span', 'color-swatch' + (calModalColor === name ? ' active' : ''));
    s.style.background = color;
    s.addEventListener('click', () => {
      calModalColor = name;
      renderCalColorPicker();
    });
    picker.appendChild(s);
  });
}

async function saveCalModal() {
  const isEdit = !!calEditing;
  const err = document.getElementById('calError');
  const name = document.getElementById('calName').value.trim();

  // 飞书：添加模式 → 批量导入勾选日历；编辑模式 → 仅更新名称/颜色
  if (calModalType === 'feishu') {
    if (isEdit) {
      if (!name) { err.textContent = '请输入日历名称'; return; }
      const btn = document.getElementById('btnCalSave');
      btn.disabled = true;
      try {
        await apiSend('PUT', '/api/calendars/' + calEditing.id, { name, color: calModalColor });
        closeCalModal();
        await Promise.all([loadCalendars(), loadRemoteEvents()]);
        render();
      } catch (ex) {
        err.textContent = ex.message;
        btn.disabled = false;
      }
      return;
    }
    // 添加模式：需要已授权 + 至少勾选一个日历
    let st = null;
    try { st = await apiGet('/api/feishu/status'); } catch (e) { /* ignore */ }
    if (!st || !st.authorized) { err.textContent = '请先完成飞书授权'; return; }
    if (!feishuPicked.size) { err.textContent = '请至少勾选一个要导入的飞书日历'; return; }
    const calIdToMeta = {};
    (st.calendars || []).forEach((c) => { calIdToMeta[c.calendarId] = c; });

    const btn = document.getElementById('btnCalSave');
    btn.disabled = true;
    err.textContent = '正在导入并同步…';
    const imported = [];
    try {
      let i = 0;
      for (const fid of feishuPicked) {
        const meta = calIdToMeta[fid] || {};
        const body = {
          type: 'feishu',
          name: meta.summary || name || '飞书日历',
          feishuCalendarId: fid,
          feishuSummary: meta.summary || '',
          feishuRole: meta.role || '',
          color: calModalColor === 'purple' ? (PALETTE[i % PALETTE.length]) : calModalColor,
        };
        // 首个导入使用用户选择颜色，其余自动轮换避免同色
        if (i > 0) body.color = PALETTE[i % PALETTE.length];
        const cal = await apiSend('POST', '/api/calendars', body);
        imported.push(cal);
        i++;
      }
      closeCalModal();
      await Promise.all([loadCalendars(), loadRemoteEvents()]);
      render();
      const failed = imported.filter((c) => c && c.lastError);
      if (failed.length) {
        alert('已导入 ' + imported.length + ' 个飞书日历，其中 ' + failed.length + ' 个同步失败：\n' +
          failed.map((c) => '「' + c.name + '」' + c.lastError).join('\n') + '\n\n可稍后在日历列表中点击 ⟳ 重试。');
      }
    } catch (ex) {
      err.textContent = ex.message || '导入失败';
      btn.disabled = false;
    }
    return;
  }

  // —— ics / caldav ——
  const url = document.getElementById('calUrl').value.trim();
  const username = document.getElementById('calUsername').value.trim();
  const password = document.getElementById('calPassword').value;

  if (!name) { err.textContent = '请输入日历名称'; return; }
  if (!url) { err.textContent = '请输入日历地址'; return; }

  const body = { name, url, type: calModalType, color: calModalColor };
  if (calModalType === 'caldav') {
    body.username = username;
    // 输入了新密码才提交；编辑模式留空 = 保留已保存密码
    if (password) body.password = password;
  } else {
    // 公开订阅：清空历史账号凭据（避免改回公开链接后仍带认证头）
    body.username = '';
    body.password = '';
  }

  const btn = document.getElementById('btnCalSave');
  btn.disabled = true;
  err.textContent = '正在连接并同步…';
  try {
    const cal = await apiSend(isEdit ? 'PUT' : 'POST', isEdit ? '/api/calendars/' + calEditing.id : '/api/calendars', body);
    closeCalModal();
    await Promise.all([loadCalendars(), loadRemoteEvents()]);
    render();
    if (cal && cal.lastError) {
      const verb = isEdit ? '已保存' : '已添加';
      alert('日历「' + cal.name + '」' + verb + '，但同步失败：\n' + cal.lastError + '\n\n可稍后在日历列表中点击 ⟳ 重试。');
    }
  } catch (ex) {
    err.textContent = ex.message || (isEdit ? '保存失败' : '添加失败');
  }
  btn.disabled = false;
}

/* ============================================================
   移动端界面
   —— 窄屏（<=760px）时自动切换：顶栏两行 + 底部标签栏 + 抽屉侧栏
      + 月视图紧凑网格（选中日议程在下方）+ 可横滑的周/日时间轴。
      功能与桌面版完全一致：查看/新建/编辑/删除日程、导入日历源、
      待办（含飞书任务）增删改、转日程、筛选与分页。
   ============================================================ */

/** 切换手机 / 桌面界面（view 变化时重绘；不改动数据） */
function applyViewportMode(on) {
  const next = !!on;
  if (state.mobile === next) { syncMobileShell(); return; }
  state.mobile = next;
  document.body.classList.toggle('is-mobile', next);
  if (!next) {
    closeDrawer();
  } else {
    // 手机界面默认先看日历，待办用底部标签栏打开
    closeDrawer();
    const panel = document.getElementById('todoPanel');
    if (panel && !panel.hidden) {
      panel.hidden = true;
      const btn = document.getElementById('btnTodoToggle');
      if (btn) btn.classList.add('btn-primary');
    }
  }
  syncMobileShell();
  render();
}

/** 同步移动端外壳状态（底部标签栏高亮 / 悬浮按钮显隐） */
function syncMobileShell() {
  const panel = document.getElementById('todoPanel');
  const todoOpen = state.mobile && !!panel && !panel.hidden;
  document.body.classList.toggle('todo-open', todoOpen);
  const drawerOpen = document.body.classList.contains('drawer-open');
  document.querySelectorAll('#mTabbar .m-tab').forEach((b) => {
    const tab = b.dataset.tab;
    const active = tab === 'todos' ? todoOpen : (tab === 'lists' ? drawerOpen : !todoOpen && !drawerOpen);
    b.classList.toggle('active', active);
  });
}

function openDrawer() {
  if (!state.mobile) return;
  const panel = document.getElementById('todoPanel');
  if (panel && !panel.hidden) panel.hidden = true; // 抽屉优先于待办整页
  document.body.classList.add('drawer-open');
  const bd = document.getElementById('mBackdrop');
  if (bd) bd.hidden = false;
  syncMobileShell();
}

function closeDrawer() {
  document.body.classList.remove('drawer-open');
  const bd = document.getElementById('mBackdrop');
  if (bd) bd.hidden = true;
  syncMobileShell();
}

/** 移动端月视图点选某天：同月只换选中（不重新请求），跨月才切换月份 */
function mobilePickDay(d) {
  const inMonth = d.getFullYear() === state.year && d.getMonth() + 1 === state.month;
  if (inMonth) {
    state.selected = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    render();
  } else {
    selectDate(d);
  }
}

/** 某天的农历描述（月视图紧凑格里只显示节气/节日，议程标题里显示完整农历） */
function lunarInfoOf(d) {
  const cells = (state.monthData && state.monthData.cells) || [];
  const c = cells.find((x) => x.year === d.getFullYear() && x.month === d.getMonth() + 1 && x.day === d.getDate());
  if (c && c.lunar) {
    let s = '农历' + c.lunar.monthCn + '月' + c.lunar.dayCn;
    if (c.lunar.jieQi) s += ' · ' + c.lunar.jieQi;
    if (c.lunar.festivals && c.lunar.festivals.length) s += ' · ' + c.lunar.festivals[0];
    return s;
  }
  const li = state.lunarMap && state.lunarMap[fmtDate(d)];
  if (li && li.lunar) return '农历' + li.lunar.monthCn + '月' + li.lunar.dayCn + (li.lunar.jieQi ? ' · ' + li.lunar.jieQi : '');
  return '';
}

/* ---------------- 月视图（紧凑网格 + 当日议程） ---------------- */

function renderMobileMonthView(area) {
  if (!state.monthData) {
    area.appendChild(el('div', 'empty-hint', '加载中…'));
    return;
  }
  const view = el('div', 'm-month');

  const head = el('div', 'm-week-head');
  WEEKDAY_CN.forEach((w, i) => head.appendChild(el('span', i === 0 || i === 6 ? 'we' : '', w)));
  view.appendChild(head);

  const grid = el('div', 'm-grid');
  const cells = state.monthData.cells;
  grid.style.gridTemplateRows = 'repeat(' + Math.ceil(cells.length / 7) + ', minmax(40px, 1fr))';
  cells.forEach((c) => grid.appendChild(buildMobileCell(c)));
  view.appendChild(grid);

  view.appendChild(buildMobileAgenda());
  area.appendChild(view);
}

function buildMobileCell(c) {
  const d = new Date(c.year, c.month - 1, c.day);
  const cell = el('div', 'm-cell');
  if (!c.inMonth) cell.classList.add('out');
  if (c.isToday) cell.classList.add('today');
  if (isSameDay(d, state.selected)) cell.classList.add('sel');
  cell.appendChild(el('span', 'm-num', String(c.day)));

  const L = c.lunar || {};
  let sub = '';
  let subCls = 'm-sub';
  if (L.jieQi) { sub = L.jieQi; subCls += ' jieqi'; }
  else if (L.festivals && L.festivals.length) { sub = L.festivals[0]; subCls += ' fest'; }
  else if (L.monthCn === '正' && L.dayCn === '初一') { sub = '春节'; subCls += ' fest'; }
  if (sub) cell.appendChild(el('span', subCls, sub));

  const evs = eventsOfDay(d);
  if (evs.length) {
    const dots = el('span', 'm-dots');
    const cols = [];
    evs.forEach((ev) => { const col = evColor(ev); if (cols.indexOf(col) < 0) cols.push(col); });
    cols.slice(0, 3).forEach((col) => {
      const dot = el('span', 'm-dot');
      dot.style.background = col;
      dots.appendChild(dot);
    });
    cell.appendChild(dots);
  }
  cell.title = evs.length ? evs.length + ' 个日程' : '';
  cell.addEventListener('click', () => mobilePickDay(d));
  return cell;
}

function buildMobileAgenda() {
  const box = el('div', 'm-agenda');
  // state.selected 可能带有当前时分，eventsOfDay 需要当天零点（否则当天的定时日程会被判为已结束）
  const d = new Date(state.selected.getFullYear(), state.selected.getMonth(), state.selected.getDate());

  const head = el('div', 'm-ag-head');
  const left = el('div', 'm-ag-left');
  left.appendChild(el('span', 'm-ag-date', (d.getMonth() + 1) + '月' + d.getDate() + '日'));
  left.appendChild(el('span', 'm-ag-wd', WEEKDAY_FULL[d.getDay()] + (isSameDay(d, state.today) ? ' · 今天' : '')));
  const lunar = lunarInfoOf(d);
  if (lunar) left.appendChild(el('span', 'm-ag-lunar', lunar));
  head.appendChild(left);

  const addBtn = el('button', 'm-ag-add');
  addBtn.type = 'button';
  addBtn.title = '在这一天新建日程';
  addBtn.appendChild(icon('M8 3.4v9.2M3.4 8h9.2', 15));
  addBtn.addEventListener('click', () => openEditor('create', d));
  head.appendChild(addBtn);
  box.appendChild(head);

  const evs = eventsOfDay(d).slice().sort((a, b) => {
    if (!!a.allDay !== !!b.allDay) return a.allDay ? -1 : 1;
    const as = a.allDay ? '' : String(a.start);
    const bs = b.allDay ? '' : String(b.start);
    if (as !== bs) return as < bs ? -1 : 1;
    return String(a.title || '').localeCompare(String(b.title || ''));
  });

  const list = el('div', 'm-ag-list');
  if (!evs.length) {
    const empty = el('div', 'm-ag-empty');
    empty.appendChild(el('div', 't', '这天没有日程'));
    empty.appendChild(el('div', 's', '点右上角 ＋ 或右下角按钮新建'));
    list.appendChild(empty);
  } else {
    evs.forEach((ev) => list.appendChild(buildAgendaRow(ev)));
  }
  box.appendChild(list);
  return box;
}

function buildAgendaRow(ev) {
  const row = el('div', 'm-ag-ev');
  const bar = el('span', 'm-ag-bar');
  bar.style.background = evColor(ev);
  row.appendChild(bar);

  const main = el('div', 'm-ag-main');
  main.appendChild(el('div', 'm-ag-title', ev.title));
  const meta = el('div', 'm-ag-meta');
  meta.appendChild(el('span', '', ev.allDay ? '全天' : (fmtTime(ev.start) + ' – ' + fmtTime(ev.end))));
  if (ev.remote) {
    let calName = ev.calendarName || '订阅日历';
    if (isRecurringInstance(ev)) calName += ' · 重复';
    meta.appendChild(el('span', 'm-ag-cal', calName));
  }
  main.appendChild(meta);
  row.appendChild(main);

  row.addEventListener('click', () => openEvent(ev));
  return row;
}

/* ---------------- 周 / 日视图（可横滑时间轴） ---------------- */

const M_TL_COLW = 88;  // 移动端每周列的宽度（周视图横向滚动）
const M_TL_GUT = 42;   // 左侧时间刻度宽

function renderMobileTimeline(area) {
  const isWeek = state.view === 'week';
  const start = isWeek
    ? startOfWeek(state.selected)
    : new Date(state.selected.getFullYear(), state.selected.getMonth(), state.selected.getDate());
  const days = [];
  for (let i = 0; i < (isWeek ? 7 : 1); i++) days.push(addDays(start, i));

  const view = el('div', 'm-timeline');
  const scroller = el('div', 'm-tl-scroll');
  const inner = el('div', 'm-tl-inner');
  if (isWeek) inner.style.width = (M_TL_GUT + days.length * M_TL_COLW) + 'px';

  /* 表头：星期 + 日期 + 农历 */
  const head = el('div', 'm-tl-head');
  const corner = el('div', 'm-tl-corner');
  corner.style.width = M_TL_GUT + 'px';
  head.appendChild(corner);
  days.forEach((d) => {
    const col = el('div', 'm-tl-dh');
    if (isWeek) col.style.flex = '0 0 ' + M_TL_COLW + 'px';
    if (d.getDay() === 0 || d.getDay() === 6) col.classList.add('we');
    if (isSameDay(d, state.today)) col.classList.add('today');
    if (isSameDay(d, state.selected)) col.classList.add('sel');
    col.appendChild(el('div', 'wd', WEEKDAY_CN[d.getDay()]));
    col.appendChild(el('div', 'dd', String(d.getDate())));
    const li = state.lunarMap && state.lunarMap[fmtDate(d)];
    if (li) col.appendChild(el('div', 'lu', li.lunar.jieQi || (li.lunar.monthCn + '月' + li.lunar.dayCn)));
    if (isWeek) {
      col.title = '查看 ' + (d.getMonth() + 1) + '月' + d.getDate() + '日 的日视图';
      col.addEventListener('click', () => {
        state.selected = new Date(d.getFullYear(), d.getMonth(), d.getDate());
        state.view = 'day';
        refreshAll();
      });
    }
    head.appendChild(col);
  });
  inner.appendChild(head);

  /* 全天日程行 */
  const adr = el('div', 'm-tl-adrow');
  const adLabel = el('div', 'm-tl-adlabel', '全天');
  adLabel.style.width = M_TL_GUT + 'px';
  adr.appendChild(adLabel);
  let adCount = 0;
  days.forEach((d) => {
    const col = el('div', 'm-tl-adcol');
    if (isWeek) col.style.flex = '0 0 ' + M_TL_COLW + 'px';
    eventsOfDay(d).filter((ev) => ev.allDay).forEach((ev) => { col.appendChild(buildEventPill(ev)); adCount += 1; });
    if (col.childElementCount === 0) col.addEventListener('dblclick', () => openEditor('create', d));
    bindDayCellDrop(col, d);
    adr.appendChild(col);
  });
  if (!adCount) adr.style.display = 'none'; // 没有全天日程时不再占一行
  inner.appendChild(adr);

  /* 时间网格 */
  const body = el('div', 'm-tl-body');
  body.style.height = (24 * HOUR_H) + 'px';

  const gutter = el('div', 'm-tl-gutter');
  gutter.style.width = M_TL_GUT + 'px';
  for (let h = 0; h < 24; h++) {
    const label = el('div', 'time-label', h === 0 ? '0时' : pad2(h) + ':00');
    label.style.top = (h * HOUR_H) + 'px';
    gutter.appendChild(label);
  }
  body.appendChild(gutter);

  const cols = el('div', 'm-tl-cols');
  if (isWeek) {
    cols.style.flex = '0 0 auto';
    cols.style.width = (days.length * M_TL_COLW) + 'px';
  }
  days.forEach((d) => {
    const col = el('div', 'm-tl-col');
    if (isWeek) col.style.flex = '0 0 ' + M_TL_COLW + 'px';
    if (d.getDay() === 0 || d.getDay() === 6) col.classList.add('weekend');
    if (isSameDay(d, state.today)) col.classList.add('today-col');
    eventsOfDay(d).filter((ev) => !ev.allDay).forEach((ev) => {
      const block = buildEvBlock(ev, d);
      if (block) col.appendChild(block);
    });
    // 双击空白处按纵向位置新建定时日程
    col.addEventListener('dblclick', (e) => {
      const rect = col.getBoundingClientRect();
      let mins = Math.floor((e.clientY - rect.top) / HOUR_H * 60);
      mins = Math.max(0, Math.min(23 * 60 + 30, Math.round(mins / 5) * 5));
      openEditor('create', new Date(d.getFullYear(), d.getMonth(), d.getDate()), mins);
    });
    bindTimeColDrop(col, d);
    cols.appendChild(col);
  });
  body.appendChild(cols);
  inner.appendChild(body);

  /* 当前时间线 */
  const now = new Date();
  if (days.some((dd) => isSameDay(dd, now))) {
    const nl = el('div', 'm-now-line');
    nl.style.top = ((now.getHours() * 60 + now.getMinutes()) / 60 * HOUR_H) + 'px';
    cols.appendChild(nl);
  }

  scroller.appendChild(inner);
  view.appendChild(scroller);
  area.appendChild(view);

  // 滚动位置：首次进来定位到 7:00（8:00 刻度线正好落在表头下方），之后重绘保持不变
  const key = isWeek ? 'week' : 'day';
  const saved = state.tlScroll[key];
  requestAnimationFrame(() => {
    scroller.scrollTop = saved ? saved.top : 7 * HOUR_H;
    scroller.scrollLeft = saved ? saved.left : 0;
  });
  scroller.addEventListener('scroll', () => {
    state.tlScroll[key] = { top: scroller.scrollTop, left: scroller.scrollLeft };
  });
  return view;
}

/** 全天日程的小胶囊（月/周共用） */
function buildEventPill(ev) {
  let cls = 'ev-pill' + (ev.remote ? ' remote' : '');
  if (isRecurringInstance(ev)) cls += ' recur';
  else if (isFeishuEvent(ev)) cls += ' writable-remote';
  const pill = el('div', cls, ev.title);
  pill.style.background = evColor(ev);
  const tipRemote = ev.remote
    ? isFeishuEvent(ev)
      ? (isRecurringInstance(ev) ? '（' + ev.calendarName + '·重复系列，可编辑整体系列）' : '（' + ev.calendarName + '，可编辑/拖拽）')
      : '（' + ev.calendarName + '，只读订阅）'
    : '';
  pill.title = ev.title + tipRemote;
  pill.addEventListener('click', (e) => {
    e.stopPropagation();
    openEvent(ev);
  });
  setupDragSource(pill, ev);
  return pill;
}

/* ---------------- 初始化 ---------------- */

function bindEvents() {
  document.getElementById('btnToday').addEventListener('click', () => {
    state.selected = new Date();
    state.year = state.selected.getFullYear();
    state.month = state.selected.getMonth() + 1;
    refreshAll();
  });

  document.getElementById('btnPrev').addEventListener('click', () => navigate(-1));
  document.getElementById('btnNext').addEventListener('click', () => navigate(1));

  document.querySelectorAll('#viewSwitcher button').forEach((b) => {
    b.addEventListener('click', () => {
      state.view = b.dataset.view;
      refreshAll();
    });
  });

  document.getElementById('btnCreate').addEventListener('click', () => {
    openEditor('create', state.selected);
  });

  // 右侧待办栏
  document.getElementById('btnTodoToggle').addEventListener('click', toggleTodoPanel);
  document.getElementById('btnTodoCollapse').addEventListener('click', () => applyTodoVisibility(false, true));
  document.getElementById('btnFeishuTaskRefresh').addEventListener('click', refreshFeishuTodos);
  document.getElementById('btnTodoAdd').addEventListener('click', () => todoAdd(false));
  document.getElementById('btnTodoAddFeishu').addEventListener('click', () => todoAdd(true));
  document.getElementById('todoInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') todoAdd(false);
  });
  document.querySelectorAll('#todoFilters button').forEach((b) => {
    b.addEventListener('click', () => {
      state.todoFilter = b.dataset.filter;
      state.todoPage = 1;
      state.todoEditId = null;
      render();
    });
  });
  document.querySelectorAll('#todoSourceFilters button').forEach((b) => {
    b.addEventListener('click', () => {
      state.todoSource = b.dataset.source;
      state.todoPage = 1;
      state.todoEditId = null;
      render();
    });
  });
  document.getElementById('btnTodoPrev').addEventListener('click', () => {
    if (state.todoPage > 1) { state.todoPage -= 1; render(); }
  });
  document.getElementById('btnTodoNext').addEventListener('click', () => {
    state.todoPage += 1;
    render();
  });

  // ——— 移动端外壳：抽屉 / 底部标签栏 / 悬浮新建 ———
  const mMenu = document.getElementById('btnMenu');
  if (mMenu) mMenu.addEventListener('click', openDrawer);
  const mBackdrop = document.getElementById('mBackdrop');
  if (mBackdrop) mBackdrop.addEventListener('click', closeDrawer);
  const mDrawerClose = document.getElementById('btnDrawerClose');
  if (mDrawerClose) mDrawerClose.addEventListener('click', closeDrawer);
  document.querySelectorAll('#mTabbar .m-tab').forEach((b) => {
    b.addEventListener('click', () => {
      const tab = b.dataset.tab;
      if (tab === 'todos') {
        closeDrawer();
        applyTodoVisibility(true, false);
      } else if (tab === 'lists') {
        const panel = document.getElementById('todoPanel');
        if (panel && !panel.hidden) panel.hidden = true;
        openDrawer();
      } else {
        closeDrawer();
        applyTodoVisibility(false, false);
      }
    });
  });
  const mFab = document.getElementById('mFab');
  if (mFab) mFab.addEventListener('click', () => openEditor('create', state.selected));

  // 添加日历源（CalDAV / ICS / 飞书）——必须箭头包装，避免把 MouseEvent 当成 cal（否则误入编辑模式）
  document.getElementById('btnAddList').addEventListener('click', () => openCalModal());
  document.getElementById('btnCalModalClose').addEventListener('click', closeCalModal);
  document.getElementById('btnCalCancel').addEventListener('click', closeCalModal);
  document.getElementById('btnCalSave').addEventListener('click', saveCalModal);
  document.querySelectorAll('#calTypeSwitcher button').forEach((b) => {
    b.addEventListener('click', () => setCalType(b.dataset.type));
  });
  document.getElementById('calModalMask').addEventListener('click', (e) => {
    if (e.target.id === 'calModalMask') closeCalModal();
  });
  document.getElementById('calModalMask').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeCalModal();
  });

  // 飞书授权面板
  document.getElementById('btnFeishuAuthorize').addEventListener('click', authorizeFeishu);
  document.getElementById('btnFeishuTokenEdit').addEventListener('click', () => {
    const form = document.getElementById('feishuTokenForm');
    form.hidden = !form.hidden;
    if (!form.hidden) document.getElementById('feishuAccessToken').focus();
  });
  document.getElementById('btnFeishuSaveToken').addEventListener('click', saveFeishuToken);
  document.getElementById('btnFeishuClearToken').addEventListener('click', clearFeishuToken);
  document.getElementById('btnFeishuSaveApp').addEventListener('click', saveFeishuApp);
  document.getElementById('btnFeishuRefresh').addEventListener('click', refreshFeishuCals);
  // 飞书授权窗口成功回调（window.opener.postMessage）
  window.addEventListener('message', (e) => {
    if (e.data && typeof e.data === 'object' && e.data.type === 'feishu-oauth-success') {
      onFeishuAuthSuccess();
    }
  });

  document.getElementById('btnModalClose').addEventListener('click', closeEditor);
  document.getElementById('btnCancel').addEventListener('click', closeEditor);
  document.getElementById('btnSave').addEventListener('click', saveEditor);
  document.getElementById('btnDelete').addEventListener('click', deleteEvent);

  const sw = document.getElementById('evAllDay');
  sw.addEventListener('click', () => {
    sw.classList.toggle('on');
    syncTimeVisibility();
  });

  document.getElementById('modalMask').addEventListener('click', (e) => {
    // 双击日程时第二次 click 会落在刚弹出的遮罩上；宽限期内忽略，避免弹窗刚打开就被关掉
    if (e.target.id === 'modalMask' && Date.now() > modalGuardUntil) closeEditor();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeEditor(); closeDrawer(); closeMorePop(); }
  });

  // 滚动/改窗口尺寸后让面板跟随锚点（面板自身滚动要放行，否则一滚就关）
  window.addEventListener('scroll', (e) => {
    if (morePopEl && e.target instanceof Node && morePopEl.contains(e.target)) return;
    followMorePop();
  }, true);
  window.addEventListener('resize', followMorePop);
}

async function init() {
  bindEvents();
  // 选中日统一为当天零点（带时分会让 eventsOfDay 误判当天的定时日程已结束）
  state.selected = new Date(state.selected.getFullYear(), state.selected.getMonth(), state.selected.getDate());
  // 小屏 → 手机界面；窗口尺寸跨过断点时自动切换（平板横竖屏、桌面缩窗都会触发）
  applyViewportMode(mobileQuery.matches);
  const onViewportChange = (e) => applyViewportMode(e.matches);
  if (mobileQuery.addEventListener) mobileQuery.addEventListener('change', onViewportChange);
  else if (mobileQuery.addListener) mobileQuery.addListener(onViewportChange);

  // 手机界面默认先看日历（待办用底部标签栏打开），桌面沿用上次的显示状态
  const wantTodo = state.mobile ? false : (localStorage.getItem('fnCalTodoVisible') !== '0');
  applyTodoVisibility(wantTodo, false);
  await loadCalendars();
  await refreshAll();
  backgroundSync();
}

init();
