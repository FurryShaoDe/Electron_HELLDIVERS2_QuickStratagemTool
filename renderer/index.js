'use strict';
/* HD2 快速战备工具 - 主界面逻辑 */

const api = window.nativeApi;
const $ = (id) => document.getElementById(id);

const GROUP_LABELS = {
  support: '支援武器', orbital: '轨道攻击', eagle: '飞鹰攻击',
  emplacement: '部署', sentry: '哨戒炮', backpack: '背包',
  vehicle: '载具', mission: '任务',
};
const SEQ_CHAR_TO_ARROW = { W: 'Up', S: 'Down', A: 'Left', D: 'Right' };

let state = null;   // { config, db, syncInfo, version, overlayVisible }
let icons = {};     // name -> data URL
let selectedSlot = -1;
let runningSlot = -1;
let runningSeq = [];
let runningStep = -1;

// ---------- 工具 ----------
function fmtKey(name) {
  const pretty = {
    ControlLeft: 'Ctrl', ControlRight: '右Ctrl', ShiftLeft: 'Shift', ShiftRight: '右Shift',
    AltLeft: 'Alt', AltRight: '右Alt', MetaLeft: 'Win', MetaRight: '右Win',
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
    Escape: 'Esc', Space: '空格', Enter: '回车', Tab: 'Tab', CapsLock: 'CapsLock',
    Backspace: '退格', Delete: 'Del', Insert: 'Ins', ContextMenu: '菜单键',
    MouseMiddle: '中键', MouseSide1: '侧键1', MouseSide2: '侧键2',
    WheelUp: '滚轮上', WheelDown: '滚轮下', PageUp: 'PgUp', PageDown: 'PgDn',
  };
  if (pretty[name]) return pretty[name];
  if (/^Key[A-Z]$/.test(name)) return name.slice(3);
  if (/^Digit\d$/.test(name)) return name.slice(5);
  if (/^Numpad\d$/.test(name)) return `小键盘${name.slice(6)}`;
  return name || '未绑定';
}

function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.hidden = true; }, 2200);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- 模态框（Electron 渲染进程不支持原生 prompt/confirm） ----------
let modalOk = null;
function showModal({ title, message = '', input = false, defaultValue = '', okText = '确认', onOk }) {
  $('modal-title').textContent = title;
  $('modal-msg').textContent = message;
  const inp = $('modal-input');
  inp.hidden = !input;
  inp.value = defaultValue;
  $('modal-ok').textContent = okText;
  modalOk = onOk;
  $('modal-mask').hidden = false;
  if (input) setTimeout(() => inp.focus(), 0);
}
function hideModal() {
  $('modal-mask').hidden = true;
  modalOk = null;
}

function entryById(id) {
  return state.db.find((e) => e.id === id) || null;
}

// ---------- 战备库 ----------
function renderLibrary() {
  const kw = $('search-input').value.trim().toLowerCase();
  const groups = {};
  for (const e of state.db) {
    if (kw) {
      const hay = `${e.name.zh} ${e.name.en} ${(e.aliases || []).join(' ')}`.toLowerCase();
      if (!hay.includes(kw)) continue;
    }
    (groups[e.grp] = groups[e.grp] || []).push(e);
  }
  const box = $('lib-groups');
  box.innerHTML = '';
  for (const [grp, list] of Object.entries(groups)) {
    const title = document.createElement('div');
    title.className = 'lib-group-title';
    title.textContent = `${GROUP_LABELS[grp] || grp}（${list.length}）`;
    box.appendChild(title);
    for (const e of list) {
      const item = document.createElement('div');
      item.className = 'lib-item';
      item.innerHTML = `
        <img src="${icons[e.icon] || ''}" alt="">
        <span class="name">${e.name.zh}</span>
        <span class="seq-preview">${e.seq.join('')}</span>`;
      item.title = `${e.name.en}\n序列: ${e.seq.join(' → ')}`;
      item.addEventListener('click', () => addToLoadout(e.id));
      box.appendChild(item);
    }
  }
  $('lib-count').textContent = state.db.length;
}

