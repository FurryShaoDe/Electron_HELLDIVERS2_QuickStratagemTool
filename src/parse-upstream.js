'use strict';
/**
 * 解析原版 ui/index.html：
 *  - parseStratagemDB(html)   -> defaultStratagemDB 数组（清理稀疏数组）
 *  - parseGameSettings(html)  -> gameSettings 对象
 * 供 scripts/sync-data.mjs（本地快照）与 src/data-sync.js（在线同步）共用。
 */

function extractLiteral(text, startMark, endMark, label) {
  const start = text.indexOf(startMark);
  if (start < 0) throw new Error(`[${label}] 找不到起始标记 ${startMark}`);
  const end = text.indexOf(endMark, start);
  if (end < 0) throw new Error(`[${label}] 找不到结束标记 ${endMark}`);
  return text.slice(start + startMark.length, end);
}

function cleanArray(arr) {
  if (!Array.isArray(arr)) return [];
  return arr.filter((v) => v !== null && v !== undefined && v !== '');
}

function parseStratagemDB(html) {
  const arrText = extractLiteral(html, 'const defaultStratagemDB = [', '\n        ];', 'defaultStratagemDB');
  const db = new Function(`return ([\n${arrText}\n        ])`)();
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
  const setText = extractLiteral(html, 'let gameSettings = {', '\n        };', 'gameSettings');
  return new Function('DEFAULT_SLOT_COUNT', `return ({${setText}\n        })`)(10);
}

module.exports = { extractLiteral, cleanArray, parseStratagemDB, parseGameSettings };
