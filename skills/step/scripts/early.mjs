#!/usr/bin/env node
// early.mjs — early(https://early.polls.co.kr)에 내 서비스와 '쓰는 중' 미션을 올리는 작은 도구.
//
// Node 18 이상, 의존성 없음. 결과는 표준 출력에 JSON 하나:
//   성공  {"ok": true, "data": …}            (종료 코드 0)
//   실패  {"ok": false, "error": "<코드>", …}  (종료 코드 1)
//
// 할 수 있는 일은 early의 "연결한 도구" API(/api/connect/v1)가 허락한 것뿐이다 — 서비스 올리기·고치기,
// 쓰는 중 미션 만들기·고치기, 크레딧 잔액 보기. 미션을 여는 일과 크레딧을 쓰는 일은 웹에서 사람이 한다.
//
// 토큰은 ~/.config/early/credentials.json(나만 읽는 파일)에만 둔다. 어떤 출력에도 싣지 않는다.

import { chmod, mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, extname, join, resolve, sep } from 'node:path';

const VERSION = '0.1.1';
const DEFAULT_BASE = 'https://early.polls.co.kr';
const API = '/api/connect/v1';
const DEFAULT_TOOL = 'AI 코딩 도구';
const WAIT_SECONDS = 50; // login --wait 한 번이 기다리는 시간 — 도구의 명령 제한 시간 안에 끝나게 짧게
const REQUEST_MS = 30_000;
const POLL_MS = 10_000; // 승인을 묻는 요청 하나
const UPLOAD_MS = 100_000; // 이미지를 싣는 요청 — 도구가 명령을 끊기(보통 2분) 전에 답하게
// 새 판 알림 — 배포된 판은 저장소 기본 가지의 매니페스트에 적힌 것이다. 하루에 한 번만 묻고, 아무것도 보내지 않는다.
const RELEASE_URL = 'https://raw.githubusercontent.com/prod-wtkim/early-plugin/main/.claude-plugin/plugin.json';
const RELEASE_CHECK_MS = 24 * 60 * 60 * 1000;
const RELEASE_MS = 3_000;
const UPDATE_HOW = {
  claude_code: '`/plugin marketplace update early-polls` 뒤 `/plugin update early@early-polls` (터미널에서는 `claude plugin update early@early-polls`), 그다음 `/reload-plugins`',
  codex: '`codex plugin marketplace upgrade early-polls` 뒤 `codex plugin add early@early-polls`',
};
const STUDY_FILE_MAX = 1024 * 1024; // 미션 파일은 작다 — 엉뚱한 파일을 통째로 읽지 않게
const IMAGE_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};
const PROJECT_FIELDS = ['name', 'tagline', 'url', 'platform', 'category'];
const SWITCHES = new Set(['wait', 'no-open', 'force']); // 값을 받지 않는 옵션
const REPEATED = new Set(['image']); // 여러 번 줄 수 있는 옵션

// 명령마다 받는 옵션 — 여기 없는 옵션은 거절한다(오타가 조용히 지나가지 않게)
const COMMANDS = {
  login: {
    options: ['tool', 'wait', 'timeout', 'no-open', 'force'],
    help: '연결을 시작한다(--tool <이름>). 승인 링크를 돌려준다. --wait 로 승인을 기다린다(--timeout <초>)',
  },
  logout: { options: [], help: '이 컴퓨터에 둔 토큰을 지운다' },
  spec: { options: [], help: '올릴 수 있는 것의 설명서(질문 유형·한도) — 실행할 때마다 읽는다' },
  me: { options: [], help: '내 크레딧 잔액, 서비스 수와 한도' },
  projects: { options: [], help: '내 서비스 목록(서비스마다 미션의 상태와 웹 주소)' },
  studies: { options: ['project'], help: '서비스의 미션 목록: --project <id>' },
  study: { options: ['id'], help: '미션 하나: --id <id>' },
  'create-project': {
    options: [...PROJECT_FIELDS, 'image'],
    help: '서비스 올리기: --name --tagline --url --platform --category --image <파일>(여러 번)',
  },
  'update-project': {
    options: ['id', ...PROJECT_FIELDS, 'image'],
    help: '서비스 고치기(보낸 것만): --id <id> [--name …] [--image <파일> …]',
  },
  'create-study': {
    options: ['project', 'file'],
    help: "'쓰는 중' 미션 만들기: --project <id> --file <미션.json>",
  },
  'update-study': {
    options: ['id', 'file'],
    help: "'쓰는 중' 미션을 통째로 바꾸기: --id <id> --file <미션.json>",
  },
};

