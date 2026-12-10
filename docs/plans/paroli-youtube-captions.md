# Paroli YouTube 영어 자막 자동 가져오기

## 목표

YouTube 링크만 입력해도 공개적으로 제공되는 영어 자막을 먼저 조회해서 기존 문장 학습 화면을 시작한다. 본문을 받지 못한 영상은 URL을 지우지 않고 같은 화면에서 SRT/VTT를 붙이도록 안내한다. 드라마·로컬 영상은 기존 파일 선택을 유지한다. 밝은 테마 변경은 `docs/plans/paroli-light-goodcase.md`로 분리한다.

## 현재 동작과 제약

- `src/app/add/page.tsx`는 두 방식 모두 자막 파일을 요구한다. `src/lib/sources.ts`는 동기 로컬 파서를, `src/lib/captions.ts`는 큐 병합을, `src/lib/library.ts`는 IndexedDB를 이미 사용한다.
- 오픈소스 비교: `youtube-transcript-api`는 공개 자막 조회와 네트워크 차단이 서로 독립 문제임을 보여 준다. `asbplayer`는 수동 선택을 안정적인 대안으로 유지한다. 외부 코드·프록시·별도 의존성을 가져오지 않는다.
- 공개 예제 세 영상의 영상 페이지에서 영문 자막 트랙은 확인했으나, 첫 번째 트랙 요청은 200/빈 본문이었다. 운영체제·서버·영상에 따라 달라지는 실험적 연결이며 성공을 보장하지 않는다. 공식 `captions.download`는 영상 편집 권한이 필요한 별도 경로다. 운영 공개 승인이 아니라 현재 개인 프로토타입에서 일반 공개 응답만 조회하는 범위다.

## 태스크 및 상세

### [impl] 서버 조회·학습 추가 — implementer

- 파일: `src/lib/youtube-captions.ts`(신규), `src/app/api/youtube/captions/route.ts`(신규), `src/lib/sources.ts`, `src/app/add/page.tsx`.
- `POST /api/youtube/captions` 입력은 `{videoId}`이고 `^[A-Za-z0-9_-]{11}$` 검사. 잘못된 값 400, 영어 트랙 없음 404, 접근 거부나 비공개·로그인 필요 403, 동시 요청/제한 429, 빈 본문·네트워크·해석 실패 502. 성공 200 `{title: string | null, cues: Cue[], provenance: {kind:'youtube-auto',label:string}}`. 브라우저·서버가 오류 세부의 원격 응답이나 원격 다운로드 주소를 표시하지 않는다. POST와 응답 모두 저장/캐시하지 않는다.
- `loadYouTubeCaptions(videoId)`: 공개 `https://www.youtube.com/watch?v=<ID>`의 `ytInitialPlayerResponse`를 JSON으로 파싱한다(JS 실행 금지; 문자열·이스케이프·괄호 경계 처리). 플레이어 응답에 `videoDetails.videoId`가 있으면 요청 ID와 달라선 안 된다. `playabilityStatus.status`가 `OK`가 아닐 때 공개 응답을 얻기 위해 다른 접근 방식을 시도하지 않는다. `captionTracks` 중 `languageCode` `en`/`en-*`의 제작 자막 우선, 기계 자막(`kind:'asr'`)은 그다음; 트랙 목록에 공개된 URL만 요청. 빈/손상 자막이면 우선 순위가 다음인 영어 트랙 1개까지만 시도. 자막 주소는 `https`, 정확한 호스트 `www.youtube.com` 또는 `youtube.com`, 정확한 `/api/timedtext`, 사용자 정보/비표준 포트 없음 및 자막 URL의 `v`가 있으면 요청 ID 일치일 때만 사용한다. 리다이렉트 금지, 인증·쿠키·프록시 금지. 응답 크기 영상 페이지 최대 4MiB, 자막 최대 2MiB를 스트리밍 검증, 전체 8초, 프로세스당 동시 2건·분당 12건 제한.
- 트랙은 `fmt=json3`로 요청하고 `events`의 실제 `tStartMs`, `dDurationMs`, `segs[].utf8`만 사용한다. 유한한 정수 시간, 양의 길이, 평문 텍스트만 큐로 정규화; 빈 이벤트는 제외하고 같은 시각·내용 중복은 제거한다. 평문 큐를 `toSegments`에 넘기며 시간 보간·LLM 사용 없음. 영상 제목은 공개 응답에 있을 때만, 최대 160자. 제작/자동 생성 자막을 `label`로 구분한다.
- 폼: YouTube는 파일 없이 제출하면 서버를 1회 요청, 직접 선택한 파일은 요청 없이 최우선. 성공 시 기존 `createItem` 경로로 정확히 한 번 저장 후 학습 화면. 실패 시 링크·폼 입력값을 유지하고 오류 안내와 파일 입력을 접근 가능하게 둔다. 로컬 제출에는 새 경로를 사용하지 않는다. 처리 중 재실행·모드 변경을 막고 `aria-busy`, 활성 입력으로 돌아오는 동작과 실패 후 재시도를 유지한다. 파일 생략 가능한 안내 문구를 YouTube에만 적용한다.
- **1차 구현 후 implementer 재호출은 다음만 처리한다.** `src/lib/youtube-captions.ts`: 응답 크기 초과 또는 오류로 읽기를 끝낼 때 열린 리더/응답 본문을 취소하고, 최종 정리에서도 컨트롤러를 종료해 백그라운드에서 나머지 원격 본문이 계속 내려오지 않게 한다. `src/app/add/page.tsx`: 밝은 테마에서 제공한 `Button.isLoading`을 학습 시작에 실제 사용한다. 자동 조회 실패 문구에는 API가 상태별 원인을 제공하더라도 자막 파일을 직접 고를 수 있다는 안내를 덧붙이고, 활성화 이후 초점을 해당 입력으로 돌린다(잘못된 URL은 URL 입력). 가져오기 방식 라디오를 바꿀 때 강제 초점 이동을 없애 Tab·화살표 표준 조작을 보존한다. 위 두 파일 외에는 수정하지 않는다.

