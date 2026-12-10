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

    // 서버 저장은 재생 설정 시트 안에 있다.
    await page.getByTestId('open-settings').click();
    await page.getByTestId('server-video-request').click();
    await page.getByTestId('server-video-play').click({ timeout: 30_000 });
    await expect(page.getByTestId('settings-sheet')).toHaveCount(0);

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
    await page.getByTestId('open-settings').click();
    await expect(page.getByTestId('settings-sheet')).toBeVisible();
    await expect(page.getByTestId('server-video')).toHaveCount(0);
  });
});

test.describe('학습 화면 배치', () => {
  test('모바일: 보기 모드는 하단 조작부에 있고 현재 문장으로 버튼은 재생 버튼 위에 뜬다', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await page.getByTestId('start-sample').click();
    await expect(page.getByTestId('current-sentence')).toContainText(SAMPLE_FIRST);

    const controls = page.getByTestId('controls');
    await expect(controls.getByTestId('caption-mode-view-blind')).toBeVisible();
    await expect(page.locator('.watch-topbar').getByTestId('caption-mode-view-blind')).toHaveCount(0);

    await page.waitForTimeout(1500);
    await page.locator('.reader-scroll').evaluate((element) => {
      element.scrollTop += 200;
      element.dispatchEvent(new Event('scroll'));
    });
    const jump = page.getByTestId('current-sentence-jump');
    await expect(jump).toBeVisible();

    const jumpBox = await jump.boundingBox();
    const playBox = await page.getByTestId('play-toggle').boundingBox();
    expect(jumpBox && playBox).toBeTruthy();
    // 재생 버튼과 가로 가운데가 맞고, 그 바로 위에 있다.
    expect(Math.abs(jumpBox!.x + jumpBox!.width / 2 - (playBox!.x + playBox!.width / 2))).toBeLessThan(24);
    expect(jumpBox!.y + jumpBox!.height).toBeLessThanOrEqual(playBox!.y);
  });

  test('PC: 조작부는 모바일처럼 화면 맨 아래 고정 바에 있고 자막은 오른쪽을 채운다', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await page.getByTestId('start-sample').click();
    await expect(page.getByTestId('current-sentence')).toContainText(SAMPLE_FIRST);

    const media = await page.locator('.paroli-media').boundingBox();
    const controls = await page.getByTestId('controls').boundingBox();
    const reader = await page.locator('.study-reader').boundingBox();
    expect(media && controls && reader).toBeTruthy();
    expect(controls!.y + controls!.height).toBeGreaterThan(790);
    expect(controls!.y).toBeGreaterThanOrEqual(reader!.y + reader!.height - 1);
    expect(reader!.x).toBeGreaterThan(media!.x + media!.width);
    expect(reader!.height).toBeGreaterThan(400);
  });

  test('PC: 키보드로 재생·문장 이동·다시 듣기·반복을 조작한다', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await page.getByTestId('start-sample').click();
    await expect(page.getByTestId('current-sentence')).toContainText(SAMPLE_FIRST);
    await page.locator('body').click({ position: { x: 5, y: 400 } });

    const paused = () => page.locator('video').evaluate((element) => (element as HTMLVideoElement).paused);
    await page.keyboard.press('Space');
    await expect.poll(paused).toBe(false);
    await page.keyboard.press('Space');
    await expect.poll(paused).toBe(true);

    await page.keyboard.press('d');
    await expect(page.getByTestId('current-sentence')).toContainText('I make coffee');
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('current-sentence')).toContainText('Every small pause');
    await page.keyboard.press('a');
    await expect(page.getByTestId('current-sentence')).toContainText('I make coffee');

    await page.keyboard.press('r');
    await expect(page.getByTestId('repeat-toggle')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('r');
    await expect(page.getByTestId('repeat-toggle')).toHaveAttribute('aria-pressed', 'false');

    // 설정 시트가 열려 있으면 단축키는 동작하지 않는다.
    await page.getByTestId('open-settings').click();
    await page.keyboard.press('d');
    await expect(page.getByTestId('current-sentence')).toContainText('I make coffee');
  });

  test('YouTube 는 첫 재생 전에 포스터로 재생기 화면 요소를 덮는다', async ({ page }) => {
    await page.route('**/api/youtube/captions', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          title: 'Poster Lesson',
          cues: [{ id: 'p-1', startMs: 0, endMs: 4000, text: 'Hello poster' }],
          provenance: { kind: 'youtube-auto', label: 'YouTube 영어 자막' },
        }),
      }),
    );
    // 재생기 API 를 가짜로 바꿔 어댑터가 준비되게 한다(실제 YouTube 에 접속하지 않는다).
    await page.route('https://www.youtube.com/iframe_api', (route) =>
      route.fulfill({
        contentType: 'text/javascript',
        body: `window.YT = { Player: function (el, opts) {
          var state = -1;
          this.playVideo = function () { state = 1; opts.events.onStateChange && opts.events.onStateChange({ data: 1 }); };
          this.pauseVideo = function () { state = 2; opts.events.onStateChange && opts.events.onStateChange({ data: 2 }); };
          this.seekTo = function () {}; this.cueVideoById = function () {};
          this.getCurrentTime = function () { return 0; }; this.getDuration = function () { return 60; };
          this.getPlayerState = function () { return state; }; this.getPlaybackRate = function () { return 1; };
          this.setPlaybackRate = function () {}; this.destroy = function () {};
          setTimeout(function () { opts.events.onReady && opts.events.onReady(); }, 0);
        } }; window.onYouTubeIframeAPIReady && window.onYouTubeIframeAPIReady();`,
      }),
    );
    await page.route(/i\.ytimg\.com/, (route) => route.abort());

    await page.goto('/add');
    await page.getByTestId('mode-youtube').check();
    await page.getByTestId('youtube-url').fill(`https://www.youtube.com/watch?v=${YOUTUBE_ID}`);
    await page.getByTestId('submit-add').click();
    await expect(page).toHaveURL(/\/watch\//);

    await expect(page.getByTestId('player-poster')).toBeVisible();
    await page.getByTestId('play-toggle').click();
    await expect(page.getByTestId('player-poster')).toHaveCount(0);
    await page.getByTestId('play-toggle').click();
    // 일시정지 중에도 추천 영상이 화면을 덮으므로 포스터로 다시 가린다.
    await expect(page.getByTestId('player-poster')).toHaveAttribute('data-paused', 'true');
  });
});

