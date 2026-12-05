// early.mjs 를 진짜 프로세스로 띄워, 가짜 early 서버에 대고 본다. 의존성 없음: node --test
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, stat, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'skills', 'auto', 'scripts', 'early.mjs');
const TOKEN = 'early_' + 'x'.repeat(43);
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

let server;
let base;
let dir; // 설정 폴더(토큰이 놓이는 곳)
let work; // 이미지·미션 파일을 두는 곳
let seen; // 서버가 받은 요청들
let state; // 가짜 서버의 상태

function reply(res, status, body, headers = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': typeof body === 'string' ? 'text/html' : 'application/json',
    ...headers,
  });
  res.end(text);
}

async function handle(req, res) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks);
  const entry = {
    method: req.method,
    path: req.url,
    auth: req.headers.authorization ?? null,
    type: req.headers['content-type'] ?? '',
    raw,
  };
  seen.push(entry);
  const authed = entry.auth === `Bearer ${TOKEN}`;
  const p = `${req.method} ${req.url}`;

  if (p === 'GET /api/connect/v1/spec') return reply(res, 200, { version: 1, question_kinds: [] });
  if (p === 'POST /api/connect/v1/links') {
    if (state.linkStatus) return reply(res, state.linkStatus, { detail: state.linkDetail });
    return reply(res, 201, {
      device_code: 'device-secret-code',
      user_code: 'ABCD-EFGH',
      verify_url: `${base}/connect?code=ABCD-EFGH`,
      expires_in: 600,
      interval: 0,
    });
  }
  if (p === 'POST /api/connect/v1/links/token') {
    const body = JSON.parse(raw.toString());
    if (body.device_code !== 'device-secret-code') return reply(res, 410, { detail: 'link_expired' });
    if (state.expired) return reply(res, 410, { detail: 'link_expired' });
    state.polls += 1;
    if (state.polls < state.approveAfter) return reply(res, 200, { status: 'pending', token: null });
    return reply(res, 200, { status: 'approved', token: TOKEN });
  }
  if (!req.url.startsWith('/api/connect/v1/')) return reply(res, 404, { detail: 'Not Found' });
  if (state.html) return reply(res, 403, '<html>Just a moment...</html>');
  if (!authed) return reply(res, 401, { detail: 'not_authenticated' });

  if (p === 'GET /api/connect/v1/me') return reply(res, 200, { credits: 1000, projects: { count: 0, max: 20 } });
  if (p === 'GET /api/connect/v1/projects') return reply(res, 200, []);
  if (p === 'POST /api/connect/v1/projects') {
    if (state.projectError) return reply(res, 422, { detail: state.projectError });
    return reply(res, 201, { id: 7, name: '서비스', web_url: `${base}/projects/7`, studies: [] });
  }
  if (p === 'PATCH /api/connect/v1/projects/7') return reply(res, 200, { id: 7, web_url: `${base}/projects/7` });
  if (p === 'GET /api/connect/v1/projects/7/studies') return reply(res, 200, []);
  if (p === 'POST /api/connect/v1/projects/7/studies') {
    return reply(res, 201, { id: 3, status: 'draft', hold_amount: 300, web_url: `${base}/studies/3` });
  }
  if (p === 'GET /api/connect/v1/studies/3') return reply(res, 200, { id: 3, status: 'draft' });
  if (p === 'PUT /api/connect/v1/studies/3') return reply(res, 200, { id: 3, status: 'draft' });
  return reply(res, 404, { detail: 'Not Found' });
}

function run(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      env: {
        PATH: process.env.PATH,
        EARLY_BASE_URL: base,
        EARLY_CONFIG_DIR: dir,
        EARLY_NO_OPEN: '1', // 테스트가 브라우저를 열지 않게
        ...env,
      },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => {
      let json = null;
      try {
        json = JSON.parse(stdout);
      } catch {
        /* 아래에서 본다 */
      }
      resolve({ code, stdout, stderr, json });
    });
  });
}

async function saveToken() {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'credentials.json'), JSON.stringify({ [base]: { token: TOKEN } }));
}

async function stored() {
  try {
    return JSON.parse(await readFile(join(dir, 'credentials.json'), 'utf8'));
  } catch {
    return {};
  }
}

