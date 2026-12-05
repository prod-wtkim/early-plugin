# 판을 내는 법

## 가지

- **`main`은 배포된 것만 둔다.** 설치한 사람은 `main`을 받는다(`/plugin marketplace add prod-wtkim/early-plugin`은 기본 가지를 본다).
  새 판 알림도 `main`의 `.claude-plugin/plugin.json`에 적힌 판 번호를 읽는다.
- **다음 판은 `next`(또는 일마다의 가지)에서 만든다.** 거기에 무엇을 올려도 설치한 사람에게 가지 않는다.
- 급한 수정은 `main`에서 가지를 따서 고치고, 수 자리를 올려 낸 뒤 `next`에 합친다.

## 만드는 동안 — 설치해 둔 판과 부딪히지 않게

- 만드는 판을 써 볼 때는 설치하지 않고 폴더를 가리킨다. 그 세션에서만 폴더의 것이 설치한 것을 대신한다.
  - Claude Code: `claude --plugin-dir /경로/early-plugin` (고친 뒤 `/reload-plugins`)
  - Codex: `CODEX_HOME=<임시 폴더> codex plugin marketplace add /경로/early-plugin` → `codex plugin add early@early-polls`
- 설치한 판은 도구의 캐시 폴더에 따로 있다. 이 저장소를 고쳐도 바뀌지 않는다.
- 토큰은 주소(`EARLY_BASE_URL`)별로 따로 둔다 — 로컬·스테이징에 연결해도 운영의 연결을 덮지 않는다. 아예 떼어 두려면 `EARLY_CONFIG_DIR`.
- 만드는 판의 번호가 배포된 판보다 높아도 새 판 알림은 뜨지 않는다(내 것이 더 새로우면 알리지 않는다).

## 내기

1. `node tools/bump.mjs <새 판 번호>` → `node tools/sync.mjs`
2. `CHANGELOG.md`에 구역을 더한다.
3. `node --test tests/early.test.mjs` · `claude plugin validate .`
4. `next`를 `main`에 합치고 `v<판 번호>` 태그를 달아 올린다.

**판 번호를 올리지 않으면 새 내용이 가지 않는다** — Claude Code는 판 번호가 바뀌었을 때만 새로 받는다.

## early 서버와의 약속

- 플러그인은 `/api/connect/v1`만 부른다. 서버는 v1 안에서 **더하기만** 한다(질문 유형·한도·응답의 새 항목). 옛 판 플러그인도 계속 돈다.
- 응답 모양을 깨야 하면 서버가 `/v2`를 새로 내고, 플러그인이 옮겨 간 뒤에 v1을 닫는다.
- 질문 유형·한도는 플러그인에 적지 않는다 — 실행할 때마다 `spec`을 읽는다. 유형이 늘어도 판을 낼 필요가 없다.
