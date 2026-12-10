import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * YouTube 공개 영어 자막 조회 계약 (docs/plans/paroli-youtube-captions.md)
 *
 * - `POST /api/youtube/captions` 입력은 `{ videoId }`, `^[A-Za-z0-9_-]{11}$` 검사.
 *   잘못된 값 400, 영어 트랙 없음 404, 접근 거부·비공개 403, 제한 429, 빈 본문·해석 실패 502.
 *   성공 200 `{ title, cues, provenance: { kind: 'youtube-auto', label } }`.
 * - 영상 페이지의 `ytInitialPlayerResponse` 를 JSON 으로 읽고, 공개된 자막 트랙 중
 *   제작 자막을 기계 자막보다 먼저 요청한다. 다른 호스트·리다이렉트·비표준 경로는 쓰지 않는다.
 * - 테스트는 가짜 제목과 가짜 트랙 URL 만 fixture 로 쓰고 실제 콘텐츠를 담지 않는다.
 */

const VIDEO_ID = 'dQw4w9WgXcQ';
const OTHER_ID = 'aBcDeFgHiJk';

interface TrackOptions {
  languageCode?: string;
  kind?: 'asr' | undefined;
  baseUrl?: string;
}

function trackUrl(options: TrackOptions = {}): string {
  // 실제 플레이어가 주는 주소처럼 fmt 는 넣지 않는다. 서버가 json3 를 붙여 요청한다.
  const params = new URLSearchParams({ v: VIDEO_ID, lang: options.languageCode ?? 'en' });
  if (options.kind) params.set('kind', options.kind);
  return `https://www.youtube.com/api/timedtext?${params.toString()}`;
}

function playerJson(options: { tracks?: TrackOptions[]; status?: string; videoId?: string } = {}) {
  const tracks = options.tracks ?? [{}];
  return {
    playabilityStatus: { status: options.status ?? 'OK' },
    videoDetails: { videoId: options.videoId ?? VIDEO_ID, title: 'Fixture Lesson' },
    captions: {
      playerCaptionsTracklistRenderer: {
        captionTracks: tracks.map((track) => ({
          baseUrl: track.baseUrl ?? trackUrl(track),
          languageCode: track.languageCode ?? 'en',
          ...(track.kind ? { kind: track.kind } : {}),
          name: { simpleText: track.kind === 'asr' ? 'English (auto-generated)' : 'English' },
        })),
      },
    },
  };
}

function pageHtml(player: unknown): string {
  return [
    '<!doctype html><html><head><title>Fixture</title></head><body>',
    `<script>var ytInitialPlayerResponse = ${JSON.stringify(player)};</script>`,
    '</body></html>',
  ].join('');
}

function timedText(events: unknown[]): string {
  return JSON.stringify({ events });
}

const CUES_JSON = timedText([
  { tStartMs: 0, dDurationMs: 1200, segs: [{ utf8: 'Hello' }] },
  { tStartMs: 1200, dDurationMs: 2800, segs: [{ utf8: 'world' }, { utf8: '.' }] },
  // 빈 segs 이벤트는 큐가 되지 않아야 한다.
  { tStartMs: 4000, dDurationMs: 1000, segs: [] },
]);

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;

/** fetch 를 모의하고 실제로 요청한 URL 을 순서대로 모은다. */
function installFetch(handler: Handler): string[] {
  const calls: string[] = [];
  const mock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    return handler(url, init);
  });
  vi.stubGlobal('fetch', mock);
  return calls;
}

/** 영상 페이지와 자막 본문을 구분해 응답하는 기본 핸들러. */
function youtubeHandler(options: {
  player?: unknown;
  pageStatus?: number;
  track?: (url: string) => Response | Promise<Response>;
}): Handler {
  return (url) => {
    if (url.includes('/api/timedtext')) {
      return options.track ? options.track(url) : new Response(CUES_JSON, { status: 200 });
    }
    return new Response(pageHtml(options.player ?? playerJson()), {
      status: options.pageStatus ?? 200,
    });
  };
}

