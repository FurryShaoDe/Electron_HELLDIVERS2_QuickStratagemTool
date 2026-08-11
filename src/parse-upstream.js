'use strict';
/**
 * 解析原版 ui/index.html：
 *  - parseStratagemDB(html)   -> defaultStratagemDB 数组（清理稀疏数组）
 *  - parseGameSettings(html)  -> gameSettings 对象
 * 供 scripts/sync-data.mjs（本地快照）与 src/data-sync.js（在线同步）共用。
 *
 * 安全说明：上游 ui/index.html 经网络/本地文件进入本模块，为避免"拉取远程
 * 代码并执行"的供应链投毒面，这里不使用 new Function/eval，改为白名单式
 * 字面量解析器 parseLiteral：仅接受对象/数组/单引号字符串/数字/true/false/
 * null，以及调用方显式白名单的标识符（如 DEFAULT_SLOT_COUNT），其余语法
 * 一律抛错拒绝，绝不产生代码执行路径。
 */

function extractLiteral(text, startMark, endMark, label) {
  const start = text.indexOf(startMark);
  if (start < 0) throw new Error(`[${label}] 找不到起始标记 ${startMark}`);
  const from = start + startMark.length;
  // 结束标记支持 RegExp：容忍上游缩进/行尾（LF/CRLF）变化，避免格式微调导致同步静默停更
  let end = -1;
  if (endMark instanceof RegExp) {
    const m = text.slice(from).search(endMark);
    end = m < 0 ? -1 : from + m;
  } else {
    end = text.indexOf(endMark, from);
  }
  if (end < 0) throw new Error(`[${label}] 找不到结束标记 ${endMark}`);
  return text.slice(from, end);
}

function cleanArray(arr) {
  if (!Array.isArray(arr)) return [];
  return arr.filter((v) => v !== null && v !== undefined && v !== '');
}

/**
 * 白名单式字面量解析器：把一段"对象/数组内部内容"解析为 JS 值。
 * 任何运算符、调用、注释等非白名单语法都会抛错，不执行任何代码。
 * @param {string} innerText 提取的片段（fields=true 时是 k:v,...，否则是 v,...）
 * @param {object} [opts]
 * @param {boolean} [opts.fields]       true=按对象字段序列解析，false=按数组元素序列解析
 * @param {object} [opts.identifiers]   允许的裸标识符 -> 替换值（如 {DEFAULT_SLOT_COUNT: 10}）
 * @returns {object|Array}
 */
