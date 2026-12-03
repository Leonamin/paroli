/**
 * 번역·문맥 설명 요청의 검증과 AI 호출.
 *
 * 계약 (docs/plans/paroli-mvp.md '착수 검토에서 고정한 계약')
 * - AI 경로는 PAROLI_AI_URL / PAROLI_AI_API_KEY / PAROLI_AI_MODEL 이 모두 있어야 한다.
 * - 요청은 문장(최대 1000자)과, 문맥 설명일 때만 원문에 포함된 표현(최대 80자)만 외부로 보낸다.
 *   영상 주소·전체 자막·파일·학습 이력은 보내지 않는다.
 * - 원문은 로그에 남기지 않는다.
 * - 활성 호출 1건, 단일 사용자 분당 10건. 초과하면 대기시키지 않고 거절한다.
 * - 외부 실패·시간 초과는 모두 502 로 모은다.
 */

export type ExplanationKind = 'translation' | 'context';

export interface ExplanationRequest {
  kind: ExplanationKind;
  text: string;
  expression?: string;
}

export type ExplanationValidation =
  | { ok: true; request: ExplanationRequest }
  | { ok: false; message: string };

export interface AiConfig {
  url: string;
  apiKey: string;
  model: string;
}

export type ExplanationResult = { textKo: string } | { meaningKo: string };

export class ExplanationFailure extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ExplanationFailure';
    this.status = status;
  }
}

const MAX_TEXT_LENGTH = 1000;
const MAX_EXPRESSION_LENGTH = 80;
const REQUEST_TIMEOUT_MS = 8000;

export function parseExplanationRequest(input: unknown): ExplanationValidation {
  if (typeof input !== 'object' || input === null) {
    return { ok: false, message: '요청 본문이 올바르지 않습니다.' };
  }

  const { kind, text, expression } = input as Record<string, unknown>;

  if (kind !== 'translation' && kind !== 'context') {
    return { ok: false, message: 'kind 는 translation 또는 context 여야 합니다.' };
  }

  if (typeof text !== 'string') {
    return { ok: false, message: '번역할 문장이 필요합니다.' };
  }

  const trimmedText = text.trim();
  if (trimmedText.length === 0) {
    return { ok: false, message: '번역할 문장이 필요합니다.' };
  }
  if (trimmedText.length > MAX_TEXT_LENGTH) {
    return { ok: false, message: '문장은 1000자까지 보낼 수 있습니다.' };
  }

  if (kind === 'translation') {
    return { ok: true, request: { kind, text: trimmedText } };
  }

  if (typeof expression !== 'string') {
    return { ok: false, message: '문맥 설명에는 원문에 포함된 표현이 필요합니다.' };
  }

  const trimmedExpression = expression.trim();
  if (trimmedExpression.length === 0) {
    return { ok: false, message: '문맥 설명에는 원문에 포함된 표현이 필요합니다.' };
  }
  if (trimmedExpression.length > MAX_EXPRESSION_LENGTH) {
    return { ok: false, message: '표현은 80자까지 고를 수 있습니다.' };
  }
  if (!trimmedText.includes(trimmedExpression)) {
    return { ok: false, message: '표현이 원문에 없습니다. 문장에서 다시 골라 주세요.' };
  }

  return { ok: true, request: { kind, text: trimmedText, expression: trimmedExpression } };
}

export function readAiConfig(env: NodeJS.ProcessEnv = process.env): AiConfig | null {
  const url = (env.PAROLI_AI_URL ?? '').trim();
  const apiKey = (env.PAROLI_AI_API_KEY ?? '').trim();
  const model = (env.PAROLI_AI_MODEL ?? '').trim();

  if (!url || !apiKey || !model) return null;
  if (!url.startsWith('https://')) return null;

  return { url, apiKey, model };
}

export interface RequestGate {
  /** 동시 1건, 분당 상한을 통과하면 true 를 돌려주고 활성 상태로 잡는다. */
  tryAcquire(): boolean;
  release(): void;
}

