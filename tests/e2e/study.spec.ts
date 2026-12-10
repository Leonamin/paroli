import path from 'node:path';

import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * 화면 계약(data-testid) — 구현이 제공해야 하는 식별자
 * 라이브러리: library, start-sample, add-link, library-item
 * 추가: mode-youtube, mode-local, youtube-url, video-input, caption-input, submit-add, add-error
 *       YouTube 자막 방식: caption-mode-auto, caption-mode-manual, caption-manual-file,
 *       caption-manual-paste, caption-paste, caption-to-manual
 * 학습: watch, current-sentence, word, segment-row, translation, translation-toggle,
 *       repeat-toggle, play-toggle, prev-sentence, next-sentence, current-sentence-jump,
 *       explain-sheet, save-expression, save-status, explain-error, reselect-video, controls
 * AI 동의: translation-consent / translation-consent-confirm / translation-consent-cancel,
 *       meaning-consent / meaning-consent-confirm / meaning-consent-cancel.
 *       확인 전에는 어떤 요청도 나가지 않고, 취소하면 요청 없이 닫힌다.
 * 저장: saved-list, saved-expression, unsave-expression
 * 상태는 aria-pressed / role="alert" / 텍스트로도 드러나야 한다.
 */

const SAMPLE_FIRST = 'The city wakes slowly in the morning light.';
const SAMPLE_SECOND = 'I make coffee and listen to the rain.';
const SAMPLE_THIRD = 'Every small pause helps me hear the words again.';
const SAMPLE_VIDEO = path.join(process.cwd(), 'public', 'sample', 'intro.mp4');
const SAMPLE_CAPTIONS = path.join(process.cwd(), 'tests', 'fixtures', 'sample.srt');

async function openSample(page: Page) {
  await page.goto('/');
  await page.getByTestId('start-sample').click();
  await expect(page.getByTestId('current-sentence')).toContainText(SAMPLE_FIRST);
}

