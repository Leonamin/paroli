# 어휘 등급 자료

학습 화면의 어휘 강조가 쓰는 로컬 사전이다. 런타임에 외부 서비스나 AI를 부르지 않고,
번들에 포함한 아래 파일만 읽는다. 이 자료는 학습자의 수준을 평가하지 않고 **표제어의 기본 등급**만
알려 준다.

- `cefrj-v1.5.json` — CEFR-J Vocabulary Profile 1.5 (A1–B2), 7,020개 표제어
- `octanove-v1.0.json` — Octanove Vocabulary Profile C1/C2 1.0 (C1–C2), 1,998개 표제어

두 파일은 라이선스 조건이 달라 **분리**해 둔다. 합쳐서 재배포하지 않는다.

## 형태

각 파일은 `표제어 → 등급 배열` 의 평면 JSON 객체다.

```json
{
  "above": ["A1", "B1"],
  "abandon": ["B1"],
  "exterior": ["C1"]
}
```

- 키는 소문자 영문 표제어다. 원본에서 한 칸에 여러 표기가 있던 항목(`analyze/analyse`)은
  표기별로 나눠 각각 같은 등급을 준다.
- 값은 `A1`·`A2`·`B1`·`B2`·`C1`·`C2` 중 하나 이상의 배열이며 쉬운 등급부터 정렬한다.
- 같은 표제어에 등급이 둘 이상이면(품사에 따라 다르거나, 원본이 여러 행으로 나뉜 경우)
  하나로 추측하지 않고 **여러 값을 그대로** 둔다.
- 품사(`pos`)와 원본의 다른 열은 버린다. 화면의 색은 `A1–A2 → 기초`, `B1–B2 → 중급`,
  `C1–C2 → 고급` 밴드가 하나로 정해질 때만 쓴다. 여러 밴드에 걸치거나 목록에 없으면 색을 주지 않는다.

## 출처

- 상위 저장소: `https://github.com/openlanguageprofiles/olp-en-cefrj`
- 기준 커밋: `d4e45b75b38f27b30dfc5c44d8c571aec7e7092f`
- 원본 파일
  - `cefrj-vocabulary-profile-1.5.csv`
  - `octanove-vocabulary-profile-c1c2-1.0.csv`

## CEFR-J 이용 조건

CEFR-J Vocabulary Profile 1.5의 저작권은 Tono Laboratory, TUFS(도쿄외국어대학)에 있다.
CEFR-J·Open Language Profiles 는 자료의 부정확성이나 사용으로 생긴 손해에 책임지지 않는다.
연구·상업 목적으로 무료로 쓸 수 있으나 아래처럼 인용해야 한다.

> The CEFR-J Wordlist Version 1.5. Compiled by Yukio Tono, Tokyo University of Foreign Studies.
> Retrieved from http://www.cefr-j.org/download.html on 1/20/2020.

## Octanove 이용 조건

Octanove Vocabulary Profile C1/C2 1.0은 Octanove Labs 가 만들었고
Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0) 조건으로 배포된다.
- 라이선스: `https://creativecommons.org/licenses/by-sa/4.0/`
- 저작자 표시: Octanove Labs, `https://github.com/openlanguageprofiles/olp-en-cefrj`
- 이 저장소의 `octanove-v1.0.json` 은 위 원본 CSV 에서 표제어와 등급만 남긴 파생 자료이며,
  같은 CC BY-SA 4.0 조건으로 배포한다.

## 정규화 절차

1. 원본 CSV 의 `headword`, `CEFR` 열만 읽는다.
2. `CEFR` 이 A1–C2 가 아니거나 비어 있으면 버린다.
3. 표제어를 소문자로 바꾸고 앞뒤 공백을 지운다.
4. `/` 로 묶인 표기 대안을 나눠 각각 같은 등급으로 넣는다.
5. 표제어별 등급을 모아 중복을 없애고 A1→C2 순으로 정렬한다.
6. 키를 사전순으로 정렬해 JSON 으로 쓴다.

형태를 추측해 다른 표제어를 만들지 않고, 전체 자막을 AI 로 보내 등급을 매기지 않는다.
