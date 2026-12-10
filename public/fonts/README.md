# 로컬 폰트 자산

학습 화면이 런타임에 Google Fonts 같은 외부 CDN을 부르지 않도록 두 서체를 저장소에 넣어 둔다.
파일은 `src/app/globals.css` 의 `@font-face` 가 `/fonts/...` 경로로 읽는다.

## Nunito

- 파일: `nunito-latin.woff2` (39 KiB)
- 출처: Google Fonts 배포본, `https://fonts.gstatic.com/s/nunito/v32/XRXV3I6Li01BKofINeaB.woff2`
  (Google Fonts CSS `family=Nunito` 의 `latin` 서브셋, variable `wght`)
- 버전: v32 (internal version 3.602), 글리프 292개, 축 `wght 200–1000`, 기본값 200
- 범위: Latin 서브셋(U+0000–U+2215 중 Google Fonts `latin` 목록). 한글은 포함하지 않는다.
- 쓰임: 학습 화면 자막 본문과 큰 제목. `font-weight: 600 900` 구간만 쓴다.
- 라이선스: SIL Open Font License 1.1, `OFL-Nunito.txt` 참고.
  수정본이 아니며 배포본을 그대로 보관한다.

## 고운 돋움 (Gowun Dodum)

- 파일: `gowun-dodum-kr.woff2` (185 KiB)
- 원본: `https://github.com/google/fonts/blob/659809eda7ec80537c26fcc286990c183a71dab0/ofl/gowundodum/GowunDodum-Regular.ttf`
  (7.2 MiB, 글리프 12,550개)
- 버전: 2.000 (`head.fontRevision` 2.0)
- 서브셋 범위 (`pyftsubset --flavor=woff2`, 글리프 3,288개, 코드포인트 3,253개):
  - EUC-KR(KS X 1001) 한글 완성형 2,350자
  - 현대 한글 호환 자모 U+3131–U+318E (원본에 있는 94자)
  - Basic Latin U+0020–U+007E, Latin-1 U+00A0–U+00FF
  - 일반 문장부호·통화·전각 기호 중 원본에 있는 글자
    (U+2000–U+206F, U+20A0–U+20BF, U+3000–U+303F, U+FF00–U+FFEF)
  - 레이아웃 기능 `kern, liga, clig, calt, ccmp, locl, mark, mkmk` 유지
- 목표 450 KiB 이내이며 현재 185 KiB다. 원본에 없는 현대 자모(U+1100 대역)는 넣지 않았다.
  글리프가 없는 글자는 브라우저가 시스템 고딕으로 대체한다.
- 쓰임: 한국어 번역·읽기 본문. 길찾기·타임코드·조작 라벨에는 쓰지 않는다.
- 라이선스: SIL Open Font License 1.1, `OFL-GowunDodum.txt` 참고.
  두 OFL 모두 Reserved Font Name 을 따로 지정하지 않아 내부 이름은 원본을 유지했다.
  서브셋도 같은 OFL 조건을 따른다.

## 재생성

```sh
pyftsubset GowunDodum-Regular.ttf \
  --unicodes-file=subset-cps.txt \
  --flavor=woff2 \
  --layout-features='kern,liga,clig,calt,ccmp,locl,mark,mkmk' \
  --output-file=gowun-dodum-kr.woff2
```

`subset-cps.txt` 는 위 범위를 `U+XXXX` 목록으로 편 것이다. 폰트를 바꿀 때는 이 README 의
범위·크기·버전을 함께 갱신한다.
