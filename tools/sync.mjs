// 스킬 폴더는 따로 설치될 수 있어서 스크립트와 참고 문서를 스킬마다 둔다 — 원본은 skills/auto, 사본은 skills/step.
// 고친 뒤 `node tools/sync.mjs`. 사본이 다르면 테스트가 실패한다.
import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
for (const name of ['scripts/early.mjs', 'reference.md']) {
  const to = join(root, 'skills', 'step', name);
  await mkdir(dirname(to), { recursive: true });
  await copyFile(join(root, 'skills', 'auto', name), to);
  console.log(`skills/auto/${name} → skills/step/${name}`);
}