type PostHandler = (request: Request) => Promise<Response>;

/** 게이트(동시 2건·분당 12건)를 테스트마다 새로 만들기 위해 모듈을 초기화해 라우트를 다시 읽는다. */
async function importRoute(): Promise<{ POST: PostHandler }> {
  vi.resetModules();
  return (await import('@/app/api/youtube/captions/route')) as { POST: PostHandler };
}

function postVideo(POST: PostHandler, videoId: unknown): Promise<Response> {
  return POST(
    new Request('http://localhost/api/youtube/captions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ videoId }),
    }),
  );
}

async function callRoute(videoId: unknown): Promise<Response> {
  const { POST } = await importRoute();
  return postVideo(POST, videoId);
}

/** 본문이 제한 크기를 넘도록 조각내어 흘려보내는 스트림 응답. */
function oversizedBody(totalBytes: number, chunkBytes = 1024 * 1024): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= totalBytes) {
        controller.close();
        return;
      }
      const size = Math.min(chunkBytes, totalBytes - sent);
      sent += size;
      controller.enqueue(new Uint8Array(size).fill(0x61));
    },
  });
}

beforeEach(() => {
  // 실제 .env 가 있는 개발 PC 에서도 테스트가 실서비스로 나가지 않게 기본값을 비운다.
  vi.stubEnv('TRANSCRIPTAPI_API_KEY', '');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('POST /api/youtube/captions', () => {
  it('제작 영어 자막을 기계 자막보다 먼저 요청하고 타임스탬프를 보존한다', async () => {
    const manualUrl = trackUrl();
    const asrUrl = trackUrl({ kind: 'asr' });
    const calls = installFetch(
      youtubeHandler({
        // 기계 자막이 목록에서 먼저 나와도 제작 자막을 골라야 한다.
        player: playerJson({ tracks: [{ kind: 'asr', baseUrl: asrUrl }, { baseUrl: manualUrl }] }),
      }),
    );

    const response = await callRoute(VIDEO_ID);

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      title: string | null;
      cues: { startMs: number; endMs: number; text: string }[];
      provenance: { kind: string; label: string };
    };
    expect(body.title).toBe('Fixture Lesson');
    expect(body.provenance.kind).toBe('youtube-auto');
    expect(typeof body.provenance.label).toBe('string');
    expect(body.provenance.label.length).toBeGreaterThan(0);
    expect(body.cues.map(({ startMs, endMs, text }) => [startMs, endMs, text])).toEqual([
      [0, 1200, 'Hello'],
      [1200, 4000, 'world.'],
    ]);

    expect(calls[0]).toContain(`/watch?v=${VIDEO_ID}`);
    // 서버는 트랙 주소에 fmt=json3 를 붙여 요청하므로 정확한 문자열 대신 선택 기준을 본다.
    expect(calls[1]).toContain('https://www.youtube.com/api/timedtext?');
    expect(calls[1]).toContain('lang=en');
    expect(calls[1]).toContain('fmt=json3');
    expect(calls).not.toContain(asrUrl);
    expect(calls.some((url) => url.includes('kind=asr'))).toBe(false);
  });

  it('제작 자막이 없으면 영어 기계 자막으로 대체하고 출처를 구분한다', async () => {
    const asrUrl = trackUrl({ kind: 'asr' });
    const calls = installFetch(
      youtubeHandler({ player: playerJson({ tracks: [{ kind: 'asr', baseUrl: asrUrl }] }) }),
    );

    const response = await callRoute(VIDEO_ID);

    expect(response.status).toBe(200);
    const body = (await response.json()) as { provenance: { kind: string; label: string } };
    expect(body.provenance.kind).toBe('youtube-auto');
    expect(body.provenance.label.length).toBeGreaterThan(0);
    expect(calls.some((url) => url.includes('kind=asr'))).toBe(true);
  });

  it('영어 트랙이 없으면 404 이고 영상 페이지만 요청한다', async () => {
    const calls = installFetch(
      youtubeHandler({
        player: playerJson({ tracks: [{ languageCode: 'ko', baseUrl: trackUrl({ languageCode: 'ko' }) }] }),
      }),
    );

    const response = await callRoute(VIDEO_ID);

    expect(response.status).toBe(404);
    expect(calls).toHaveLength(1);
  });

  it('다른 호스트의 자막 주소는 요청하지 않는다', async () => {
    const evilUrl = `https://evil.example/api/timedtext?v=${VIDEO_ID}&lang=en&fmt=json3`;
    const calls = installFetch(
      youtubeHandler({ player: playerJson({ tracks: [{ baseUrl: evilUrl }] }) }),
    );

    const response = await callRoute(VIDEO_ID);

    expect(response.status).not.toBe(200);
    expect(calls).not.toContain(evilUrl);
    expect(calls.every((url) => !url.startsWith('https://evil.example'))).toBe(true);
  });

  it('자막 리다이렉트를 따라가지 않는다', async () => {
    const calls = installFetch(
      youtubeHandler({
        track: () =>
          new Response(null, {
            status: 302,
            headers: { location: `https://evil.example/redirected-${VIDEO_ID}` },
          }),
      }),
    );

    const response = await callRoute(VIDEO_ID);

    expect(response.status).not.toBe(200);
    expect(calls.every((url) => !url.startsWith('https://evil.example'))).toBe(true);
  });

  it('자막 본문이 200 이어도 비어 있으면 502 이다', async () => {
    installFetch(
      youtubeHandler({ track: () => new Response('', { status: 200 }) }),
    );

    const response = await callRoute(VIDEO_ID);

    expect(response.status).toBe(502);
  });

  it('제작 자막 본문이 비어 있으면 영어 기계 자막을 한 번 시도한다', async () => {
    const asrUrl = trackUrl({ kind: 'asr' });
    const calls = installFetch(
      youtubeHandler({
        player: playerJson({ tracks: [{ baseUrl: trackUrl() }, { kind: 'asr', baseUrl: asrUrl }] }),
        track: (url) =>
          url.includes('kind=asr')
            ? new Response(CUES_JSON, { status: 200 })
            : new Response('', { status: 200 }),
      }),
    );

    const response = await callRoute(VIDEO_ID);

    expect(response.status).toBe(200);
    expect(calls.some((url) => url.includes('kind=asr'))).toBe(true);
  });

  it('유튜브가 429 를 응답하면 다른 트랙을 시도하지 않고 원인을 429 로 전달한다', async () => {
    const authoredUrl = trackUrl();
    const asrUrl = trackUrl({ kind: 'asr' });
    const calls = installFetch(
      youtubeHandler({
        player: playerJson({
          tracks: [{ baseUrl: authoredUrl }, { kind: 'asr', baseUrl: asrUrl }],
        }),
        track: () => new Response('rate limited', { status: 429 }),
      }),
    );

    const response = await callRoute(VIDEO_ID);

    expect(response.status).toBe(429);
    const body = (await response.json()) as { error: string };
    // 로컬 동시·분당 제한 문구('요청이 너무 잦습니다')와 구분되어야 한다.
    expect(body.error).toContain('유튜브가 자막 조회를 제한했습니다');
    // 영상 페이지 + 첫 번째 영어 트랙까지만 요청하고 두 번째 트랙은 부르지 않는다.
    expect(calls).toHaveLength(2);
    expect(calls.some((url) => url.includes('kind=asr'))).toBe(false);
  });

  it('플레이어가 영상을 재생할 수 없다고 하면 403 이고 다른 경로를 시도하지 않는다', async () => {
    const calls = installFetch(
      youtubeHandler({ player: playerJson({ status: 'LOGIN_REQUIRED' }) }),
    );

    const response = await callRoute(VIDEO_ID);

    expect(response.status).toBe(403);
    expect(calls).toHaveLength(1);
  });

  it.each(['', 'short', 'dQw4w9WgXc', 'dQw4w9WgXcQ!', OTHER_ID.slice(0, 9)])(
    '잘못된 영상 ID %s 는 요청 없이 400 이다',
    async (videoId) => {
      const calls = installFetch(youtubeHandler({}));

      const response = await callRoute(videoId);

      expect(response.status).toBe(400);
      expect(calls).toHaveLength(0);
    },
  );

  it('본문에 videoId 가 없으면 400 이다', async () => {
    const calls = installFetch(youtubeHandler({}));

    const response = await callRoute(undefined);

    expect(response.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('동시 요청 2건이 진행 중이면 3번째 요청은 대기하지 않고 429 이다', async () => {
    const pending: (() => void)[] = [];
    installFetch((url) => {
      if (!url.includes('/api/timedtext')) {
        return new Response(pageHtml(playerJson()), { status: 200 });
      }
      return new Promise<Response>((resolve) => {
        pending.push(() => resolve(new Response(CUES_JSON, { status: 200 })));
      });
    });

    // 두 요청이 같은 게이트를 쓰도록 모듈을 한 번만 읽는다.
    const { POST } = await importRoute();

    const first = postVideo(POST, VIDEO_ID);
    const second = postVideo(POST, VIDEO_ID);
    await vi.waitFor(() => expect(pending).toHaveLength(2));

    const third = await postVideo(POST, VIDEO_ID);
    expect(third.status).toBe(429);

    for (const resolve of pending) resolve();
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
  });

  it('영상 페이지가 4MiB 를 넘으면 502 이고 자막을 요청하지 않는다', async () => {
    const calls = installFetch(() => new Response(oversizedBody(4 * 1024 * 1024 + 1), { status: 200 }));

    const response = await callRoute(VIDEO_ID);

    expect(response.status).toBe(502);
    expect(calls).toHaveLength(1);
  });

  it('자막 본문이 2MiB 를 넘으면 502 이다', async () => {
    const calls = installFetch(
      youtubeHandler({
        track: () => new Response(oversizedBody(2 * 1024 * 1024 + 1), { status: 200 }),
      }),
    );

    const response = await callRoute(VIDEO_ID);

    expect(response.status).toBe(502);
    expect(calls.some((url) => url.includes('/api/timedtext'))).toBe(true);
  });
});
/**
 * TranscriptAPI 보조 조회 계약 (docs/plans/paroli-transcriptapi-fallback.md)
 *
 * - 직접 조회가 404·502 또는 유튜브 쪽 429 일 때만, 키가 비어 있지 않을 때 한 번 부른다.
 * - 고정 주소에 검증한 영상 ID 와 조회 옵션만 보내고 키는 Authorization 헤더에만 둔다.
 * - 초 단위 `start`·`duration` 을 ms 로 반올림하고, 응답 언어가 영어 계열일 때만 성공으로 인정한다.
 * - 보조 조회가 실패하면 직접 조회의 원래 상태와 안내 문구를 그대로 돌려준다.
 */

const PROVIDER_URL = 'https://transcriptapi.com/api/v2/youtube/transcript';
const FAKE_TRANSCRIPT_KEY = 'fixture-transcriptapi-key';

interface RecordedCall {
  url: string;
  headers: Headers;
  body: string | null;
}

/** fetch 를 모의하면서 요청 URL·헤더·본문을 순서대로 모은다. Request 로 넘겨도 읽을 수 있다. */
function installRecordingFetch(handler: Handler): RecordedCall[] {
  const calls: RecordedCall[] = [];
  const mock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const headers = input instanceof Request ? input.headers : new Headers(init?.headers);
    let body = typeof init?.body === 'string' ? init.body : null;
    if (input instanceof Request) body = await input.clone().text();
    calls.push({ url, headers, body });
    return handler(url, init);
  });
  vi.stubGlobal('fetch', mock);
  return calls;
}

/** JSON 또는 폼 본문 어느 쪽이어도 문자열 필드로 읽는다. */
function readBodyFields(body: string | null): Record<string, string> {
  if (!body) return {};
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return Object.fromEntries(
        Object.entries(parsed).map(([key, value]) => [key, String(value)]),
      );
    }
  } catch {
    // JSON 이 아니면 폼 본문으로 본다.
  }
  return Object.fromEntries(new URLSearchParams(body));
}

