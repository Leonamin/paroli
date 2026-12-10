# Paroli

보다가 막힌 영어 문장을 화면에서 떠나지 않고 **다시 듣고 → 뜻을 확인하고 → 보던 곳에서 계속 보는** 모바일 우선 학습 PWA입니다.

- 처음 계획: [`docs/plans/paroli-mvp.md`](docs/plans/paroli-mvp.md)
- 계정·동기화·다운로드·자체 플레이어: [`docs/plans/paroli-server-sync.md`](docs/plans/paroli-server-sync.md)

## 요구 사항

- Node 24 LTS (`.node-version`)
- pnpm 12 이상
- Playwright Chromium (`pnpm exec playwright install chromium`)

## 실행

```bash
pnpm install
pnpm dev          # next dev -H 0.0.0.0 (원격 환경에서도 접속 가능)
pnpm build
pnpm start        # next start -H 0.0.0.0
```

## 원격 개발 접속

`pnpm dev` 는 `0.0.0.0` 에 바인딩하므로 같은 네트워크의 다른 기기에서도 열 수 있습니다. Next 개발 서버는 다른 출처(Origin)의 개발 리소스 요청을 기본적으로 거부하므로, `next.config.ts` 의 `allowedDevOrigins` 에 호스트명/IP(`127.0.0.1`, `hamsbox`, `100.105.226.124`, `hamsbox.badger-viper.ts.net`, `192.168.0.104`)를 둡니다.

- 허용 목록에는 호스트명만 적습니다. 포트·스킴을 붙이거나 와일드카드를 열지 않습니다.
- `http://hamsbox:3001/add` 에서 로드한 스크립트를 `Origin: http://hamsbox:3001` 로 요청하면 200 이고, 목록에 없는 다른 호스트의 Origin 은 여전히 403 입니다.
- 이 설정은 `next dev` 에만 적용되며 프로덕션 빌드에는 영향이 없습니다.

## AI 제공자 설정

`/api/explain` 의 번역·문맥 설명은 서버에서만 호출합니다. `PAROLI_AI_API_KEY`, `PAROLI_AI_MODEL`, 그리고 아래 주소 설정 중 하나가 모두 있어야 동작하며, 하나라도 비어 있거나 주소가 유효한 HTTPS URL 이 아니면 기능은 '미설정' 으로 남고 API 는 503 을 돌려줍니다. 무인증 기본값이나 기본 제공자를 몰래 고르지 않습니다.

주소는 두 방식 중 하나를 씁니다.

- `PAROLI_AI_URL`: 전체 엔드포인트 주소. 설정하면 아래 방식보다 우선합니다.
- `PAROLI_AI_BASE_URL` + `PAROLI_AI_FORMAT`: 기본 주소와 API 형식. `PAROLI_AI_FORMAT` 은 `chat`(미설정 시 기본) 또는 `responses` 이며, `chat` 은 `<BASE_URL>/chat/completions`, `responses` 는 `<BASE_URL>/responses` 를 호출합니다.

제공자별 예시입니다. 서버 운영자가 하나만 골라 쓰고, 키와 모델은 각 공급자 콘솔에서 발급·확인합니다. 표의 주소는 예시이고 실제 키가 아닙니다.

| 제공자 | `PAROLI_AI_BASE_URL` | `PAROLI_AI_FORMAT` | 비고 |
| --- | --- | --- | --- |
| OpenAI | `https://api.openai.com/v1` | `chat` 또는 `responses` | 두 형식 모두 지원 |
| OpenRouter | `https://openrouter.ai/api/v1` | `chat` | Chat Completions 만 |
| OpenCode Go | `https://opencode.ai/inference/go/openai/v1` | `chat` | chat-completions 모델만. `/v1/messages` 를 쓰는 모델은 지원하지 않습니다. |

