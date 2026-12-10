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
  process.env.PAROLI_AI_BASE_URL = '';
  process.env.PAROLI_AI_FORMAT = '';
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

/* ---------------------------------------------------------------------------
 * 제공자 주소·형식·세션 헤더·선택 옵션 재시도 (docs/plans/paroli-remote-dev-ai.md)
 *
 * 계약
 * - 주소: PAROLI_AI_URL(전체 주소) 이 있으면 우선. 없으면 PAROLI_AI_BASE_URL + PAROLI_AI_FORMAT.
 *   FORMAT 미설정은 chat. chat 은 <BASE>/chat/completions, responses 는 <BASE>/responses.
 * - 주소는 유효한 HTTPS URL 이어야 하고, 키·모델·형식이 계약을 채워야 한다. 아니면 503.
 * - Chat: messages + response_format {type:'json_object'} + temperature, choices[0].message.content.
 * - Responses: instructions + input + text.format.type='json_object' + temperature,
 *   output_text 또는 output[].content[] 의 type:'output_text'.
 * - 호스트가 opencode.ai 이거나 점으로 분리된 하위 도메인이고 형식이 chat 이면
 *   x-opencode-session 에 논리 호출마다 새 UUID. 같은 호출의 재시도는 같은 ID.
 * - 400 이 선택 옵션(response_format·text.format·temperature) 거절을 명시할 때만 그 필드를 빼고 1회 재시도.
 *   그 밖의 오류는 재시도하지 않는다. 리다이렉트는 따르지 않는다.
 */

const AI_ENV_KEYS = [
  'PAROLI_AI_URL',
  'PAROLI_AI_BASE_URL',
  'PAROLI_AI_FORMAT',
  'PAROLI_AI_API_KEY',
  'PAROLI_AI_MODEL',
] as const;

type AiEnvKey = (typeof AI_ENV_KEYS)[number];

/** 이번 케이스에 필요한 값만 남기고 모두 덮어써 이전 케이스 설정이 새지 않게 한다. */
function useAiEnv(values: Partial<Record<AiEnvKey, string>>) {
  for (const key of AI_ENV_KEYS) process.env[key] = values[key] ?? '';
}

/** 키와 모델을 채우고 주소만 케이스별로 바꾼다. */
function apiEnv(overrides: Partial<Record<AiEnvKey, string>> = {}) {
  useAiEnv({
    PAROLI_AI_API_KEY: 'test-key',
    PAROLI_AI_MODEL: 'test-model',
    PAROLI_AI_BASE_URL: CHAT_BASE,
    ...overrides,
  });
}