### [bulk] 회귀 및 안내 — bulk

- 파일: `tests/youtube-captions.test.ts`(신규), `tests/e2e/study.spec.ts`, `README.md`의 별도 자막 가져오기 단락과 아래 명시한 제외 문구 한 줄(기존 작업 중이던 AI 문단 유지).
- 서버 단위: 동일한 `POST(Request)`를 직접 호출해 `fetch` 모의 응답으로 검증. 제작 영어 우선·영어 ASR 대체, 타임스탬프/출처 보존, 다른 호스트·리다이렉트 거절, 200 빈 본문 502, 트랙 부재 404, 잘못된 ID 차단을 포함. 가짜 제목·트랙 URL만 fixture로 쓰고 보호된 콘텐츠를 테스트에 추가하지 않는다.
- 브라우저: 내장 Mock으로 POST 성공 → 문장 표시 및 재방문, 실패 → URL 유지·직접 자막 추가(추가 호출 없음), 로컬 추가에서 외부 요청 없음. 실제 YouTube JS는 테스트 컨텍스트에서 차단해 외부 네트워크 성공에 의존하지 않는다.
- **임시 테스트 또는 앞선 계약 정리까지 끝난 `bulk` 재호출에서는 이 작업만:** `tests/youtube-captions.test.ts`에 429 동시 제한(진행 중 fetch 2건을 Promise로 보류)과 4MiB·2MiB 초과 응답 사례를 추가한다. `README.md`의 기존 제외 문구 ‘자동 자막 취득 활성화’를 ‘제한된 자막에 접근하기 위한 우회’로 바로잡는다. 이 README 수정을 명시적으로 허용한다. 나머지 문서 및 앱 파일은 수정하지 않는다.

## 테스트 계획

1. RED: `pnpm test tests/youtube-captions.test.ts`와 `pnpm exec playwright test tests/e2e/study.spec.ts --grep 'YouTube 자막'`에서 위 신규 동작의 실패를 확인한다.
2. GREEN: `pnpm typecheck && pnpm test && pnpm build && PAROLI_E2E_PROD=1 pnpm exec playwright test`. 이미 실행 중인 개발 서버와 충돌할 경우 끄지 말고 프로덕션 모드 또는 기존 3001에 연결하는 외부 테스트 설정을 이용한다.
3. 실제 공개 영상 ID로 로컬 API를 호출해 가져온 큐 수 또는 관찰한 실패 유형을 기록하고, 모의 테스트와 실제 제공 여부를 구분한다. `git diff --check`와 작업 대상별 diff를 설계자가 검토한다.

## 금지 사항

- 영상·음원 다운로드, 접근 제어·로그인·봇 방어 우회, 프록시 풀, 쿠키 추출, 사용자 제공 URL로부터의 임의 서버 fetch, API 토큰 자동 획득 금지. 서버 영구 자막 저장 및 앱 공개 배포는 제외한다.
- AI 설정/클라이언트, 서비스 워커, 테마, 기존 파일 파서와 DB 스키마는 수정하지 않는다. 위 파일 밖의 수정이나 커밋·푸시 없이 보고한다.
