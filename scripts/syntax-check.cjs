'use strict';
/**
 * 全量语法检查：对 src/ renderer/ scripts/ test/ 下所有 .js/.cjs/.mjs 执行 node --check。
 * 供 CI（npm run check）与本地发布前使用。
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DIRS = ['src', 'renderer', 'scripts', 'test'];
const EXTS = ['.js', '.cjs', '.mjs'];

function collect(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) out.push(...collect(full));
    else if (EXTS.includes(path.extname(name))) out.push(full);
  }
  return out;
}

const files = DIRS.flatMap((d) => collect(path.join(ROOT, d)));
let failed = 0;
for (const file of files) {
  const r = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit', encoding: 'utf8' });
  if (r.status !== 0) {
    failed++;
    console.error(`✖ 语法错误: ${path.relative(ROOT, file)}`);
  }
}
console.log(`[syntax-check] ${files.length - failed}/${files.length} 个文件语法检查通过`);
process.exit(failed ? 1 : 0);
