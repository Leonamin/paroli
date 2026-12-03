import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POST } from '@/app/api/explain/route';

/**
 * 설명 API 계약 (docs/plans/paroli-mvp.md '착수 검토에서 고정한 계약')
 * POST /api/explain
 * body: { kind: 'translation', text } | { kind: 'context', text, expression }
 * - text 최대 1000자, expression 은 text 의 부분 문자열이며 최대 80자
 * - 검사 순서: 입력 유효성(400) → AI 미설정(503) → 동시 호출 제한(429)
 * - AI 경로는 PAROLI_AI_URL, PAROLI_AI_API_KEY, PAROLI_AI_MODEL 중 하나라도 없으면 503
 * - 활성 호출이 있으면 새 호출은 대기시키지 않고 429, 외부 호출 실패는 502
 * - 성공 응답은 번역 { textKo } 또는 설명 { meaningKo }
 * - 요청된 문장·표현 외 사용자 자료(영상 주소·전체 자막·학습 이력)를 외부로 보내지 않는다
 * - 원문을 서버 로그에 남기지 않는다
 */
const SENTENCE = 'Every small pause helps me hear the words again.';
const AI_URL = 'https://ai.example.test/v1/chat/completions';

function call(body: string | Record<string, unknown>) {
  return POST(
    new Request('http://127.0.0.1:3000/api/explain', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );
}

function configureAi() {
  process.env.PAROLI_AI_URL = AI_URL;
  process.env.PAROLI_AI_API_KEY = 'test-key';
  process.env.PAROLI_AI_MODEL = 'test-model';
}

function clearAi() {
  process.env.PAROLI_AI_URL = '';
  process.env.PAROLI_AI_API_KEY = '';
  process.env.PAROLI_AI_MODEL = '';
}

/** Chat Completions 호환 응답. content 안에 우리 API 가 기대하는 JSON 이 들어 있다. */
function completion(payload: Record<string, string>) {
  return new Response(
    JSON.stringify({
      choices: [{ message: { role: 'assistant', content: JSON.stringify(payload) } }],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

async function requestBodyOf(init?: RequestInit): Promise<string> {
  const body = init?.body;
  if (typeof body === 'string') return body;
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(body);
  if (ArrayBuffer.isView(body)) return new TextDecoder().decode(body);
  if (body && typeof (body as ReadableStream).getReader === 'function') {
    return await new Response(body as ReadableStream).text();
  }
  return '';
}

beforeEach(() => {
  clearAi();
});

afterEach(() => {
  clearAi();
  vi.restoreAllMocks();
});

describe('POST /api/explain — 입력과 미설정', () => {
  it('AI 가 설정되지 않았으면 성공처럼 답하지 않고 503 을 돌려준다', async () => {
    const response = await call({ kind: 'translation', text: SENTENCE });

    expect(response.status).toBe(503);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBeTruthy();
    expect(payload).not.toHaveProperty('textKo');
  });

  it('AI 설정이 일부만 있으면 503 이다', async () => {
    process.env.PAROLI_AI_URL = AI_URL;
    process.env.PAROLI_AI_API_KEY = 'test-key';

    expect((await call({ kind: 'translation', text: SENTENCE })).status).toBe(503);
  });

  it('본문이 JSON 이 아니면 400 이다', async () => {
    const response = await call('{not json');

    expect(response.status).toBe(400);
  });

  it('허용하지 않은 kind 는 400 이다', async () => {
    const response = await call({ kind: 'summary', text: SENTENCE });

    expect(response.status).toBe(400);
  });

  it('문장이 없거나 1000자를 넘으면 400 이다', async () => {
    expect((await call({ kind: 'translation' })).status).toBe(400);
    expect((await call({ kind: 'translation', text: 'a'.repeat(1001) })).status).toBe(400);
    expect((await call({ kind: 'translation', text: 42 })).status).toBe(400);
  });

  it('문맥 설명은 원문에 포함된 표현을 80자 이내로 요구한다', async () => {
    expect((await call({ kind: 'context', text: SENTENCE })).status).toBe(400);
    expect((await call({ kind: 'context', text: SENTENCE, expression: 'x'.repeat(81) })).status).toBe(400);
    expect(
      (await call({ kind: 'context', text: SENTENCE, expression: 'not in the sentence' })).status,
    ).toBe(400);
  });

  it('입력 검증이 미설정 검사보다 먼저다', async () => {
    expect((await call({ kind: 'nope', text: SENTENCE })).status).toBe(400);
    expect((await call({ kind: 'translation', text: '' })).status).toBe(400);
  });

  it('미설정 상태에서는 외부 서비스를 호출하지 않는다', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const response = await call({ kind: 'context', text: SENTENCE, expression: 'small pause' });

    expect(response.status).toBe(503);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('미설정 검사가 동시 호출 제한보다 먼저라 연속 요청도 모두 503 이다', async () => {
    const responses = await Promise.all(
      Array.from({ length: 12 }, () => call({ kind: 'translation', text: SENTENCE })),
    );

    expect(responses.map(({ status }) => status)).toEqual(Array(12).fill(503));
  });

  it('원문을 서버 로그에 남기지 않는다', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );

    await call({ kind: 'translation', text: SENTENCE });
    await call({ kind: 'context', text: SENTENCE, expression: 'small pause' });

    const logged = spies
      .flatMap((spy) => spy.mock.calls)
      .map((args) => args.map((value) => String(value)).join(' '))
      .join('\n');
    expect(logged).not.toContain('Every small pause');
  });
});

describe('POST /api/explain — 설정된 호출', () => {
  it('번역 성공은 textKo 를 돌려주고 요청된 문장만 외부로 보낸다', async () => {
    configureAi();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(completion({ textKo: '작은 멈춤 하나하나가 그 말을 다시 듣게 해 준다.' }));

    const response = await call({
      kind: 'translation',
      text: SENTENCE,
      videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      captions: 'SECRET-FULL-TRANSCRIPT',
      history: 'SECRET-STUDY-HISTORY',
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      textKo: '작은 멈춤 하나하나가 그 말을 다시 듣게 해 준다.',
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toBe(AI_URL);

    const sent = await requestBodyOf(init as RequestInit | undefined);
    expect(sent).toContain(SENTENCE);
    expect(sent).not.toContain('SECRET-FULL-TRANSCRIPT');
    expect(sent).not.toContain('SECRET-STUDY-HISTORY');
    expect(sent).not.toContain('youtube.com');
  });

  it('문맥 설명 성공은 meaningKo 를 돌려주고 표현을 함께 보낸다', async () => {
    configureAi();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(completion({ meaningKo: 'pause: 잠깐 멈춤.' }));

    const response = await call({ kind: 'context', text: SENTENCE, expression: 'small pause' });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ meaningKo: 'pause: 잠깐 멈춤.' });

    const sent = await requestBodyOf(fetchSpy.mock.calls[0][1] as RequestInit | undefined);
    expect(sent).toContain(SENTENCE);
    expect(sent).toContain('small pause');
  });

  it('제공자가 실패하면 502 이다', async () => {
    configureAi();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('provider down', { status: 500 }));

    expect((await call({ kind: 'translation', text: SENTENCE })).status).toBe(502);
  });

  it('제공자 응답 구조가 기대와 다르면 502 이다', async () => {
    configureAi();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ choices: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    expect((await call({ kind: 'translation', text: SENTENCE })).status).toBe(502);
  });

  it('호출이 진행 중이면 새 요청은 대기하지 않고 429 이다', async () => {
    configureAi();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      await gate;
      return completion({ textKo: '번역' });
    });

    const first = call({ kind: 'translation', text: SENTENCE });
    try {
      await vi.waitFor(() => {
        if (fetchSpy.mock.calls.length !== 1) throw new Error('첫 호출이 아직 시작되지 않았다');
      });

      const second = await call({ kind: 'translation', text: SENTENCE });
      expect(second.status).toBe(429);
    } finally {
      release?.();
    }

    expect((await first).status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