async function addLocalVideo(page: Page) {
  await page.goto('/add');
  // 하이드레이션 전에 입력하면 폼이 네이티브 제출로 새로고침된다.
  // 라디오 상태 변화가 화면에 반영되는 것을 먼저 확인한다.
  await page.getByTestId('mode-youtube').check();
  await expect(page.getByTestId('youtube-url')).toBeVisible();
  await page.getByTestId('mode-local').check();
  await expect(page.getByTestId('video-input')).toBeVisible();
  await page.getByTestId('video-input').setInputFiles(SAMPLE_VIDEO);
  await page.getByTestId('caption-input').setInputFiles(SAMPLE_CAPTIONS);
  await page.getByTestId('submit-add').click();
  await expect(page).toHaveURL(/\/watch\//);
  await expect(page.getByTestId('current-sentence')).toBeVisible();
}

const videoTime = (page: Page) =>
  page.locator('video').evaluate((element) => (element as HTMLVideoElement).currentTime);

async function ensurePlaying(page: Page) {
  const paused = await page
    .locator('video')
    .evaluate((element) => (element as HTMLVideoElement).paused);
  if (paused) await page.getByTestId('play-toggle').click();
}

/** 반복 재생이 구간 끝에 도달한 뒤 실제 시각이 시작으로 돌아오는지 관찰한다. */
async function observeLoop(page: Page, startSeconds: number, endSeconds: number) {
  const deadline = Date.now() + 30_000;
  let reachedEnd = false;
  while (Date.now() < deadline) {
    const time = await videoTime(page);
    if (time >= endSeconds - 0.6) reachedEnd = true;
    if (reachedEnd && time < startSeconds + 1) return true;
    await page.waitForTimeout(80);
  }
  return false;
}

/** /api/explain 응답을 가로채고, 실제로 나간 요청 본문을 순서대로 모은다. */
async function mockExplain(
  page: Page,
  handler: (body: { kind?: string; text?: string; expression?: string }) => {
    status: number;
    body: unknown;
  },
) {
  const sent: { kind?: string; text?: string; expression?: string }[] = [];
  await page.route('**/api/explain', async (route) => {
    const body = (route.request().postDataJSON() ?? {}) as {
      kind?: string;
      text?: string;
      expression?: string;
    };
    sent.push(body);
    const result = handler(body);
    await route.fulfill({
      status: result.status,
      contentType: 'application/json',
      body: JSON.stringify(result.body),
    });
  });
  return sent;
}

test.describe('학습 흐름', () => {
  test('샘플에서 첫 문장을 찾아 반복한다', async ({ page }) => {
    await openSample(page);

    const repeat = page.getByTestId('repeat-toggle');
    await expect(repeat).toHaveAttribute('aria-pressed', 'false');
    await repeat.click();
    await expect(repeat).toHaveAttribute('aria-pressed', 'true');

    await ensurePlaying(page);
    await expect.poll(() => videoTime(page), { timeout: 10_000 }).toBeGreaterThan(0.1);

    expect(await observeLoop(page, 0, 4)).toBe(true);
    expect(await videoTime(page)).toBeLessThan(4.5);
    await expect(page.getByTestId('current-sentence')).toContainText(SAMPLE_FIRST);
  });

  test('자막 행을 고르면 그 문장으로 이동하고 이후 재생 위치를 계속 따라간다', async ({ page }) => {
    await openSample(page);

    await page.getByTestId('segment-row').nth(1).click();
    await expect(page.getByTestId('current-sentence')).toContainText(SAMPLE_SECOND);
    await expect.poll(() => videoTime(page), { timeout: 10_000 }).toBeGreaterThan(3.5);
    // 이동을 마치면 고른 문장에 묶어 두지 않는다.
    await expect(page.getByTestId('current-sentence-jump')).toBeHidden();

    await ensurePlaying(page);
    await expect(page.getByTestId('current-sentence')).toContainText(SAMPLE_THIRD, {
      timeout: 15_000,
    });
  });

  test('재생 중에 다른 자막 행을 눌러도 재생 위치와 강조 문장이 어긋나지 않는다', async ({ page }) => {
    await openSample(page);
    await ensurePlaying(page);
    await expect.poll(() => videoTime(page), { timeout: 10_000 }).toBeGreaterThan(0.3);

    await page.getByTestId('segment-row').nth(2).click();
    await page.getByTestId('segment-row').nth(1).click();
    await expect(page.getByTestId('current-sentence')).toContainText(SAMPLE_SECOND);
    const time = await videoTime(page);
    expect(time).toBeGreaterThanOrEqual(3.9);
    expect(time).toBeLessThan(8);
  });

  test('목록을 직접 스크롤하면 현재 문장으로 돌아오는 버튼이 보인다', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 600 });
    await openSample(page);
    // 화면이 처음 현재 문장으로 자동 스크롤하는 동안은 사용자 스크롤로 보지 않는다.
    await page.waitForTimeout(1500);

    await page.locator('.reader-scroll').evaluate((element) => {
      element.scrollTop += 200;
      element.dispatchEvent(new Event('scroll'));
    });
    const jump = page.getByTestId('current-sentence-jump');
    await expect(jump).toBeVisible();
    await jump.click();
    await expect(jump).toBeHidden();
    await expect(page.getByTestId('current-sentence')).toContainText(SAMPLE_FIRST);
  });

  test('번역을 표시하고 숨긴다', async ({ page }) => {
    await openSample(page);

    const translation = page.getByTestId('translation');
    await expect(translation).toBeHidden();
    await page.getByTestId('translation-toggle').click();
    await expect(translation).toBeVisible();
    await expect(translation).toHaveText(/[가-힣]/);

    await page.getByTestId('translation-toggle').click();
    await expect(translation).toBeHidden();
  });

  test('표현을 저장하고 저장 목록에서 원문으로 돌아온다', async ({ page }) => {
    await openSample(page);

    await page.getByTestId('word').filter({ hasText: /^slowly$/ }).click();
    await expect(page.getByTestId('explain-sheet')).toBeVisible();
    await page.getByTestId('save-expression').click();
    await expect(page.getByTestId('save-status')).toContainText('저장');

    await page.goto('/saved');
    const saved = page.getByTestId('saved-expression').filter({ hasText: 'slowly' });
    await expect(saved).toBeVisible();
    await saved.click();

    await expect(page).toHaveURL(/\/watch\//);
    await expect(page.getByTestId('current-sentence')).toContainText(SAMPLE_FIRST);

    await page.goto('/saved');
    await page.getByTestId('unsave-expression').filter({ hasText: 'slowly' }).click();
    await expect(page.getByTestId('saved-expression')).toHaveCount(0);
  });

  test('앱을 닫았다 열면 마지막 위치에서 멈춘 상태로 복구된다', async ({ page }) => {
    await openSample(page);
    await ensurePlaying(page);
    await expect.poll(() => videoTime(page), { timeout: 12_000 }).toBeGreaterThan(2.6);
    await page.getByTestId('play-toggle').click();

    await page.waitForTimeout(500);
    await page.reload();

    const video = page.locator('video');
    await expect(video).toBeVisible();
    await expect
      .poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused))
      .toBe(true);
    expect(await videoTime(page)).toBeGreaterThan(1.5);
  });

  test('준비한 영상 파일을 추가하고 다시 고르면 이어서 재생한다', async ({ page }) => {
    await addLocalVideo(page);
    await expect(page.locator('video')).toHaveAttribute('src', /^blob:/);

    await page.reload();
    const reselect = page.getByTestId('reselect-video');
    await expect(reselect).toBeVisible();
    await reselect.setInputFiles(SAMPLE_VIDEO);

    await expect(page.getByTestId('current-sentence')).toBeVisible();
    await expect(page.getByTestId('reselect-video')).toBeHidden();
  });

  test('AI 설명이 실패해도 영상 재생과 반복은 계속된다', async ({ page }) => {
    await addLocalVideo(page);

    await page.getByTestId('translation-toggle').click();
    await page.getByTestId('translation-consent-confirm').click();
    await expect(page.getByTestId('explain-error')).toBeVisible();
    await expect(page.getByTestId('explain-error')).toContainText('번역');

    await ensurePlaying(page);
    await expect.poll(() => videoTime(page), { timeout: 10_000 }).toBeGreaterThan(0.1);

    const repeat = page.getByTestId('repeat-toggle');
    await repeat.click();
    await expect(repeat).toHaveAttribute('aria-pressed', 'true');
  });

  test('AI 전송은 확인 후에만 일어나고 저장된 번역은 다시 요청하지 않는다', async ({ page }) => {
    const sent = await mockExplain(page, (body) =>
      body.kind === 'translation'
        ? { status: 200, body: { textKo: '도시는 아침 햇빛 속에서 천천히 깨어난다.' } }
        : { status: 200, body: { meaningKo: 'pause: 잠깐 멈춤.' } },
    );

    await addLocalVideo(page);

    await page.getByTestId('translation-toggle').click();
    await expect(page.getByTestId('translation-consent')).toBeVisible();
    expect(sent).toHaveLength(0);

    await page.getByTestId('translation-consent-cancel').click();
    await expect(page.getByTestId('translation-consent')).toBeHidden();
    await expect(page.getByTestId('translation')).toBeHidden();
    expect(sent).toHaveLength(0);

    await page.getByTestId('translation-toggle').click();
    await page.getByTestId('translation-consent-confirm').click();
    await expect(page.getByTestId('translation')).toContainText('도시는 아침');
    expect(sent).toHaveLength(1);
    expect(sent[0].kind).toBe('translation');
    expect(sent[0].text).toContain('The city wakes');

    await page.reload();
    await page.getByTestId('reselect-video').setInputFiles(SAMPLE_VIDEO);
    await expect(page.getByTestId('current-sentence')).toBeVisible();
    await page.getByTestId('translation-toggle').click();
    await expect(page.getByTestId('translation')).toContainText('도시는 아침');
    expect(sent).toHaveLength(1);
  });

  test('표현 설명도 확인 후에만 요청한다', async ({ page }) => {
    const sent = await mockExplain(page, () => ({
      status: 200,
      body: { meaningKo: 'pause: 잠깐 멈춤. 문장을 다시 듣기 위해 멈추는 행동.' },
    }));

    await addLocalVideo(page);

    await page.getByTestId('word').filter({ hasText: /^slowly$/ }).click();
    await expect(page.getByTestId('explain-sheet')).toBeVisible();
    await expect(page.getByTestId('meaning-consent')).toBeVisible();
    expect(sent).toHaveLength(0);

    await page.getByTestId('meaning-consent-cancel').click();
    await expect(page.getByTestId('meaning-consent')).toBeHidden();
    expect(sent).toHaveLength(0);

    await page.getByRole('button', { name: '닫기' }).click();
    await page.getByTestId('word').filter({ hasText: /^slowly$/ }).click();
    await page.getByTestId('meaning-consent-confirm').click();
    await expect(page.getByTestId('explain-sheet')).toContainText('잠깐 멈춤');
    expect(sent).toHaveLength(1);
    expect(sent[0].kind).toBe('context');
    expect(sent[0].expression).toBe('slowly');
  });

  for (const width of [320, 390, 768, 1280]) {
    test(`${width}px 에서 가로 스크롤과 하단 컨트롤 가림이 없다`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await openSample(page);

      const noHorizontalScroll = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      );
      expect(noHorizontalScroll).toBe(true);

      const sentence = await page.getByTestId('current-sentence').boundingBox();
      const controls = await page.getByTestId('controls').boundingBox();
      expect(sentence).not.toBeNull();
      expect(controls).not.toBeNull();

      const overlaps =
        sentence!.y < controls!.y + controls!.height &&
        controls!.y < sentence!.y + sentence!.height &&
        sentence!.x < controls!.x + controls!.width &&
        controls!.x < sentence!.x + sentence!.width;
      expect(overlaps).toBe(false);
    });
  }
});

