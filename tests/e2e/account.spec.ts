import { expect, test, type Browser, type Page } from '@playwright/test';

/**
 * 계정·기기 간 동기화·서버 다운로드·자체 플레이어.
 * 서버는 실행마다 빈 저장소(PAROLI_DATA_DIR)에서 시작하고 초대 코드는 'e2e-invite' 이다.
 * yt-dlp 는 샘플 영상을 복사하는 대역(tests/fixtures/fake-yt-dlp.mjs)이다.
 */

const PASSWORD = 'password1234';
const YOUTUBE_ID = 'aBcDeFgHiJk';
const SAMPLE_FIRST = 'The city wakes slowly in the morning light.';

let counter = 0;
function uniqueName(): string {
  counter += 1;
  return `u${Date.now().toString(36)}${counter}`;
}

async function signUp(page: Page, username: string) {
  await page.goto('/account');
  await page.getByTestId('mode-signup').click();
  await page.getByTestId('account-username').fill(username);
  await page.getByTestId('account-password').fill(PASSWORD);
  await page.getByTestId('account-invite').fill('e2e-invite');
  await page.getByTestId('account-submit').click();
  await expect(page.getByTestId('account-name')).toHaveText(username);
}

async function logIn(page: Page, username: string) {
  await page.goto('/account');
  await page.getByTestId('account-username').fill(username);
  await page.getByTestId('account-password').fill(PASSWORD);
  await page.getByTestId('account-submit').click();
  await expect(page.getByTestId('account-name')).toHaveText(username);
}

async function syncAndWait(page: Page) {
  await page.goto('/account');
  await page.getByRole('button', { name: '지금 동기화' }).click();
  await expect(page.getByTestId('sync-status')).toContainText('동기화했습니다');
}

async function newDevice(browser: Browser) {
  const context = await browser.newContext();
  return { context, page: await context.newPage() };
}

test.describe('계정과 기기 간 동기화', () => {
  test('한 기기에서 만든 항목과 저장 표현이 다른 기기에 나타난다', async ({ browser }) => {
    const username = uniqueName();
    const phone = await newDevice(browser);
    const pc = await newDevice(browser);

    await signUp(phone.page, username);
    await phone.page.goto('/');
    await phone.page.getByTestId('start-sample').click();
    await expect(phone.page.getByTestId('current-sentence')).toContainText(SAMPLE_FIRST);

    await phone.page.getByTestId('word').first().click();
    await phone.page.getByTestId('save-expression').click();
    await expect(phone.page.getByTestId('save-status')).toContainText('저장');
    await syncAndWait(phone.page);

    await logIn(pc.page, username);
    await pc.page.goto('/');
    await expect(pc.page.getByTestId('library-item')).toHaveCount(1);
    await pc.page.goto('/saved');
    await expect(pc.page.getByTestId('saved-expression')).toHaveCount(1);

    await phone.context.close();
    await pc.context.close();
  });

  test('로그아웃하면 이 기기의 보관함을 비우고 다시 로그인하면 돌아온다', async ({ page }) => {
    const username = uniqueName();
    await signUp(page, username);
    await page.goto('/');
    await page.getByTestId('start-sample').click();
    await expect(page.getByTestId('current-sentence')).toContainText(SAMPLE_FIRST);

    await page.goto('/account');
    await page.getByTestId('logout').click();
    await expect(page.getByTestId('account-submit')).toBeVisible();
    await page.goto('/');
    await expect(page.getByTestId('library-item')).toHaveCount(0);

    await logIn(page, username);
    await page.goto('/');
    await expect(page.getByTestId('library-item')).toHaveCount(1);
  });

  test('틀린 비밀번호와 초대 코드는 이유를 보여 준다', async ({ page }) => {
    await page.goto('/account');
    await page.getByTestId('account-username').fill('nobody-here');
    await page.getByTestId('account-password').fill('wrong-password');
    await page.getByTestId('account-submit').click();
    await expect(page.getByTestId('account-error')).toContainText('맞지 않습니다');

    await page.getByTestId('mode-signup').click();
    await page.getByTestId('account-invite').fill('wrong');
    await page.getByTestId('account-submit').click();
    await expect(page.getByTestId('account-error')).toContainText('초대 코드');
  });
});

