import { afterEach, describe, expect, it, vi } from 'vitest';

import { POST } from '@/app/api/explain/route';

/**
 * 설명 API 계약
 * POST /api/explain
 * body: { kind: 'translation', text } | { kind: 'context', text, expression }
 * - text 최대 1000자, expression 은 text 의 부분 문자열이며 최대 80자
 * - 잘못된 입력 400, AI 미설정 503, 외부 실패 502, 요청 제한 429
 * - 원문을 서버 로그에 남기지 않고, 요청된 문장·표현 외 사용자 자료를 외부로 보내지 않는다
 * 테스트 환경에는 AI 키가 없으므로 정상 입력은 503 으로 끝난다.
 */
const SENTENCE = 'Every small pause helps me hear the words again.';

function call(body: string | Record<string, unknown>) {
  return POST(
    new Request('http://127.0.0.1:3000/api/explain', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('POST /api/explain', () => {
  it('AI 가 설정되지 않았으면 성공처럼 답하지 않고 503 을 돌려준다', async () => {
    const response = await call({ kind: 'translation', text: SENTENCE });

    expect(response.status).toBe(503);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBeTruthy();
    expect(payload).not.toHaveProperty('textKo');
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

  it('미설정 상태에서는 외부 서비스를 호출하지 않는다', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const response = await call({ kind: 'context', text: SENTENCE, expression: 'small pause' });

    expect(response.status).toBe(503);
    expect(fetchSpy).not.toHaveBeenCalled();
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
