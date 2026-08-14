'use strict';
/* HD2 悬浮窗逻辑：列表渲染、选择高亮、执行动画 */

const api = window.nativeApi;
const $ = (id) => document.getElementById(id);

const SEQ_CHAR_TO_ARROW = { W: 'Up', S: 'Down', A: 'Left', D: 'Right' };

let db = [];
let icons = {};
let bindings = [];
let hotkeys = [];
let selected = 0;
let runningSlot = -1;
let runningSeq = [];
let runningStep = -1;
let collapsed = false; // 折叠为仅标题条
let locked = false;   // 锁定：完全穿透鼠标（主进程 setIgnoreMouseEvents）
let throwKey = '';    // 投掷键（config.game.throwKey 缓存，执行动画尾部显示）

// 窗口高度跟随内容自适应（避免透明窗口留白区拦截鼠标）
function syncWindowSize() {
  const shell = $('shell');
  // 临时解除 max-height 钳制再测量：窗口缩小后 100vh 变小会把 shell 钳制在视口内，
  // 直接测量得到的是钳制高度（≈当前窗口高），与视口差值 < 4 导致不上报，窗口永远长不大
  shell.style.maxHeight = 'none';
  const h = Math.ceil(shell.getBoundingClientRect().height + 12); // 上下 margin 6px*2
  shell.style.maxHeight = '';
  // 与当前视口高度比较（真值）：外部（主界面设置）改尺寸后 lastHeight 缓存会陈旧，
  // 若内容恰好回到旧值会被 4px 阈值吞掉上报；innerHeight 天然免疫外部改尺寸
  if (Math.abs(h - window.innerHeight) > 4) {
    api.overlayResize(h);
  }
}

// escapeHtml / formatKeyName 由共享脚本 renderer/keyfmt.js 提供（主界面与悬浮窗共用）

// 触发键显示：组合键递归展开；单个键名由共享脚本 renderer/keyfmt.js 的 formatKeyName 统一格式化
// （与主界面共用同一份表，单一来源）
function fmtKey(name) {
  if (!name) return '';
  if (name.includes('+')) return name.split('+').map(fmtKey).join('+'); // 组合键 Ctrl+1
  return formatKeyName(name) || '';
}

// 锁定透明度（主界面设置，锁定穿透时生效）
function applyLockedOpacity(cfg) {
  const v = (cfg && cfg.overlay && cfg.overlay.lockedOpacity) ?? 50;
  document.body.style.setProperty('--locked-opacity', String(v / 100));
}

function entryById(id) {
  return db.find((e) => e.id === id) || null;
}

function render() {
  const list = $('list-container');
  list.innerHTML = '';
  bindings.forEach((b, i) => {
    if (!b || !b.stratagemId) return;
    const entry = entryById(b.stratagemId);
    if (!entry) return;
    const isRunning = runningSlot === i;
    const item = document.createElement('div');
    item.className = `stratagem-item${i === selected ? ' selected' : ''}${isRunning ? ' running' : ''}`;
    item.innerHTML = `
      <img class="icon" src="${icons[entry.icon] || ''}" alt="">
      <div class="info">
        <div class="name">${escapeHtml(entry.name.zh)}</div>
        <div class="hotkey">${escapeHtml(fmtKey(hotkeys[i]))}</div>
      </div>
      <div class="seq-mini">${entry.seq
        .map((ch, k) => `<img src="${icons[`${SEQ_CHAR_TO_ARROW[ch]}.svg`] || ''}" class="${isRunning && k <= runningStep ? 'on' : ''}">`)
        .join('')}</div>`;
    item.addEventListener('click', () => api.overlaySelect(i));
    list.appendChild(item);
  });
  syncWindowSize();
}

function showSeq(entry, index) {
  if (!entry) return;
  $('seq-view').hidden = false;
  $('seq-name').textContent = entry.name.zh;
  // 方向序列图标 + 投掷键标记（投掷步 index = seq.length 时点亮）
  $('seq-arrows').innerHTML = entry.seq
    .map((ch, k) => `<img src="${icons[`${SEQ_CHAR_TO_ARROW[ch]}.svg`] || ''}" class="${k <= index ? 'on' : ''}">`)
    .join('')
    + (throwKey ? `<span class="seq-throw${index >= entry.seq.length ? ' on' : ''}">${escapeHtml(fmtKey(throwKey))}</span>` : '');
  syncWindowSize();
}

function hideSeq() {
  $('seq-view').hidden = true;
  syncWindowSize();
}

function bindEvents() {
  $('btn-close').addEventListener('click', () => api.overlayHide());
  $('btn-collapse').addEventListener('click', (e) => {
    collapsed = !collapsed;
    document.body.classList.toggle('collapsed', collapsed);
    e.target.textContent = collapsed ? '▸' : '▾';
    syncWindowSize();
  });
  $('btn-lock').addEventListener('click', (e) => {
    // 锁定 = 主进程 setIgnoreMouseEvents(true, {forward})：完全屏蔽鼠标接触
    locked = !locked;
    document.body.classList.toggle('locked', locked);
    e.target.classList.toggle('active', locked);
    api.overlaySetLocked(locked);
  });

  api.on('overlay-updated', (p) => {
    bindings = p.bindings || [];
    hotkeys = p.hotkeys || [];
    selected = p.selected ?? 0;
    // 主进程锁定状态同步（如接触键临时解除穿透后恢复锁定）
    if (typeof p.locked === 'boolean' && p.locked !== locked) {
      locked = p.locked;
      document.body.classList.toggle('locked', locked);
      $('btn-lock').classList.toggle('active', locked);
    }
    runningSlot = -1;
    render();
    hideSeq();
  });
  api.on('macro-step', (p) => {
    runningSlot = p.slotIndex;
    runningStep = p.index;
    const entry = entryById(bindings[p.slotIndex]?.stratagemId);
    showSeq(entry, p.index);
    render();
  });
  api.on('macro-end', () => {
    runningSlot = -1;
    runningStep = -1;
    render();
    hideSeq();
  });
  api.on('config-changed', (p) => {
    // 槽位结构变化时兜底刷新
    if (p.config && p.config.bindings) {
      bindings = p.config.bindings;
      // 滚轮选择开关：关闭时不显示白色高亮选择框（只显示战备）
      document.body.classList.toggle('no-select', !(p.config.overlay && p.config.overlay.wheelSelect));
      applyLockedOpacity(p.config);
      throwKey = (p.config.game && p.config.game.throwKey) || '';
      render();
    }
  });
}

async function init() {
  const [st, ic] = await Promise.all([api.getState(), api.getIcons()]);
  db = st.db;
  icons = ic;
  bindings = st.config.bindings || [];
  throwKey = (st.config.game && st.config.game.throwKey) || '';
  document.body.classList.toggle('no-select', !(st.config.overlay && st.config.overlay.wheelSelect));
  applyLockedOpacity(st.config);
  selected = 0;
  bindEvents();
  render();
  syncWindowSize();
}

init().catch((err) => console.error('[overlay] 初始化失败:', err));