before(async () => {
  server = createServer((req, res) => handle(req, res).catch((e) => reply(res, 500, { detail: String(e) })));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

beforeEach(async () => {
  seen = [];
  state = { polls: 0, approveAfter: 1, expired: false, html: false, projectError: null, linkStatus: 0, linkDetail: '' };
  dir = join(await mkdtemp(join(tmpdir(), 'early-cfg-')), 'early');
  work = await mkdtemp(join(tmpdir(), 'early-work-'));
});

// ---- 연결 ----

test('login 은 링크와 코드를 보여 주고, device_code 는 출력하지 않는다', async () => {
  const r = await run(['login', '--tool', 'Claude Code']);
  assert.equal(r.code, 0);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.data.status, 'waiting_for_approval');
  assert.equal(r.json.data.verify_url, `${base}/connect?code=ABCD-EFGH`);
  assert.equal(r.json.data.user_code, 'ABCD-EFGH');
  assert.ok(!r.stdout.includes('device-secret-code'));
  const sent = JSON.parse(seen[0].raw.toString());
  assert.deepEqual(sent, { tool_name: 'Claude Code' });
});

test('login --wait 은 승인되면 토큰을 파일에만 둔다 — 출력에 없고, 파일은 나만 읽는다', async () => {
  state.approveAfter = 3;
  await run(['login']);
  const r = await run(['login', '--wait']);
  assert.equal(r.code, 0);
  assert.equal(r.json.data.status, 'connected');
  assert.ok(!r.stdout.includes(TOKEN) && !r.stderr.includes(TOKEN));
  assert.equal((await stored())[base].token, TOKEN);
  if (process.platform !== 'win32') {
    assert.equal((await stat(join(dir, 'credentials.json'))).mode & 0o777, 0o600);
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
  }
  assert.equal(state.polls, 3);
});

test('login --wait 은 시간이 다 되면 아직이라고 답하고, 다시 부르면 이어서 기다린다', async () => {
  state.approveAfter = 1000;
  await run(['login']);
  const r = await run(['login', '--wait', '--timeout', '0']);
  assert.equal(r.code, 0);
  assert.equal(r.json.data.status, 'pending');
  assert.equal(r.json.data.user_code, 'ABCD-EFGH');
  state.approveAfter = 0;
  assert.equal((await run(['login', '--wait'])).json.data.status, 'connected');
});

test('login 을 다시 부르면 기다리는 연결을 그대로 보여 준다(새로 시작하지 않는다)', async () => {
  await run(['login']);
  await run(['login']);
  assert.equal(seen.filter((s) => s.path === '/api/connect/v1/links').length, 1);
});

test('이미 연결돼 있으면 login 은 새로 시작하지 않는다', async () => {
  await saveToken();
  const r = await run(['login']);
  assert.equal(r.json.data.status, 'connected');
  assert.equal(seen.filter((s) => s.path === '/api/connect/v1/links').length, 0);
});

test('기다리는 연결이 없으면 login --wait 은 그렇게 알린다', async () => {
  const r = await run(['login', '--wait']);
  assert.equal(r.code, 1);
  assert.equal(r.json.error, 'no_pending_login');
});

test('승인 시간이 지나면 link_expired 로 알리고 기다리던 것을 지운다', async () => {
  await run(['login']);
  state.expired = true;
  const r = await run(['login', '--wait']);
  assert.equal(r.code, 1);
  assert.equal(r.json.error, 'link_expired');
  state.expired = false;
  assert.equal((await run(['login', '--wait'])).json.error, 'no_pending_login');
});

test('연결 시작이 막히면(429) rate_limited', async () => {
  state.linkStatus = 429;
  state.linkDetail = 'rate_limited';
  const r = await run(['login']);
  assert.equal(r.json.error, 'rate_limited');
});

test('logout 은 이 컴퓨터의 토큰을 지운다', async () => {
  await saveToken();
  const r = await run(['logout']);
  assert.equal(r.json.data.status, 'logged_out');
  assert.equal((await stored())[base], undefined);
});

// ---- 읽기 ----

test('spec 은 토큰 없이 읽는다', async () => {
  const r = await run(['spec']);
  assert.equal(r.json.data.version, 1);
  assert.equal(seen[0].auth, null);
});

test('me 는 Bearer 로 부른다', async () => {
  await saveToken();
  const r = await run(['me']);
  assert.equal(r.json.data.credits, 1000);
  assert.equal(seen[0].auth, `Bearer ${TOKEN}`);
});

test('연결이 없으면 not_connected', async () => {
  const r = await run(['me']);
  assert.equal(r.code, 1);
  assert.equal(r.json.error, 'not_connected');
  assert.equal(seen.length, 0); // 토큰이 없으면 부르지도 않는다
});

test('서버가 토큰을 거절하면(끊긴 연결) 저장한 토큰을 지우고 not_connected', async () => {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'credentials.json'), JSON.stringify({ [base]: { token: 'early_old' } }));
  const r = await run(['me']);
  assert.equal(r.json.error, 'not_connected');
  assert.equal((await stored())[base], undefined);
});