class Fail extends Error {
  constructor(error, extra = {}) {
    super(error);
    this.error = error;
    this.extra = extra;
  }
}

function out(payload) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

// ---- 인자 ----

function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (typeof command !== 'string' || !Object.hasOwn(COMMANDS, command)) {
    const usage = Object.fromEntries(Object.entries(COMMANDS).map(([name, c]) => [name, c.help]));
    throw new Fail('unknown_command', { commands: Object.keys(COMMANDS), usage });
  }
  const allowed = new Set(COMMANDS[command].options);
  const opts = {};
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (!arg.startsWith('--')) throw new Fail('usage', { hint: `알 수 없는 인자: ${arg}` });
    const eq = arg.indexOf('=');
    const key = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (!allowed.has(key)) {
      throw new Fail('usage', { hint: `${command} 에는 --${key} 옵션이 없어요`, options: [...allowed] });
    }
    let value;
    if (SWITCHES.has(key)) {
      if (eq !== -1) throw new Fail('usage', { hint: `--${key} 는 값을 받지 않아요` });
      value = true;
    } else if (eq !== -1) {
      value = arg.slice(eq + 1);
    } else {
      value = rest[i + 1];
      if (value === undefined) throw new Fail('usage', { hint: `--${key} 에 값이 없어요` });
      i += 1;
    }
    if (REPEATED.has(key)) (opts[key] ??= []).push(value);
    else if (Object.hasOwn(opts, key)) throw new Fail('usage', { hint: `--${key} 를 두 번 줬어요` });
    else opts[key] = value;
  }
  return { command, opts };
}

function idOf(opts, key) {
  const value = opts[key];
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,17}$/.test(value)) {
    throw new Fail('id_invalid', { hint: `--${key} 에 번호를 주세요` });
  }
  return value;
}

// ---- 주소와 저장 ----

/** https 이거나, 내 컴퓨터를 가리키는 http 인가 */
function safeScheme(url) {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return url.protocol === 'https:' || (url.protocol === 'http:' && local);
}

function baseUrl() {
  const raw = process.env.EARLY_BASE_URL || DEFAULT_BASE;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Fail('base_url_invalid', { hint: 'EARLY_BASE_URL 을 확인해 주세요' });
  }
  // 토큰이 평문으로 나가지 않게 — http 는 내 컴퓨터일 때만
  if (!safeScheme(url)) {
    throw new Fail('base_url_invalid', { hint: 'https 주소만 쓸 수 있어요(내 컴퓨터는 http 도 돼요)' });
  }
  return url.origin;
}

function configDir() {
  if (process.env.EARLY_CONFIG_DIR) return resolve(process.env.EARLY_CONFIG_DIR);
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'early');
}

async function readStore(name) {
  let text;
  try {
    text = await readFile(join(configDir(), name), 'utf8');
  } catch {
    return {}; // 아직 없다
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    /* 아래에서 알린다 */
  }
  // 깨진 파일을 빈 것으로 읽고 덮어쓰면 다른 주소의 토큰까지 사라진다
  throw new Fail('store_invalid', { hint: `${join(configDir(), name)} 파일이 깨졌어요. 지우고 login 으로 다시 연결해 주세요` });
}

async function writeStore(name, value) {
  const dir = configDir();
  const made = await mkdir(dir, { recursive: true, mode: 0o700 });
  if (made) {
    await chmod(dir, 0o700).catch(() => {}); // 우리가 만든 폴더만 — 이미 있던 폴더의 권한은 건드리지 않는다
  }
  // 누가 이 폴더를 저장소 안에 두더라도 토큰이 커밋되지 않게
  await writeFile(join(dir, '.gitignore'), '*\n', { flag: 'wx', mode: 0o600 }).catch(() => {});
  // 새 파일에 다 쓴 뒤 바꿔 넣는다 — 느슨한 권한의 옛 파일에 토큰을 쓰거나, 반쯤 쓴 파일을 읽히지 않게
  const temp = join(dir, `.${name}.${process.pid}.tmp`);
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temp, join(dir, name));
}

