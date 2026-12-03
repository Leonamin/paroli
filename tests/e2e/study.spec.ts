import path from 'node:path';

import { expect, test, type Page } from '@playwright/test';

/**
 * 화면 계약(data-testid) — 구현이 제공해야 하는 식별자
 * 라이브러리: library, start-sample, add-link, library-item
 * 추가: mode-youtube, mode-local, youtube-url, video-input, caption-input, submit-add, add-error
 * 학습: watch, current-sentence, word, segment-row, translation, translation-toggle,
 *       repeat-toggle, play-toggle, prev-sentence, next-sentence, current-sentence-jump,
 *       explain-sheet, save-expression, explain-error, reselect-video, controls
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
  await page.getByTestId('mode-local').check();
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

test.describe('학습 흐름', () => {
  test('샘플에서 첫 문장을 찾아 반복한다', async ({ page }) => {
    await openSample(page);

    const repeat = page.getByTestId('repeat-toggle');
    await expect(repeat).toHaveAttribute('aria-pressed', 'false');
    await repeat.click();
    await expect(repeat).toHaveAttribute('aria-pressed', 'true');

    await ensurePlaying(page);

    await expect.poll(() => videoTime(page), { timeout: 10_000 }).toBeGreaterThan(0.1);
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
    await expect(page.getByTestId('explain-error')).toBeVisible();
    await expect(page.getByTestId('explain-error')).toContainText('번역');

    await ensurePlaying(page);
    await expect.poll(() => videoTime(page), { timeout: 10_000 }).toBeGreaterThan(0.1);

    const repeat = page.getByTestId('repeat-toggle');
    await repeat.click();
    await expect(repeat).toHaveAttribute('aria-pressed', 'true');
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
