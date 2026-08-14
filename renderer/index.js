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

let state = null;   // { config, db, syncInfo, version, overlayVisible, gameRunning }
let icons = {};     // name -> data URL
let selectedSlot = -1;
let runningSlot = -1;
let runningSeq = [];
let runningStep = -1;
let gameRunning = false; // 游戏进程是否运行（主进程轮询，game-state 事件更新）

// 同步进行中状态（阶段文字 + 图标进度，由主进程 sync-progress 事件驱动）
let syncWorking = false;
let syncText = '';
let syncIconsCurrent = 0;
let syncIconsTotal = 0;

// ---------- 撤销（Ctrl+Z，快照栈） ----------
const UNDO_LIMIT = 50;
let undoStack = [];
function pushUndo() {
  // 在 LOADOUT 操作前调用：快照 bindings + hotkeys（格子触发键）
  undoStack.push(JSON.stringify({ bindings: state.config.bindings, hotkeys: state.config.hotkeys }));
  if (undoStack.length > UNDO_LIMIT) undoStack.shift();
}
function undo() {
  const snap = undoStack.pop();
  if (!snap) { toast('没有可撤销的操作'); return; }
  const { bindings, hotkeys } = JSON.parse(snap);
  selectedSlot = -1;
  applyConfig({ bindings, hotkeys }).then(() => { renderAll(); toast('已撤销'); });
}

// ---------- 工具 ----------
// 触发键显示：组合键递归展开；单个键名由共享脚本 renderer/keyfmt.js 的 formatKeyName 统一格式化
// （主界面与悬浮窗共用同一份表，单一来源，避免双份拷贝漂移）
function fmtKey(name) {
  if (!name) return '未绑定';
  if (name.includes('+')) return name.split('+').map(fmtKey).join('+'); // 组合键 Ctrl+1
  return formatKeyName(name) || '未绑定';
}

function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.hidden = true; }, 2200);
}

// escapeHtml 由共享脚本 renderer/keyfmt.js 提供（主界面与悬浮窗共用）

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
function makeLibItem(e) {
  const item = document.createElement('div');
  item.className = 'lib-item';
  item.innerHTML = `
    <img src="${icons[e.icon] || ''}" alt="">
    <span class="name">${escapeHtml(e.name.zh)}</span>
    <span class="seq-preview">${e.seq.join('')}</span>`;
  item.title = `${escapeHtml(e.name.en)}\n序列: ${e.seq.join(' → ')}`;
  item.draggable = true; // 支持拖拽到 LOADOUT 槽位
  item.addEventListener('dragstart', (ev) => {
    ev.dataTransfer.setData('application/x-stratagem-id', e.id);
    item.style.opacity = '0.5';
  });
  item.addEventListener('dragend', () => { item.style.opacity = ''; });
  item.addEventListener('click', () => addToLoadout(e.id));
  return item;
}

function renderLibrary() {
  const kw = $('search-input').value.trim().toLowerCase();
  const box = $('lib-groups');
  box.innerHTML = '';
  // 最近使用分组（最近 10 条，搜索时不显示）
  const recent = (state.config.recent || []).map((id) => entryById(id)).filter(Boolean);
  if (!kw && recent.length > 0) {
    const title = document.createElement('div');
    title.className = 'lib-group-title recent-title';
    title.textContent = `最近使用（${recent.length}）`;
    box.appendChild(title);
    for (const e of recent) box.appendChild(makeLibItem(e));
  }
  const groups = {};
  for (const e of state.db) {
    if (kw) {
      const hay = `${e.name.zh} ${e.name.en} ${(e.aliases || []).join(' ')}`.toLowerCase();
      if (!hay.includes(kw)) continue;
    }
    (groups[e.grp] = groups[e.grp] || []).push(e);
  }
  for (const [grp, list] of Object.entries(groups)) {
    const title = document.createElement('div');
    title.className = 'lib-group-title';
    title.textContent = `${GROUP_LABELS[grp] || grp}（${list.length}）`;
    box.appendChild(title);
    for (const e of list) box.appendChild(makeLibItem(e));
  }
  $('lib-count').textContent = state.db.length;
}

// ---------- LOADOUT ----------
function touchRecent(id) {
  // 最近使用：去重、最新在前、最多 10 条
  const recent = (state.config.recent || []).filter((x) => x !== id);
  recent.unshift(id);
  return recent.slice(0, 10);
}