// ---------- LOADOUT ----------
function addToLoadout(stratagemId) {
  if (state.db.some((e) => e.id === stratagemId && state.config.bindings.some((b) => b && b.stratagemId === e.id))) {
    toast('该战备已在列表中');
    return;
  }
  const idx = state.config.bindings.findIndex((b) => !b);
  if (idx < 0) { toast('槽位已满'); return; }
  const bindings = [...state.config.bindings];
  bindings[idx] = { stratagemId, hotkey: null };
  applyConfig({ bindings });
  selectedSlot = idx;
  renderAll();
  toast(`已加入槽位 ${idx + 1}，请绑定触发键`);
}

function removeFromLoadout(idx) {
  const bindings = [...state.config.bindings];
  bindings[idx] = null;
  if (selectedSlot === idx) selectedSlot = -1;
  applyConfig({ bindings });
  renderAll();
}

function moveBinding(from, to) {
  if (from === to) return;
  const bindings = [...state.config.bindings];
  const [item] = bindings.splice(from, 1);
  bindings.splice(to, 0, item);
  selectedSlot = to;
  applyConfig({ bindings });
  renderAll();
}

function renderSlots() {
  const list = $('slot-list');
  list.innerHTML = '';
  state.config.bindings.forEach((b, i) => {
    const entry = b && b.stratagemId ? entryById(b.stratagemId) : null;
    // 重复触发键标记（⚠ 提示用户，不阻止使用）
    const dup = !!b && !!b.hotkey && state.config.bindings.some((o, j) => j !== i && o && o.hotkey === b.hotkey);
    const slot = document.createElement('div');
    slot.className = `slot${entry ? '' : ' empty'}${selectedSlot === i ? ' selected' : ''}${runningSlot === i ? ' running' : ''}`;
    slot.dataset.idx = i;
    if (!entry) {
      slot.innerHTML = `<span class="slot-idx">${i + 1}</span>+`;
      slot.addEventListener('click', () => { selectedSlot = i; renderAll(); });
      list.appendChild(slot);
      return;
    }
    const seqIcons = runningSlot === i
      ? runningSeq.map((ch, k) => `<img src="${icons[`${SEQ_CHAR_TO_ARROW[ch]}.svg`] || ''}" style="opacity:${k <= runningStep ? 1 : 0.35}">`).join('')
      : '';
    slot.innerHTML = `
      <span class="slot-idx">${i + 1}</span>
      <div class="slot-head">
        <img src="${icons[entry.icon] || ''}" alt="">
        <span class="slot-name">${entry.name.zh}</span>
      </div>
      ${runningSlot === i ? `<div class="seq-mini">${seqIcons}</div>` : `<div class="slot-hotkey${dup ? ' dup' : ''}">${fmtKey(b.hotkey)}${dup ? ' ⚠' : ''}</div>`}
      <div class="slot-actions">
        <button class="danger" data-act="remove" title="移除">移除</button>
      </div>`;
    slot.draggable = true;
    slot.addEventListener('click', (ev) => {
      if (ev.target.dataset.act === 'remove') { removeFromLoadout(i); return; }
      selectedSlot = i;
      renderAll();
    });
    slot.addEventListener('dragstart', (ev) => { ev.dataTransfer.setData('text/plain', String(i)); slot.style.opacity = '0.5'; });
    slot.addEventListener('dragend', () => { slot.style.opacity = ''; });
    slot.addEventListener('dragover', (ev) => { ev.preventDefault(); slot.style.borderColor = 'var(--yellow)'; });
    slot.addEventListener('dragleave', () => { slot.style.borderColor = ''; });
    slot.addEventListener('drop', (ev) => {
      ev.preventDefault();
      slot.style.borderColor = '';
      const from = Number(ev.dataTransfer.getData('text/plain'));
      if (!Number.isNaN(from) && from !== i) moveBinding(from, i);
    });
    list.appendChild(slot);
  });
  const filled = state.config.bindings.filter((b) => b && b.stratagemId).length;
  $('slot-info').textContent = `${filled}/${state.config.bindings.length}`;
}

