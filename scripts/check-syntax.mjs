// Проверка синтаксиса и целостности импортов без сборщика.
// Запуск: node scripts/check-syntax.mjs   (или npm run check)
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const jsDir = join(root, 'js');
const files = readdirSync(jsDir).filter((f) => f.endsWith('.js'));

let errors = 0;

for (const file of files) {
  const full = join(jsDir, file);
  // 1) синтаксис
  try {
    execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
  } catch (e) {
    errors++;
    console.error(`[SYNTAX] ${file}\n${e.stderr ? e.stderr.toString() : e.message}`);
  }
  // 2) локальные импорты существуют (главная причина 404 в браузере)
  const src = readFileSync(full, 'utf8');
  const re = /from\s+['"](\.\.?\/[^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const target = resolve(dirname(full), m[1]);
    if (!existsSync(target)) {
      errors++;
      console.error(`[MISSING] ${file} → ${m[1]} не найден`);
    }
  }
}

// 3) все id из getElementById есть в index.html
const html = readFileSync(join(root, 'index.html'), 'utf8');
for (const file of files) {
  const src = readFileSync(join(jsDir, file), 'utf8');
  const re = /getElementById\(\s*['"]([^'"]+)['"]\s*\)/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (!html.includes(`id="${m[1]}"`)) {
      errors++;
      console.error(`[DOM] ${file}: нет элемента #${m[1]} в index.html`);
    }
  }
}

if (errors === 0) {
  console.log(`OK: проверено ${files.length} модулей — синтаксис, импорты и DOM-id сошлись.`);
} else {
  console.error(`Найдено проблем: ${errors}`);
  process.exitCode = 1;
}