function addToLoadout(stratagemId, targetIdx = -1) {
  const existing = state.config.bindings.findIndex((b) => b && b.stratagemId === stratagemId);
  if (existing >= 0) {
    toast(`该战备已在槽位 ${existing + 1}`);
    return;
  }
  const replace = targetIdx >= 0 && !!state.config.bindings[targetIdx];
  const idx = targetIdx >= 0 ? targetIdx : state.config.bindings.findIndex((b) => !b);
  if (idx < 0) { toast('槽位已满'); return; }
  pushUndo();
  const bindings = [...state.config.bindings];
  // 战备对象只存 stratagemId；触发键在 hotkeys[idx]（格子绑定：清空/替换战备不丢触发键）
  bindings[idx] = { stratagemId };
  selectedSlot = idx;
  applyConfig({ bindings, recent: touchRecent(stratagemId) }).then(() => {
    renderAll();
    toast(replace
      ? `已替换槽位 ${idx + 1} 的战备（触发键已保留）`
      : `已加入槽位 ${idx + 1}，请绑定触发键`);
  });
}

function removeFromLoadout(idx) {
  pushUndo();
  const bindings = [...state.config.bindings];
  bindings[idx] = null;
  // hotkeys 不动：格子的触发键保留（清空战备不丢键）
  if (selectedSlot === idx) selectedSlot = -1;
  applyConfig({ bindings }).then(() => {
    renderAll();
    toast(`已移除槽位 ${idx + 1} 的战备（触发键已保留）`);
  });
}

function moveBinding(from, to) {
  if (from === to) return;
  pushUndo();
  const bindings = [...state.config.bindings];
  const a = bindings[from];
  const b = bindings[to];
  let msg;
  if (!b) {
    // 目标为空：移动（源格清空，战备到目标格）
    bindings[to] = a;
    bindings[from] = null;
    msg = `已移动到槽位 ${to + 1}`;
  } else {
    // 目标有战备：交换（两个格子的触发键各留各的，格子绑定不变）
    bindings[from] = b;
    bindings[to] = a;
    msg = `已交换槽位 ${from + 1} 与 ${to + 1}`;
  }
  selectedSlot = to;
  applyConfig({ bindings }).then(() => {
    renderAll();
    toast(msg);
  });
}

