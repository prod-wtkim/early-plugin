# early 플러그인

만든 서비스를 [early](https://early.polls.co.kr)에 올리고, 먼저 써 볼 사람들에게 맡길 미션(해 볼 일 + 질문)을 AI 코딩 도구 안에서 만들어요.

- **`/early:auto`** — 저장소를 읽어 서비스 정보·스크린샷·질문을 알아서 만들고, 올리기 직전에 한 번 "이대로 올릴까요?"를 물어요.
- **`/early:step`** — 무엇을 보여 주고 무엇을 물을지 단계마다 이야기하며 만들어요. 이미 올린 서비스나 쓰던 미션도 고쳐요.

올라가는 미션은 **'쓰는 중'** 상태예요. 아무에게도 보이지 않고 크레딧도 쓰이지 않아요. 내용을 확인하고 **여는 것은 early 웹에서 직접** 해요.

## 설치 — Claude Code

```
/plugin marketplace add prod-wtkim/early-plugin
/plugin install early@early-polls
```

Node 18 이상이 필요해요(`node --version`).

## 설치 — Codex

```
codex plugin marketplace add prod-wtkim/early-plugin
codex plugin add early@early-polls
```

설치한 뒤 "early에 올려줘"(알아서) 또는 "early에 하나씩 물어보면서 올려줘"(이야기하며)라고 말하면 돼요.
Codex가 네트워크와 홈 폴더(`~/.config/early`)에 쓰는 것을 허락할지 물으면 허락해 주세요 — early에 연결하고 토큰을 내 컴퓨터에 두는 데 필요해요.

## 업데이트

새 버전이 나오면 플러그인을 쓸 때 끝에 한 줄로 알려 줘요.

| 도구 | 업데이트 |
|---|---|
| Claude Code | 터미널에서 `claude plugin update early@early-polls` → Claude Code를 다시 시작(또는 `/reload-plugins`) |
| Codex | 터미널에서 `codex plugin marketplace upgrade early-polls` |

Claude Code에서 저절로 받으려면 `/plugin` → Marketplaces → `early-polls` → auto-update를 켜요(직접 추가한 마켓플레이스는 꺼진 채로 시작해요).
바뀐 것은 [CHANGELOG.md](CHANGELOG.md)에 있어요.

## 쓰기

서비스의 저장소에서 `/early:auto`(또는 `/early:step`)를 실행해요.

1. 처음에는 **연결**을 해요. 도구가 보여 주는 링크를 브라우저에서 열고, 화면의 코드가 도구에 보이는 것과 같은지 확인한 뒤 "연결"을 눌러요.
2. 도구가 저장소에서 서비스 이름·한 줄 소개·공개 주소·분야와 스크린샷을 찾고, 해 볼 일과 질문을 만들어요.
3. 올릴 내용을 보여 주고 "이대로 올릴까요?"를 물어요.
4. 올린 뒤 알려 주는 링크에서 미리보기를 확인하고, 미션을 열어요.

서비스에는 **다른 사람이 열 수 있는 공개 주소**와 **스크린샷 1장 이상**이 필요해요. 저장소에서 찾지 못하면 도구가 물어봐요.

## 연결한 도구가 할 수 있는 일

| 할 수 있는 일 | 할 수 없는 일 |
|---|---|
| 내 서비스 올리기·고치기 | 미션 열기 |
| 미션을 '쓰는 중'으로 만들기·고치기 | 크레딧 쓰기 |
| 내 크레딧 잔액 보기 | 받은 답 보기·승인 |

- 미션이 한 번이라도 열린 서비스의 정보는 도구로 고칠 수 없어요(웹에서 고쳐요).
- 연결은 early의 **내 활동 → 연결한 도구**에서 언제든 끊을 수 있어요. 90일 동안 쓰지 않으면 자동으로 끊겨요.

## 내 컴퓨터에 남는 것, early로 가는 것

- 연결 토큰은 `~/.config/early/credentials.json`(`XDG_CONFIG_HOME`이 있으면 그 아래. macOS·Linux에서는 나만 읽는 권한)에만 둬요. 도구와의 대화에는 지나가지 않아요. 지우려면 도구에 "early 로그아웃해 줘"라고 하면 돼요.
- 새 버전이 나왔는지는 하루에 한 번 GitHub(이 저장소)에서 판 번호만 읽어 알아봐요. 아무것도 보내지 않아요. 끄려면 환경변수 `EARLY_NO_UPDATE_CHECK=1`.
- early로 가는 것은 **올린 서비스 정보·이미지·미션**뿐이에요. 저장소의 코드나 `.env` 같은 비밀 값은 보내지 않아요.
- 도구가 저장소를 읽으며 그 내용을 AI에 보내는 것은 쓰는 도구와 그 제공자의 일이에요 — early는 받지 않아요.

## 질문 유형

질문 유형과 글자 수·개수 한도는 플러그인이 들고 있지 않아요. 실행할 때마다 early가 알려 주는 설명서(`/api/connect/v1/spec`)를 읽어 그 안에서 만들어요. early에 유형이 더해지면 플러그인을 고치지 않아도 쓸 수 있어요.

## 다른 도구

스킬은 `SKILL.md` 형식이에요. 이 형식을 읽는 다른 도구에서는 `skills/auto`·`skills/step` 폴더를 그대로 쓸 수 있어요(폴더마다 스크립트가 함께 들어 있어요).

## 개발

```bash
node --test tests/early.test.mjs   # 의존성 없음
node tools/sync.mjs                # skills/auto 의 스크립트·참고 문서를 skills/step 에 맞춘다
claude plugin validate .
claude --plugin-dir .              # 설치하지 않고 써 보기
```

`EARLY_BASE_URL`로 다른 주소(로컬·스테이징)를 가리킬 수 있어요. 토큰은 주소별로 따로 둬요.
`main`에는 배포된 것만 두고 다음 판은 `next`에서 만들어요 — 가지·판 번호·내는 순서는 [RELEASING.md](RELEASING.md).

## 라이선스

MIT. 다만 early의 이름과 로고(`.claude-plugin/icon.png`, `assets/icon.svg`)는 이 플러그인을 알아보게 하려고 넣은 것이고, 라이선스가 쓰게 해 주는 대상이 아니에요.