test.describe('모바일 전체 화면', () => {
  test('세로로 든 휴대폰에서는 영상을 돌려 가로로 화면 전체를 채우고, 다시 누르면 제자리로 돌아온다', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await page.getByTestId('start-sample').click();
    await expect(page.getByTestId('current-sentence')).toContainText(SAMPLE_FIRST);

    const media = page.locator('.paroli-media');
    const before = await media.boundingBox();
    await page.getByTestId('player-fullscreen').click();
    await expect(media).toHaveAttribute('data-expanded', 'true');
    await expect(page.getByTestId('player-caption')).toBeVisible();

    // 90도 돌린 상자는 화면 전체(390×844)를 덮는다.
    await expect
      .poll(async () => {
        const box = await media.boundingBox();
        return box ? [Math.round(box.width), Math.round(box.height)] : null;
      })
      .toEqual([390, 844]);
    const transform = await media.evaluate((element) => getComputedStyle(element).transform);
    expect(transform).not.toBe('none');

    await page.getByTestId('player-fullscreen').click();
    await expect(media).toHaveAttribute('data-expanded', 'false');
    await expect(page.getByTestId('player-caption')).toHaveCount(0);
    await expect
      .poll(async () => Math.round((await media.boundingBox())?.width ?? 0))
      .toBe(Math.round(before!.width));
  });

  test('가로로 든 휴대폰에서는 돌리지 않고 그대로 채운다', async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto('/');
    await page.getByTestId('start-sample').click();
    await expect(page.getByTestId('current-sentence')).toContainText(SAMPLE_FIRST);

    const media = page.locator('.paroli-media');
    await page.getByTestId('player-fullscreen').click();
    await expect(media).toHaveAttribute('data-expanded', 'true');
    await expect
      .poll(async () => {
        const box = await media.boundingBox();
        return box ? [Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height)] : null;
      })
      .toEqual([0, 0, 844, 390]);
    expect(await media.evaluate((element) => getComputedStyle(element).transform)).toBe('none');
  });
});