/**
 * YouTube 자동 자막 계약 — 서버 조회는 Mock 으로만 검증한다.
 * 실제 youtube.com 스크립트·영상은 테스트 컨텍스트에서 막아 외부 네트워크 성공에 기대지 않는다.
 */
const YOUTUBE_ID = 'dQw4w9WgXcQ';
const YOUTUBE_URL = `https://www.youtube.com/watch?v=${YOUTUBE_ID}`;
const PASTED_FIRST = 'The pasted script starts here.';
const PASTED_SCRIPT = [
  `0:00 ${PASTED_FIRST}`,
  '0:04 The second pasted line follows.',
].join('\n');

async function mockYouTubeCaptions(
  page: Page,
  status: number,
  body: unknown,
): Promise<{ videoId?: string }[]> {
  const sent: { videoId?: string }[] = [];
  await page.route('**/api/youtube/captions', async (route) => {
    sent.push((route.request().postDataJSON() ?? {}) as { videoId?: string });
    await route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  // 실제 YouTube 자막·플레이어 요청이 새어 나가면 테스트가 외부 상태에 흔들린다.
  await page.route(
    /^https?:\/\/([a-z0-9-]+\.)*(youtube\.com|youtube-nocookie\.com|ytimg\.com|googlevideo\.com)\//i,
    (route) => route.abort(),
  );
  return sent;
}

test.describe('YouTube 자막 자동 가져오기', () => {
  test('링크만 제출하면 서버가 가져온 영어 자막으로 학습을 시작하고 다시 방문해도 남는다', async ({
    page,
  }) => {
    const sent = await mockYouTubeCaptions(page, 200, {
      title: 'Fixture Lesson',
      cues: [
        { id: 'yt-1', startMs: 0, endMs: 2000, text: 'The city wakes slowly' },
        { id: 'yt-2', startMs: 2000, endMs: 4000, text: 'and the street begins to hum.' },
      ],
      provenance: { kind: 'youtube-auto', label: 'YouTube 영어 자막' },
    });

    await page.goto('/add');
    await page.getByTestId('mode-youtube').check();
    await expect(page.getByTestId('youtube-url')).toBeVisible();
    // YouTube 는 자동 가져오기가 기본이고, 자동에서는 자막 파일·텍스트 입력이 보이지 않는다.
    await expect(page.getByTestId('caption-mode-auto')).toBeChecked();
    await expect(page.getByTestId('caption-input')).toBeHidden();
    await expect(page.getByTestId('caption-paste')).toBeHidden();
    await page.getByTestId('youtube-url').fill(YOUTUBE_URL);
    await page.getByTestId('submit-add').click();

    await expect(page).toHaveURL(/\/watch\//);
    await expect(page.getByTestId('current-sentence')).toContainText('The city wakes slowly');
    expect(sent).toHaveLength(1);
    expect(sent[0].videoId).toBe(YOUTUBE_ID);

    await page.reload();
    await expect(page.getByTestId('current-sentence')).toContainText('The city wakes slowly');
    expect(sent).toHaveLength(1);
  });

  test('가져오기에 실패하면 링크를 남기고 직접 넣기로 수동 자막을 골라 추가한다', async ({
    page,
  }) => {
    const sent = await mockYouTubeCaptions(page, 404, {
      error: '이 영상에서 공개된 영어 자막을 찾지 못했습니다.',
    });

    await page.goto('/add');
    await page.getByTestId('mode-youtube').check();
    await expect(page.getByTestId('youtube-url')).toBeVisible();
    await page.getByTestId('youtube-url').fill(YOUTUBE_URL);
    await page.getByTestId('submit-add').click();

    await expect(page.getByTestId('add-error')).toBeVisible();
    expect(sent).toHaveLength(1);
    // 링크와 선택값을 남겨 같은 화면에서 다시 시도할 수 있어야 한다.
    await expect(page.getByTestId('youtube-url')).toHaveValue(YOUTUBE_URL);
    await expect(page.getByTestId('mode-youtube')).toBeChecked();
    await expect(page.getByTestId('caption-mode-auto')).toBeChecked();

    // 복구 버튼은 수동 방식으로 전환하고 파일 입력에 초점을 준다.
    const toManual = page.getByTestId('caption-to-manual');
    await expect(toManual).toBeVisible();
    // 자동 실패 직후에는 복구 버튼이 초점을 받는다.
    await expect(toManual).toBeFocused();
    await toManual.click();
    await expect(page.getByTestId('caption-mode-manual')).toBeChecked();
    await expect(page.getByTestId('caption-manual-file')).toBeChecked();
    await expect(page.getByTestId('caption-input')).toBeVisible();
    await expect(page.getByTestId('caption-input')).toBeFocused();
    await expect(page.getByTestId('youtube-url')).toHaveValue(YOUTUBE_URL);

    await page.getByTestId('caption-input').setInputFiles(SAMPLE_CAPTIONS);
    await page.getByTestId('submit-add').click();

    await expect(page).toHaveURL(/\/watch\//);
    await expect(page.getByTestId('current-sentence')).toBeVisible();
    // 직접 고른 자막을 쓸 때는 서버를 다시 부르지 않는다.
    expect(sent).toHaveLength(1);
  });

  test('수동으로 붙여넣은 스크립트는 서버 호출 없이 저장되고 새로고침 후에도 같은 문장이 보인다', async ({
    page,
  }) => {
    const sent = await mockYouTubeCaptions(page, 500, { error: '호출되지 않아야 한다.' });

    await page.goto('/add');
    await page.getByTestId('mode-youtube').check();
    await expect(page.getByTestId('youtube-url')).toBeVisible();
    await page.getByTestId('youtube-url').fill(YOUTUBE_URL);
    await page.getByTestId('caption-mode-manual').check();
    await page.getByTestId('caption-manual-paste').check();
    await page.getByTestId('caption-paste').fill(PASTED_SCRIPT);
    await page.getByTestId('submit-add').click();

    await expect(page).toHaveURL(/\/watch\//);
    await expect(page.getByTestId('current-sentence')).toContainText(PASTED_FIRST);
    expect(sent).toHaveLength(0);

    // 저장된 문장은 새로고침 뒤에도 같은 순서로 보이고 서버를 다시 부르지 않는다.
    await page.reload();
    await expect(page.getByTestId('current-sentence')).toContainText(PASTED_FIRST);
    expect(sent).toHaveLength(0);
  });

  test('자막 방식과 입력은 방식을 오가도 보존된다', async ({ page }) => {
    const sent = await mockYouTubeCaptions(page, 500, { error: '호출되지 않아야 한다.' });

    await page.goto('/add');
    await page.getByTestId('mode-youtube').check();
    await expect(page.getByTestId('youtube-url')).toBeVisible();
    await page.getByTestId('youtube-url').fill(YOUTUBE_URL);
    await page.getByTestId('caption-mode-manual').check();
    await page.getByTestId('caption-manual-paste').check();
    await page.getByTestId('caption-paste').fill(PASTED_SCRIPT);

    // 파일 ↔ 텍스트를 오가도 붙여넣은 내용이 남는다.
    await page.getByTestId('caption-manual-file').check();
    await expect(page.getByTestId('caption-paste')).toBeHidden();
    await page.getByTestId('caption-manual-paste').check();
    await expect(page.getByTestId('caption-paste')).toHaveValue(PASTED_SCRIPT);

    // 자동 ↔ 수동을 오가도 링크와 수동 입력이 남는다.
    await page.getByTestId('caption-mode-auto').check();
    await expect(page.getByTestId('caption-paste')).toBeHidden();
    await page.getByTestId('caption-mode-manual').check();
    await expect(page.getByTestId('caption-paste')).toHaveValue(PASTED_SCRIPT);
    await expect(page.getByTestId('youtube-url')).toHaveValue(YOUTUBE_URL);

    expect(sent).toHaveLength(0);
  });

  test('로컬 영상 추가는 YouTube 자막 서버를 호출하지 않는다', async ({ page }) => {
    const sent = await mockYouTubeCaptions(page, 500, { error: '호출되지 않아야 한다.' });

    await addLocalVideo(page);

    expect(sent).toHaveLength(0);
  });
});

/**
 * 가사형 읽기·구간 선택 계약 (docs/plans/paroli-lyrics-reader.md)
 *
 * 새 식별자: range-select, range-start-handle, range-end-handle, range-repeat, range-cancel,
 * range-unit-sentence, range-unit-paragraph, range-preview, data-in-range.
 * 선택만 바꾸는 동안에는 영상 시계를 건드리지 않고, range-repeat 에서만 확정해 재생한다.
 */
test.describe('가사형 읽기 화면', () => {
  test('자막을 한 벌만 그리고 행마다 시간·번호를 반복하지 않는다', async ({ page }) => {
    await openSample(page);

    await expect(page.getByTestId('segment-row')).toHaveCount(3);

    const body = await page.locator('main').innerText();
    const occurrences = body.split(SAMPLE_FIRST).length - 1;
    expect(occurrences).toBe(1);

    const rows = page.getByTestId('segment-row');
    for (let index = 0; index < 3; index += 1) {
      await expect(rows.nth(index)).not.toContainText(/\d{1,2}:\d{2}/);
    }
  });

  test('단어를 짧게 누르면 설명이 열리고 구간 선택은 열리지 않는다', async ({ page }) => {
    await openSample(page);

    await page.getByTestId('word').filter({ hasText: /^slowly$/ }).click();
    await expect(page.getByTestId('explain-sheet')).toBeVisible();
    await expect(page.getByTestId('range-start-handle')).toBeHidden();
  });
});

test.describe('구간 선택', () => {
  test('현재 문장에서 편집을 열고 키보드로 범위를 늘려 반복한다', async ({ page }) => {
    await openSample(page);

    // 세 번째 문장으로 이동한 뒤 그 문장에서 편집을 시작한다.
    await page.getByTestId('segment-row').nth(2).click();
    await expect(page.getByTestId('current-sentence')).toContainText(SAMPLE_THIRD);

    await page.getByTestId('range-select').click();
    await expect(page.getByTestId('range-start-handle')).toBeVisible();
    await expect(page.getByTestId('range-end-handle')).toBeVisible();
    await expect(page.getByTestId('range-preview')).toContainText('1');

    // 끝 손잡이는 그대로 두고 시작 손잡이를 한 문장 위로 올린다.
    await page.getByTestId('range-start-handle').focus();
    await page.keyboard.press('ArrowUp');

    await expect(page.getByTestId('range-preview')).toContainText('2');
    await expect(page.locator('[data-in-range="true"]')).toHaveCount(2);

    // 선택만 바꾼 동안에는 재생 시계가 움직이지 않는다.
    await expect.poll(() => videoTime(page), { timeout: 5_000 }).toBeLessThan(8.5);

    await page.getByTestId('range-repeat').click();
    await expect.poll(() => videoTime(page), { timeout: 10_000 }).toBeGreaterThan(3.5);
    expect(await observeLoop(page, 4, 12)).toBe(true);

    // 반복 중에는 손잡이를 숨긴다.
    await expect(page.getByTestId('range-start-handle')).toBeHidden();
    await expect(page.getByTestId('range-end-handle')).toBeHidden();
  });

  test('취소하면 원래 위치에서 멈춘 상태로 돌아간다', async ({ page }) => {
    await openSample(page);
    await ensurePlaying(page);
    await expect.poll(() => videoTime(page), { timeout: 10_000 }).toBeGreaterThan(1);

    await page.getByTestId('play-toggle').click();
    const pausedAt = await videoTime(page);

    await page.getByTestId('range-select').click();
    await page.getByTestId('range-end-handle').focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('range-preview')).toContainText('2');

    await page.getByTestId('range-cancel').click();
    await expect(page.getByTestId('range-start-handle')).toBeHidden();
    await expect(page.getByTestId('range-cancel')).toBeHidden();
    expect(await videoTime(page)).toBeCloseTo(pausedAt, 1);
  });

  test('문단 모드는 선택 문장이 든 문단으로 넓히고 문장 모드로 되돌린다', async ({ page }) => {
    await openSample(page);

    await page.getByTestId('range-select').click();
    await expect(page.getByTestId('range-unit-sentence')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-in-range="true"]')).toHaveCount(1);

    await page.getByTestId('range-unit-paragraph').click();
    await expect(page.getByTestId('range-unit-paragraph')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('range-unit-sentence')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('range-preview')).toContainText('3');
    await expect(page.locator('[data-in-range="true"]')).toHaveCount(3);

    await page.getByTestId('range-unit-sentence').click();
    await expect(page.locator('[data-in-range="true"]')).toHaveCount(1);
  });

  test('손잡이를 끌어도 선택만 바뀌고 영상은 이동하지 않는다', async ({ page }) => {
    await openSample(page);

    await page.getByTestId('range-select').click();
    const handle = page.getByTestId('range-end-handle');
    const box = await handle.boundingBox();
    expect(box).not.toBeNull();

    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2 + 120, {
      steps: 8,
    });
    await page.mouse.up();

    expect(await videoTime(page)).toBeLessThan(0.5);
    await expect(page.getByTestId('range-start-handle')).toBeVisible();
  });
});

/**
 * 리스닝 룸 모션 계약 (docs/plans/paroli-listening-room-polish.md)
 *
 * data-motion="active-lyric": 현재 문장 내용 영역
 * data-motion="range-editor": 구간 편집바 루트
 * data-motion="expression-sheet": 표현 설명 시트 루트
 *
 * 애니메이션 종료를 강제로 기다리지 않고 animationName·duration 과 실제 상태를 함께 본다.
 */
interface MotionState {
  animationName: string;
  animationDurationMs: number;
  transitionDurationMs: number;
  runningAnimations: number;
}

async function readMotion(locator: Locator): Promise<MotionState> {
  return locator.evaluate((element) => {
    const style = window.getComputedStyle(element);
    const toMs = (value: string) => {
      const first = value.split(',')[0]?.trim() ?? '0s';
      const parsed = Number.parseFloat(first);
      if (Number.isNaN(parsed)) return 0;
      return first.endsWith('ms') ? parsed : parsed * 1000;
    };

    const animations =
      typeof element.getAnimations === 'function' ? element.getAnimations() : [];

    return {
      animationName: style.animationName,
      animationDurationMs: toMs(style.animationDuration),
      transitionDurationMs: toMs(style.transitionDuration),
      runningAnimations: animations.filter((animation) => animation.playState === 'running')
        .length,
    };
  });
}

/** 50ms 이하이거나 이름이 없으면 눈에 보이는 움직임으로 보지 않는다. */
function hasVisibleMotion(state: MotionState): boolean {
  const longAnimation = state.animationName !== 'none' && state.animationDurationMs > 50;
  const longTransition = state.transitionDurationMs > 50;
  return longAnimation || longTransition;
}

test.describe('리스닝 룸 모션', () => {
  test('재생과 문장 이동에서 활성 가사만 애니메이션되고 자막은 한 벌만 남는다', async ({
    page,
  }) => {
    await openSample(page);

    const active = page.locator('[data-motion="active-lyric"]');
    await expect(active).toHaveCount(1);
    await expect(active).toContainText(SAMPLE_FIRST);

    // 재생을 따라 두 번째 문장으로 넘어가는 순간에도 같은 계약을 지킨다.
    await ensurePlaying(page);
    await expect
      .poll(async () => (await page.getByTestId('current-sentence').textContent()) ?? '', {
        timeout: 15_000,
      })
      .not.toContain(SAMPLE_FIRST);
    await page.getByTestId('play-toggle').click();

    await expect(active).toHaveCount(1);
    expect((await readMotion(active)).animationName).not.toBe('none');

    // 수동 이동에서도 활성 가사는 하나만 남고 중복 자막을 만들지 않는다.
    await page.getByTestId('segment-row').nth(2).click();
    await expect(page.getByTestId('current-sentence')).toContainText(SAMPLE_THIRD);
    await expect(active).toContainText(SAMPLE_THIRD);
    expect((await readMotion(active)).animationName).not.toBe('none');

    await expect(page.getByTestId('current-sentence')).toHaveCount(1);
    const body = await page.locator('main').innerText();
    expect(body.split(SAMPLE_THIRD).length - 1).toBe(1);
  });

  test('구간 편집바는 재생바를 중복하지 않고 390×844에서 선택 문장과 두 손잡이가 보인다', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openSample(page);

    await page.getByTestId('range-select').click();

    const editor = page.locator('[data-motion="range-editor"]');
    await expect(editor).toBeVisible();
    expect((await readMotion(editor)).animationName).not.toBe('none');

    // 편집 모드에서는 일반 재생바가 뒤에 남지 않는다.
    await expect(page.getByTestId('controls')).toHaveCount(1);
    await expect(page.getByTestId('play-toggle')).toHaveCount(0);

    // 스크롤이 가운데 정렬로 끝난 뒤 첫 선택 문장과 두 손잡이가 화면 안에 있다.
    const selected = page.getByTestId('current-sentence');
    const start = page.getByTestId('range-start-handle');
    const end = page.getByTestId('range-end-handle');
    const controls = page.getByTestId('controls');

    await expect
      .poll(
        async () => {
          const boxes = await Promise.all([
            selected.boundingBox(),
            start.boundingBox(),
            end.boundingBox(),
            controls.boundingBox(),
          ]);
          const [sentenceBox, startBox, endBox, controlsBox] = boxes;
          if (!sentenceBox || !startBox || !endBox || !controlsBox) return false;

          const insideViewport = [sentenceBox, startBox, endBox].every(
            (box) => box.y >= -1 && box.y + box.height <= 845,
          );
          const clearOfControls = [sentenceBox, startBox, endBox].every(
            (box) => box.y + box.height <= controlsBox.y + 1,
          );
          return insideViewport && clearOfControls;
        },
        { timeout: 5_000 },
      )
      .toBe(true);
  });

  test('모션 감소에서는 가사·편집바·설명 시트가 눈에 보이게 움직이지 않는다', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openSample(page);

    const lyric = page.locator('[data-motion="active-lyric"]');
    await expect(lyric).toHaveCount(1);
    expect(hasVisibleMotion(await readMotion(lyric))).toBe(false);

    await page.getByTestId('range-select').click();
    const editor = page.locator('[data-motion="range-editor"]');
    await expect(editor).toBeVisible();
    expect(hasVisibleMotion(await readMotion(editor))).toBe(false);

    await page.getByTestId('range-cancel').click();
    await page.getByTestId('word').filter({ hasText: /^slowly$/ }).click();
    const sheet = page.locator('[data-motion="expression-sheet"]');
    await expect(sheet).toBeVisible();
    expect(hasVisibleMotion(await readMotion(sheet))).toBe(false);
  });

  for (const width of [320, 390]) {
    test(`${width}px 라이브러리·추가·저장의 제목과 다음 행동이 가로 스크롤 없이 보인다`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });

      for (const route of ['/', '/add', '/saved']) {
        await page.goto(route);

        const title = page.locator('main h1').first();
        await expect(title).toBeVisible();

        const action = page.locator('main a, main button').first();
        await expect(action).toBeVisible();

        const noHorizontalScroll = await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth + 1,
        );
        expect(noHorizontalScroll).toBe(true);

        const titleBox = await title.boundingBox();
        expect(titleBox).not.toBeNull();
        expect(titleBox!.x).toBeGreaterThanOrEqual(-1);
        expect(titleBox!.x + titleBox!.width).toBeLessThanOrEqual(width + 1);
      }
    });
  }
});

