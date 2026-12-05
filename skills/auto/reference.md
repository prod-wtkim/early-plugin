# early 참고 — 스크립트, 연결, 올리는 내용의 규칙

early(https://early.polls.co.kr)는 새로 만든 서비스를 올리고, 미션(해 볼 일 + 질문)을 열어 먼저 써 본 사람들의 답을 받는 곳이다.
이 플러그인이 하는 일은 둘뿐이다: **서비스 올리기**와 **'쓰는 중' 미션 만들기**. 미션을 여는 일(크레딧을 맡긴다)은 사용자가 웹에서 직접 한다.

## 스크립트

이 스킬 폴더(이 파일이 있는 폴더)의 `scripts/early.mjs`를 node로 부른다. Node 18 이상이 필요하다.

```bash
node "<이 스킬 폴더>/scripts/early.mjs" <명령> [옵션]
```

결과는 언제나 JSON 하나다 — 성공 `{"ok": true, "data": …}`, 실패 `{"ok": false, "error": "<코드>", …}`.

명령은 **한 번에 하나씩, `node "<경로>" …`로 시작하는 꼴 그대로** 부른다. 경로를 셸 변수에 담거나 여러 명령을 `;`·`&&`로 잇지 않는다 — 사용자가 `node` 명령을 한 번 허락해 두면 다시 묻지 않게 된다.

| 명령 | 하는 일 |
|---|---|
| `login --tool "<도구 이름>"` | 연결을 시작한다. 승인 링크(`verify_url`)와 코드(`user_code`)를 돌려준다. 이미 연결돼 있으면 `status: "connected"` |
| `login --wait` | 승인을 기다린다(한 번에 90초쯤). `connected`면 끝, `pending`이면 다시 부른다 |
| `spec` | 올릴 수 있는 것의 설명서 — 글자 수 한도, 플랫폼·분야의 값, 이미지 규칙, 미션의 한도, **질문 유형** |
| `me` | 내 크레딧 잔액(`credits`), 서비스 수와 한도 |
| `projects` | 내 서비스 목록. 서비스마다 미션의 `id`·`status`(`draft` 쓰는 중 · `open` 진행 중 · `closed` 마감)와 `web_url` |
| `studies --project <id>` · `study --id <id>` | 미션 읽기 |
| `create-project --name … --tagline … --url … --platform … --category … --image <파일> [--image <파일> …]` | 서비스 올리기 |
| `update-project --id <id> [바꿀 것만]` | 서비스 고치기. `--image`를 주면 이미지가 **모두** 그것으로 바뀐다 |
| `create-study --project <id> --file <미션.json>` | '쓰는 중' 미션 만들기 |
| `update-study --id <id> --file <미션.json>` | '쓰는 중' 미션을 **통째로** 바꾸기 |
| `logout` | 이 컴퓨터의 토큰 지우기 |

미션을 열거나, 크레딧을 쓰거나, 받은 답을 읽는 명령은 없다. 만들려고 하지 않는다.

**토큰을 다루지 않는다.** 토큰은 스크립트가 파일에 두고 스스로 쓴다. 그 파일을 읽거나, 사용자에게 토큰을 붙여 넣으라고 하거나, 대화에 적지 않는다.

## 연결

1. `login --tool "<지금 쓰는 도구의 이름>"`(예: `Claude Code`, `Codex`)을 부른다. `status`가 `connected`면 3으로.
2. `waiting_for_approval`이면 사용자에게 **링크와 코드를 그대로** 보여 준다:
   "브라우저에서 이 링크를 열고, 화면의 코드가 `ABCD-EFGH`인지 확인한 뒤 '연결'을 눌러 주세요: <verify_url>"
   (`browser_opened`가 참이면 브라우저가 이미 열렸다고 덧붙인다.) 그다음 `login --wait`를 부른다. `pending`이면 다시 부른다 — 세 번까지. 그래도 `pending`이면 멈추고, 승인한 뒤 다시 불러 달라고 한다.
3. `link_expired`면 `login`부터 다시 한다.

사용자가 early에 로그인하지 못하면(초대받은 계정만 받는 기간일 수 있다) early의 안내를 따르게 하고 여기서 멈춘다.

## 먼저 읽는 것

올리기 전에 언제나 `spec`·`me`·`projects`를 읽는다. **한도·값·질문 유형은 외워 두지 않는다 — `spec`에 적힌 것만 쓴다.** 이 문서의 숫자와 `spec`이 다르면 `spec`이 맞다.

## 서비스 정보

| 항목 | 무엇 | 어디서 찾나 |
|---|---|---|
| `name` | 서비스 이름. 한 줄, `spec.project.name_max`자 안 | README 제목, 화면의 제목, 패키지 이름 |
| `tagline` | 한 줄 소개 — 누가 무엇을 하는 서비스인지. `tagline_max`자 안 | README 첫 문단, 메타 설명, 랜딩 화면의 큰 글 |
| `url` | **다른 사람이 열 수 있는 공개 주소**(https). `localhost`·사설망 주소는 거절된다 | 배포 설정, README, 메타 태그, 환경변수 예시의 운영 주소 |
| `platform` | `spec.project.platforms`의 `value` 가운데 하나 | 웹 앱인지, 앱 스토어 링크가 있는지 |
| `category` | `spec.project.categories`의 `value` 가운데 하나 | 서비스의 성격 |
| 이미지 | `spec.project.images` — 1장 이상, 한도 안. png·jpg·webp·gif | 아래 |

- 글은 사용자가 쓰는 말로 쓴다(한국어로 일하고 있으면 한국어). 태그 모양(`<b>` 등)을 넣지 않는다. 과장하지 않는다 — 코드에 없는 기능을 소개에 적지 않는다.
- **공개 주소를 찾지 못하면 지어내지 않고 사용자에게 묻는다.** 아직 배포하지 않았다면 배포한 뒤에 올릴 수 있다고 알린다.

### 이미지

1. 저장소에 있는 것을 먼저 쓴다 — README에 실린 스크린샷, `docs`·`public`·스토어용 그림. 로고·아이콘·배지만 있는 파일은 스크린샷이 아니다.
2. 없고 브라우저를 다룰 수 있으면 **공개 주소**의 화면을 찍는다(첫 화면과, 로그인 없이 볼 수 있는 주요 화면).
3. 둘 다 안 되면 사용자에게 스크린샷 파일을 달라고 한다. 이미지 없이는 올릴 수 없다.

찍거나 고르지 않는 것: 로그인한 뒤의 화면처럼 **실제 사람의 정보**(이름·이메일·결제·대화)가 보일 수 있는 것, 관리 화면, 비밀 값이 보이는 화면.

## 미션

미션은 참여자에게 "이것을 해 보고 → 이 질문에 답해 주세요"라고 맡기는 일이다. 파일 하나(JSON)로 만든다:

```json
{
  "task_text": "회원 가입 없이 첫 화면에서 메모를 하나 쓰고, 고정 단추로 맨 위에 올려 보세요.",
  "minutes": 5,
  "reward_per_response": 100,
  "target_responses": 5,
  "require_screenshot": false,
  "questions": [
    {"kind": "choice", "body": "처음 열었을 때 무엇을 하는 서비스인지 바로 알 수 있었나요?", "required": true,
     "config": {"options": ["바로 알 수 있었어요", "조금 헤맸어요", "잘 모르겠어요"], "multiple": false}},
    {"kind": "scale", "body": "메모를 쓰고 고정하기까지 얼마나 쉬웠나요?", "required": true},
    {"kind": "text", "body": "쓰면서 막히거나 헷갈린 곳이 있었다면 어디였나요?", "required": true}
  ]
}
```

- `task_text` — 해 볼 일. 처음 온 사람이 **걸리는 시간 안에** 끝낼 수 있는 구체적인 일을 차례로 적는다. 가입이 필요하면 그렇게 적는다. 여러 줄이어도 된다.
- `minutes` — `spec.study.minutes`의 값 가운데 하나.
- `questions` — `spec.question_kinds`에 있는 유형만 쓴다. 유형마다 `when`(언제 쓰는가)·`config`(모양)·`example`을 읽고 고른다. **모르는 유형을 지어내지 않는다.** 나중에 유형이 늘면 `spec`에 나타난다 — 그때는 그 설명대로 쓴다.
  - 수는 `spec.study.questions.min_to_open` 이상(열 수 있게), `max` 이하. 보통 4~6개가 답하기 좋다.
  - 한 질문에 하나만 묻는다. 유형을 섞는다 — 고르는 질문으로 전체를 재고, 주관식으로 까닭을 듣는다. 주관식은 한두 개.
  - 서비스에 실제로 있는 기능·화면을 두고 묻는다. "좋았나요?"보다 "무엇을 하려다 막혔나요?"가 쓸모 있다.
- `reward_per_response`(한 사람에게 줄 보상)·`target_responses`(받을 답): `spec.study.reward`·`target_max` 안에서, **보상 × 받을 답이 `me`의 잔액을 넘지 않게** 잡는다. 정해 준 것이 없으면 걸리는 시간이 짧을수록 최소 보상에 가깝게, 받을 답은 5명 안팎에서 시작한다. 잔액이 최소 보상에도 못 미치면 최소 보상·1명으로 만들고 그 사실을 알린다(크레딧을 모은 뒤 열 수 있다).
- `require_screenshot` — 참여자가 해 본 증거로 스크린샷을 내게 할지. 기본은 `false`.

## 올리기

- `projects`에 **같은 주소**(끝의 `/`·대소문자만 다른 것 포함)의 서비스가 있으면 새로 만들지 않는다 — 그 서비스에 미션만 더한다.
- 미션 파일은 저장소 밖의 임시 폴더에 파일 쓰기 도구로 쓰고 `create-study`에 넘긴다. 저장소에 남기지 않는다.
- 올린 뒤에는 답의 `web_url`(서비스·미션 관리 화면)과 `preview_url`(참여자에게 보일 모습)을 사용자에게 준다.

**넣지 않는 것**: `.env`·키 파일 등 비밀 값, 저장소의 코드 자체, 내부 주소, 실제 사람의 정보.

## 실패했을 때

| `error` | 뜻과 할 일 |
|---|---|
| `not_connected` | 연결이 없거나 끊겼다 → 연결부터 다시 |
| `rate_limited` | 너무 자주 불렀다 → 1분쯤 기다렸다 한 번 더 |
| `name_invalid` · `tagline_invalid` · `platform_invalid` · `category_invalid` | 길이·값이 `spec`과 다르다 → 고쳐서 다시 |
| `name_markup` · `tagline_markup` · `task_markup` · `question_markup:<번호>` | 태그 모양 글이 있다 → 빼고 다시 |
| `url_invalid` | 공개 주소가 아니다(`localhost` 등) → 사용자에게 공개 주소를 묻는다 |
| `url_unsafe` | 위험한 사이트로 분류된 주소다 → 그대로 알리고 멈춘다 |
| `media_required` · `media_too_many` · `media_mixed` · `media_too_large` · `media_invalid` | 이미지 규칙(`spec.project.images`) → 맞는 파일로 다시 |
| `project_limit` | 서비스 수 한도 → 알리고 멈춘다 |
| `draft_limit` | 그 서비스의 쓰는 중 미션이 너무 많다 → 만들지 않고 알린다(웹에서 지운다) |
| `question_invalid:<번호>` | 그 번호(1부터)의 질문이 규칙과 다르다 → 그 유형의 `config`·한도를 다시 보고 고친다 |
| `task_invalid` · `minutes_invalid` · `reward_invalid` · `target_invalid` · `questions_too_many` | 미션의 값이 `spec`과 다르다 → 고쳐서 다시 |
| `study_not_draft` | 이미 연 미션은 고칠 수 없다 → 알린다 |
| `project_has_open_study` (`update-project`) | 미션이 한 번이라도 열린 서비스는 여기서 고칠 수 없다 → 웹에서 고친다고 알린다 |
| `unexpected_response` · `network` · `server_error` | early에 닿지 못했다 → 한 번 더 해 보고, 안 되면 그대로 알린다 |

같은 실패를 고치지 않은 채 되풀이해 부르지 않는다. 두 번 고쳐도 안 되면 무엇이 거절됐는지 사용자에게 보여 준다.

## 끝에 알리는 것

- 올린 서비스(새로 올렸는지, 있던 것인지)와 만든 미션의 `web_url`, 미리보기 `preview_url`.
- **"미션을 열면 (보상 × 받을 답) C를 맡겨요. 지금 (잔액) C 있어요."** — 모자라면 얼마가 모자란지.
- 미션은 아직 '쓰는 중'이고 아무에게도 보이지 않는다는 것, 웹에서 내용을 확인하고 직접 열어야 한다는 것.