async function setEntry(name, base, entry) {
  const store = await readStore(name);
  if (entry === null) {
    if (!Object.hasOwn(store, base)) return;
    delete store[base];
  } else {
    store[base] = entry;
  }
  await writeStore(name, store);
}

/** 쓸 토큰과 그 출처. EARLY_TOKEN 이 파일보다 먼저다. */
async function currentToken(base) {
  if (process.env.EARLY_TOKEN) return { token: process.env.EARLY_TOKEN, from: 'env' };
  const entry = (await readStore('credentials.json'))[base];
  if (entry && typeof entry.token === 'string' && entry.token) return { token: entry.token, from: 'file' };
  return null;
}

// ---- 요청 ----

async function request(base, method, path, { token, json, form, timeoutMs = REQUEST_MS } = {}) {
  const headers = { accept: 'application/json', 'user-agent': `early-plugin/${VERSION}` };
  if (token) headers.authorization = `Bearer ${token}`;
  let body;
  if (json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(json);
  } else if (form) {
    body = form; // content-type 과 boundary 는 fetch 가 붙인다
  }
  let res;
  let text;
  try {
    res = await fetch(`${base}${API}${path}`, {
      method,
      headers,
      body,
      redirect: 'manual', // 다른 곳으로 넘기는 답을 따라가지 않는다 — 토큰이 따라 나간다
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await res.text();
  } catch (e) {
    throw new Fail('network', { hint: `early에 닿지 못했어요(${base})`, message: String(e?.cause?.code || e?.name || 'error') });
  }
  const { status } = res;
  if (status >= 300 && status < 400) {
    throw new Fail('redirect_refused', { status, hint: 'early가 다른 주소로 넘기려 했어요. EARLY_BASE_URL 을 확인해 주세요' });
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    // 막는 화면(HTML) 같은 것 — 받은 내용은 싣지 않는다
    if (status === 429) throw rateLimited(status);
    if (status === 413) throw new Fail('too_large', { status, hint: '보낸 것이 너무 커요. 이미지의 크기를 줄여 주세요' });
    if (status === 403) throw new Fail('blocked', { status, hint: 'early 앞의 보호 장치가 요청을 막았어요. 다시 해도 같으면 early에 알려 주세요' });
    throw new Fail('unexpected_response', { status, hint: 'early가 JSON 이 아닌 답을 줬어요. 잠시 뒤 다시 해 보세요' });
  }
  return { status, data };
}

function rateLimited(status) {
  return new Fail('rate_limited', { status, hint: '잠시(1분쯤) 뒤에 다시 해 주세요' });
}

/** 모양 오류(FastAPI 의 422 목록)에서 어디가·무엇이 틀렸는지만 남긴다.
 * 서버는 받은 본문을 `input` 으로 되돌려 준다 — 그대로 싣으면 보낸 내용이 대화에 지나간다. */
function shapeErrors(detail) {
  if (!Array.isArray(detail)) return undefined;
  return detail.slice(0, 20).map((item) => ({
    loc: Array.isArray(item?.loc) ? item.loc.filter((part) => ['string', 'number'].includes(typeof part)) : [],
    type: typeof item?.type === 'string' ? item.type : 'invalid',
    msg: typeof item?.msg === 'string' ? item.msg.slice(0, 200) : '',
  }));
}

/** 4xx·5xx 를 실패로 바꾼다. 서버의 코드 문자열(detail)은 그대로 돌려준다 — 읽고 고칠 수 있게. */
function failFrom(status, data) {
  const detail = data && typeof data === 'object' ? data.detail : undefined;
  if (status === 429) return rateLimited(status);
  if (status >= 500) return new Fail('server_error', { status });
  if (status === 404) return new Fail('not_found', { status, hint: '그 번호의 내 서비스·미션이 없어요' });
  if (typeof detail === 'string' && /^[a-z0-9_]+(:[0-9]+)?$/.test(detail)) return new Fail(detail, { status });
  return new Fail('invalid_request', { status, detail: shapeErrors(detail) });
}

/** 토큰으로 부른다. 끊긴 연결(401)이면 이 컴퓨터의 토큰을 지운다. */
async function api(method, path, body = {}) {
  const base = baseUrl();
  const current = await currentToken(base);
  const hint = 'login 으로 연결해 주세요';
  if (!current) throw new Fail('not_connected', { hint });
  const { status, data } = await request(base, method, path, { ...body, token: current.token });
  if (status === 401) {
    if (current.from === 'file') await setEntry('credentials.json', base, null);
    throw new Fail('not_connected', {
      status,
      hint: current.from === 'env' ? 'EARLY_TOKEN 의 토큰을 early가 받지 않아요' : `연결이 끊겼어요. ${hint}`,
    });
  }
  if (status >= 400) throw failFrom(status, data);
  return data;
}

// ---- 새 판 알림 ----

const VERSION_SHAPE = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;

function newer(latest, current) {
  const a = VERSION_SHAPE.exec(latest);
  const b = VERSION_SHAPE.exec(current);
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i += 1) {
    if (Number(a[i]) !== Number(b[i])) return Number(a[i]) > Number(b[i]);
  }
  return false;
}

async function latestRelease() {
  const url = new URL(process.env.EARLY_RELEASE_URL || RELEASE_URL);
  if (!safeScheme(url)) return null;
  // 토큰도, 이 컴퓨터를 가리키는 값도 싣지 않는다
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(RELEASE_MS) });
  if (!res.ok) return null;
  const version = JSON.parse((await res.text()).slice(0, 20_000))?.version;
  return typeof version === 'string' && VERSION_SHAPE.test(version) ? version : null;
}

