import path from 'node:path';

import { expect, test, type Page } from '@playwright/test';

/**
 * 화면 계약(data-testid) — 구현이 제공해야 하는 식별자
 * 라이브러리: library, start-sample, add-link, library-item
 * 추가: mode-youtube, mode-local, youtube-url, video-input, caption-input, submit-add, add-error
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

  test('자막 행을 고르면 그 문장으로 이동하고 현재 문장으로 돌아올 수 있다', async ({ page }) => {
    await openSample(page);

    await page.getByTestId('segment-row').nth(2).click();
    await expect(page.getByTestId('current-sentence')).toContainText(SAMPLE_THIRD);
    await expect.poll(() => videoTime(page), { timeout: 10_000 }).toBeGreaterThan(7.5);

    const jump = page.getByTestId('current-sentence-jump');
    await expect(jump).toBeVisible();
    await jump.click();
    await expect(page.getByTestId('current-sentence')).toContainText(SAMPLE_THIRD);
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
