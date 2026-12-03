import { expect, test, type Page } from '@playwright/test';

/**
 * PWA 계약 (프로덕션 빌드에서만 실행: `pnpm build && PAROLI_E2E_PROD=1 pnpm e2e`)
 * - /manifest.webmanifest: 이름, start_url '/', display 'standalone', 192·512 아이콘
 * - 프로덕션에서만 서비스 워커 등록
 * - 온라인에서 방문한 화면은 오프라인에서 다시 열린다
 * - 오프라인에서 방문하지 않은 학습 주소는 저장 목록으로 복구된다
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
        .poll(async () => new URL(page.url()).pathname === '/' || (await page.getByTestId('library').isVisible()))
        .toBe(true);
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