// ---------- 详情面板 ----------
function renderDetail() {
  const b = state.config.bindings[selectedSlot];
  const entry = b && b.stratagemId ? entryById(b.stratagemId) : null;
  $('detail-empty').hidden = !!entry;
  $('detail-body').hidden = !entry;
  if (!entry) return;

  $('detail-icon').src = icons[entry.icon] || '';
  $('detail-name').textContent = entry.name.zh;
  $('detail-en').textContent = entry.name.en;
  $('detail-seq').innerHTML = entry.seq
    .map((ch) => `<img src="${icons[`${SEQ_CHAR_TO_ARROW[ch]}.svg`] || ''}" alt="${ch}">`)
    .join('');
  $('btn-bind').textContent = b.hotkey ? `已绑定 ${fmtKey(b.hotkey)}` : '点击绑定';
  $('btn-bind').classList.toggle('binding', recording);
}

// ---------- 设置面板 ----------
const KEY_OPTIONS = [
  'KeyA','KeyB','KeyC','KeyD','KeyE','KeyF','KeyG','KeyH','KeyI','KeyJ','KeyK','KeyL','KeyM',
  'KeyN','KeyO','KeyP','KeyQ','KeyR','KeyS','KeyT','KeyU','KeyV','KeyW','KeyX','KeyY','KeyZ',
  'Digit1','Digit2','Digit3','Digit4','Digit5','Digit6','Digit7','Digit8','Digit9','Digit0',
  'F1','F2','F3','F4','F5','F6','F7','F8','F9','F10','F11','F12',
  'ControlLeft','ControlRight','ShiftLeft','ShiftRight','AltLeft','AltRight','MetaLeft','MetaRight',
  'ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space','Enter','Tab','CapsLock','Escape',
  'Backquote','Minus','Equal','BracketLeft','BracketRight','Backslash','Semicolon','Quote',
  'Comma','Period','Slash','PageUp','PageDown','Home','End','Insert','Delete',
  'MouseMiddle','MouseSide1','MouseSide2',
];
const EXEC_OPTIONS = ['MouseMiddle', 'MouseSide1', 'MouseSide2', 'Space', 'Enter', 'KeyF', 'KeyG'];

function fillSelect(el, options, value) {
  el.innerHTML = options.map((k) => `<option value="${k}">${fmtKey(k)}</option>`).join('');
  el.value = value;
}

function renderSettings() {
  const g = state.config.game;
  const ov = state.config.overlay;
  fillSelect($('set-menuKey'), KEY_OPTIONS, g.menuKey);
  $('set-menuMode').value = g.menuMode;
  fillSelect($('set-upKey'), KEY_OPTIONS, g.upKey);
  fillSelect($('set-downKey'), KEY_OPTIONS, g.downKey);
  fillSelect($('set-leftKey'), KEY_OPTIONS, g.leftKey);
  fillSelect($('set-rightKey'), KEY_OPTIONS, g.rightKey);
  $('set-directionOnly').checked = !!g.directionOnly;
  $('set-menuOpenDelay').value = g.menuOpenDelay;
  $('set-pressDelay').value = g.pressDelay;
  $('set-intervalDelay').value = g.intervalDelay;
  $('set-slotCount').value = g.slotCount;
  $('set-ovOpacity').value = ov.opacity;
  $('ov-opacity-val').textContent = `${ov.opacity}%`;
  $('set-ovWidth').value = ov.width;
  $('set-ovHeight').value = ov.height;
  fillSelect($('set-ovExec'), EXEC_OPTIONS, ov.execKey);
}

