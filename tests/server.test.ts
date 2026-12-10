import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { POST as login } from '@/app/api/auth/login/route';
import { GET as me } from '@/app/api/auth/me/route';
import { POST as signup } from '@/app/api/auth/signup/route';
import { POST as sync } from '@/app/api/sync/route';
import { POST as requestVideo } from '@/app/api/videos/route';
import { GET as videoStatus } from '@/app/api/videos/[videoId]/route';
import { GET as videoFile } from '@/app/api/videos/[videoId]/file/route';
import type { LibraryItem } from '@/lib/library';
import { closeDb } from '@/server/db';
import { runQueue } from '@/server/downloads';
import { parseRange } from '@/server/http';

const BASE = 'http://paroli.test';
let dir = '';

function post(url: string, body: unknown, cookie?: string): Request {
  return new Request(`${BASE}${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
}

function get(url: string, cookie?: string, headers: Record<string, string> = {}): Request {
  return new Request(`${BASE}${url}`, { headers: { ...(cookie ? { cookie } : {}), ...headers } });
}

function cookieOf(response: Response): string {
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

async function createAccount(username = 'leo', extra: Record<string, unknown> = {}) {
  const response = await signup(post('/api/auth/signup', { username, password: 'password123', ...extra }));
  return { response, cookie: cookieOf(response) };
}

function item(overrides: Partial<LibraryItem> = {}): LibraryItem {
  return {
    id: 'item-1',
    title: 'Sample',
    media: { kind: 'youtube', videoId: 'abcdefghijk' },
    captionSource: { kind: 'youtube-auto', label: 'YouTube 자막' },
    cues: [],
    segments: [],
    progressMs: 0,
    offsetMs: 0,
    savedExpressions: [],
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'paroli-server-'));
  process.env.PAROLI_DATA_DIR = dir;
  delete process.env.PAROLI_INVITE_CODE;
  process.env.PAROLI_YTDLP_PATH = path.join(process.cwd(), 'tests/fixtures/fake-yt-dlp.mjs');
});

afterEach(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

describe('계정', () => {
  it('초대 코드가 없으면 첫 계정만 만들 수 있다', async () => {
    const first = await createAccount('leo');
    expect(first.response.status).toBe(201);
    expect(first.cookie).toMatch(/^paroli_session=/);

    const second = await createAccount('friend');
    expect(second.response.status).toBe(403);
  });

  it('초대 코드가 있으면 맞는 코드로만 가입한다', async () => {
    process.env.PAROLI_INVITE_CODE = 'secret-code';
    expect((await createAccount('leo', { inviteCode: 'wrong' })).response.status).toBe(403);
    expect((await createAccount('leo', { inviteCode: 'secret-code' })).response.status).toBe(201);
    expect((await createAccount('friend', { inviteCode: 'secret-code' })).response.status).toBe(201);
    expect((await createAccount('friend', { inviteCode: 'secret-code' })).response.status).toBe(409);
  });

  it('로그인하면 세션 쿠키로 내 정보를 읽고, 틀린 비밀번호는 거절한다', async () => {
    await createAccount('leo');

    const wrong = await login(post('/api/auth/login', { username: 'leo', password: 'nope-nope' }));
    expect(wrong.status).toBe(401);

    const ok = await login(post('/api/auth/login', { username: 'LEO', password: 'password123' }));
    expect(ok.status).toBe(200);
    const body = await (await me(get('/api/auth/me', cookieOf(ok)))).json();
    expect(body.user.username).toBe('leo');

    const anonymous = await (await me(get('/api/auth/me'))).json();
    expect(anonymous.user).toBeNull();
  });
});

describe('동기화', () => {
  it('로그인하지 않으면 401 이다', async () => {
    expect((await sync(post('/api/sync', { cursor: 0, changes: [] }))).status).toBe(401);
  });

  it('한 기기에서 보낸 항목을 다른 기기가 받고, 동시에 고친 값은 합쳐진다', async () => {
    const { cookie } = await createAccount('leo');

    const phone = await sync(
      post('/api/sync', {
        cursor: 0,
        changes: [{ id: 'item-1', item: item({ progressMs: 30_000, progressUpdatedAt: 5000, updatedAt: 5000 }), deletedAt: null }],
      }, cookie),
    );
    const phoneBody = await phone.json();
    expect(phoneBody.docs).toHaveLength(1);

    const pcItem = item({
      savedExpressions: [{ segmentId: 's1', expression: 'wake', key: 'wake', createdAt: 4000 }],
      updatedAt: 4000,
    });
    const pc = await sync(post('/api/sync', { cursor: 0, changes: [{ id: 'item-1', item: pcItem, deletedAt: null }] }, cookie));
    const pcBody = await pc.json();
    const merged = pcBody.docs[0].item as LibraryItem;
    expect(merged.progressMs).toBe(30_000);
    expect(merged.savedExpressions).toHaveLength(1);

    const again = await (await sync(post('/api/sync', { cursor: pcBody.cursor, changes: [] }, cookie))).json();
    expect(again.docs).toEqual([]);
  });

  it('다른 계정의 항목은 보이지 않고, 삭제도 전달된다', async () => {
    process.env.PAROLI_INVITE_CODE = 'code';
    const leo = await createAccount('leo', { inviteCode: 'code' });
    const friend = await createAccount('friend', { inviteCode: 'code' });

    await sync(post('/api/sync', { cursor: 0, changes: [{ id: 'item-1', item: item(), deletedAt: null }] }, leo.cookie));
    const friendView = await (await sync(post('/api/sync', { cursor: 0, changes: [] }, friend.cookie))).json();
    expect(friendView.docs).toEqual([]);

    const deleted = await (
      await sync(post('/api/sync', { cursor: 0, changes: [{ id: 'item-1', item: null, deletedAt: 9000 }] }, leo.cookie))
    ).json();
    expect(deleted.docs).toEqual([{ id: 'item-1', item: null, deletedAt: 9000 }]);
  });

  it('형식이 맞지 않는 변경은 400 이다', async () => {
    const { cookie } = await createAccount('leo');
    const response = await sync(post('/api/sync', { cursor: 0, changes: [{ id: 'x', item: { id: 'y' }, deletedAt: null }] }, cookie));
    expect(response.status).toBe(400);
  });
});

describe('영상 다운로드', () => {
  const params = (videoId: string) => ({ params: Promise.resolve({ videoId }) });

  it('요청한 영상을 받아 두고 Range 로 스트리밍한다', async () => {
    const { cookie } = await createAccount('leo');

    const queued = await requestVideo(post('/api/videos', { videoId: 'abcdefghijk' }, cookie));
    expect(queued.status).toBe(202);
    await runQueue();

    const status = await (await videoStatus(get('/api/videos/abcdefghijk', cookie), params('abcdefghijk'))).json();
    expect(status.video).toMatchObject({ status: 'ready', title: 'Fake title', progress: 100, sizeBytes: 1000 });

    const partial = await videoFile(
      get('/api/videos/abcdefghijk/file', cookie, { range: 'bytes=100-199' }),
      params('abcdefghijk'),
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-range')).toBe('bytes 100-199/1000');
    expect((await partial.arrayBuffer()).byteLength).toBe(100);

    const anonymous = await videoFile(get('/api/videos/abcdefghijk/file'), params('abcdefghijk'));
    expect(anonymous.status).toBe(401);
  });

  it('받지 못한 영상은 이유와 함께 실패로 남고 다시 요청할 수 있다', async () => {
    const { cookie } = await createAccount('leo');
    await requestVideo(post('/api/videos', { videoId: 'privateVid1' }, cookie));
    await runQueue();

    const status = await (await videoStatus(get('/api/videos/privateVid1', cookie), params('privateVid1'))).json();
    expect(status.video.status).toBe('failed');
    expect(status.video.error).toContain('비공개');

    const retry = await (await requestVideo(post('/api/videos', { videoId: 'privateVid1' }, cookie))).json();
    expect(['queued', 'downloading']).toContain(retry.video.status);
    await runQueue();
  });

  it('잘못된 영상 ID 는 400 이다', async () => {
    const { cookie } = await createAccount('leo');
    expect((await requestVideo(post('/api/videos', { videoId: '../etc' }, cookie))).status).toBe(400);
  });
});

describe('parseRange', () => {
  it('범위를 해석한다', () => {
    expect(parseRange(null, 100)).toBeNull();
    expect(parseRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 });
    expect(parseRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=200-300', 100)).toBe('invalid');
  });
});

describe('유료 외부 API 로그인 제한', () => {
  it('PAROLI_PAID_APIS_REQUIRE_LOGIN=1 이면 로그인한 요청만 허용한다', async () => {
    const { paidApisAllowed } = await import('@/server/http');
    const previous = process.env.PAROLI_PAID_APIS_REQUIRE_LOGIN;
    try {
      delete process.env.PAROLI_PAID_APIS_REQUIRE_LOGIN;
      expect(paidApisAllowed(new Request('http://x/api/explain'))).toBe(true);
      process.env.PAROLI_PAID_APIS_REQUIRE_LOGIN = '1';
      expect(paidApisAllowed(new Request('http://x/api/explain'))).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.PAROLI_PAID_APIS_REQUIRE_LOGIN;
      else process.env.PAROLI_PAID_APIS_REQUIRE_LOGIN = previous;
    }
  });
});