/** 쿼리 문자열과 본문을 합쳐 제공자 요청 필드를 읽는다. 전송 방식이 달라도 계약은 같다. */
function providerFields(call: RecordedCall): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [key, value] of new URL(call.url).searchParams) fields[key] = value;
  return { ...fields, ...readBodyFields(call.body) };
}

function providerPayload(overrides: Record<string, unknown> = {}): unknown {
  return {
    video_id: VIDEO_ID,
    language: 'en',
    metadata: { title: 'Fallback Lesson' },
    transcript: [
      { text: 'Hello', start: 0.5, duration: 1.2 },
      { text: 'world.', start: 1.7, duration: 0.8 },
      // 빈 문장·음수 시작·0 이하 길이·숫자인 text 는 큐가 되지 않아야 한다.
      { text: '   ', start: 4, duration: 1 },
      { text: 'bad', start: -1, duration: 1 },
      { text: 'bad', start: 5, duration: 0 },
      { text: 42, start: 6, duration: 1 },
    ],
    ...overrides,
  };
}

/** YouTube 쪽 요청과 TranscriptAPI 쪽 요청을 URL 로 나눠 응답한다. */
function providerAwareHandler(
  options: {
    page?: unknown;
    track?: () => Response;
    provider?: (url: string) => Response | Promise<Response>;
  } = {},
): Handler {
  return (url) => {
    if (url.split('?')[0] === PROVIDER_URL) {
      return options.provider ? options.provider(url) : new Response(JSON.stringify(providerPayload()), { status: 200 });
    }
    if (url.includes('/api/timedtext')) {
      return options.track ? options.track() : new Response(CUES_JSON, { status: 200 });
    }
    return new Response(pageHtml(options.page ?? playerJson()), { status: 200 });
  };
}

