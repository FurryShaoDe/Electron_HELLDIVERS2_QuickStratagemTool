'use strict';
/**
 * 配置持久化：userData/config.json。
 * 首次启动用内置默认值（data/defaults.json）初始化。
 */

const fs = require('fs');
const path = require('path');

function deepMerge(base, override) {
  if (Array.isArray(base) || Array.isArray(override)) return override ?? base;
  if (base && typeof base === 'object' && override && typeof override === 'object') {
    const out = { ...base };
    for (const [k, v] of Object.entries(override)) {
      out[k] = k in base ? deepMerge(base[k], v) : v;
    }
    return out;
  }
  return override ?? base;
}

class ConfigStore {
  constructor(filePath, defaults) {
    this.path = filePath;
    this.defaults = defaults;
    this.data = null;
  }

  load() {
    this.data = JSON.parse(JSON.stringify(this.defaults)); // 深拷贝默认值
    try {
      if (fs.existsSync(this.path)) {
        const saved = JSON.parse(fs.readFileSync(this.path, 'utf8'));
        this.data = deepMerge(this.data, saved);
      }
    } catch (err) {
      console.warn('[config] 读取配置失败，使用默认值:', err.message);
    }
    return this.data;
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.path), { recursive: true });
      fs.writeFileSync(this.path, JSON.stringify(this.data, null, 2), 'utf8');
    } catch (err) {
      console.warn('[config] 保存配置失败:', err.message);
    }
  }

  get() {
    return this.data;
  }

  set(patch) {
    this.data = deepMerge(this.data, patch);
    this.save();
    return this.data;
  }

  reset() {
    this.data = JSON.parse(JSON.stringify(this.defaults));
    this.save();
    return this.data;
  }
}

module.exports = { ConfigStore, deepMerge };
