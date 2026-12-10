# 리스닝 룸 변경 공백 정리

## 목표
기능과 화면을 바꾸지 않고 최종 변경 검사를 통과시킨다.

## 현재 동작
`git diff --check`에서 `src/components/study-player.tsx`의 새 빈 줄 일곱 곳에 공백이 남았다.

## 태스크 [bulk]
- `src/components/study-player.tsx`의 이번 변경에서 지적된 행 끝 공백만 제거한다.

## 테스트 계획
작업 전 `git diff --check -- src/components/study-player.tsx`에 공백 오류 일곱 건, 작업 후 동일 명령에 오류 0건을 확인한다.

## 금지 사항
의미 있는 코드 변경, 다른 파일 변경, 포매터로 전체 파일 재작성, 커밋.
