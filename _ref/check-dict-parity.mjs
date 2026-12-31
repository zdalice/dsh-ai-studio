// 词典键对齐检查：zh / en 两套词典必须一一对应，否则切到英文会出现空文案
import fs from 'node:fs';

const src = fs.readFileSync(process.argv[2], 'utf8');

function keysOf(name) {
  const i = src.indexOf('const ' + name + ' = {');
  if (i < 0) throw new Error('找不到 ' + name);
  const j = src.indexOf('\n    }', i);
  const body = src.slice(i, j);
  return new Set([...body.matchAll(/^\s{6}([A-Za-z][A-Za-z0-9_]*):/gm)].map((m) => m[1]));
}

const zh = keysOf('DICT_ZH');
const en = keysOf('DICT_EN');
const onlyZh = [...zh].filter((k) => !en.has(k));
const onlyEn = [...en].filter((k) => !zh.has(k));

console.log(`zh=${zh.size} en=${en.size}`);
console.log('onlyZh=' + JSON.stringify(onlyZh));
console.log('onlyEn=' + JSON.stringify(onlyEn));

// 代码里用到的 t('key') 是否都在词典里
const used = new Set([...src.matchAll(/\bt\('([A-Za-z][A-Za-z0-9_]*)'/g)].map((m) => m[1]));
const missing = [...used].filter((k) => !zh.has(k));
console.log('usedKeys=' + used.size);
console.log('missingFromDict=' + JSON.stringify(missing));

const bad = onlyZh.length + onlyEn.length + missing.length;
console.log(bad === 0 ? 'OK' : `FAIL (${bad})`);
if (bad) process.exit(1);