/** 배포된 판이 내 것보다 새로우면 알릴 것을 돌려준다. 무엇이 잘못돼도 조용히 넘어간다 — 하던 일을 막지 않는다. */
async function updateNotice() {
  if (process.env.EARLY_NO_UPDATE_CHECK) return null;
  try {
    const kept = await readStore('update.json').catch(() => ({}));
    let { latest } = kept;
    const fresh = Number.isFinite(kept.checked_at) && Math.abs(Date.now() - kept.checked_at) < RELEASE_CHECK_MS;
    if (!fresh) {
      latest = await latestRelease().catch(() => null);
      // 알아내지 못한 날도 적어 둔다 — 실행할 때마다 다시 묻지 않게
      await writeStore('update.json', { checked_at: Date.now(), latest }).catch(() => {});
    }
    if (typeof latest !== 'string' || !newer(latest, VERSION)) return null;
    return { current: VERSION, latest, how: UPDATE_HOW, changes: 'https://github.com/prod-wtkim/early-plugin/blob/main/CHANGELOG.md' };
  } catch {
    return null;
  }
}

// ---- 연결 ----

/** 서버가 준 승인 링크가 같은 사이트의 승인 화면일 때만 쓴다.
 * 다른 사이트의 링크를 보여 주면, 남이 시작한 연결을 사용자가 승인하게 만들 수 있다. */
function approvalUrl(base, raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    url = null;
  }
  if (!url || url.origin !== base || url.pathname !== '/connect') {
    throw new Fail('verify_url_invalid', {
      hint: 'early가 준 승인 링크가 이 주소의 것이 아니에요. EARLY_BASE_URL 이 early의 주소와 같은지 확인해 주세요',
    });
  }
  return url.href;
}

/** 브라우저를 열어 본다. 열렸는지는 알 수 없다 — 링크는 언제나 사용자에게 보여 준다. */
function openInBrowser(url) {
  if (process.env.EARLY_NO_OPEN) return false;
  let command;
  let args;
  if (process.platform === 'darwin') [command, args] = ['open', [url]];
  else if (process.platform === 'win32') [command, args] = ['rundll32', ['url.dll,FileProtocolHandler', url]];
  else [command, args] = ['xdg-open', [url]];
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true }); // 셸을 거치지 않는다
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function waitingView(base, pending, extra = {}) {
  return {
    verify_url: approvalUrl(base, pending.verify_url),
    user_code: String(pending.user_code),
    expires_in: Math.max(0, Math.round((pending.expires_at - Date.now()) / 1000)),
    ...extra,
  };
}