test('EARLY_TOKEN 이 파일보다 먼저다 — 거절돼도 파일은 건드리지 않는다', async () => {
  await saveToken();
  const r = await run(['me'], { EARLY_TOKEN: 'early_env' });
  assert.equal(r.json.error, 'not_connected');
  assert.equal(seen[0].auth, 'Bearer early_env');
  assert.equal((await stored())[base].token, TOKEN);
});

test('토큰은 주소별로 따로 둔다 — 다른 주소의 토큰을 보내지 않는다', async () => {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'credentials.json'), JSON.stringify({ 'https://early.polls.co.kr': { token: TOKEN } }));
  const r = await run(['me']);
  assert.equal(r.json.error, 'not_connected');
  assert.equal(seen.length, 0);
});

test('JSON 이 아닌 답(막는 화면 등)은 unexpected_response', async () => {
  await saveToken();
  state.html = true;
  const r = await run(['me']);
  assert.equal(r.code, 1);
  assert.equal(r.json.error, 'unexpected_response');
  assert.equal(r.json.status, 403);
});

test('https 가 아닌 주소는 내 컴퓨터일 때만 받는다 — 토큰이 평문으로 나가지 않게', async () => {
  const r = await run(['me'], { EARLY_BASE_URL: 'http://early.example.com' });
  assert.equal(r.json.error, 'base_url_invalid');
  assert.equal(seen.length, 0);
});

// ---- 올리기 ----

test('create-project 는 글과 이미지를 multipart 로 보낸다', async () => {
  await saveToken();
  const a = join(work, 'a.png');
  const b = join(work, 'b.png');
  await writeFile(a, PNG);
  await writeFile(b, PNG);
  const r = await run([
    'create-project', '--name', '할 일 메모', '--tagline', '한 줄 소개', '--url', 'https://todo.example.com',
    '--platform', 'web', '--category', 'productivity', '--image', a, '--image', b,
  ]);
  assert.equal(r.code, 0, r.stdout);
  assert.equal(r.json.data.id, 7);
  const req = seen.at(-1);
  assert.match(req.type, /^multipart\/form-data; boundary=/);
  const body = req.raw.toString('latin1');
  for (const field of ['name', 'tagline', 'url', 'platform', 'category']) {
    assert.ok(body.includes(`name="${field}"`), field);
  }
  assert.equal(body.split('name="files"').length - 1, 2);
  assert.ok(body.includes('filename="a.png"') && body.includes('Content-Type: image/png'));
  assert.ok(req.raw.toString('utf8').includes('할 일 메모'));
});

test('없는 이미지 파일은 서버를 부르기 전에 알린다', async () => {
  await saveToken();
  const r = await run(['create-project', '--name', 'x', '--image', join(work, 'none.png')]);
  assert.equal(r.json.error, 'image_not_found');
  assert.equal(seen.length, 0);
});

test('이미지가 아닌 확장자는 받지 않는다', async () => {
  await saveToken();
  const f = join(work, 'secrets.env');
  await writeFile(f, 'KEY=1');
  const r = await run(['create-project', '--name', 'x', '--image', f]);
  assert.equal(r.json.error, 'image_type');
  assert.equal(seen.length, 0);
});

