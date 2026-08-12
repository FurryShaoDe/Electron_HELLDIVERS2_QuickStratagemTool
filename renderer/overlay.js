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
let lastHeight = 0;

// 窗口高度跟随内容自适应（避免透明窗口留白区拦截鼠标）
function syncWindowSize() {
  const shell = $('shell');
  const h = Math.ceil(shell.getBoundingClientRect().height + 12); // 上下 margin 6px*2
  if (Math.abs(h - lastHeight) > 4) {
    lastHeight = h;
    api.overlayResize(h);
  }
}

function fmtKey(name) {
  if (!name) return '';
  if (name.includes('+')) return name.split('+').map(fmtKey).join('+'); // 组合键 Ctrl+1
  const pretty = {
    ControlLeft: 'Ctrl', ShiftLeft: 'Shift', AltLeft: 'Alt', MetaLeft: 'Win',
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
    MouseMiddle: '中键', MouseSide1: '侧键1', MouseSide2: '侧键2',
    WheelUp: '滚轮上', WheelDown: '滚轮下', Space: '空格', Enter: '回车',
  };
  if (pretty[name]) return pretty[name];
  if (/^Key[A-Z]$/.test(name)) return name.slice(3);
  if (/^F\d+$/.test(name)) return name;
  return name || '';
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
        <div class="name">${entry.name.zh}</div>
        <div class="hotkey">${fmtKey(hotkeys[i])}</div>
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
  $('seq-arrows').innerHTML = entry.seq
    .map((ch, k) => `<img src="${icons[`${SEQ_CHAR_TO_ARROW[ch]}.svg`] || ''}" class="${k <= index ? 'on' : ''}">`)
    .join('');
  syncWindowSize();
}

function hideSeq() {
  $('seq-view').hidden = true;
  syncWindowSize();
}

function bindEvents() {
  $('btn-close').addEventListener('click', () => api.overlayHide());
  $('btn-lock').addEventListener('click', (e) => {
    const locked = document.body.classList.toggle('locked');
    e.target.classList.toggle('active', locked);
  });

  api.on('overlay-updated', (p) => {
    bindings = p.bindings || [];
    hotkeys = p.hotkeys || [];
    selected = p.selected ?? 0;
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
      render();
    }
  });
}

async function init() {
  const [st, ic] = await Promise.all([api.getState(), api.getIcons()]);
  db = st.db;
  icons = ic;
  bindings = st.config.bindings || [];
  selected = st.overlayVisible ? 0 : 0;
  bindEvents();
  render();
  syncWindowSize();
}

init().catch((err) => console.error('[overlay] 初始化失败:', err));
