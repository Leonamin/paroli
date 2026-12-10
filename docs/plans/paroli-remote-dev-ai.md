# Paroli 원격 개발 접속과 OpenAI 호환 API

## 목표

`http://hamsbox:3001/add`에서 영상 추가 폼이 동작하도록 하고, 서버 설정으로 OpenAI 호환 Chat Completions 또는 Responses 제공자를 선택할 수 있게 한다. 서버에 실제 자격 증명이 없으면 해당 기능이 설정되지 않았음을 유지한다.

## 현재 동작

- `next.config.ts`의 개발 허용 호스트는 `127.0.0.1`뿐이다. `hamsbox:3001/add` HTML은 로드되지만 주요 JS에 `Origin: http://hamsbox:3001`을 보내면 403, `127.0.0.1`은 200이다. `AddPage`는 JS가 실행되기 전에는 기본 폼 제출을 막기 위해 입력을 비활성화한다. 이 증상은 API 키와 무관하다.
- `src/lib/explanations.ts`는 이미 HTTPS 전체 URL을 받아 Chat Completions를 호출한다. `POST /api/explain`은 환경 변수가 없는 현재 3001 서버에서 실제 503을 반환했다.
- [사용자 제공 박제 구현 가이드](https://hamsbox.badger-viper.ts.net:8888/items/19915#component-61350)에서 API 형식별 페이로드, OpenCode Go 세션 헤더, 선택 필드 거절 시 한 번의 재시도를 참고한다.

## 태스크 및 파일

### [impl] 원격 개발 허용과 호환 API 클라이언트 — implementer

- `next.config.ts`: `allowedDevOrigins`에 정확한 호스트명 `hamsbox` 추가. `127.0.0.1` 유지. 포트·스킴을 쓰거나 와일드카드를 열지 않는다. 현재 설치된 Next 문서(`node_modules/next/dist/docs/app/api-reference/config/next-config-js/allowedDevOrigins.md`) 기준. `AddPage` 및 비활성화 조건은 수정하지 않는다.
- `src/lib/explanations.ts`: `readAiConfig()`에 `PAROLI_AI_FORMAT=chat|responses`(미설정은 `chat`), `PAROLI_AI_BASE_URL` 옵션을 추가한다. 기존 `PAROLI_AI_URL` 전체 주소 설정은 그대로 동작하며 둘 다 있으면 전체 URL 우선. 기본 주소는 형식에 따라 `/chat/completions` 또는 `/responses`를 붙인다. 주소는 유효한 HTTPS URL, 자격 증명·모델·형식은 필수 계약을 충족해야 한다. 무인증 기본값이나 제공자를 몰래 선택하지 않는다.
- `requestExplanation()`은 기존 Chat의 `messages` 및 `choices[0].message.content`를 유지하고 선택 `response_format: {type:'json_object'}`를 추가한다. Responses는 `instructions`, `input`, `text.format.type='json_object'`, `temperature`를 보내고, `output_text` 또는 `output[].content[]`의 `type:'output_text'` 텍스트를 읽는다. 기존 JSON 본문 추출과 응답 검증을 재사용한다. API 서버 공개 응답 계약은 바꾸지 않는다.
- 제공자 URL의 호스트가 정확히 `opencode.ai` 또는 점으로 분리된 실제 하위 도메인이고 형식이 `chat`이면 `x-opencode-session`에 논리 호출마다 새 `crypto.randomUUID()`를 보낸다. 단일 호출 내 재시도에는 동일 ID. 상태 400에서 `error.param` 또는 `error.message`에 선택 옵션 **거절**이 명시된 경우에만 지목된 필드(`response_format`·`text.format`·`temperature`)를 빼고 1회만 재시도한다. 일반 400·인증·제한·서버·네트워크 오류는 재시도하지 않는다. 리다이렉트는 따르지 않는다. 기존 8초 전체 호출 제한, 동시·분당 제한과 오류 매핑을 유지한다.

### [bulk] 설정 문서와 회귀 — bulk

- `README.md`, `.env.example`: 제공자별 서버 설정 예시(키는 자리표시자만)와 원격 개발 접속 설명 추가. OpenAI/OpenRouter/OpenCode Go 중 서버 운영자가 선택하며 실제 키·모델은 각 공급자에서 발급/확인한다. `.env.local`에 넣고 서버를 재시작한다. OpenCode Go의 `/v1/messages` 모델은 미지원. `.env.example`은 커밋 가능한 예시만 포함한다.
- `tests/explain.test.ts`: 현재 `fetch` 스텁 사용 사례에 전체 URL 유지, Base URL Chat/Responses, 둘 다 설정 시 우선순위, 형식·URL 오류, Chat/Responses 실제 페이로드 및 응답, OpenCode Go 헤더 호스트 경계, 선택 옵션 400 재시도 1회, 무관 오류 미재시도 사례를 추가한다. 단위 테스트끼리 기존 분당 제한을 간섭하지 않도록 각 케이스의 모듈을 격리하거나 시계를 제어한다.
- 역할별 위 파일만 수정한다. 작업 종료 시 커밋·푸시·배포·실서비스 AI 요청은 하지 않는다. 설계자가 최종 검증한다.

## 테스트 계획

1. 변경 전 `pnpm test tests/explain.test.ts`: 추가한 호출 형식·세션 헤더·재시도 동작의 단언이 실패해야 한다. 별개로 실제 `hamsbox:3001`의 `Origin` 기준 JS 403을 확인했다.
2. 변경 후 `pnpm typecheck && pnpm test && pnpm e2e`를 재실행한다. 3001에서 기존 Paroli 프로세스를 재사용하고 설정 재로딩을 확인한다. `hamsbox:3001/add`에서 읽은 스크립트를 `Origin: http://hamsbox:3001`로 요청해 200, 브라우저에서 파일 및 자막 컨트롤이 활성화되고 모드 변경이 동작하는지 확인한다. 다른 임의 호스트 Origin은 여전히 403이어야 한다.
3. 실제 키가 없는 환경에서 `/api/explain` 503 유지가 정상임을 확인한다. 실제 제공자 호출은 자격 증명과 제공자가 설정되었을 때만 별도 확인한다.

## 금지 사항

- 키·실제 제공자 자격 증명을 확인한다며 출력하거나 커밋·브라우저 번들에 포함하지 않는다. OpenCode 세션의 사용자 로그인 키를 자동으로 복사하지 않는다.
- 기존 3001 외 서비스를 재시작하지 않으며 새 공개 배포·터널·포트를 만들지 않는다. HTTPS 정식 배포를 변경하지 않는다. 전체 영상·자막 전송, AI 확인 절차, UI 디자인 변경은 범위 밖이다.