test('서버의 검증 코드(422)는 그대로 돌려준다', async () => {
  await saveToken();
  state.projectError = 'url_invalid';
  const f = join(work, 'a.png');
  await writeFile(f, PNG);
  const r = await run(['create-project', '--name', 'x', '--url', 'http://localhost:3000', '--image', f]);
  assert.equal(r.code, 1);
  assert.deepEqual({ ok: r.json.ok, error: r.json.error, status: r.json.status }, { ok: false, error: 'url_invalid', status: 422 });
});

test('update-project 는 보낸 것만 싣는다', async () => {
  await saveToken();
  const r = await run(['update-project', '--id', '7', '--tagline', '새 소개']);
  assert.equal(r.code, 0, r.stdout);
  const body = seen.at(-1).raw.toString('utf8');
  assert.equal(seen.at(-1).method, 'PATCH');
  assert.ok(body.includes('name="tagline"') && !body.includes('name="name"') && !body.includes('name="files"'));
});

test('create-study 는 파일의 JSON 을 그대로 보낸다', async () => {
  await saveToken();
  const study = {
    task_text: '가입하고 메모를 하나 써 보세요.', minutes: 5, reward_per_response: 100, target_responses: 3,
    require_screenshot: false, questions: [{ kind: 'text', body: '불편한 점은?', required: true }],
  };
  const f = join(work, 'study.json');
  await writeFile(f, JSON.stringify(study));
  const r = await run(['create-study', '--project', '7', '--file', f]);
  assert.equal(r.code, 0, r.stdout);
  assert.equal(r.json.data.hold_amount, 300);
  assert.deepEqual(JSON.parse(seen.at(-1).raw.toString()), study);
  assert.match(seen.at(-1).type, /^application\/json/);
});

test('update-study 는 PUT 으로 통째로 바꾼다', async () => {
  await saveToken();
  const f = join(work, 'study.json');
  await writeFile(f, JSON.stringify({ task_text: 'x', minutes: 5, reward_per_response: 100, target_responses: 3, questions: [] }));
  const r = await run(['update-study', '--id', '3', '--file', f]);
  assert.equal(r.code, 0, r.stdout);
  assert.equal(seen.at(-1).method, 'PUT');
});

test('미션 파일이 JSON 이 아니면 json_invalid', async () => {
  await saveToken();
  const f = join(work, 'study.json');
  await writeFile(f, '{not json');
  const r = await run(['create-study', '--project', '7', '--file', f]);
  assert.equal(r.json.error, 'json_invalid');
  assert.equal(seen.length, 0);
});

test('번호가 아닌 id 는 경로에 싣지 않는다', async () => {
  await saveToken();
  const r = await run(['study', '--id', '3/../../me']);
  assert.equal(r.json.error, 'id_invalid');
  assert.equal(seen.length, 0);
});

test('studies · study 읽기', async () => {
  await saveToken();
  assert.deepEqual((await run(['studies', '--project', '7'])).json.data, []);
  assert.equal((await run(['study', '--id', '3'])).json.data.id, 3);
});

test('모르는 명령은 쓸 수 있는 명령을 알려 준다', async () => {
  const r = await run(['open-study']);
  assert.equal(r.code, 1);
  assert.equal(r.json.error, 'unknown_command');
  assert.ok(r.json.commands.includes('create-study') && !r.json.commands.includes('open-study'));
});

// ---- 사본 ----

test('스킬마다 든 early.mjs · reference.md 는 같은 파일이다', async () => {
  for (const name of ['scripts/early.mjs', 'reference.md']) {
    const a = await readFile(join(ROOT, 'skills', 'auto', name), 'utf8');
    const b = await readFile(join(ROOT, 'skills', 'step', name), 'utf8');
    assert.equal(a, b, `${name} — tools/sync.mjs 를 돌린다`);
  }
});

test('스크립트에 열기·크레딧·답 경로가 없다', async () => {
  const src = await readFile(SCRIPT, 'utf8');
  for (const word of ['/open', '/close', '/responses', '/approve', '/helpful', 'ledger']) {
    assert.ok(!src.includes(word), word);
  }
});

after(async () => {
  if (work) await rm(work, { recursive: true, force: true });
});