function renderSync() {
  const s = state.syncInfo;
  const el = $('sync-text');
  if (s.error) {
    el.className = '';
    el.textContent = `上次检查失败：${s.error}\n下次启动自动重试，本地数据不受影响。`;
  } else if (s.updated) {
    el.className = 'ok';
    el.textContent = `已更新到最新战备数据（${s.count} 条）\n检查时间：${new Date(s.lastCheck).toLocaleTimeString()}`;
  } else if (s.lastCheck) {
    el.className = 'ok';
    el.textContent = `战备数据已是最新（${s.count ?? state.db.length} 条）\n检查时间：${new Date(s.lastCheck).toLocaleTimeString()}`;
  } else {
    el.textContent = '检查中…';
  }
}

// ---------- 预设 ----------
function renderPresets() {
  const list = $('preset-list');
  list.innerHTML = '';
  const presets = state.config.presets || [];
  if (presets.length === 0) {
    list.innerHTML = '<div class="preset-empty">暂无预设，保存当前 LOADOUT 以便切换</div>';
    return;
  }
  presets.forEach((p, i) => {
    const filled = (p.bindings || []).filter((b) => b && b.stratagemId).length;
    const item = document.createElement('div');
    item.className = 'preset-item';
    item.innerHTML = `
      <div class="preset-head">
        <span class="preset-name">${escapeHtml(p.name)}</span>
        <span class="preset-meta">${filled} 个战备 · ${new Date(p.updatedAt).toLocaleString()}</span>
      </div>
      <div class="preset-actions">
        <button data-act="load" class="mini-btn">加载</button>
        <button data-act="rename" class="mini-btn">重命名</button>
        <button data-act="delete" class="mini-btn danger">删除</button>
      </div>`;
    item.querySelector('[data-act="load"]').addEventListener('click', () => loadPreset(i));
    item.querySelector('[data-act="rename"]').addEventListener('click', () => renamePreset(i));
    item.querySelector('[data-act="delete"]').addEventListener('click', () => deletePreset(i));
    list.appendChild(item);
  });
}

function savePreset() {
  const input = $('preset-name');
  const filled = state.config.bindings.filter((b) => b && b.stratagemId);
  if (filled.length === 0) { toast('当前 LOADOUT 为空，无需保存'); return; }
  const name = (input.value.trim() || `预设 ${new Date().toLocaleString()}`).slice(0, 30);
  const presets = [...(state.config.presets || [])];
  presets.push({
    id: Date.now(),
    name,
    bindings: JSON.parse(JSON.stringify(state.config.bindings)),
    updatedAt: new Date().toISOString(),
  });
  applyConfig({ presets }).then(() => {
    input.value = '';
    renderAll();
    toast(`已保存预设「${name}」`);
  });
}

function loadPreset(i) {
  const p = (state.config.presets || [])[i];
  if (!p) return;
  const current = state.config.bindings.filter((b) => b && b.stratagemId).length;
  showModal({
    title: '加载预设',
    message: `加载「${p.name}」将覆盖当前 LOADOUT（${current} 个战备），继续？`,
    okText: '加载',
    onOk: () => {
      const slotCount = state.config.game.slotCount ?? 10;
      const bindings = [...(p.bindings || [])];
      while (bindings.length < slotCount) bindings.push(null);
      bindings.length = slotCount;
      selectedSlot = -1;
      applyConfig({ bindings }).then(() => {
        renderAll();
        toast(`已加载预设「${p.name}」`);
      });
    },
  });
}

function renamePreset(i) {
  const p = (state.config.presets || [])[i];
  if (!p) return;
  showModal({
    title: '重命名预设',
    input: true,
    defaultValue: p.name,
    okText: '保存',
    onOk: (val) => {
      if (!val || !val.trim()) return;
      const presets = (state.config.presets || []).map((x, k) => (k === i ? { ...x, name: val.trim().slice(0, 30) } : x));
      applyConfig({ presets }).then(renderAll);
    },
  });
}