test.describe('3단계 학습 루프와 모바일 상호작용', () => {
  test('블러 모드·단어 맞추기 연습·핵심 표현 담기·문맥 SRS 복습까지 이어진다', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openSample(page);

    // 1단계: 듣기 블러 모드 전환 및 탭해 잠깐 보기
    await page.getByTestId('caption-mode-view-blind').click();
    await expect(page.getByTestId('current-sentence')).toHaveAttribute('data-blurred', 'true');
    await page.getByTestId('blind-peek').click();
    await expect(page.getByTestId('current-sentence')).toHaveAttribute('data-blurred', 'false');
    await page.getByTestId('caption-mode-view-en').click();

    // 2단계: 즉석 문장 연습 시트에서 단어 맞추기 완료 + 핵심 표현 원탭 저장
    await page.getByTestId('open-practice').click();
    await expect(page.getByTestId('practice-sheet')).toBeVisible();

    for (let step = 0; step < 12; step += 1) {
      if (await page.getByTestId('practice-complete').isVisible()) break;
      await page.getByTestId('practice-hint').click();
    }

    await expect(page.getByTestId('practice-complete')).toBeVisible();
    const firstSuggestion = page.getByTestId('practice-save-suggestion').first();
    const savedWordRaw = (await firstSuggestion.textContent()) ?? '';
    const savedWord = savedWordRaw.replace(/\s*담기$/, '').trim();
    await firstSuggestion.click();
    await expect(firstSuggestion).toContainText('담김');

    await page.getByRole('button', { name: '닫기' }).click();
    await expect(page.getByTestId('watch-progress')).toContainText('1/3');
    await expect(page.getByTestId('segment-practiced')).toBeVisible();

    // 3단계: 홈 오늘의 복습 CTA 확인 후 /saved 복습 카드 완료
    await page.goto('/');
    await expect(page.getByTestId('home-review-cta')).toContainText('1개');
    await page.getByTestId('home-review-cta').getByRole('link').click();
    await expect(page).toHaveURL(/\/saved/);

    await expect(page.getByTestId('review-deck')).toBeVisible();
    await page.getByTestId('review-choice').filter({ hasText: new RegExp(`^${savedWord}$`, 'i') }).click();
    await expect(page.getByTestId('review-blank')).toHaveAttribute('data-revealed', 'true');

    await page.getByTestId('srs-good').click();
    await expect(page.getByTestId('review-complete')).toBeVisible();
  });

  test('숙어 범위 확장과 기기당 1회 AI 동의 기억이 동작한다', async ({ page }) => {
    const sent = await mockExplain(page, (body) =>
      body.kind === 'translation'
        ? { status: 200, body: { textKo: '도시는 아침 햇빛 속에서 천천히 깨어난다.' } }
        : { status: 200, body: { meaningKo: `${body.expression ?? ''}: 문맥 뜻 설명.` } },
    );

    await addLocalVideo(page);

    // 첫 요청만 동의를 묻는다.
    await page.getByTestId('word').filter({ hasText: /^wakes$/ }).click();
    await expect(page.getByTestId('meaning-consent')).toBeVisible();
    await page.getByTestId('meaning-consent-confirm').click();
    await expect(page.getByTestId('explain-sheet')).toContainText('wakes: 문맥 뜻 설명');
    expect(sent).toHaveLength(1);

    // 시트 안에서 이웃 단어 칩을 눌러 숙어로 넓히면 동의창 없이 즉시 조회한다.
    await page.getByTestId('idiom-token').filter({ hasText: /^slowly$/ }).click();
    await expect(page.getByTestId('meaning-consent')).toHaveCount(0);
    await expect(page.getByTestId('explain-sheet')).toContainText('wakes slowly: 문맥 뜻 설명');
    expect(sent).toHaveLength(2);
    expect(sent[1].expression).toBe('wakes slowly');

    await page.getByRole('button', { name: '닫기' }).click();

    // 이후 번역 보기도 확인창 없이 바로 요청한다.
    await page.getByTestId('translation-toggle').click();
    await expect(page.getByTestId('translation-consent')).toHaveCount(0);
    await expect(page.getByTestId('translation')).toContainText('도시는 아침');
    expect(sent).toHaveLength(3);
  });

  test('설정 바텀시트에서 배속·자막 싱크·어휘 밑줄을 바꾸고 320px 에서도 넘치지 않는다', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await openSample(page);

    const noHorizontalScroll = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    );
    expect(noHorizontalScroll).toBe(true);

    await page.getByTestId('open-settings').click();
    await expect(page.getByTestId('settings-sheet')).toBeVisible();

    // 배속 칩 선택 시 실제 video.playbackRate 와 트리거 라벨이 함께 바뀐다.
    await page.getByTestId('rate-option').filter({ hasText: '0.75×' }).click();
    await expect(page.getByTestId('open-settings')).toContainText('0.75×');
    await expect
      .poll(() =>
        page.locator('video').evaluate((element) => (element as HTMLVideoElement).playbackRate),
      )
      .toBe(0.75);

    // 자막 싱크 보정 스테퍼
    await page.getByRole('button', { name: '자막 보정값 0.1초 늘리기' }).click();
    await expect(page.getByTestId('offset-value')).toContainText('+0.1초');

    // 어휘 강조 끄기/켜기
    await page.getByTestId('vocab-off').click();
    await expect(page.locator('[data-testid="word"][data-level]')).toHaveCount(0);
    await page.getByTestId('vocab-core').click();
    await expect(page.locator('[data-testid="word"][data-level]').first()).toBeVisible();

    await page.getByRole('button', { name: '닫기' }).click();
    await expect(page.getByTestId('settings-sheet')).toBeHidden();
  });
});
