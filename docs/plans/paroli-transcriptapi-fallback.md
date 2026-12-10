# Paroli 자동 자막에 TranscriptAPI 연결

## 목표

사용자 화면의 자동·수동 선택은 그대로 두고, 자동에서 기존 공개 자막 조회가 실패하면 설정된 TranscriptAPI로 한 번 더 조회한다. 이미 알려진 `or7HNFrK3Lg` 사례에서 실제 영어 자막을 학습 화면으로 넘기는 것까지 확인한다.

## 현재 동작

- `src/app/api/youtube/captions/route.ts`는 영상 ID를 검증한 후 동시·분당 제한 아래 `loadYouTubeCaptions()`만 호출한다. 이 영상의 직접 자막 요청은 원격 429였고 수동 입력으로만 이어졌다.
- [TranscriptAPI API 문서](https://transcriptapi.com/docs/api/)에 따르면 `/api/v2/youtube/transcript`, Bearer 인증, `video_url`, `language`, `format=json`, `include_timestamp=true`를 지원한다. `transcript[]`의 `start`/`duration`은 초 단위다.
- 설계자가 `.env`에 `TRANSCRIPTAPI_API_KEY`를 파일 권한 `0600`으로 넣었고, `.env`가 Git에서 제외됨을 확인했다. 제공자에 `or7HNFrK3Lg`를 한 번 직접 요청한 결과 HTTP 200, 영어 자막 조각 187개, 영상 길이 840초였다. 이 값은 관찰값이지 테스트 기대의 고정 수치는 아니다. `.env` 읽기나 키 확인은 구현자에게 필요하지 않다.

## 태스크별 상세

### [impl] 자막 제공자와 자동 라우트 연결 — implementer

- `src/lib/transcriptapi-captions.ts` 신규: `loadTranscriptApiCaptions(videoId, apiKey): Promise<YouTubeCaptionResult>`는 고정 주소 `https://transcriptapi.com/api/v2/youtube/transcript`에 검증한 ID만 `video_url`로 전달한다. `language=en`, `format=json`, `include_timestamp=true`, `send_metadata=true`. 키는 서버 Authorization 헤더 외에 넣지 않는다. 리다이렉트·재시도 없음, `cache:'no-store'`, 별도 최대 8초 및 2MiB 스트림 한도. 오류/한도 초과/취소 때 본문·연결 정리. 응답 원문과 키를 사용자나 로그에 전달하지 않는다.
- 응답: `video_id`가 있으면 입력과 일치해야 하며, `language`는 `en`, `en-*`, `asr-en` 또는 `asr-en-*`만 성공 인정. `transcript`에서 문자열 `text`, 유한한 음이 아닌 초 `start`, 양의 초 `duration`만 읽는다. 반올림해 ms로 바꾸되 `endMs > startMs`, 안전한 정수인 큐만 유지. 정렬하고 `cue-N` 식 안정적인 ID 사용. 빈 큐는 실패. `metadata.title`은 문자열만 최대 160자. 출처는 `{kind:'youtube-auto',label:'TranscriptAPI 영어 자막'}`으로 유지해 기존 폼 검증과 학습 화면을 그대로 사용한다.
- `src/app/api/youtube/captions/route.ts`: 게이트 획득 후 기존 직접 조회 성공이면 추가 요청 0회. 직접 조회가 404·502 또는 **YouTube** 측 429이고 `process.env.TRANSCRIPTAPI_API_KEY`가 비어 있지 않으면 한 번 보조 호출. 직접 조회 403·입력 오류·로컬 게이트 429에서는 호출하지 않는다. 두 단계는 합쳐 최대 16초이며 같은 게이트를 놓기 전 완료한다. 보조 호출 실패 시 원래 상태/사용자 메시지를 반환하고 사용자는 기존처럼 수동 전환. 성공 200/no-store. 사용자에게 공급자 자격 증명과 원격 오류 본문 노출 금지.

### [bulk] 문서 및 키 없는 테스트 — bulk

- `README.md`의 기존 YouTube 자막 단락과 `.env.example`에 `TRANSCRIPTAPI_API_KEY=` 자리표시자 추가. 로컬 `.env`에 설정 후 기존 서버 재로딩, 직접 조회 우선·실패 시 크레딧을 쓸 수 있는 보조 제공자, 전달 데이터가 영상 ID뿐임을 설명. 실제 키는 사용하지 않는다.
- `tests/youtube-captions.test.ts`: `vi.stubEnv`/`vi.unstubAllEnvs`로 모든 테스트의 제공자 키를 기본 빈 값으로 강제하고, 새 포함 테스트에서만 가짜 키 사용. 직접 성공 시 호출 없음, 직접 429에서 보조 1회·헤더/영상 ID/시간 변환/출처, 403에서 미호출, 잘못된 언어·제공자 오류일 때 직접 실패 유지 검증. 실제 서비스 요청 금지.
- `playwright.config.ts`: 웹 서버 환경에 `TRANSCRIPTAPI_API_KEY: ''`를 넣어 `.env`가 있어도 E2E는 실서비스를 사용하지 않도록 한다.

## 테스트 계획

1. RED: `pnpm test tests/youtube-captions.test.ts`에서 추가한 429 보조 호출이 구현 전 실패한다.
2. GREEN: `pnpm typecheck && pnpm test && pnpm build && PAROLI_E2E_PROD=1 pnpm exec playwright test`, 계획에 없는 파일과 `.env`가 변경에 섞이지 않는지 검토.
3. 기존 3001 앱에 변경을 반영한 뒤 `or7HNFrK3Lg` 자동 추가를 **한 번만** 실행해 실제 학습 화면, 영어 자막, 저장 출처를 확인한다. 개발 서버가 `.env`를 재로딩 못하면 해당 Paroli 서버만 동일한 포트와 바인딩 옵션으로 재시작한다. 직접 제공자 호출과 Paroli 통합 결과를 분리한다.

## 금지 사항

- `.env` 읽기·출력·복사·커밋, 실제 키를 테스트/문서/에이전트 메시지에 넣기, 유튜브 계정 정보 전송, 영상 다운로드, 수동 모드 변경, 새 인프라나 앱 공개 배포·GitHub 푸시는 금지. 실제 제공자 확인은 설계자가 이 요청에서 허용된 영상 하나만 진행한다.
