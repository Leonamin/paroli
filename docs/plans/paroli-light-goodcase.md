# Paroli 밝은 Acid Lime 테마 및 Goodcase UI 적용

## 목표

기존 모바일 우선 학습 흐름을 유지하면서 배경을 밝은 종이색, 글자를 잉크색으로 바꾼다. Acid Lime은 ‘영상 추가’, ‘재생’, ‘반복 중’, 현재 자막처럼 의미가 있는 상태에만 쓴다. Goodcase의 버튼·안내 계약을 기존 공용 컴포넌트에 통합해 새 스타일과 실제 학습 동작이 함께 확인되게 한다.

## 현재 동작

- `src/app/globals.css` 전역 토큰과 `color-scheme: dark`가 모든 화면을 어둡게 만든다. `src/app/layout.tsx` 및 `src/app/manifest.ts`도 브라우저 테마 색과 앱 배경에 어두운 색을 적용한다.
- `src/components/ui.tsx`의 Button/Alert/Field/AppHeader가 추가, 목록, 재생과 복구 화면에 이미 공유되고 있다. 새 UI 세트나 갤러리를 별도로 끼우지 않는다.
- Goodcase 배포본 `0.1.0`, 내용 해시 `98fd9e12680840d2236a819392cf6da605492a8bf159dc5b97837fc1fbb4e032`. `references/components/button.md`, `alert.md` 및 직접 관련 `assets/src/components/basic/button.tsx`, `alert.tsx`, `assets/src/styles/basic.css`·`tokens.css`의 해당 규칙을 확인 후 호환되는 부분만 기존 원본에 합친다.

## 태스크 및 인터페이스

### [impl] 밝은 테마와 재사용 UI — implementer

- 허용 파일: `src/app/globals.css`, `src/components/ui.tsx`, `src/app/layout.tsx`, `src/app/manifest.ts`, `src/app/page.tsx`. 자막 추가 로직 파일 `src/app/add/page.tsx`는 다른 작업에서 수정하므로 건드리지 않는다.
- 단일 토큰 원본 `globals.css`: `--bg: #F7F8F1`, `--surface: #FFFFFF`, `--text: #20261A`, `--muted: #515B47`, `--line: #D8DECF`, `--accent: #CBF64B`, `--on-accent: #17210E`, `--focus: #435C08`, `--error: #9F2D25`; 선택 자막 보조 표면 `#EAF5CB`. 미디어 실제 영상의 레터박스만 어둡게 유지한다. 텍스트 4.5:1, 의미 있는 컨트롤 경계 및 링은 3:1 이상으로 검증한다. `color-scheme: light`; 기본·호버·현재 자막·반복·오류·disabled를 모두 밝은 표면에 맞춘다. 라임 위 흰 글자와 밝은 라임 포커스 링 금지.
- `ui.tsx`: Goodcase Button의 `type=button` 기본, 선택적인 `isLoading` → `aria-busy`/비활성/공간 유지, 80ms 눌림 반응과 reduced motion 존중을 기존 Button 계약에 통합한다. Alert는 기존 사용처를 깨지 않고 `title`·`tone`을 추가(danger=`role=alert`, 안내·성공·주의=`role=status`). 아이콘 의존성을 추가하지 않는다. 기존 44px 이상 터치 영역과 명시적 포커스 링을 유지한다. Goodcase 토큰 매핑은 필요한 컨트롤 규칙에만 적용하며, 기존 업무 코드나 라우팅을 공용 컴포넌트로 옮기지 않는다.
- 화면 규칙: 헤더와 작업 화면은 밝은 단일 바탕으로, 라이브러리 `이어보기`와 실제 목록은 제목·구분선으로 분리한다. 빈 화면은 실제 ‘샘플로 시작’·‘영상 추가’ 두 액션으로만 구성하고 중복 헤더·카드를 만들지 않는다. 자막 현재 행은 옅은 라임 배경 + 기존 상태 라벨, 선택하지 않은 문장은 일반 목록. 고정 재생바는 흰 표면과 구분선으로 간결하게 처리한다. `page.tsx`의 라이브러리 항목은 가져오기 기능이 제공하는 `captionSource.label`로 출처를 표기하고, 샘플·로컬 항목의 읽기 쉬운 문구는 유지한다. 불확실한 자막 출처를 꾸며 표시하지 않는다.
- `layout.tsx`, `manifest.ts`: 테마 및 앱 셸 메타 색을 `#F7F8F1`로 일치시키고, iOS 상태바도 밝은 화면과 맞추되 설치 이름·경로·아이콘·등록 정책은 유지한다. 이미지·아이콘 새 생성, 랜딩 페이지, 별도 다크 토글, 새 의존성은 없다.

## 테스트 계획

1. 변경 전 `http://hamsbox:3001/`와 `/add`의 `color-scheme`이 `dark`이고 어두운 배경임이 밝은 테마 단언의 실패 기준이다.
2. 변경 후 `pnpm typecheck && pnpm test && pnpm build && PAROLI_E2E_PROD=1 pnpm exec playwright test`. 기존 320·390·768·1280px 브라우저 테스트와 오류/성공 동작을 재사용하고, Storybook 도입은 기존처럼 이번 범위 밖이다.
3. 설계자는 `agent-browser`로 밝은 라이브러리, 영상 추가 모드별 파일 입력, 샘플 재생·현재 자막을 확인하고 390px·1280px 스크린샷을 남긴다. Tab 포커스·최소 영역·기존 누름 동작, 긴 영어/한국어 줄바꿈, 고정 바 겹침을 확인한다. 실제 기기 설치를 확인하지 않았다면 미검증으로 표시한다.

## 금지 사항

- 한쪽만 색이 진한 굵은 테두리, 중첩 카드, 장식 그라데이션, 상시 그림자, 제품 문구 반복, 밝은 라임 위 흰 글자, 장식용 배지 남용을 금지한다.
- 자막 취득과 저장, AI 설정, 플레이어 제어, PWA 서비스 워커와 캐시 정책은 손대지 않는다. 위 파일 외 수정·커밋·푸시·배포 없이 보고한다.
