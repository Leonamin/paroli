import path from 'node:path';

import { expect, test, type Page } from '@playwright/test';

const SAMPLE_VIDEO = path.join(process.cwd(), 'public', 'sample', 'intro.mp4');
const SAMPLE_CAPTIONS = path.join(process.cwd(), 'tests', 'fixtures', 'sample.srt');

/**
 * PWA 계약 (프로덕션 빌드에서만 실행: `pnpm build && PAROLI_E2E_PROD=1 pnpm e2e`)
 * - /manifest.webmanifest: 이름, start_url '/', display 'standalone', 192·512 아이콘
 * - 프로덕션에서만 서비스 워커 등록
 * - 온라인에서 방문한 화면은 오프라인에서 다시 열린다
 * - 오프라인에서 방문하지 않은 학습 주소는 /saved(저장 목록) 주소와 화면 제목으로 복구된다
 * - 타사 재생·AI API 요청은 캐시되지 않는다
 */

async function waitForServiceWorker(page: Page) {
  await page.goto('/');
  await page.evaluate(async () => {
    const timeout = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('서비스 워커가 10초 안에 등록되지 않았습니다.')), 10_000);
    });
    await Promise.race([navigator.serviceWorker.ready, timeout]);
  });
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, {
    timeout: 10_000,
  });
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

async function saveExpression(page: Page, word: string) {
  await page.getByTestId('word').filter({ hasText: new RegExp(`^${word}$`) }).click();
  await expect(page.getByTestId('explain-sheet')).toBeVisible();
  await page.getByTestId('save-expression').click();
  await expect(page.getByTestId('save-status')).toContainText('저장');
}

test.describe('PWA 설치와 제한된 오프라인', () => {
  test('매니페스트와 설치 아이콘을 제공한다', async ({ page }) => {
    await page.goto('/');

    const href = await page.locator('link[rel="manifest"]').getAttribute('href');
    expect(href).toBeTruthy();

    const manifestResponse = await page.request.get(href!);
    expect(manifestResponse.ok()).toBe(true);
    const manifest = (await manifestResponse.json()) as {
      name?: string;
      start_url?: string;
      display?: string;
      icons?: { src: string; sizes: string }[];
    };

    expect(manifest.name).toBeTruthy();
    expect(manifest.start_url).toBe('/');
    expect(manifest.display).toBe('standalone');

    const sizes = (manifest.icons ?? []).map((icon) => icon.sizes);
    expect(sizes).toContain('192x192');
    expect(sizes).toContain('512x512');

    for (const size of ['192x192', '512x512']) {
      const icon = (manifest.icons ?? []).find((entry) => entry.sizes === size);
      expect(icon).toBeTruthy();
      const iconResponse = await page.request.get(icon!.src);
      expect(iconResponse.ok()).toBe(true);
      expect(iconResponse.headers()['content-type']).toContain('image/png');
    }

    const appleIcon = await page.request.get('/icons/apple-touch-icon.png');
    expect(appleIcon.ok()).toBe(true);
  });

  test('온라인에서 방문한 화면을 오프라인에서 다시 열 수 있다', async ({ page, context }) => {
    await waitForServiceWorker(page);

    await context.setOffline(true);
    try {
      await page.goto('/');
      await expect(page.getByTestId('library')).toBeVisible();
    } finally {
      await context.setOffline(false);
    }
  });

  test('오프라인에서 방문하지 않은 학습 주소는 저장 목록으로 복구된다', async ({ page, context }) => {
    await waitForServiceWorker(page);

    await context.setOffline(true);
    try {
      await page.goto('/watch/never-visited').catch(() => {});
      await expect
        .poll(() => {
          try {
            return new URL(page.url()).pathname;
          } catch {
            return page.url();
          }
        })
        .toBe('/saved');
      await expect(page.getByRole('heading', { name: '저장한 표현' })).toBeVisible();
    } finally {
      await context.setOffline(false);
    }
  });

  test('방문하지 않은 저장 목록을 오프라인에서 처음 열어도 저장한 표현이 보인다', async ({
    page,
    context,
  }) => {
    await page.goto('/');
    await page.getByTestId('start-sample').click();
    await expect(page.getByTestId('current-sentence')).toBeVisible();
    await saveExpression(page, 'slowly');

    await waitForServiceWorker(page);

    await context.setOffline(true);
    try {
      // 저장 목록 문서를 직접 주소로 열지 않고, 라이브러리의 링크로 이동한다.
      await page.goto('/');
      await expect(page.getByTestId('library')).toBeVisible();
      await page
        .getByRole('navigation', { name: '주요 화면' })
        .getByRole('link', { name: '저장한 표현' })
        .click();

      await expect
        .poll(() => {
          try {
            return new URL(page.url()).pathname;
          } catch {
            return page.url();
          }
        })
        .toBe('/saved');
      await expect(page.getByRole('heading', { name: '저장한 표현' })).toBeVisible();
      await expect(page.getByTestId('saved-expression').filter({ hasText: 'slowly' })).toBeVisible();
    } finally {
      await context.setOffline(false);
    }
  });

  test('방문했던 로컬 학습 화면은 오프라인에서 파일을 다시 골라 재생한다', async ({
    page,
    context,
  }) => {
    await addLocalVideo(page);
    const watchUrl = page.url();

    await waitForServiceWorker(page);
    await page.goto(watchUrl);

    await context.setOffline(true);
    try {
      await page.goto(watchUrl);
      await page.getByTestId('reselect-video').setInputFiles(SAMPLE_VIDEO);
      await expect(page.getByTestId('current-sentence')).toBeVisible();

      await page.getByTestId('play-toggle').click();
      await expect
        .poll(
          () =>
            page
              .locator('video')
              .evaluate((element) => (element as HTMLVideoElement).currentTime),
          { timeout: 15_000 },
        )
        .toBeGreaterThan(0.1);
    } finally {
      await context.setOffline(false);
    }
  });

  test('타사 재생과 AI API 요청은 캐시에 들어가지 않는다', async ({ page }) => {
    await waitForServiceWorker(page);

    const cachedUrls = await page.evaluate(async () => {
      const urls: string[] = [];
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) urls.push(request.url);
      }
      return urls;
    });

    expect(cachedUrls.some((url) => url.includes('youtube.com'))).toBe(false);
    expect(cachedUrls.some((url) => url.includes('/api/') || url.includes('/api'))).toBe(false);
  });
});