function deletePreset(i) {
  const p = (state.config.presets || [])[i];
  if (!p) return;
  showModal({
    title: '删除预设',
    message: `删除预设「${p.name}」？此操作不可恢复。`,
    okText: '删除',
    onOk: () => {
      const presets = (state.config.presets || []).filter((_, k) => k !== i);
      applyConfig({ presets }).then(() => { renderAll(); toast('已删除预设'); });
    },
  });
}

// ---------- 状态应用 ----------
function applyConfig(patch) {
  return api.setConfig(patch).then((cfg) => { state.config = cfg; });
}

function renderAll() {
  renderSlots();
  renderDetail();
  renderSettings();
  renderSync();
  renderPresets();
}

// ---------- 事件订阅 ----------
function bindEvents() {
  $('search-input').addEventListener('input', renderLibrary);
  $('btn-overlay-toggle').addEventListener('click', () => {
    api.overlayToggle().then((visible) => toast(visible ? '悬浮窗已显示' : '悬浮窗已隐藏'));
  });
  $('btn-minimize').addEventListener('click', () => api.minimize());
  $('btn-close').addEventListener('click', () => api.hideMain());
  $('btn-clear-loadout').addEventListener('click', () => {
    const bindings = state.config.bindings.map(() => null);
    selectedSlot = -1;
    applyConfig({ bindings }).then(() => { renderAll(); toast('已清空'); });
  });

  $('btn-bind').addEventListener('click', () => {
    if (selectedSlot < 0) return;
    if (recording) { stopRecording(false); return; }
    recording = true;
    $('btn-bind').classList.add('binding');
    $('btn-bind').textContent = '按下任意键…';
    $('bind-recording').hidden = false;
    api.captureHotkey(selectedSlot);
  });
  $('btn-unbind').addEventListener('click', () => {
    if (selectedSlot < 0) return;
    const bindings = [...state.config.bindings];
    if (bindings[selectedSlot]) { bindings[selectedSlot].hotkey = null; applyConfig({ bindings }).then(renderAll); }
  });
  $('btn-run').addEventListener('click', () => {
    if (selectedSlot >= 0) api.runStratagem(selectedSlot);
  });

  $('btn-preset-save').addEventListener('click', savePreset);
  $('preset-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') savePreset(); });

  // 模态框
  $('modal-cancel').addEventListener('click', hideModal);
  $('modal-mask').addEventListener('click', (e) => { if (e.target === $('modal-mask')) hideModal(); });
  $('modal-ok').addEventListener('click', () => {
    const cb = modalOk;
    const val = $('modal-input').value;
    hideModal();
    if (cb) cb(val);
  });
  $('modal-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('modal-ok').click(); });

  // 设置项变更
  const onSet = (sel, path) => {
    const [root, key] = path.split('.');
    const NUM_KEYS = new Set(['slotCount', 'menuOpenDelay', 'pressDelay', 'intervalDelay', 'width', 'height', 'opacity']);
    const value = sel.type === 'checkbox' ? sel.checked : NUM_KEYS.has(key) ? Number(sel.value) : sel.value;
    api.setConfig({ [root]: { [key]: value } }).then(renderAll);
  };
  $('set-menuKey').addEventListener('change', (e) => onSet(e.target, 'game.menuKey'));
  $('set-menuMode').addEventListener('change', (e) => onSet(e.target, 'game.menuMode'));
  $('set-upKey').addEventListener('change', (e) => onSet(e.target, 'game.upKey'));
  $('set-downKey').addEventListener('change', (e) => onSet(e.target, 'game.downKey'));
  $('set-leftKey').addEventListener('change', (e) => onSet(e.target, 'game.leftKey'));
  $('set-rightKey').addEventListener('change', (e) => onSet(e.target, 'game.rightKey'));
  $('set-directionOnly').addEventListener('change', (e) => onSet(e.target, 'game.directionOnly'));
  $('set-menuOpenDelay').addEventListener('change', (e) => onSet(e.target, 'game.menuOpenDelay'));
  $('set-pressDelay').addEventListener('change', (e) => onSet(e.target, 'game.pressDelay'));
  $('set-intervalDelay').addEventListener('change', (e) => onSet(e.target, 'game.intervalDelay'));
  $('set-slotCount').addEventListener('change', (e) => onSet(e.target, 'game.slotCount'));
  $('set-ovOpacity').addEventListener('input', (e) => {
    $('ov-opacity-val').textContent = `${e.target.value}%`;
    api.setConfig({ overlay: { opacity: Number(e.target.value) } });
  });
  $('set-ovWidth').addEventListener('change', (e) => api.setConfig({ overlay: { width: Number(e.target.value) } }));
  $('set-ovHeight').addEventListener('change', (e) => api.setConfig({ overlay: { height: Number(e.target.value) } }));
  $('set-ovExec').addEventListener('change', (e) => onSet(e.target, 'overlay.execKey'));

  // 绑定录制期间按 Esc 取消（窗口焦点时立即反馈；焦点不在窗口时由主进程钩子处理）
  document.addEventListener('keydown', (e) => {
    if (e.code === 'Escape' && recording) {
      e.preventDefault();
      stopRecording(false);
      toast('已取消绑定');
    }
  });

  // 主进程事件
  api.on('config-changed', (p) => {
    state.config = p.config;
    renderAll();
  });
  api.on('sync-done', (info) => {
    state.syncInfo = info;
    api.getDB().then((db) => { state.db = db; });
    api.getIcons().then((ic) => { icons = ic; });
    renderSync();
    toast('战备数据已更新');
  });
  api.on('hotkey-captured', (p) => {
    if (p.cancelled || !p.name) {
      stopRecording(false);
      toast('已取消绑定');
      return;
    }
    stopRecording(true);
    toast(`已绑定 ${fmtKey(p.name)}`);
  });
  api.on('hotkey-conflict', (p) => {
    const slots = p.conflictSlots.map((i) => i + 1).join('、');
    stopRecording(false);
    showModal({
      title: '触发键冲突',
      message: `触发键「${fmtKey(p.name)}」已被槽位 ${slots} 使用。仍要绑定到当前槽位？（原槽位将自动解除绑定）`,
      okText: '仍要绑定',
      onOk: () => api.forceHotkey(p.slotIndex, p.name),
    });
  });
  api.on('macro-step', (p) => {
    runningSlot = p.slotIndex;
    runningStep = p.index;
    runningSeq = (entryById(state.config.bindings[p.slotIndex]?.stratagemId) || {}).seq || [];
    if (selectedSlot === p.slotIndex) {
      const imgs = $('detail-seq').querySelectorAll('img');
      imgs.forEach((img, k) => img.classList.toggle('on', k <= p.index));
    }
    renderSlots();
  });
  api.on('macro-end', () => {
    runningSlot = -1;
    runningSeq = [];
    runningStep = -1;
    renderSlots();
  });
}

let recording = false;

function stopRecording(keep) {
  recording = false;
  $('btn-bind').classList.remove('binding');
  $('bind-recording').hidden = true;
  if (!keep) {
    const b = state.config.bindings[selectedSlot];
    $('btn-bind').textContent = b && b.hotkey ? `已绑定 ${fmtKey(b.hotkey)}` : '点击绑定';
  }
}

// ---------- 初始化 ----------
async function init() {
  const [st, ic] = await Promise.all([api.getState(), api.getIcons()]);
  state = st;
  icons = ic;
  $('titlebar-icon').src = ic['icon.png'] || '';
  $('app-version').textContent = state.version;
  bindEvents();
  renderAll();
  renderLibrary();
}

init().catch((err) => {
  console.error('[renderer] 初始化失败:', err);
  toast('初始化失败: ' + err.message);
});