function providerCalls(calls: RecordedCall[]): RecordedCall[] {
  return calls.filter((call) => call.url.split('?')[0] === PROVIDER_URL);
}

type CaptionBody = {
  title: string | null;
  cues: { id: string; startMs: number; endMs: number; text: string }[];
  provenance: { kind: string; label: string };
};

describe('TranscriptAPI 보조 조회', () => {
  it('직접 조회가 성공하면 키가 있어도 보조 제공자를 부르지 않는다', async () => {
    vi.stubEnv('TRANSCRIPTAPI_API_KEY', FAKE_TRANSCRIPT_KEY);
    const calls = installRecordingFetch(youtubeHandler({}));

    const response = await callRoute(VIDEO_ID);

    expect(response.status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(providerCalls(calls)).toHaveLength(0);
  });

  it('유튜브가 429 면 보조 제공자를 한 번 부르고 영어 자막과 출처를 넘긴다', async () => {
    vi.stubEnv('TRANSCRIPTAPI_API_KEY', FAKE_TRANSCRIPT_KEY);
    const calls = installRecordingFetch(
      providerAwareHandler({ track: () => new Response('rate limited', { status: 429 }) }),
    );

    const response = await callRoute(VIDEO_ID);

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = (await response.json()) as CaptionBody;
    expect(body.title).toBe('Fallback Lesson');
    expect(body.cues).toEqual([
      { id: 'cue-1', startMs: 500, endMs: 1700, text: 'Hello' },
      { id: 'cue-2', startMs: 1700, endMs: 2500, text: 'world.' },
    ]);
    expect(body.provenance).toEqual({ kind: 'youtube-auto', label: 'TranscriptAPI 영어 자막' });
    // 키는 응답 본문에 다시 나오지 않는다.
    expect(JSON.stringify(body)).not.toContain(FAKE_TRANSCRIPT_KEY);

    const [providerCall, ...extraProviderCalls] = providerCalls(calls);
    expect(extraProviderCalls).toHaveLength(0);
    expect(providerCall.url.split('?')[0]).toBe(PROVIDER_URL);
    expect(providerCall.headers.get('authorization')).toBe(`Bearer ${FAKE_TRANSCRIPT_KEY}`);
    expect(new URL(providerCall.url).searchParams.has('api_key')).toBe(false);

    const fields = providerFields(providerCall);
    expect(fields.video_url).toContain(VIDEO_ID);
    expect(fields.video_url).not.toContain(OTHER_ID);
    expect(fields.language).toBe('en');
    expect(fields.format).toBe('json');
    expect(fields.include_timestamp).toBe('true');
    expect(fields.send_metadata).toBe('true');
    expect(JSON.stringify(fields)).not.toContain(FAKE_TRANSCRIPT_KEY);
  });

  it('직접 조회가 404 면 키가 있을 때 보조 제공자를 부른다', async () => {
    vi.stubEnv('TRANSCRIPTAPI_API_KEY', FAKE_TRANSCRIPT_KEY);
    const calls = installRecordingFetch(
      providerAwareHandler({
        page: playerJson({
          tracks: [{ languageCode: 'ko', baseUrl: trackUrl({ languageCode: 'ko' }) }],
        }),
      }),
    );

    const response = await callRoute(VIDEO_ID);

    expect(response.status).toBe(200);
    const body = (await response.json()) as CaptionBody;
    expect(body.cues).toHaveLength(2);
    expect(providerCalls(calls)).toHaveLength(1);
  });

  it('직접 조회가 403 이면 키가 있어도 보조 제공자를 부르지 않는다', async () => {
    vi.stubEnv('TRANSCRIPTAPI_API_KEY', FAKE_TRANSCRIPT_KEY);
    const calls = installRecordingFetch(
      providerAwareHandler({ page: playerJson({ status: 'LOGIN_REQUIRED' }) }),
    );

    const response = await callRoute(VIDEO_ID);

    expect(response.status).toBe(403);
    expect(calls).toHaveLength(1);
    expect(providerCalls(calls)).toHaveLength(0);
  });

  it('키가 비어 있으면 직접 429 를 그대로 전달하고 보조 제공자를 부르지 않는다', async () => {
    const calls = installRecordingFetch(
      providerAwareHandler({ track: () => new Response('rate limited', { status: 429 }) }),
    );

    const response = await callRoute(VIDEO_ID);

    expect(response.status).toBe(429);
    expect(providerCalls(calls)).toHaveLength(0);
  });

  it.each([
    ['영어가 아닌 언어', () => new Response(JSON.stringify(providerPayload({ language: 'ko' })))],
    ['영상 ID 불일치', () => new Response(JSON.stringify(providerPayload({ video_id: OTHER_ID })))],
    ['빈 자막', () => new Response(JSON.stringify(providerPayload({ transcript: [] })))],
    ['제공자 오류', () => new Response('{"detail":"fixture failure"}', { status: 500 })],
  ])('보조 응답이 %s 이면 직접 조회의 원래 실패를 유지한다', async (_label, provider) => {
    vi.stubEnv('TRANSCRIPTAPI_API_KEY', FAKE_TRANSCRIPT_KEY);
    installRecordingFetch(
      providerAwareHandler({
        track: () => new Response('rate limited', { status: 429 }),
        provider,
      }),
    );

    const response = await callRoute(VIDEO_ID);

    expect(response.status).toBe(429);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain('유튜브가 자막 조회를 제한했습니다');
    expect(body.error).not.toContain('fixture failure');
  });

  it('보조 응답이 2MiB 를 넘으면 직접 조회의 원래 실패를 유지한다', async () => {
    vi.stubEnv('TRANSCRIPTAPI_API_KEY', FAKE_TRANSCRIPT_KEY);
    installRecordingFetch(
      providerAwareHandler({
        page: playerJson({
          tracks: [{ languageCode: 'ko', baseUrl: trackUrl({ languageCode: 'ko' }) }],
        }),
        provider: () => new Response(oversizedBody(2 * 1024 * 1024 + 1), { status: 200 }),
      }),
    );

    const response = await callRoute(VIDEO_ID);

    expect(response.status).toBe(404);
  });
});