- 값을 `.env.local` 에 넣고 서버를 재시작해야 반영됩니다. `.env.local` 은 `.gitignore` 로 제외되고, 커밋 가능한 예시는 `.env.example` 에 자리표시자만 담아 둡니다.
- 호스트가 `opencode.ai` 이거나 그 하위 도메인인 `chat` 호출에는 `x-opencode-session` 헤더가 호출마다 새 세션 ID 로 붙습니다. 프록시처럼 다른 도메인을 거치면 이 헤더는 붙지 않습니다.
- 모델이 `response_format`·`text.format`·`temperature` 같은 선택 옵션을 거부한다는 400 을 돌려주면 지목된 필드만 빼고 한 번만 다시 시도합니다. 그 밖의 400·인증·제한·서버·네트워크 오류는 재시도하지 않습니다.
- 응답은 Chat 이면 `choices[0].message.content`, Responses 면 `output_text` 또는 `output[].content[]` 의 `output_text` 에서 읽고, 같은 JSON 본문 검증을 거칩니다. 공개 응답 계약(`{ textKo }` 또는 `{ meaningKo }`)은 바뀌지 않습니다.

## YouTube 영어 자막: 자동 가져오기와 직접 넣기

`/add` 에서 YouTube 방식을 고르면 자막을 어떻게 넣을지 정합니다. 기본은 `자동으로 가져오기`이고, 안 되면 같은 화면에서 `직접 넣기`로 바꿀 수 있습니다.

- **자동으로 가져오기(기본)**: 링크만 넣고 `학습 시작`을 누르면 서버가 영상 페이지에 공개된 영어 자막을 한 번 조회해 학습 화면을 시작합니다. 이때는 자막 파일·텍스트 입력이 보이지 않습니다. 제작 자막을 기계(자동 생성) 자막보다 먼저 쓰고, 둘 다 없으면 실패로 처리합니다.
- **직접 넣기**: 자막 파일(SRT·VTT) 또는 화면에 보이는 시간과 문장을 붙여넣는 방식을 고릅니다. 직접 넣을 때는 자막 서버를 부르지 않고, 저장한 문장은 새로고침 뒤에도 그대로 남습니다. 파일과 붙여넣기 값은 방식을 오가도 지워지지 않고, 제출할 때 고른 방식만 씁니다.
- **붙여넣기 예**: 시간표시(`0:03`, `1:02:03`) 뒤에 문장이 오는 스크립트를 읽습니다.

  ```text
  0:00 The city wakes slowly
  0:03 in the morning light.

  0:07 I make coffee and listen to the rain.
  ```

  붙여넣은 스크립트는 보통 시작 시각만 복사되어 종료 시각이 없습니다. 그래서 끝 시각은 `min(다음 시작, 시작+8초)`로 추정하고 마지막 줄은 시작+4초로 잡습니다. 화면에도 종료 시각이 추정값임을 안내합니다. 시간표시가 없는 문장은 학습 구간으로 만들지 않습니다.