function parseLiteral(innerText, { fields = false, identifiers = {} } = {}) {
  const src = innerText;
  let pos = 0;

  const fail = (msg) => {
    throw new Error(`[literal-parser] ${msg}（位置 ${pos}）`);
  };
  const skipWs = () => {
    while (pos < src.length && /\s/.test(src[pos])) pos++;
  };
  const eat = (ch) => {
    if (src[pos] === ch) { pos++; return true; }
    return false;
  };

  function parseString() {
    pos++; // 跳过开引号
    const escMap = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', '0': '\0', "'": "'", '"': '"', '\\': '\\' };
    let out = '';
    while (pos < src.length) {
      const c = src[pos];
      if (c === "'") { pos++; return out; }
      if (c === '\n' || c === '\r') fail('字符串内不允许裸换行');
      if (c === '\\') {
        pos++;
        const esc = src[pos];
        if (esc === undefined) fail('字符串转义不完整');
        if (!(esc in escMap)) fail(`不支持的转义 \\${esc}`);
        out += escMap[esc];
        pos++;
        continue;
      }
      out += c;
      pos++;
    }
    fail('字符串未闭合');
  }

  function parseNumber() {
    const m = /^-?\d+(\.\d+)?/.exec(src.slice(pos));
    if (!m) fail('非法数字');
    pos += m[0].length;
    if (/[A-Za-z_$]/.test(src[pos] ?? '')) fail('数字后不应紧跟标识符');
    return Number(m[0]);
  }

  function parseValue() {
    skipWs();
    if (pos >= src.length) fail('意外的输入结束');
    const c = src[pos];
    if (c === '{') { pos++; return parseObject(); }
    if (c === '[') { pos++; return parseArray(); }
    if (c === "'") return parseString();
    if (c === '-' || /\d/.test(c)) return parseNumber();
    const m = /^[A-Za-z_$][\w$]*/.exec(src.slice(pos));
    if (m) {
      const word = m[0];
      if (word === 'true') { pos += 4; return true; }
      if (word === 'false') { pos += 5; return false; }
      if (word === 'null') { pos += 4; return null; }
      if (Object.prototype.hasOwnProperty.call(identifiers, word)) {
        pos += word.length;
        return identifiers[word];
      }
      fail(`不允许的裸标识符 ${word}`);
    }
    fail(`非法字符 ${JSON.stringify(c)}`);
  }

  function parseField() {
    skipWs();
    let key;
    if (src[pos] === "'") {
      key = parseString();
    } else {
      const m = /^[A-Za-z_$][\w$]*/.exec(src.slice(pos));
      if (!m) fail('对象 key 应为标识符或单引号字符串');
      key = m[0];
      pos += key.length;
    }
    skipWs();
    if (!eat(':')) fail('对象 key 后应为 :');
    return [key, parseValue()];
  }

  function parseArray() {
    const arr = [];
    skipWs();
    if (eat(']')) return arr; // 空数组
    for (;;) {
      skipWs();
      if (src[pos] === ',') { pos++; continue; } // 稀疏空槽，跳过（与原数组语义一致）
      arr.push(parseValue());
      skipWs();
      if (eat(',')) {
        skipWs();
        if (eat(']')) return arr; // 尾逗号
        continue;
      }
      if (eat(']')) return arr;
      fail('数组元素后应为 , 或 ]');
    }
  }

  function parseObject() {
    const obj = {};
    skipWs();
    if (eat('}')) return obj; // 空对象
    for (;;) {
      const [key, val] = parseField();
      obj[key] = val;
      skipWs();
      if (eat(',')) {
        skipWs();
        if (eat('}')) return obj; // 尾逗号
        continue;
      }
      if (eat('}')) return obj;
      fail('对象字段后应为 , 或 }');
    }
  }

  if (fields) {
    // 顶层按对象字段序列解析
    const obj = {};
    for (;;) {
      skipWs();
      if (pos >= src.length) break;
      const [key, val] = parseField();
      obj[key] = val;
      skipWs();
      if (eat(',')) continue;
      if (pos >= src.length) break;
      fail('字段后应为 , 或输入结束');
    }
    return obj;
  }
  // 顶层按数组元素序列解析
  const arr = [];
  for (;;) {
    skipWs();
    if (pos >= src.length) break;
    if (src[pos] === ',') { pos++; continue; } // 稀疏空槽，跳过
    arr.push(parseValue());
    skipWs();
    if (eat(',')) continue;
    if (pos >= src.length) break;
    fail('值后应为 , 或输入结束');
  }
  return arr;
}

function parseStratagemDB(html) {
  const arrText = extractLiteral(html, 'const defaultStratagemDB = [', /\r?\n[ \t]*\];/, 'defaultStratagemDB');
  const db = parseLiteral(arrText);
  if (!Array.isArray(db) || db.length === 0) throw new Error('defaultStratagemDB 解析结果为空');
  return db.map((e) => ({
    id: e.id,
    grp: e.grp,
    name: e.name,
    aliases: cleanArray(e.aliases),
    ocr: cleanArray(e.ocr),
    seq: Array.isArray(e.seq) ? e.seq : [],
    icon: e.icon,
  }));
}

function parseGameSettings(html) {
  const setText = extractLiteral(html, 'let gameSettings = {', /\r?\n[ \t]*\};/, 'gameSettings');
  return parseLiteral(setText, { fields: true, identifiers: { DEFAULT_SLOT_COUNT: 10 } });
}

module.exports = { extractLiteral, cleanArray, parseLiteral, parseStratagemDB, parseGameSettings };
