// 판 번호를 한 번에 바꾼다 — 스크립트, 두 도구의 매니페스트, 마켓플레이스, package.json.
// 쓰기: node tools/bump.mjs 0.2.0  (그 뒤 node tools/sync.mjs, CHANGELOG.md 에 한 구역)
// 판 번호가 오르지 않으면 설치한 사람에게 새 내용이 가지 않는다(Claude Code 는 판 번호로 새 판을 알아본다).
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const next = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(next ?? '')) {
  console.error('쓰기: node tools/bump.mjs <주.부.수>  예) node tools/bump.mjs 0.2.0');
  process.exit(1);
}

async function edit(path, change) {
  const full = join(root, path);
  const before = await readFile(full, 'utf8');
  const after = change(before);
  if (after === before) throw new Error(`${path}: 판 번호를 찾지 못했거나 이미 ${next} 예요`);
  await writeFile(full, after);
  console.log(`${path} → ${next}`);
}

const inJson = (text) => text.replace(/("version":\s*")\d+\.\d+\.\d+(")/, `$1${next}$2`);
await edit('skills/auto/scripts/early.mjs', (t) => t.replace(/(const VERSION = ')[^']+(')/, `$1${next}$2`));
for (const path of ['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json', '.codex-plugin/plugin.json', 'package.json']) {
  await edit(path, inJson);
}