- **자동이 실패할 수 있는 이유**: 공개 응답에 의존하는 실험적 연결이라 영상·서버 상태에 따라 실패합니다. 응답 코드는 입력 오류 400, 영어 자막 없음 404, 비공개·로그인 필요 403, 유튜브가 자막 조회를 제한함 429, 빈 본문·네트워크·해석 실패 502 입니다. 이때 링크와 선택값을 지우지 않고 오류 이유와 `직접 넣기` 버튼을 보여 주며, 버튼을 누르면 파일 입력으로 초점이 이동합니다.
- **보조 제공자(선택)**: `.env` 또는 `.env.local` 에 `TRANSCRIPTAPI_API_KEY` 를 넣고 서버를 재시작하면, 위 직접 조회가 404·502 로 실패했거나 유튜브 쪽 429 로 제한됐을 때만 [TranscriptAPI](https://transcriptapi.com/docs/api/) 에 한 번 더 조회합니다. 직접 조회가 성공하면 추가 요청이 없고, 403·입력 오류·로컬 요청 제한에서도 부르지 않습니다. 이때 TranscriptAPI 로 보내는 값은 검증한 영상 ID 와 언어·형식 같은 조회 옵션뿐이며, 키는 서버가 보내는 인증 헤더에만 씁니다. TranscriptAPI 가 실패하면 원래 오류 안내를 그대로 보여 주고 사용자는 기존처럼 `직접 넣기` 로 넘어갑니다. 키가 없으면 보조 조회 없이 지금까지와 똑같이 동작합니다.
- 자막 조회는 `POST /api/youtube/captions` (`{ videoId }`) 하나로만 합니다. 영상 다운로드는 아래 서버 저장 기능이 따로 맡습니다.
- 성공은 200 `{ title, cues, provenance }` 이고 요청·응답을 저장하거나 캐시하지 않습니다. 429 는 같은 요청에서 다른 트랙으로 재시도하지 않습니다.
- 이 경로는 공개 응답에 의존하는 실험적 연결입니다. 운영체제·서버·영상에 따라 첫 요청이 빈 본문을 돌려줄 수 있어 성공을 보장하지 않습니다. 개인 프로토타입 범위이며 앱 공개 배포를 전제로 하지 않습니다.
- 회귀 테스트는 `tests/youtube-captions.test.ts`(서버 단위, `fetch` 모의 — 직접 조회와 TranscriptAPI 보조 조회 모두 가짜 응답), `tests/transcript-paste.test.ts`(붙여넣기 파서), `tests/e2e/study.spec.ts`의 'YouTube 자막 자동 가져오기' 묶음(브라우저 Mock)입니다. 실제 YouTube·TranscriptAPI 요청은 테스트에서 차단합니다.

## 계정, 기기 간 동기화, 영상 다운로드

설계와 병합 규칙은 [`docs/plans/paroli-server-sync.md`](docs/plans/paroli-server-sync.md)에 있습니다.

- `/account`에서 가입하고 로그인합니다. 로그인하지 않으면 지금처럼 이 기기에만 기록이 남습니다.
- 가입: `PAROLI_INVITE_CODE`를 정하면 그 코드를 아는 사람만 가입합니다. 비워 두면 첫 계정 하나만 만들 수 있습니다.
- 같은 계정으로 로그인한 기기끼리 보관함, 진행 위치, 저장 표현, 복습 일정, 번역 메모를 주고받습니다.
  두 기기에서 동시에 고친 값은 필드별로 합칩니다. 로그아웃하면 남은 변경을 보낸 뒤 그 기기의 보관함을 비웁니다.
- YouTube 항목은 학습 화면 재생 설정 시트(왼쪽 아래 `1×`)의 `서버에 저장`으로 서버에 내려받고, 다 받으면 그 파일로 재생합니다.
  같은 영상은 한 번만 받아 모든 계정이 같이 씁니다. 서버에 `yt-dlp`(`uv tool install "yt-dlp[default]"`)와 `ffmpeg`이 있어야 합니다.
- 서버 데이터는 `PAROLI_DATA_DIR`(기본 `./.data`)의 `paroli.db`와 `videos/`에 있습니다. 백업할 때 이 폴더를 통째로 복사합니다.
- 테스트는 `tests/sync-merge.test.ts`(병합 규칙), `tests/server.test.ts`(계정·동기화·다운로드 API, 가짜 yt-dlp), `tests/e2e/account.spec.ts`(두 기기 동기화, 자체 플레이어, 서버 저장)입니다.

## 자체 플레이어

로컬 파일, 서버에 받은 영상, YouTube 모두 브라우저·YouTube 기본 컨트롤을 끄고 같은 Paroli 컨트롤로 재생합니다.
화면을 누르면 재생과 일시정지, 재생바에는 자막 구간이 표시되고, 전체 화면에서는 현재 문장을 영상 위에 보여 줍니다.
YouTube는 브라우저가 첫 재생을 직접 누른 것으로 인정하도록 첫 재생 전까지만 누르기를 영상에 넘깁니다.
YouTube의 제목, 로고, 추천 영상은 재생 전과 일시정지 중에 썸네일 포스터로 가립니다. 서버에 저장한 영상에는 이런 요소가 없습니다.

- 전체 화면: 영상 상자를 화면 전체로 키우고, 커지고 줄어드는 움직임을 View Transition으로 잇습니다.
  세로로 든 휴대폰에서는 영상을 90도 돌려 가로로 보여 주고, Android는 브라우저 전체 화면과 가로 고정도 겁니다.
- 학습 조작(보기 모드, 이전, 재생, 다음, 반복)은 모바일과 PC 모두 화면 맨 아래 고정 바에 있습니다.
- PC 키보드: Space 재생/일시정지, A 또는 ← 이전 문장, D 또는 → 다음 문장, S 다시 듣기, R 반복.

## 배포

`deploy.conf`대로 hamsbox의 `/opt/paroli/releases`에 standalone 빌드를 올리고 사용자 서비스 `paroli.service`(127.0.0.1:3050)를 재시작합니다.

```bash
bash ~/.claude/skills/deploy/scripts/release.sh -C . deploy
```

- 설정은 `/etc/paroli/paroli.env`, 데이터는 `/var/lib/paroli`입니다.
- 공개 주소는 https://paroli.leonamin.com (cloudflared 터널), 테일넷 주소는 https://hamsbox.badger-viper.ts.net:8901 입니다.
- 공개 서버는 `PAROLI_PAID_APIS_REQUIRE_LOGIN=1`로 유료 외부 API를 로그인한 사람에게만 엽니다. 가입은 초대 코드가 있어야 합니다.

## 검사

```bash
pnpm typecheck    # tsc --noEmit
pnpm test         # vitest run (단위 테스트, 외부 서비스 호출 없음)
pnpm e2e          # 개발 서버에서 학습 흐름만 (tests/e2e/study.spec.ts)
pnpm build && pnpm e2e:prod   # 3100번 포트 프로덕션 서버에서 학습 + PWA 테스트
```

- 테스트 환경에는 AI 키가 비어 있습니다. `pnpm test`와 Playwright 설정이 `PAROLI_AI_*`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`를 비워 두므로 `/api/explain`은 항상 '미설정(503)' 상태로 검증됩니다.
- PWA 테스트는 서비스 워커가 필요한 프로덕션 빌드에서만 실행합니다. 테스트는 배포하지 않습니다.

## 디렉터리

```
src/app/            라우트와 레이아웃 (T0 레이아웃, T4 화면, T5 매니페스트·SW 등록)
src/lib/            자막·소스·보관·재생·설명 로직 (T1~T3)
src/components/     플레이어·UI·학습 화면 (T2·T4)
public/sample/      자체 제작 샘플 영상과 자막
tests/              단위 테스트, E2E, 수동 점검표
```

## 자체 제작 샘플

`public/sample/intro.mp4`(12초, 640×360, H.264/AAC)와 `public/sample/intro.vtt`는 이 저장소에서 ffmpeg로 직접 만든 자산입니다. 외부 영상·자막을 쓰지 않았습니다. 문장과 번역도 직접 작성했습니다.

**음성 안내:** 영상의 음성은 녹음이 아니라 ffmpeg `flite`(voice `slt`)로 이 저장소의 세 문장을 합성해 VTT 구간(0·4·8초)에 맞춰 넣은 음성입니다. 외부 음원을 사용하지 않았고, 각 구간 RMS는 약 −19dB로 실제로 들립니다. 음질·억양은 사람 녹음이 아닙니다.

| 구간 | 영어 원문 | 한국어 번역 (직접 작성) | 참고 표현 |
| --- | --- | --- | --- |
| 0–4초 | The city wakes slowly in the morning light. | 도시는 아침 햇빛 속에서 천천히 깨어난다. | `wakes` — wake: 잠에서 깨다. 도시를 사람처럼 표현했다. |
| 4–8초 | I make coffee and listen to the rain. | 나는 커피를 내리고 빗소리를 듣는다. | `listen to` — listen to: …에 귀 기울여 듣다. |
| 8–12초 | Every small pause helps me hear the words again. | 작은 멈춤 하나하나가 그 말을 다시 듣게 해 준다. | `pause` — pause: 잠깐 멈춤. 문장을 다시 듣기 위해 멈추는 행동. |

`tests/fixtures/sample.srt`는 같은 문장을 세 큐로 나눈 SRT이고, `tests/fixtures/malformed.vtt`는 잘못된 시간 표기 하나와 STYLE/NOTE 블록을 섞은 회귀 테스트용 자막입니다.

## 테스트가 정하는 계약

단위 테스트가 구현 계약을 고정합니다. 테스트를 약화시키지 말고 구현을 계약에 맞춥니다.

- `src/lib/captions.ts`
  - `parseCaptions(text, format) -> { cues, warnings }`, `Cue = { id, startMs, endMs, text }`
  - `toSegments(cues) -> { id, cueIds, startMs, endMs, text }[]`
- `src/lib/sources.ts`
  - `parseYouTubeUrl(url) -> videoId | null`
  - `MediaSource.youtube(videoId)`, `MediaSource.local({ name, size, lastModified })`
- `src/lib/library.ts` (IndexedDB 이름 `paroli`)
  - `createItem / getItem / listItems / setProgress / setOffset / toggleSaved / deleteItem`
  - 테스트는 케이스마다 `deleteDatabase('paroli')`로 초기화하므로, 캐시한 연결은 `versionchange`/`blocked` 때 닫아야 합니다.
- `src/lib/playback.ts`
  - `activeSegment(segments, timeMs, offsetMs) -> Segment | null`
- `src/app/api/explain/route.ts`
  - `POST`, 본문 `{ kind: 'translation' | 'context', text, expression? }`

## E2E 화면 식별자

`tests/e2e/study.spec.ts`·`pwa.spec.ts`가 요구하는 `data-testid`입니다. 상태는 `aria-pressed`, `role="alert"`, 텍스트로도 드러나야 합니다.

| 화면 | testid |
| --- | --- |
| 라이브러리 `/` | `library`, `start-sample`, `add-link`, `library-item` |
| 추가 `/add` | `mode-youtube`, `mode-local`, `youtube-url`, `video-input`, `caption-input`, `submit-add`, `add-error` |
| 학습 `/watch/[id]` | `watch`, `current-sentence`, `word`, `segment-row`, `translation`, `translation-toggle`, `repeat-toggle`, `play-toggle`, `prev-sentence`, `next-sentence`, `current-sentence-jump`, `explain-sheet`, `save-expression`, `save-status`, `explain-error`, `reselect-video`, `controls` |
| AI 동의 | 번역 `translation-consent` / `-confirm` / `-cancel`, 설명 `meaning-consent` / `-confirm` / `-cancel`. 확인 전에는 어떤 AI 요청도 나가지 않는다 |
| 저장 `/saved` | `saved-list`, `saved-expression`, `unsave-expression` |

## 오프라인 동선

서비스 워커는 `/`와 `/saved`, 방문한 학습 주소, 앱 문서·정적 스크립트/스타일·샘플 자산만 캐시합니다. 오프라인에서 `/saved`는 캐시된 화면이 아니라 IndexedDB에서 저장한 표현을 다시 읽어 보여 줍니다. 방문했던 로컬 학습 화면에서는 파일을 다시 고르면 재생할 수 있고, 방문하지 않은 학습 주소는 `/saved`로 복구됩니다. YouTube 재생과 새 AI 요청은 네트워크가 필요합니다.

## 수동 확인

실기기 항목은 [`tests/manual/mobile.md`](tests/manual/mobile.md)에 따라 기록합니다.

## 아직 하지 않는 일

- Google 로그인
- 받은 영상을 기기 저장소에 따로 보관하는 오프라인 재생