function renderSlots() {
  const list = $('slot-list');
  list.innerHTML = '';
  state.config.bindings.forEach((b, i) => {
    const entry = b && b.stratagemId ? entryById(b.stratagemId) : null;
    // 重复触发键标记（⚠ 提示用户，不阻止使用；hotkeys 为格子独立数组）
    const hk = state.config.hotkeys?.[i] ?? null;
    const dup = !!hk && (state.config.hotkeys || []).some((o, j) => j !== i && o === hk);
    const slot = document.createElement('div');
    slot.className = `slot${entry ? '' : ' empty'}${selectedSlot === i ? ' selected' : ''}${runningSlot === i ? ' running' : ''}`;
    slot.dataset.idx = i;
    // 拖放目标：空槽与已占槽都接受战备库拖入与槽位间移动
    slot.addEventListener('dragover', (ev) => { ev.preventDefault(); slot.style.borderColor = 'var(--yellow)'; });
    slot.addEventListener('dragleave', () => { slot.style.borderColor = ''; });
    slot.addEventListener('drop', (ev) => {
      ev.preventDefault();
      slot.style.borderColor = '';
      // 从战备库拖入：空槽添加 / 已占槽替换（保留触发键）；槽位间拖拽 = 移动/交换
      const stratagemId = ev.dataTransfer.getData('application/x-stratagem-id');
      if (stratagemId) { addToLoadout(stratagemId, i); return; }
      const from = Number(ev.dataTransfer.getData('text/plain'));
      if (!Number.isNaN(from) && from !== i) moveBinding(from, i);
    });
    if (!entry) {
      // 空槽也展示已绑定触发键（格子绑定：清空战备不丢键，避免用户遗忘）
      slot.innerHTML = `<span class="slot-idx">${i + 1}</span>+
        ${hk ? `<div class="slot-hotkey${dup ? ' dup' : ''}">⌨ ${escapeHtml(fmtKey(hk))}${dup ? ' ⚠' : ''}</div>` : ''}`;
      slot.addEventListener('click', () => { selectedSlot = i; renderAll(); });
      list.appendChild(slot);
      return;
    }
    // 执行动画：方向序列图标 + 投掷键标记（投掷步 index = seq.length，点亮于最后）
    const throwKey = state.config.game.throwKey || '';
    const throwMark = throwKey
      ? `<span class="seq-throw${runningStep >= runningSeq.length ? ' on' : ''}">${escapeHtml(fmtKey(throwKey))}</span>`
      : '';
    const seqIcons = runningSlot === i
      ? runningSeq.map((ch, k) => `<img src="${icons[`${SEQ_CHAR_TO_ARROW[ch]}.svg`] || ''}" style="opacity:${k <= runningStep ? 1 : 0.35}">`).join('') + throwMark
      : '';
    slot.innerHTML = `
      <span class="slot-idx">${i + 1}</span>
      <div class="slot-head">
        <img src="${icons[entry.icon] || ''}" alt="">
        <span class="slot-name">${escapeHtml(entry.name.zh)}</span>
      </div>
      ${runningSlot === i ? `<div class="seq-mini">${seqIcons}</div>` : `<div class="slot-hotkey${dup ? ' dup' : ''}">⌨ ${escapeHtml(fmtKey(hk))}${dup ? ' ⚠' : ''}</div>`}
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
  if (!entry) {
    // 空槽：显示格子绑定信息（触发键独立于战备，清空后仍保留，支持改绑/解绑）
    const hk = state.config.hotkeys?.[selectedSlot] ?? null;
    $('empty-slot-no').textContent = selectedSlot >= 0 ? `槽位 ${selectedSlot + 1}（空）` : '未选中战备';
    $('empty-hk-info').hidden = !hk;
    $('empty-hk-info').textContent = hk ? `已绑定触发键：⌨ ${fmtKey(hk)}` : '';
    $('empty-bind').hidden = selectedSlot < 0;
    $('empty-bind').textContent = hk ? '重新绑定' : '绑定触发键';
    $('empty-bind').classList.toggle('binding', recording);
    return;
  }

  $('detail-icon').src = icons[entry.icon] || '';
  $('detail-name').textContent = entry.name.zh;
  $('detail-en').textContent = entry.name.en;
  $('detail-seq').innerHTML = entry.seq
    .map((ch) => `<img src="${icons[`${SEQ_CHAR_TO_ARROW[ch]}.svg`] || ''}" alt="${ch}">`)
    .join('')
    // 投掷键标记（执行到投掷步时点亮）
    + ((state.config.game.throwKey || '')
      ? `<span class="seq-throw" title="投掷键：序列后自动点击">${escapeHtml(fmtKey(state.config.game.throwKey))}</span>`
      : '');
    $('btn-bind').textContent = state.config.hotkeys?.[selectedSlot] ? `已绑定 ${fmtKey(state.config.hotkeys[selectedSlot])}` : '点击绑定';
    $('btn-bind').classList.toggle('binding', recording);
}

// ---------- 设置面板 ----------
const DIR_KEY_NAMES = ['upKey', 'downKey', 'leftKey', 'rightKey'];
const DIR_KEY_LABELS = { upKey: '上', downKey: '下', leftKey: '左', rightKey: '右' };
let dirRecordingKey = null; // 方向键录制中：'upKey' | 'downKey' | ... | null
let menuKeyRecording = false; // 呼出战备栏键录制中
let execRecording = false; // 悬浮窗执行键录制中
let contactRecording = false; // 接触键录制中

// 投掷键选项（{value,label} 对）：空值 = 不自动投掷
const THROW_OPTIONS = [
  { value: '', label: '无（不自动投掷）' },
  { value: 'MouseLeft', label: '鼠标左键' },
  { value: 'MouseRight', label: '鼠标右键' },
  { value: 'MouseMiddle', label: '鼠标中键' },
  { value: 'MouseSide1', label: '侧键1' },
  { value: 'MouseSide2', label: '侧键2' },
];

function renderSettings() {
  const g = state.config.game;
  const ov = state.config.overlay;
  // 呼出战备栏键：录制按钮（仅键盘键）
  const menuBtn = $('btn-record-menuKey');
  menuBtn.textContent = menuKeyRecording ? '按下按键…（Esc 取消）' : fmtKey(g.menuKey);
  menuBtn.classList.toggle('binding', menuKeyRecording);
  $('set-menuMode').value = g.menuMode;
  // 方向键映射：按钮显示当前绑定（点击进入录制）
  for (const key of DIR_KEY_NAMES) {
    const btn = $(`btn-record-${key}`);
    btn.textContent = dirRecordingKey === key ? '按下按键…' : fmtKey(g[key]);
    btn.classList.toggle('binding', dirRecordingKey === key);
  }
  $('set-directionOnly').checked = !!g.directionOnly;
  $('set-onlyWhenGameRunning').checked = !!g.onlyWhenGameRunning;
  $('set-menuOpenDelay').value = g.menuOpenDelay;
  $('set-pressDelay').value = g.pressDelay;
  $('set-intervalDelay').value = g.intervalDelay;
  $('set-slotCount').value = g.slotCount;
  // 投掷键（固定选项，不走 fmtKey）
  const throwSel = $('set-throwKey');
  throwSel.innerHTML = THROW_OPTIONS.map((o) => `<option value="${o.value}">${o.label}</option>`).join('');
  throwSel.value = g.throwKey || '';
  $('set-ovOpacity').value = ov.opacity;
  $('ov-opacity-val').textContent = `${ov.opacity}%`;
  $('set-ovLockedOpacity').value = ov.lockedOpacity ?? 50;
  $('ov-locked-opacity-val').textContent = `${ov.lockedOpacity ?? 50}%`;
  $('set-ovWidth').value = ov.width;
  $('set-ovHeight').value = ov.height;
  // 悬浮窗执行键：录制按钮（支持组合键）
  const execBtn = $('btn-record-execKey');
  execBtn.textContent = execRecording ? '按下按键…（Esc 取消）' : (ov.execKey ? `已设 ${fmtKey(ov.execKey)}` : '未设置');
  execBtn.classList.toggle('binding', execRecording);
  $('set-ovWheelSelect').checked = !!ov.wheelSelect;
  // 接触键（锁定穿透时按住可操作悬浮窗）
  const contactBtn = $('btn-record-contactKey');
  contactBtn.textContent = contactRecording ? '按下按键…' : (ov.contactKey ? `已设 ${fmtKey(ov.contactKey)}` : '未设置');
  contactBtn.classList.toggle('binding', contactRecording);
}

function renderSync() {
  const s = state.syncInfo;
  const el = $('sync-text');
  const bar = $('sync-bar-wrap');
  el.className = '';
  if (syncWorking) {
    // 同步进行中：显示实时阶段（图标阶段附进度条）
    el.className = 'working';
    el.textContent = syncText || '正在检查更新…';
    if (syncIconsTotal > 0) {
      bar.hidden = false;
      $('sync-bar').style.width = `${Math.round((syncIconsCurrent / syncIconsTotal) * 100)}%`;
    } else {
      bar.hidden = true;
    }
    return;
  }
  bar.hidden = true;
  if (s.error) {
    el.className = 'err';
    el.textContent = `检查失败：${s.error}\n下次启动自动重试，本地数据不受影响。`;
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
    const bindings = (p.bindings || []).filter((b) => b && b.stratagemId);
    const filled = bindings.length;
    // 战备小图标预览（hover 显示名称；最多 8 个，超出显示 +N）
    const thumbs = bindings
      .map((b) => entryById(b.stratagemId))
      .filter(Boolean)
      .slice(0, 8)
      .map((e) => `<img src="${icons[e.icon] || ''}" title="${escapeHtml(e.name.zh)}" alt="">`)
      .join('');
    const more = filled > 8 ? `<span class="preset-more">+${filled - 8}</span>` : '';
    const item = document.createElement('div');
    item.className = 'preset-item';
    item.innerHTML = `
      <div class="preset-head">
        <span class="preset-name">${escapeHtml(p.name)}</span>
        <span class="preset-meta">${filled} 个战备 · ${new Date(p.updatedAt).toLocaleString()}</span>
        <div class="preset-thumbs">${thumbs || '<span class="preset-empty-thumb">空</span>'}${more}</div>
      </div>
      <div class="preset-actions">
        <button data-act="update" class="mini-btn">更新</button>
        <button data-act="load" class="mini-btn">加载</button>
        <button data-act="rename" class="mini-btn">重命名</button>
        <button data-act="delete" class="mini-btn danger">删除</button>
      </div>`;
    item.querySelector('[data-act="update"]').addEventListener('click', () => updatePreset(i));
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
  // 同名预设：提示是否覆盖
  const same = (state.config.presets || []).findIndex((p) => p.name === name);
  const doSave = () => {
    const presets = [...(state.config.presets || [])];
    if (same >= 0) {
      presets[same] = {
        ...presets[same],
        bindings: JSON.parse(JSON.stringify(state.config.bindings)),
        updatedAt: new Date().toISOString(),
      };
    } else {
      presets.push({
        id: Date.now(),
        name,
        bindings: JSON.parse(JSON.stringify(state.config.bindings)),
        updatedAt: new Date().toISOString(),
      });
    }
    applyConfig({ presets }).then(() => {
      input.value = '';
      renderAll();
      toast(same >= 0 ? `已覆盖预设「${name}」` : `已保存预设「${name}」`);
    });
  };
  if (same >= 0) {
    showModal({
      title: '覆盖预设',
      message: `已存在同名预设「${name}」，用当前 LOADOUT 覆盖它？`,
      okText: '覆盖',
      onOk: doSave,
    });
  } else {
    doSave();
  }
}

function updatePreset(i) {
  const p = (state.config.presets || [])[i];
  if (!p) return;
  const filled = state.config.bindings.filter((b) => b && b.stratagemId);
  if (filled.length === 0) { toast('当前 LOADOUT 为空，无需更新'); return; }
  showModal({
    title: '更新预设',
    message: `用当前 LOADOUT（${filled.length} 个战备）覆盖预设「${p.name}」的内容？`,
    okText: '更新',
    onOk: () => {
      const presets = (state.config.presets || []).map((x, k) => (k === i
        ? { ...x, bindings: JSON.parse(JSON.stringify(state.config.bindings)), updatedAt: new Date().toISOString() }
        : x));
      applyConfig({ presets }).then(() => { renderAll(); toast(`已更新预设「${p.name}」`); });
    },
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
      pushUndo();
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

// ---------- 键位总览与冲突检测 ----------

// 全局键冲突检测（只读提示，不阻止使用）：
// 触发键两两重复、触发键与呼出键/方向键/执行键/接触键互相抢占
function findKeyConflicts() {
  const g = state.config.game;
  const ov = state.config.overlay;
  const hk = state.config.hotkeys || [];
  const out = [];
  const trigger = (k) => (k || '').split('+').pop();
  const slotLabel = (i) => `槽位 ${i + 1}`;
  const nameOf = (k) => fmtKey(k);
  const push = (msg) => out.push(msg);

  // 1. 触发键重复绑定
  const seen = new Map();
  hk.forEach((k, i) => {
    if (!k) return;
    if (seen.has(k)) push(`触发键 ${nameOf(k)} 被 ${slotLabel(seen.get(k))} 与 ${slotLabel(i)} 重复绑定（只触发先匹配的槽位）`);
    else seen.set(k, i);
  });
  // 2. 触发键 == 呼出战备栏键（按住呼出键会反复触发宏）
  hk.forEach((k, i) => {
    if (k && k === g.menuKey) push(`${slotLabel(i)} 的触发键 ${nameOf(k)} 与呼出战备栏键相同（按住呼出键会触发宏）`);
  });
  // 3. 触发键（触发段）== 方向键映射（游戏中移动会触发宏）
  const dirs = { 上: g.upKey, 下: g.downKey, 左: g.leftKey, 右: g.rightKey };
  hk.forEach((k, i) => {
    if (!k) return;
    const t = trigger(k);
    for (const [label, dk] of Object.entries(dirs)) {
      if (dk && t === trigger(dk)) push(`${slotLabel(i)} 的触发键 ${nameOf(k)} 与方向键「${label}」（${nameOf(dk)}）相同（游戏中移动会触发宏）`);
    }
  });
  // 4. 触发键 == 悬浮窗执行键（悬浮窗可见时执行键优先）
  hk.forEach((k, i) => {
    if (k && ov.execKey && trigger(k) === trigger(ov.execKey)) push(`${slotLabel(i)} 的触发键 ${nameOf(k)} 与悬浮窗执行键 ${nameOf(ov.execKey)} 相同（悬浮窗可见时执行键优先）`);
  });
  // 5. 触发键 == 接触键（按住接触键操作悬浮窗时可能误触发宏）
  hk.forEach((k, i) => {
    if (k && ov.contactKey && trigger(k) === trigger(ov.contactKey)) push(`${slotLabel(i)} 的触发键 ${nameOf(k)} 与接触键 ${nameOf(ov.contactKey)} 相同`);
  });
  // 6. 呼出战备栏键 == 执行键
  if (g.menuKey && ov.execKey && trigger(g.menuKey) === trigger(ov.execKey)) {
    push(`呼出战备栏键 ${nameOf(g.menuKey)} 与悬浮窗执行键 ${nameOf(ov.execKey)} 相同`);
  }
  return out;
}

function renderOverview() {
  // 槽位键位一览
  $('ov-slots').innerHTML = state.config.bindings.map((b, i) => {
    const entry = b && b.stratagemId ? entryById(b.stratagemId) : null;
    const hk = state.config.hotkeys?.[i] || null;
    const cls = `ov-row${entry ? '' : ' empty'}${hk ? '' : ' nobind'}`;
    const name = entry ? escapeHtml(entry.name.zh) : '（空）';
    return `<div class="${cls}"><span class="ov-idx">${i + 1}</span><span class="ov-name">${name}</span><span class="ov-key">${hk ? escapeHtml(fmtKey(hk)) : '未绑定'}</span></div>`;
  }).join('');
  // 系统键一览
  const g = state.config.game;
  const ov = state.config.overlay;
  const sys = (label, value, warn) => `<div class="ov-row sys${warn ? ' warn' : ''}"><span class="ov-name">${label}</span><span class="ov-key">${escapeHtml(value)}</span></div>`;
  $('ov-system').innerHTML =
    sys('呼出键', `${fmtKey(g.menuKey)}（${g.menuMode === 'hold' ? '按住' : '点按'}）`, !g.menuKey)
    + sys('执行键', ov.execKey ? fmtKey(ov.execKey) : '未设置', !ov.execKey)
    + sys('接触键', ov.contactKey ? fmtKey(ov.contactKey) : '未设置', !ov.contactKey)
    + sys('投掷键', g.throwKey ? fmtKey(g.throwKey) : '无', !g.throwKey)
    + sys('方向键', `${fmtKey(g.upKey)} ${fmtKey(g.downKey)} ${fmtKey(g.leftKey)} ${fmtKey(g.rightKey)}`, false);
  // 冲突列表
  const conflicts = findKeyConflicts();
  const countEl = $('ov-conflict-count');
  countEl.textContent = conflicts.length ? `⚠ ${conflicts.length} 处冲突` : '';
  countEl.className = 'ov-conflict-count' + (conflicts.length ? ' warn' : '');
  $('ov-conflicts').hidden = conflicts.length === 0;
  $('ov-conflicts').innerHTML = conflicts.map((c) => `<div class="ov-conflict">⚠ ${c}</div>`).join('');
}

function renderGameState() {
  const el = $('game-state');
  el.className = 'game-state' + (gameRunning ? ' running' : '');
  el.textContent = gameRunning ? '● 游戏运行中' : '○ 游戏未运行';
}

function renderAll() {
  renderSlots();
  renderDetail();
  renderSettings();
  renderSync();
  renderPresets();
  renderOverview();
  renderGameState();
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
    pushUndo();
    const bindings = state.config.bindings.map(() => null);
    selectedSlot = -1;
    applyConfig({ bindings }).then(() => { renderAll(); toast('已清空（格子触发键已保留）'); });
  });

  $('btn-bind').addEventListener('click', startBindRecording);
  $('empty-bind').addEventListener('click', startBindRecording);
  $('btn-unbind').addEventListener('click', () => {
    if (selectedSlot < 0) return;
    pushUndo();
    const hotkeys = [...(state.config.hotkeys || [])];
    hotkeys[selectedSlot] = null;
    applyConfig({ hotkeys }).then(renderAll);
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

  // 方向键映射录制
  for (const key of DIR_KEY_NAMES) {
    $(`btn-record-${key}`).addEventListener('click', () => {
      if (dirRecordingKey === key) { dirRecordingKey = null; renderSettings(); return; }
      pushUndo(); // 方向键绑定可撤销
      dirRecordingKey = key;
      renderSettings();
      api.captureDirection(key);
    });
  }

  // 接触键录制（锁定穿透时按住可操作悬浮窗）
  $('btn-record-contactKey').addEventListener('click', () => {
    if (contactRecording) { contactRecording = false; renderSettings(); return; }
    contactRecording = true;
    renderSettings();
    api.captureContact();
  });

  // 呼出战备栏键录制（仅键盘键；Esc 取消）
  $('btn-record-menuKey').addEventListener('click', () => {
    if (menuKeyRecording) { menuKeyRecording = false; renderSettings(); return; }
    menuKeyRecording = true;
    renderSettings();
    api.captureMenuKey();
  });

  // 悬浮窗执行键录制（支持组合键；Esc 取消）
  $('btn-record-execKey').addEventListener('click', () => {
    if (execRecording) { execRecording = false; renderSettings(); return; }
    execRecording = true;
    renderSettings();
    api.captureExec();
  });

  // 配置导入/导出
  $('btn-export-config').addEventListener('click', () => {
    api.exportConfig().then((r) => {
      if (r.cancelled) return;
      toast(r.ok ? `配置已导出：${r.filePath}` : `导出失败：${r.error || '未知错误'}`);
    });
  });
  $('btn-import-config').addEventListener('click', () => {
    api.importConfig().then((r) => {
      if (r.cancelled) return;
      if (r.ok) {
        undoStack = []; // 配置整体替换，旧撤销快照失效
        toast('配置已导入');
      } else {
        toast(`导入失败：${r.error || '未知错误'}`);
      }
    });
  });

  // 设置项变更
  const onSet = (sel, path) => {
    const [root, key] = path.split('.');
    const NUM_KEYS = new Set(['slotCount', 'menuOpenDelay', 'pressDelay', 'intervalDelay', 'width', 'height', 'opacity']);
    const value = sel.type === 'checkbox' ? sel.checked : NUM_KEYS.has(key) ? Number(sel.value) : sel.value;
    api.setConfig({ [root]: { [key]: value } }).then(renderAll);
  };
  $('set-menuMode').addEventListener('change', (e) => onSet(e.target, 'game.menuMode'));
  $('set-directionOnly').addEventListener('change', (e) => onSet(e.target, 'game.directionOnly'));
  $('set-onlyWhenGameRunning').addEventListener('change', (e) => onSet(e.target, 'game.onlyWhenGameRunning'));
  $('set-menuOpenDelay').addEventListener('change', (e) => onSet(e.target, 'game.menuOpenDelay'));
  $('set-pressDelay').addEventListener('change', (e) => onSet(e.target, 'game.pressDelay'));
  $('set-intervalDelay').addEventListener('change', (e) => onSet(e.target, 'game.intervalDelay'));
  $('set-slotCount').addEventListener('change', (e) => onSet(e.target, 'game.slotCount'));
  $('set-throwKey').addEventListener('change', (e) => onSet(e.target, 'game.throwKey'));
  $('set-ovOpacity').addEventListener('input', (e) => {
    $('ov-opacity-val').textContent = `${e.target.value}%`;
    api.setConfig({ overlay: { opacity: Number(e.target.value) } });
  });
  $('set-ovLockedOpacity').addEventListener('input', (e) => {
    $('ov-locked-opacity-val').textContent = `${e.target.value}%`;
    api.setConfig({ overlay: { lockedOpacity: Number(e.target.value) } });
  });
  $('set-ovWidth').addEventListener('change', (e) => api.setConfig({ overlay: { width: Number(e.target.value) } }));
  $('set-ovHeight').addEventListener('change', (e) => api.setConfig({ overlay: { height: Number(e.target.value) } }));
  $('set-ovWheelSelect').addEventListener('change', (e) => onSet(e.target, 'overlay.wheelSelect'));

  // 绑定录制期间按 Esc 取消（窗口焦点时立即反馈；焦点不在窗口时由主进程钩子处理）
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && !recording && !dirRecordingKey) {
      // Ctrl+Z 全局撤销；输入框内放行原生文本撤销
      const el = document.activeElement;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return;
      // 若 Ctrl+Z 本身被绑定为触发键，优先触发宏（撤销让位，避免同时动作）
      const hk = state.config.hotkeys || [];
      const zChords = ['ControlLeft+KeyZ', 'ControlRight+KeyZ', 'MetaLeft+KeyZ', 'MetaRight+KeyZ'];
      if (hk.some((h) => zChords.includes(h))) return;
      e.preventDefault();
      undo();
      return;
    }
    if (e.code === 'Escape' && recording) {
      e.preventDefault();
      stopRecording(false);
      toast('已取消绑定');
    }
    if (e.code === 'Escape' && dirRecordingKey) {
      e.preventDefault();
      dirRecordingKey = null;
      renderSettings();
      toast('已取消方向键绑定');
    }
  });

  // 主进程事件
  api.on('config-changed', (p) => {
    state.config = p.config;
    renderAll();
  });
  api.on('game-state', (p) => {
    gameRunning = !!p.running;
    renderGameState();
  });
  api.on('sync-done', (info) => {
    state.syncInfo = info;
    syncWorking = false;
    if (info.updated) {
      api.getDB().then((db) => { state.db = db; });
      api.getIcons().then((ic) => { icons = ic; });
      renderSync();
      toast('战备数据已更新');
    } else if (info.error) {
      renderSync();
      toast('数据同步失败，已保留本地数据');
    } else {
      renderSync();
    }
  });
  api.on('sync-progress', (p) => {
    syncWorking = true;
    syncText = p.text || '';
    syncIconsCurrent = p.current ?? 0;
    syncIconsTotal = p.total ?? 0;
    renderSync();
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
  api.on('direction-captured', (p) => {
    if (p.cancelled || !p.name) {
      dirRecordingKey = null;
      renderSettings();
      toast('已取消方向键绑定');
      return;
    }
    dirRecordingKey = null;
    renderAll();
    toast(`方向键「${DIR_KEY_LABELS[p.keyName] || p.keyName}」已绑定 ${fmtKey(p.name)}`);
  });
  api.on('contact-captured', (p) => {
    contactRecording = false;
    if (p.cancelled || !p.name) {
      renderSettings();
      toast('已取消接触键设置');
      return;
    }
    renderAll();
    toast(`接触键已设为 ${fmtKey(p.name)}（锁定穿透时按住可操作悬浮窗）`);
  });
  api.on('exec-captured', (p) => {
    execRecording = false;
    if (p.cancelled || !p.name) {
      renderSettings();
      toast('已取消执行键设置');
      return;
    }
    renderAll();
    toast(`执行键已设为 ${fmtKey(p.name)}（悬浮窗可见时按下执行选中项）`);
  });
  api.on('menu-captured', (p) => {
    menuKeyRecording = false;
    if (p.rejected) {
      renderSettings();
      toast('呼出战备栏键仅支持单个键盘键');
      return;
    }
    if (p.cancelled || !p.name) {
      renderSettings();
      toast('已取消呼出键设置');
      return;
    }
    renderAll();
    toast(`呼出战备栏键已设为 ${fmtKey(p.name)}`);
  });
  api.on('macro-step', (p) => {
    runningSlot = p.slotIndex;
    runningStep = p.index;
    runningSeq = (entryById(state.config.bindings[p.slotIndex]?.stratagemId) || {}).seq || [];
    if (selectedSlot === p.slotIndex) {
      const imgs = $('detail-seq').querySelectorAll('img');
      imgs.forEach((img, k) => img.classList.toggle('on', k <= p.index));
      // 投掷步（index = seq.length）：点亮投掷标记
      const mark = $('detail-seq').querySelector('.seq-throw');
      if (mark) mark.classList.toggle('on', p.index >= runningSeq.length);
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

function startBindRecording() {
  if (selectedSlot < 0) return;
  if (recording) { stopRecording(false); return; }
  pushUndo(); // 绑定操作可撤销（录制前快照）
  recording = true;
  $('btn-bind').classList.add('binding');
  $('btn-bind').textContent = '按下任意键…（支持组合）';
  $('bind-recording').hidden = false;
  $('bind-recording').textContent = '请按下要绑定的按键…（组合键：按住 Ctrl/Alt/Shift 再按触发键；Esc 取消）';
  api.captureHotkey(selectedSlot);
}

function stopRecording(keep) {
  recording = false;
  $('btn-bind').classList.remove('binding');
  $('bind-recording').hidden = true;
  if (!keep) {
    const hk = state.config.hotkeys?.[selectedSlot];
    $('btn-bind').textContent = hk ? `已绑定 ${fmtKey(hk)}` : '点击绑定';
  }
}

// ---------- 初始化 ----------
async function init() {
  const [st, ic] = await Promise.all([api.getState(), api.getIcons()]);
  state = st;
  icons = ic;
  gameRunning = !!st.gameRunning;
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
