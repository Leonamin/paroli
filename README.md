# Paroli

보다가 막힌 영어 문장을 화면에서 떠나지 않고 **다시 듣고 → 뜻을 확인하고 → 보던 곳에서 계속 보는** 모바일 우선 학습 PWA입니다.

이 저장소는 현재 **T0 개발 기반과 T6 초기 검증** 상태입니다. 화면·저장·재생·설명 구현은 `docs/plans/paroli-mvp.md`의 T1~T5에서 진행하며, 이 문서의 계약에 맞춰 테스트를 통과시키는 방식으로 구현합니다.

- 계획: [`docs/plans/paroli-mvp.md`](docs/plans/paroli-mvp.md)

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

## 검사

```bash
pnpm typecheck    # tsc --noEmit
pnpm test         # vitest run (단위 테스트, 외부 서비스 호출 없음)
pnpm e2e          # 개발 서버에서 학습 흐름만 (tests/e2e/study.spec.ts)
pnpm build && pnpm e2e:prod   # 3100번 포트 프로덕션 서버에서 학습 + PWA 테스트
```

- 테스트 환경에는 AI 키가 비어 있습니다. `pnpm test`와 Playwright 설정이 `PAROLI_AI_*`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`를 비워 두므로 `/api/explain`은 항상 '미설정(503)' 상태로 검증됩니다.
- PWA 테스트는 서비스 워커가 필요한 프로덕션 빌드에서만 실행합니다. 배포·터널 개방은 하지 않습니다.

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

## 이번 범위에서 하지 않는 일

- 영상 다운로드·재호스팅, 자동 자막 취득 활성화, 계정, 서버 DB, 공개 배포, 터널 개방
- 커밋·푸시·배포·T7 착수 (계획 문서의 담당 규칙을 따릅니다)