export function createRequestGate(
  options: { maxPerMinute?: number; windowMs?: number; now?: () => number } = {},
): RequestGate {
  const maxPerMinute = options.maxPerMinute ?? 10;
  const windowMs = options.windowMs ?? 60_000;
  const now = options.now ?? Date.now;

  let active = 0;
  const starts: number[] = [];

  return {
    tryAcquire() {
      if (active > 0) return false;

      const current = now();
      while (starts.length > 0 && current - starts[0] >= windowMs) starts.shift();
      if (starts.length >= maxPerMinute) return false;

      active += 1;
      starts.push(current);
      return true;
    },
    release() {
      active = Math.max(0, active - 1);
    },
  };
}

/** 단일 사용자 기준 요청 제한. 서버 인스턴스 단위로만 유지된다. */
export const explainRequestGate = createRequestGate();

function systemPrompt(kind: ExplanationKind): string {
  if (kind === 'translation') {
    return [
      '너는 영어 학습 앱의 번역 도우미다.',
      '주어진 영어 문장 하나를 자연스러운 한국어로 번역한다.',
      '설명이나 인사말을 덧붙이지 말고 JSON 만 출력한다.',
      '형식: {"textKo": "한국어 번역"}',
    ].join('\n');
  }

  return [
    '너는 영어 학습 앱의 표현 설명 도우미다.',
    '주어진 영어 문장에서 사용자가 고른 표현이 문맥 속에서 어떤 뜻인지 한국어로 짧게 설명한다.',
    '사전적 나열이 아니라 이 문장에서의 뜻을 쓴다.',
    '설명이나 인사말을 덧붙이지 말고 JSON 만 출력한다.',
    '형식: {"meaningKo": "문맥 속 뜻 설명"}',
  ].join('\n');
}

function userPrompt(request: ExplanationRequest): string {
  if (request.kind === 'translation') {
    return `문장: ${request.text}`;
  }
  return `문장: ${request.text}\n표현: ${request.expression ?? ''}`;
}

function readCompletionContent(payload: unknown): string {
  const choices = (payload as { choices?: unknown })?.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new ExplanationFailure(502, 'AI 응답 형식이 올바르지 않습니다.');
  }

  const message = (choices[0] as { message?: unknown })?.message;
  const content = (message as { content?: unknown })?.content;
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new ExplanationFailure(502, 'AI 응답 형식이 올바르지 않습니다.');
  }

  return content;
}

function extractJson(content: string): unknown {
  const trimmed = content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');

  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        // 아래에서 같은 오류로 모은다.
      }
    }
    throw new ExplanationFailure(502, 'AI 응답을 읽지 못했습니다.');
  }
}

export async function requestExplanation(
  request: ExplanationRequest,
  config: AiConfig,
): Promise<ExplanationResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(config.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: systemPrompt(request.kind) },
          { role: 'user', content: userPrompt(request) },
        ],
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new ExplanationFailure(502, 'AI 제공자가 요청을 처리하지 못했습니다.');
    }

    const payload: unknown = await response.json();
    const parsed = extractJson(readCompletionContent(payload));

    if (request.kind === 'translation') {
      const textKo = (parsed as { textKo?: unknown })?.textKo;
      if (typeof textKo !== 'string' || textKo.trim().length === 0) {
        throw new ExplanationFailure(502, '번역 결과가 비어 있습니다.');
      }
      return { textKo: textKo.trim() };
    }

    const meaningKo = (parsed as { meaningKo?: unknown })?.meaningKo;
    if (typeof meaningKo !== 'string' || meaningKo.trim().length === 0) {
      throw new ExplanationFailure(502, '설명 결과가 비어 있습니다.');
    }
    return { meaningKo: meaningKo.trim() };
  } catch (error) {
    if (error instanceof ExplanationFailure) throw error;
    throw new ExplanationFailure(502, 'AI 요청이 실패했습니다. 잠시 후 다시 시도해 주세요.');
  } finally {
    clearTimeout(timer);
  }
}