test.describe('자체 플레이어', () => {
  test('브라우저 기본 컨트롤 없이 재생바·화면 누르기로 조작한다', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('start-sample').click();
    await expect(page.getByTestId('current-sentence')).toContainText(SAMPLE_FIRST);

    const video = page.locator('video');
    expect(await video.getAttribute('controls')).toBeNull();
    await expect(page.getByTestId('player-bar')).toBeVisible();

    const seek = page.getByTestId('player-seek');
    await expect(seek).toBeEnabled();
    await seek.focus();
    await page.keyboard.press('End');
    await expect
      .poll(() => video.evaluate((element) => (element as HTMLVideoElement).currentTime))
      .toBeGreaterThan(10);
    await expect(page.getByTestId('current-sentence')).not.toContainText(SAMPLE_FIRST);

    await seek.focus();
    await page.keyboard.press('Home');
    await expect(page.getByTestId('current-sentence')).toContainText(SAMPLE_FIRST);

    await page.getByTestId('player-tap').click();
    await expect
      .poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused))
      .toBe(false);
    await page.getByTestId('player-play').click();
    await expect
      .poll(() => video.evaluate((element) => (element as HTMLVideoElement).paused))
      .toBe(true);
  });
});

test.describe('서버 영상 다운로드', () => {
  test('YouTube 항목을 서버에 저장하고 저장한 파일로 재생한다', async ({ page }) => {
    await page.route('**/api/youtube/captions', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          title: 'Download Lesson',
          cues: [
            { id: 'd-1', startMs: 0, endMs: 4000, text: 'The city wakes slowly' },
            { id: 'd-2', startMs: 4000, endMs: 8000, text: 'and the street begins to hum.' },
          ],
          provenance: { kind: 'youtube-auto', label: 'YouTube 영어 자막' },
        }),
      }),
    );
    await page.route(
      /^https?:\/\/([a-z0-9-]+\.)*(youtube\.com|youtube-nocookie\.com|ytimg\.com|googlevideo\.com)\//i,
      (route) => route.abort(),
    );

    await signUp(page, uniqueName());
    await page.goto('/add');
    await page.getByTestId('mode-youtube').check();
    await page.getByTestId('youtube-url').fill(`https://www.youtube.com/watch?v=${YOUTUBE_ID}`);
    await page.getByTestId('submit-add').click();
    await expect(page).toHaveURL(/\/watch\//);

    await page.getByTestId('server-video-request').click();
    await page.getByTestId('server-video-play').click({ timeout: 30_000 });
    await expect(page.getByTestId('server-video')).toContainText('서버에 저장한 영상');

    const video = page.locator('video');
    await expect(video).toHaveAttribute('src', `/api/videos/${YOUTUBE_ID}/file`);
    await page.getByTestId('player-play').click();
    await expect
      .poll(() => video.evaluate((element) => (element as HTMLVideoElement).currentTime))
      .toBeGreaterThan(0.2);

    // 다시 열면 처음부터 저장한 파일로 재생한다.
    await page.reload();
    await expect(page.locator('video')).toHaveAttribute('src', `/api/videos/${YOUTUBE_ID}/file`);
  });

  test('로그인하지 않으면 서버 저장 버튼이 없다', async ({ page }) => {
    await page.route('**/api/youtube/captions', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          title: 'Anonymous Lesson',
          cues: [{ id: 'a-1', startMs: 0, endMs: 4000, text: 'Hello there' }],
          provenance: { kind: 'youtube-auto', label: 'YouTube 영어 자막' },
        }),
      }),
    );
    await page.route(
      /^https?:\/\/([a-z0-9-]+\.)*(youtube\.com|youtube-nocookie\.com|ytimg\.com|googlevideo\.com)\//i,
      (route) => route.abort(),
    );

    await page.goto('/add');
    await page.getByTestId('mode-youtube').check();
    await page.getByTestId('youtube-url').fill(`https://www.youtube.com/watch?v=${YOUTUBE_ID}`);
    await page.getByTestId('submit-add').click();
    await expect(page).toHaveURL(/\/watch\//);
    await expect(page.getByTestId('current-sentence')).toContainText('Hello there');
    await expect(page.getByTestId('server-video')).toHaveCount(0);
  });
});
