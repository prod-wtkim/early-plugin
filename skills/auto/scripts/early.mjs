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

import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';

const VERSION = '0.1.0';
const DEFAULT_BASE = 'https://early.polls.co.kr';
const API = '/api/connect/v1';
const DEFAULT_TOOL = 'AI 코딩 도구';
const WAIT_SECONDS = 90; // login --wait 한 번이 기다리는 시간 — 도구의 명령 제한 시간(보통 2분)보다 짧게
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

const COMMANDS = {
  login: '연결을 시작한다(--tool <이름>). 승인 링크를 돌려준다. --wait 로 승인을 기다린다(--timeout <초>)',
  logout: '이 컴퓨터에 둔 토큰을 지운다',
  spec: '올릴 수 있는 것의 설명서(질문 유형·한도) — 실행할 때마다 읽는다',
  me: '내 크레딧 잔액, 서비스 수와 한도',
  projects: '내 서비스 목록(서비스마다 미션의 상태와 웹 주소)',
  studies: '서비스의 미션 목록: --project <id>',
  study: '미션 하나: --id <id>',
  'create-project':
    '서비스 올리기: --name --tagline --url --platform --category --image <파일>(여러 번)',
  'update-project': '서비스 고치기(보낸 것만): --id <id> [--name …] [--image <파일> …]',
  'create-study': "'쓰는 중' 미션 만들기: --project <id> --file <미션.json>",
  'update-study': "'쓰는 중' 미션을 통째로 바꾸기: --id <id> --file <미션.json>",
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
  const opts = {};
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (!arg.startsWith('--')) throw new Fail('usage', { hint: `알 수 없는 인자: ${arg}` });
    const key = arg.slice(2);
    if (SWITCHES.has(key)) {
      opts[key] = true;
      continue;
    }
    const value = rest[i + 1];
    if (value === undefined) throw new Fail('usage', { hint: `--${key} 에 값이 없어요` });
    i += 1;
    if (REPEATED.has(key)) (opts[key] ??= []).push(value);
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

function baseUrl() {
  const raw = process.env.EARLY_BASE_URL || DEFAULT_BASE;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Fail('base_url_invalid', { hint: 'EARLY_BASE_URL 을 확인해 주세요' });
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  // 토큰이 평문으로 나가지 않게 — http 는 내 컴퓨터일 때만
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Fail('base_url_invalid', { hint: 'https 주소만 쓸 수 있어요(내 컴퓨터는 http 도 돼요)' });
  }
  return url.origin;
}

function configDir() {
  if (process.env.EARLY_CONFIG_DIR) return process.env.EARLY_CONFIG_DIR;
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'early');
}

