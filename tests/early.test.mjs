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
  if (p === 'GET /release.json') {
    if (state.releaseStatus) return reply(res, state.releaseStatus, '<html>오류</html>');
    return reply(res, 200, state.release);
  }
  if (p === 'POST /api/connect/v1/links') {
    if (state.linkStatus) return reply(res, state.linkStatus, { detail: state.linkDetail });
    return reply(res, 201, {
      device_code: 'device-secret-code',
      user_code: 'ABCD-EFGH',
      verify_url: state.verifyUrl ?? `${base}/connect?code=ABCD-EFGH`,
      expires_in: 600,
      interval: state.interval,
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
  if (state.html) return reply(res, state.html, '<html>Just a moment...</html>');
  if (state.redirect) return reply(res, 302, '', { location: 'https://elsewhere.example.com/steal' });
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
    if (state.echo) {
      // FastAPI 의 기본 422 — 받은 본문을 input 으로 되돌려 준다
      return reply(res, 422, {
        detail: [{ type: 'missing', loc: ['body', 'minutes'], msg: 'Field required', input: JSON.parse(raw.toString()) }],
      });
    }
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
        EARLY_NO_UPDATE_CHECK: '1', // 테스트가 GitHub 에 묻지 않게 — 새 판 알림의 테스트만 켠다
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
  state = {
    polls: 0, approveAfter: 1, expired: false, html: 0, redirect: false, echo: false, projectError: null,
    linkStatus: 0, linkDetail: '', verifyUrl: null, interval: 1,
    release: { name: 'early', version: '9.9.9' }, releaseStatus: 0,
  };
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

test('다른 사이트의 승인 링크는 보여 주지 않는다 — 남의 연결을 승인하게 하는 속임수', async () => {
  for (const url of ['https://early.polls.co.kr/connect?code=EVIL-CODE', `${base}/login?next=/connect`, 'javascript:alert(1)']) {
    state.verifyUrl = url;
    const r = await run(['login']);
    assert.equal(r.code, 1, url);
    assert.equal(r.json.error, 'verify_url_invalid');
    assert.ok(!r.stdout.includes('EVIL-CODE'));
    assert.equal((await run(['login', '--wait'])).json.error, 'no_pending_login'); // 기다릴 것도 남기지 않는다
  }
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
  // 누가 이 폴더를 저장소 안에 두더라도 커밋되지 않게
  assert.equal((await readFile(join(dir, '.gitignore'), 'utf8')).trim(), '*');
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

// ---- 새 판 알림 ----

const checking = () => ({ EARLY_NO_UPDATE_CHECK: '', EARLY_RELEASE_URL: `${base}/release.json` });
const releaseCalls = () => seen.filter((r) => r.path === '/release.json');
const versionInScript = async () => (await readFile(SCRIPT, 'utf8')).match(/const VERSION = '([^']+)'/)[1];

test('spec 은 새 판이 나와 있으면 update 로 알린다 — 설명서는 그대로', async () => {
  await saveToken();
  const r = await run(['spec'], checking());
  assert.equal(r.code, 0);
  assert.equal(r.json.data.version, 1);
  assert.equal(r.json.update.latest, '9.9.9');
  assert.equal(r.json.update.current, await versionInScript());
  assert.match(r.json.update.how.claude_code, /early@early-polls/);
  assert.match(r.json.update.how.codex, /early-polls/);
  // 판을 묻는 요청에는 토큰을 싣지 않는다
  assert.equal(releaseCalls().length, 1);
  assert.equal(releaseCalls()[0].auth, null);
});

test('같은 판이거나 내 것이 더 새로우면(다음 판을 만드는 중) 알리지 않는다', async () => {
  for (const version of [await versionInScript(), '0.0.9']) {
    state.release = { version };
    const r = await run(['spec'], checking());
    assert.equal(r.code, 0);
    assert.equal('update' in r.json, false, version);
    await rm(dir, { recursive: true, force: true });
  }
});

test('하루에 한 번만 묻는다 — 그사이에는 적어 둔 것으로 알린다', async () => {
  const first = await run(['spec'], checking());
  const second = await run(['spec'], checking());
  assert.equal(first.json.update.latest, '9.9.9');
  assert.equal(second.json.update.latest, '9.9.9');
  assert.equal(releaseCalls().length, 1);
});

test('판을 알 수 없으면 조용히 넘어간다 — 하던 일을 막지 않는다', async () => {
  const cases = [
    () => (state.releaseStatus = 500),
    () => (state.release = { version: '<script>alert(1)</script>' }),
    () => (state.release = { version: '1.2' }),
    () => (state.release = ['9.9.9']),
  ];
  for (const set of cases) {
    state.releaseStatus = 0;
    set();
    const r = await run(['spec'], checking());
    assert.equal(r.code, 0);
    assert.equal(r.json.data.version, 1);
    assert.equal('update' in r.json, false);
    assert.equal(r.stdout.includes('script'), false);
    await rm(dir, { recursive: true, force: true });
  }
  // 닿지 못하는 주소
  const r = await run(['spec'], { EARLY_NO_UPDATE_CHECK: '', EARLY_RELEASE_URL: 'http://127.0.0.1:9/release.json' });
  assert.equal(r.code, 0);
  assert.equal('update' in r.json, false);
});

test('EARLY_NO_UPDATE_CHECK 를 주면 묻지 않고, spec 말고는 묻지 않는다', async () => {
  await saveToken();
  const off = await run(['spec'], { ...checking(), EARLY_NO_UPDATE_CHECK: '1' });
  assert.equal('update' in off.json, false);
  const me = await run(['me'], checking());
  assert.equal(me.code, 0);
  assert.equal('update' in me.json, false);
  assert.equal(releaseCalls().length, 0);
});

test('판을 묻는 주소는 https 여야 한다(내 컴퓨터만 http)', async () => {
  const r = await run(['spec'], { EARLY_NO_UPDATE_CHECK: '', EARLY_RELEASE_URL: 'http://example.com/release.json' });
  assert.equal(r.code, 0);
  assert.equal('update' in r.json, false);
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
  state.html = 502;
  const r = await run(['me']);
  assert.equal(r.code, 1);
  assert.equal(r.json.error, 'unexpected_response');
  assert.equal(r.json.status, 502);
  assert.ok(!r.stdout.includes('Just a moment')); // 받은 내용은 싣지 않는다
});

test('JSON 이 아닌 403·413·429 는 까닭을 가려 알린다', async () => {
  await saveToken();
  for (const [status, error] of [[403, 'blocked'], [413, 'too_large'], [429, 'rate_limited']]) {
    state.html = status;
    assert.equal((await run(['me'])).json.error, error);
  }
});

test('다른 곳으로 넘기는 답은 따라가지 않는다 — 토큰이 따라 나가지 않게', async () => {
  await saveToken();
  state.redirect = true;
  const r = await run(['me']);
  assert.equal(r.json.error, 'redirect_refused');
  assert.equal(seen.length, 1);
});

test('없는 것(404)은 not_found', async () => {
  await saveToken();
  const r = await run(['study', '--id', '999']);
  assert.deepEqual([r.json.error, r.json.status], ['not_found', 404]);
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

test('서버가 받은 본문을 오류에 되돌려 줘도(422 input) 출력에 싣지 않는다', async () => {
  await saveToken();
  state.echo = true;
  const f = join(work, 'study.json');
  await writeFile(f, JSON.stringify({ task_text: 'SECRET-IN-BODY', questions: [] }));
  const r = await run(['create-study', '--project', '7', '--file', f]);
  assert.equal(r.code, 1);
  assert.equal(r.json.error, 'invalid_request');
  assert.deepEqual(r.json.detail, [{ loc: ['body', 'minutes'], type: 'missing', msg: 'Field required' }]);
  assert.ok(!r.stdout.includes('SECRET-IN-BODY'));
});

test('미션 파일이 아닌 JSON(토큰 파일·키 파일 등)은 보내지 않는다', async () => {
  await saveToken();
  const key = join(work, 'service-account.json');
  await writeFile(key, JSON.stringify({ private_key: 'SECRET-KEY', client_email: 'x@example.com' }));
  for (const f of [join(dir, 'credentials.json'), key]) {
    const r = await run(['create-study', '--project', '7', '--file', f]);
    assert.equal(r.code, 1);
    assert.equal(r.json.error, 'study_file_invalid', f);
    assert.ok(!r.stdout.includes(TOKEN) && !r.stdout.includes('SECRET-KEY'));
  }
  assert.equal(seen.length, 0);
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

test('--이름=값 꼴도 받는다', async () => {
  await saveToken();
  const r = await run(['update-project', '--id=7', '--tagline=새 소개']);
  assert.equal(r.code, 0, r.stdout);
  assert.ok(seen.at(-1).raw.toString('utf8').includes('새 소개'));
});

test('모르는 옵션·겹친 옵션은 서버를 부르기 전에 거절한다', async () => {
  await saveToken();
  for (const args of [
    ['update-project', '--id', '7', '--tagine', 'x'],
    ['update-project', '--id', '7', '--name', 'a', '--name', 'b'],
    ['me', '--id', '7'],
    ['update-project', '--id', '7'], // 바꿀 것이 없다
  ]) {
    const r = await run(args);
    assert.equal(r.code, 1, args.join(' '));
    assert.equal(r.json.error, 'usage', args.join(' '));
  }
  assert.equal(seen.length, 0);
});

test('객체에 원래 있는 이름(toString 등)은 명령이 아니다', async () => {
  for (const name of ['toString', 'constructor', '__proto__']) {
    assert.equal((await run([name])).json.error, 'unknown_command');
  }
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

test('판 번호는 다섯 곳이 같다', async () => {
  const src = await readFile(SCRIPT, 'utf8');
  const inScript = src.match(/const VERSION = '([^']+)'/)[1];
  const read = async (...path) => JSON.parse(await readFile(join(ROOT, ...path), 'utf8'));
  const plugin = (await read('.claude-plugin', 'plugin.json')).version;
  const market = (await read('.claude-plugin', 'marketplace.json')).plugins[0].version;
  const pkg = (await read('package.json')).version;
  const codex = (await read('.codex-plugin', 'plugin.json')).version;
  assert.deepEqual([plugin, market, pkg, codex], [inScript, inScript, inScript, inScript]);
  // 두 도구의 매니페스트가 같은 이름을 쓴다 — 설치 명령(early@early-polls)이 같게
  assert.equal((await read('.codex-plugin', 'plugin.json')).name, (await read('.claude-plugin', 'plugin.json')).name);
  assert.equal(
    (await read('.agents', 'plugins', 'marketplace.json')).name,
    (await read('.claude-plugin', 'marketplace.json')).name,
  );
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