async function loginStart(opts) {
  const base = baseUrl();
  const current = await currentToken(base);
  if (current && !opts.force) {
    const { status, data } = await request(base, 'GET', '/me', { token: current.token });
    if (status === 200) return { status: 'connected', ...data };
    if (status !== 401) throw failFrom(status, data);
    if (current.from === 'env') throw new Fail('not_connected', { hint: 'EARLY_TOKEN 의 토큰을 early가 받지 않아요' });
    await setEntry('credentials.json', base, null);
  }
  let pending = (await readStore('pending.json'))[base];
  const alive = pending && pending.expires_at - Date.now() > 30_000;
  if (!alive) {
    const tool = (opts.tool || process.env.EARLY_TOOL_NAME || DEFAULT_TOOL).trim();
    const { status, data } = await request(base, 'POST', '/links', { json: { tool_name: tool } });
    if (status >= 400) throw failFrom(status, data);
    const usable =
      typeof data.device_code === 'string' &&
      typeof data.user_code === 'string' &&
      Number.isFinite(data.expires_in) &&
      data.expires_in > 0;
    if (!usable) throw new Fail('unexpected_response', { status });
    approvalUrl(base, data.verify_url); // 쓸 수 없는 링크면 기다릴 것도 남기지 않는다
    pending = {
      device_code: data.device_code,
      user_code: data.user_code,
      verify_url: data.verify_url,
      expires_at: Date.now() + data.expires_in * 1000,
      interval: Number.isFinite(data.interval) ? data.interval : 3,
    };
    await setEntry('pending.json', base, pending);
  }
  const view = waitingView(base, pending, { status: 'waiting_for_approval' });
  return {
    ...view,
    browser_open_attempted: opts['no-open'] ? false : openInBrowser(view.verify_url),
    next: '사용자에게 링크와 코드를 보여 준 뒤 login --wait 를 부른다',
  };
}

async function loginWait(opts) {
  const base = baseUrl();
  const pending = (await readStore('pending.json'))[base];
  if (!pending) throw new Fail('no_pending_login', { hint: '먼저 login 으로 연결을 시작해 주세요' });
  const seconds = opts.timeout === undefined ? WAIT_SECONDS : Number(opts.timeout);
  if (!Number.isFinite(seconds) || seconds < 0) throw new Fail('usage', { hint: '--timeout 에 초를 주세요' });
  const until = Math.min(Date.now() + seconds * 1000, pending.expires_at);
  const pause = Math.min(Math.max(1, Number(pending.interval) || 0), 30) * 1000; // 서버가 0을 줘도 쉬지 않고 묻지 않는다
  for (;;) {
    const { status, data } = await request(base, 'POST', '/links/token', {
      json: { device_code: pending.device_code },
      timeoutMs: POLL_MS,
    });
    if (status === 410) {
      await setEntry('pending.json', base, null);
      throw new Fail('link_expired', { status, hint: '승인 시간이 지났어요. login 으로 다시 시작해 주세요' });
    }
    if (status >= 400) throw failFrom(status, data);
    if (data.status === 'approved' && typeof data.token === 'string' && data.token) {
      await setEntry('credentials.json', base, { token: data.token, saved_at: new Date().toISOString() });
      await setEntry('pending.json', base, null);
      return { status: 'connected' };
    }
    if (Date.now() + pause >= until) return waitingView(base, pending, { status: 'pending' });
    await new Promise((done) => setTimeout(done, pause));
  }
}

async function logout() {
  const base = baseUrl();
  await setEntry('credentials.json', base, null);
  await setEntry('pending.json', base, null);
  return {
    status: 'logged_out',
    note: `이 컴퓨터의 토큰을 지웠어요. early 쪽 연결은 ${base}/me#connections 의 "끊기"로 끊어요`,
  };
}

// ---- 올리기 ----

async function imagePart(path) {
  const full = resolve(path);
  const type = IMAGE_TYPES[extname(full).toLowerCase()];
  if (!type) throw new Fail('image_type', { path, hint: 'png·jpg·webp·gif 파일만 올릴 수 있어요' });
  let info;
  try {
    info = await stat(full);
  } catch {
    throw new Fail('image_not_found', { path });
  }
  if (!info.isFile()) throw new Fail('image_not_found', { path });
  return { name: basename(full), blob: new Blob([await readFile(full)], { type }) };
}