function explainRequest(body: string | Record<string, unknown>): Request {
  return new Request('http://127.0.0.1:3000/api/explain', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

/**
 * 라우트 모듈을 매번 새로 읽어 요청 제한 상태를 케이스마다 분리한다.
 * 모듈 수준의 동시 1건·분당 10건 제한이 케이스끼리 간섭하지 않게 한다.
 */
async function loadApi() {
  vi.resetModules();
  const { POST: post } = await import('@/app/api/explain/route');
  return (body: string | Record<string, unknown>) => post(explainRequest(body));
}

async function freshCall(body: string | Record<string, unknown>) {
  const call = await loadApi();
  return call(body);
}

async function sentJson(
  calls: readonly unknown[][],
  index = 0,
): Promise<Record<string, unknown>> {
  const init = calls[index]?.[1] as RequestInit | undefined;
  return JSON.parse(await requestBodyOf(init)) as Record<string, unknown>;
}

function sentHeaders(calls: readonly unknown[][], index = 0): Headers {
  const init = calls[index]?.[1] as RequestInit | undefined;
  return new Headers(init?.headers as HeadersInit | undefined);
}

/** 제공자 오류 본문. */
function providerError(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Responses API 의 output_text 응답. */
function responsesText(text: string): Response {
  return new Response(JSON.stringify({ output_text: text }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

const CHAT_BASE = 'https://api.openai.com/v1';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('POST /api/explain — 제공자 주소와 형식', () => {
  beforeEach(() => {
    useAiEnv({});
  });

  afterEach(() => {
    useAiEnv({});
  });

  it('전체 주소가 없으면 Base URL 에 형식 경로를 붙이고, 형식 미설정은 chat 이다', async () => {
    apiEnv();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => completion({ textKo: '번역' }));

    const response = await freshCall({ kind: 'translation', text: SENTENCE });

    expect(response.status).toBe(200);
    expect(String(fetchSpy.mock.calls[0][0])).toBe(`${CHAT_BASE}/chat/completions`);
  });

  it('형식 chat 을 명시해도 같은 주소다', async () => {
    apiEnv({ PAROLI_AI_FORMAT: 'chat' });
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => completion({ textKo: '번역' }));

    expect((await freshCall({ kind: 'translation', text: SENTENCE })).status).toBe(200);
    expect(String(fetchSpy.mock.calls[0][0])).toBe(`${CHAT_BASE}/chat/completions`);
  });

  it('형식 responses 면 /responses 로 보낸다', async () => {
    apiEnv({ PAROLI_AI_FORMAT: 'responses' });
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => responsesText(JSON.stringify({ textKo: '번역' })));

    const response = await freshCall({ kind: 'translation', text: SENTENCE });

    expect(response.status).toBe(200);
    expect(String(fetchSpy.mock.calls[0][0])).toBe(`${CHAT_BASE}/responses`);
  });

  it('전체 주소가 있으면 Base URL·형식보다 우선한다', async () => {
    apiEnv({
      PAROLI_AI_URL: 'https://full.example.test/v1/chat/completions',
      PAROLI_AI_BASE_URL: 'https://base.example.test/v1',
      PAROLI_AI_FORMAT: 'chat',
    });
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => completion({ textKo: '번역' }));

    expect((await freshCall({ kind: 'translation', text: SENTENCE })).status).toBe(200);
    expect(String(fetchSpy.mock.calls[0][0])).toBe('https://full.example.test/v1/chat/completions');
  });

  it('Base URL 이 잘못돼도 전체 주소가 있으면 동작한다', async () => {
    apiEnv({
      PAROLI_AI_URL: 'https://full.example.test/v1/chat/completions',
      PAROLI_AI_BASE_URL: 'http://insecure.example.test/v1',
    });
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => completion({ textKo: '번역' }));

    expect((await freshCall({ kind: 'translation', text: SENTENCE })).status).toBe(200);
    expect(String(fetchSpy.mock.calls[0][0])).toBe('https://full.example.test/v1/chat/completions');
  });

  it('알 수 없는 형식이면 미설정으로 남고 외부를 호출하지 않는다', async () => {
    apiEnv({ PAROLI_AI_FORMAT: 'messages' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    expect((await freshCall({ kind: 'translation', text: SENTENCE })).status).toBe(503);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('Base URL 이 HTTPS 가 아니면 미설정이다', async () => {
    apiEnv({ PAROLI_AI_BASE_URL: 'http://insecure.example.test/v1' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    expect((await freshCall({ kind: 'translation', text: SENTENCE })).status).toBe(503);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('Base URL 이 URL 이 아니면 미설정이다', async () => {
    apiEnv({ PAROLI_AI_BASE_URL: 'api.example.test/v1' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    expect((await freshCall({ kind: 'translation', text: SENTENCE })).status).toBe(503);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('주소만 있고 키·모델이 없으면 미설정이다', async () => {
    useAiEnv({ PAROLI_AI_BASE_URL: CHAT_BASE, PAROLI_AI_FORMAT: 'chat' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    expect((await freshCall({ kind: 'translation', text: SENTENCE })).status).toBe(503);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('POST /api/explain — Chat·Responses 호출 형식', () => {
  beforeEach(() => {
    useAiEnv({});
  });

  afterEach(() => {
    useAiEnv({});
  });

  it('Chat 은 messages·response_format·temperature 를 보내고 리다이렉트를 따르지 않는다', async () => {
    apiEnv();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => completion({ textKo: '번역' }));

    expect((await freshCall({ kind: 'translation', text: SENTENCE })).status).toBe(200);

    const [, init] = fetchSpy.mock.calls[0];
    expect((init as RequestInit).redirect).toBe('manual');

    const body = await sentJson(fetchSpy.mock.calls);
    expect(body.model).toBe('test-model');
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(typeof body.temperature).toBe('number');

    const messages = body.messages as { role: string; content: string }[];
    expect(messages.map((message) => message.role)).toEqual(['system', 'user']);
    expect(messages[1].content).toContain(SENTENCE);

    expect(body).not.toHaveProperty('instructions');
    expect(body).not.toHaveProperty('input');
    expect(body).not.toHaveProperty('text');
  });

  it('Responses 는 instructions·input·text.format·temperature 를 보낸다', async () => {
    apiEnv({ PAROLI_AI_FORMAT: 'responses' });
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => responsesText(JSON.stringify({ meaningKo: '문맥 뜻' })));

    const response = await freshCall({
      kind: 'context',
      text: SENTENCE,
      expression: 'small pause',
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ meaningKo: '문맥 뜻' });

    const body = await sentJson(fetchSpy.mock.calls);
    expect(body.model).toBe('test-model');
    expect(typeof body.instructions).toBe('string');
    expect((body.instructions as string).length).toBeGreaterThan(0);
    expect(String(body.input)).toContain(SENTENCE);
    expect(String(body.input)).toContain('small pause');
    expect(body.text).toEqual({ format: { type: 'json_object' } });
    expect(typeof body.temperature).toBe('number');

    expect(body).not.toHaveProperty('messages');
    expect(body).not.toHaveProperty('response_format');
  });

  it('Responses 는 output[].content[] 의 output_text 도 읽는다', async () => {
    apiEnv({ PAROLI_AI_FORMAT: 'responses' });
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            output: [
              {
                type: 'message',
                content: [{ type: 'output_text', text: JSON.stringify({ textKo: '번역' }) }],
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );

    const response = await freshCall({ kind: 'translation', text: SENTENCE });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ textKo: '번역' });
  });

  it('Responses 응답에 output_text 가 없으면 502 다', async () => {
    apiEnv({ PAROLI_AI_FORMAT: 'responses' });
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(JSON.stringify({ output: [{ content: [{ type: 'refusal', text: 'no' }] }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );

    expect((await freshCall({ kind: 'translation', text: SENTENCE })).status).toBe(502);
  });
});

describe('POST /api/explain — OpenCode Go 세션 헤더', () => {
  beforeEach(() => {
    useAiEnv({});
  });

  afterEach(() => {
    useAiEnv({});
  });

  it('opencode.ai 의 chat 호출에는 호출마다 새 UUID 세션 헤더를 붙인다', async () => {
    apiEnv({
      PAROLI_AI_BASE_URL: 'https://opencode.ai/inference/go/openai/v1',
      PAROLI_AI_FORMAT: 'chat',
    });
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => completion({ textKo: '번역' }));

    const call = await loadApi();
    expect((await call({ kind: 'translation', text: SENTENCE })).status).toBe(200);
    expect((await call({ kind: 'translation', text: SENTENCE })).status).toBe(200);

    const first = sentHeaders(fetchSpy.mock.calls, 0).get('x-opencode-session');
    const second = sentHeaders(fetchSpy.mock.calls, 1).get('x-opencode-session');

    expect(first).toMatch(UUID_V4);
    expect(second).toMatch(UUID_V4);
    expect(first).not.toBe(second);
  });

  it('점으로 분리된 하위 도메인에는 세션 헤더를 붙인다', async () => {
    apiEnv({ PAROLI_AI_BASE_URL: 'https://api.opencode.ai/v1' });
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => completion({ textKo: '번역' }));

    expect((await freshCall({ kind: 'translation', text: SENTENCE })).status).toBe(200);
    expect(sentHeaders(fetchSpy.mock.calls).get('x-opencode-session')).toMatch(UUID_V4);
  });

  it('이름이 비슷하지만 다른 호스트에는 세션 헤더를 붙이지 않는다', async () => {
    apiEnv({ PAROLI_AI_BASE_URL: 'https://notopencode.ai/v1' });
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => completion({ textKo: '번역' }));

    expect((await freshCall({ kind: 'translation', text: SENTENCE })).status).toBe(200);
    expect(sentHeaders(fetchSpy.mock.calls).get('x-opencode-session')).toBeNull();
  });

  it('opencode.ai 가 앞에 붙은 다른 도메인에는 세션 헤더를 붙이지 않는다', async () => {
    apiEnv({ PAROLI_AI_BASE_URL: 'https://opencode.ai.evil.test/v1' });
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => completion({ textKo: '번역' }));

    expect((await freshCall({ kind: 'translation', text: SENTENCE })).status).toBe(200);
    expect(sentHeaders(fetchSpy.mock.calls).get('x-opencode-session')).toBeNull();
  });

  it('responses 형식에는 세션 헤더를 붙이지 않는다', async () => {
    apiEnv({
      PAROLI_AI_BASE_URL: 'https://opencode.ai/inference/go/openai/v1',
      PAROLI_AI_FORMAT: 'responses',
    });
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => responsesText(JSON.stringify({ textKo: '번역' })));

    expect((await freshCall({ kind: 'translation', text: SENTENCE })).status).toBe(200);
    expect(sentHeaders(fetchSpy.mock.calls).get('x-opencode-session')).toBeNull();
  });
});

describe('POST /api/explain — 선택 옵션 거부 재시도', () => {
  beforeEach(() => {
    useAiEnv({});
  });

  afterEach(() => {
    useAiEnv({});
  });

  it('Chat 이 response_format 을 거부하면 그 필드만 빼고 한 번 재시도한다', async () => {
    apiEnv();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        providerError(400, {
          error: {
            param: 'response_format',
            message: "Unsupported parameter: 'response_format' is not supported with this model.",
          },
        }),
      )
      .mockImplementationOnce(async () => completion({ textKo: '번역' }));

    const response = await freshCall({ kind: 'translation', text: SENTENCE });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ textKo: '번역' });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const [first, second] = await Promise.all([
      sentJson(fetchSpy.mock.calls, 0),
      sentJson(fetchSpy.mock.calls, 1),
    ]);

    expect(first.response_format).toEqual({ type: 'json_object' });
    expect(second).not.toHaveProperty('response_format');
    expect(second.messages).toEqual(first.messages);
    expect(second.temperature).toBe(first.temperature);
  });

  it('temperature 거부에는 temperature 만 뺀다', async () => {
    apiEnv();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        providerError(400, {
          error: { message: 'Unsupported value: temperature is not supported for this model' },
        }),
      )
      .mockImplementationOnce(async () => completion({ textKo: '번역' }));

    expect((await freshCall({ kind: 'translation', text: SENTENCE })).status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const [first, second] = await Promise.all([
      sentJson(fetchSpy.mock.calls, 0),
      sentJson(fetchSpy.mock.calls, 1),
    ]);

    expect(first.temperature).toBeTypeOf('number');
    expect(second).not.toHaveProperty('temperature');
    expect(second.response_format).toEqual({ type: 'json_object' });
  });

  it('Responses 가 text.format 을 거부하면 text 만 뺀다', async () => {
    apiEnv({ PAROLI_AI_FORMAT: 'responses' });
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        providerError(400, {
          error: { param: 'text.format', message: 'text.format json_object is not supported' },
        }),
      )
      .mockImplementationOnce(async () => responsesText(JSON.stringify({ textKo: '번역' })));

    expect((await freshCall({ kind: 'translation', text: SENTENCE })).status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const [first, second] = await Promise.all([
      sentJson(fetchSpy.mock.calls, 0),
      sentJson(fetchSpy.mock.calls, 1),
    ]);

    expect(first.text).toEqual({ format: { type: 'json_object' } });
    expect(second).not.toHaveProperty('text');
    expect(second.temperature).toBe(first.temperature);
    expect(second.instructions).toBe(first.instructions);
  });

  it('선택 옵션과 무관한 400 은 재시도하지 않는다', async () => {
    apiEnv();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () =>
        providerError(400, { error: { message: 'model test-model does not exist' } }),
      );

    expect((await freshCall({ kind: 'translation', text: SENTENCE })).status).toBe(502);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('인증·제한·서버 오류는 재시도하지 않는다', async () => {
    apiEnv();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    for (const status of [401, 429, 500]) {
      fetchSpy.mockReset();
      fetchSpy.mockImplementation(
        async () => new Response('provider failure', { status }),
      );

      expect((await freshCall({ kind: 'translation', text: SENTENCE })).status).toBe(502);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    }
  });

  it('네트워크 오류는 재시도하지 않는다', async () => {
    apiEnv();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => {
        throw new TypeError('fetch failed');
      });

    expect((await freshCall({ kind: 'translation', text: SENTENCE })).status).toBe(502);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('재시도한 응답도 선택 옵션 400 이면 더 시도하지 않는다', async () => {
    apiEnv();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () =>
        providerError(400, {
          error: { param: 'response_format', message: 'response_format is not supported' },
        }),
      );

    expect((await freshCall({ kind: 'translation', text: SENTENCE })).status).toBe(502);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