async function readStore(name) {
  try {
    const parsed = JSON.parse(await readFile(join(configDir(), name), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function writeStore(name, value) {
  const dir = configDir();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => {});
  const file = join(dir, name);
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await chmod(file, 0o600).catch(() => {}); // 이미 있던 파일이면 권한이 그대로라서
}

async function setEntry(name, base, entry) {
  const store = await readStore(name);
  if (entry === null) delete store[base];
  else store[base] = entry;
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

async function request(base, method, path, { token, json, form, timeoutMs = 30_000 } = {}) {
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
  try {
    res = await fetch(`${base}${API}${path}`, {
      method,
      headers,
      body,
      redirect: 'error', // 다른 곳으로 넘기는 답을 따라가지 않는다 — 토큰이 따라 나간다
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new Fail('network', { hint: `early에 닿지 못했어요(${base})`, message: String(e?.cause?.code || e?.name || e) });
  }
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    // 막는 화면(HTML) 같은 것 — 내용은 싣지 않는다
    throw new Fail('unexpected_response', { status: res.status, hint: 'early가 JSON 이 아닌 답을 줬어요. 잠시 뒤 다시 해 보세요' });
  }
  return { status: res.status, data };
}

/** 4xx·5xx 를 실패로 바꾼다. 서버의 코드 문자열(detail)은 그대로 돌려준다 — 읽고 고칠 수 있게. */
function failFrom(status, data) {
  const detail = data && typeof data === 'object' ? data.detail : undefined;
  if (status === 429) return new Fail('rate_limited', { status, hint: '잠시(1분쯤) 뒤에 다시 해 주세요' });
  if (status >= 500) return new Fail('server_error', { status });
  if (typeof detail === 'string') return new Fail(detail, { status });
  return new Fail('invalid_request', { status, detail });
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

// ---- 연결 ----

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

function waitingView(pending, extra = {}) {
  return {
    verify_url: pending.verify_url,
    user_code: pending.user_code,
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
    pending = {
      device_code: data.device_code,
      user_code: data.user_code,
      verify_url: data.verify_url,
      expires_at: Date.now() + data.expires_in * 1000,
      interval: data.interval,
    };
    await setEntry('pending.json', base, pending);
  }
  // 서버가 준 링크가 같은 사이트의 것일 때만 브라우저를 연다
  let sameSite = false;
  try {
    sameSite = new URL(pending.verify_url).origin === base;
  } catch {
    /* 열지 않는다 */
  }
  const opened = sameSite && !opts['no-open'] ? openInBrowser(pending.verify_url) : false;
  return waitingView(pending, {
    status: 'waiting_for_approval',
    browser_opened: opened,
    next: '사용자에게 링크와 코드를 보여 준 뒤 login --wait 를 부른다',
  });
}

async function loginWait(opts) {
  const base = baseUrl();
  const pending = (await readStore('pending.json'))[base];
  if (!pending) throw new Fail('no_pending_login', { hint: '먼저 login 으로 연결을 시작해 주세요' });
  const seconds = opts.timeout === undefined ? WAIT_SECONDS : Number(opts.timeout);
  if (!Number.isFinite(seconds) || seconds < 0) throw new Fail('usage', { hint: '--timeout 에 초를 주세요' });
  const until = Math.min(Date.now() + seconds * 1000, pending.expires_at);
  const pause = Math.max(0, Number(pending.interval) || 0) * 1000;
  for (;;) {
    const { status, data } = await request(base, 'POST', '/links/token', {
      json: { device_code: pending.device_code },
    });
    if (status === 410) {
      await setEntry('pending.json', base, null);
      throw new Fail('link_expired', { status, hint: '승인 시간이 지났어요. login 으로 다시 시작해 주세요' });
    }
    if (status >= 400) throw failFrom(status, data);
    if (data.status === 'approved' && typeof data.token === 'string') {
      await setEntry('credentials.json', base, { token: data.token, saved_at: new Date().toISOString() });
      await setEntry('pending.json', base, null);
      return { status: 'connected' };
    }
    if (Date.now() + pause >= until) return waitingView(pending, { status: 'pending' });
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

async function projectForm(opts) {
  const parts = await Promise.all((opts.image ?? []).map(imagePart)); // 서버를 부르기 전에 파일부터 본다
  const form = new FormData();
  for (const field of PROJECT_FIELDS) {
    if (opts[field] !== undefined) form.append(field, opts[field]);
  }
  for (const part of parts) form.append('files', part.blob, part.name);
  return form;
}

async function studyBody(opts) {
  if (!opts.file) throw new Fail('usage', { hint: '--file <미션.json> 을 주세요' });
  let text;
  try {
    text = await readFile(resolve(opts.file), 'utf8');
  } catch {
    throw new Fail('file_not_found', { path: opts.file });
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Fail('json_invalid', { path: opts.file, hint: '미션 파일이 JSON 이 아니에요' });
  }
}

const UPLOAD_MS = 120_000; // 이미지를 싣는 요청은 넉넉히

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
  'update-project': async (opts) =>
    api('PATCH', `/projects/${idOf(opts, 'id')}`, { form: await projectForm(opts), timeoutMs: UPLOAD_MS }),
  'create-study': async (opts) =>
    api('POST', `/projects/${idOf(opts, 'project')}/studies`, { json: await studyBody(opts) }),
  'update-study': async (opts) => api('PUT', `/studies/${idOf(opts, 'id')}`, { json: await studyBody(opts) }),
};

async function main() {
  const { command, opts } = parseArgs(process.argv.slice(2));
  const handler = HANDLERS[command];
  if (!handler) {
    throw new Fail('unknown_command', { commands: Object.keys(COMMANDS), usage: COMMANDS });
  }
  out({ ok: true, data: await handler(opts) });
}

main().catch((e) => {
  if (e instanceof Fail) out({ ok: false, error: e.error, ...e.extra });
  else out({ ok: false, error: 'unexpected', message: String(e?.message || e) });
  process.exitCode = 1;
});