async function projectForm(opts, { mustChange = false } = {}) {
  const parts = await Promise.all((opts.image ?? []).map(imagePart)); // 서버를 부르기 전에 파일부터 본다
  const form = new FormData();
  let sent = parts.length;
  for (const field of PROJECT_FIELDS) {
    if (opts[field] !== undefined) {
      form.append(field, opts[field]);
      sent += 1;
    }
  }
  if (mustChange && sent === 0) throw new Fail('usage', { hint: '바꿀 것을 하나 이상 주세요' });
  for (const part of parts) form.append('files', part.blob, part.name);
  return form;
}

async function insideConfigDir(full) {
  const real = (path) => realpath(path).catch(() => path);
  const [file, dir] = await Promise.all([real(full), real(configDir())]);
  return file === dir || file.startsWith(dir + sep);
}

/** 미션 파일을 읽는다. 미션 모양이 아닌 JSON 은 보내지 않는다 — 토큰 파일이나 키 파일이 잘못 넘어와도 early로 가지 않게. */
async function studyBody(opts) {
  if (!opts.file) throw new Fail('usage', { hint: '--file <미션.json> 을 주세요' });
  const full = resolve(opts.file);
  const wrong = () =>
    new Fail('study_file_invalid', { path: opts.file, hint: '미션 파일이 아니에요. task_text 와 questions 가 든 JSON 파일을 주세요' });
  if (await insideConfigDir(full)) throw wrong();
  let info;
  try {
    info = await stat(full);
  } catch {
    throw new Fail('file_not_found', { path: opts.file });
  }
  if (!info.isFile()) throw new Fail('file_not_found', { path: opts.file });
  if (info.size > STUDY_FILE_MAX) throw wrong();
  let body;
  try {
    body = JSON.parse(await readFile(full, 'utf8'));
  } catch {
    throw new Fail('json_invalid', { path: opts.file, hint: '미션 파일이 JSON 이 아니에요' });
  }
  const shaped =
    body && typeof body === 'object' && !Array.isArray(body) && typeof body.task_text === 'string' && Array.isArray(body.questions);
  if (!shaped) throw wrong();
  return body;
}

const HANDLERS = {
  login: (opts) => (opts.wait ? loginWait(opts) : loginStart(opts)),
  logout,
  spec: async () => {
    const { status, data } = await request(baseUrl(), 'GET', '/spec');
    if (status >= 400) throw failFrom(status, data);
    return data;
  },
  me: () => api('GET', '/me'),
  projects: () => api('GET', '/projects'),
  studies: (opts) => api('GET', `/projects/${idOf(opts, 'project')}/studies`),
  study: (opts) => api('GET', `/studies/${idOf(opts, 'id')}`),
  'create-project': async (opts) =>
    api('POST', '/projects', { form: await projectForm(opts), timeoutMs: UPLOAD_MS }),
  'update-project': async (opts) => {
    const id = idOf(opts, 'id');
    return api('PATCH', `/projects/${id}`, { form: await projectForm(opts, { mustChange: true }), timeoutMs: UPLOAD_MS });
  },
  'create-study': async (opts) => {
    const id = idOf(opts, 'project');
    return api('POST', `/projects/${id}/studies`, { json: await studyBody(opts) });
  },
  'update-study': async (opts) => {
    const id = idOf(opts, 'id');
    return api('PUT', `/studies/${id}`, { json: await studyBody(opts) });
  },
};

async function main() {
  const { command, opts } = parseArgs(process.argv.slice(2));
  const data = await HANDLERS[command](opts);
  // 설명서는 실행할 때마다 읽는다 — 그때 새 판이 나왔는지도 함께 알린다
  const update = command === 'spec' ? await updateNotice() : null;
  out(update ? { ok: true, data, update } : { ok: true, data });
}

main().catch((e) => {
  if (e instanceof Fail) {
    out({ ok: false, error: e.error, ...e.extra });
  } else if (['EPERM', 'EACCES', 'EROFS'].includes(e?.code)) {
    // 샌드박스 안에서 돌면 홈 폴더에 쓰지 못한다 — 폴더를 저장소 안으로 옮기는 것은 답이 아니다
    out({
      ok: false,
      error: 'store_unwritable',
      hint: `${configDir()} 에 쓸 수 없어요. 이 명령을 샌드박스 밖에서 실행하게 해 주세요(토큰 폴더를 저장소 안으로 옮기지 않는다)`,
    });
  } else {
    out({ ok: false, error: 'unexpected', message: String(e?.code || e?.name || 'error') });
  }
  process.exitCode = 1;
});
