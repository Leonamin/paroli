/**
 * 번역·문맥 설명 요청의 검증과 AI 호출.
 *
 * 계약 (docs/plans/paroli-mvp.md '착수 검토에서 고정한 계약')
 * - AI 경로는 키·모델이 필수이고, 주소는 PAROLI_AI_URL(전체) 또는
 *   PAROLI_AI_BASE_URL(형식별 경로를 붙임)로 지정한다. PAROLI_AI_FORMAT 은 chat(기본) 또는 responses.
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

export type AiFormat = 'chat' | 'responses';

export interface AiConfig {
  url: string;
  apiKey: string;
  model: string;
  format: AiFormat;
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

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * AI 제공자 설정을 읽는다.
 * - PAROLI_AI_URL 이 있으면 그 전체 주소를 그대로 쓴다. PAROLI_AI_BASE_URL 보다 우선한다.
 * - PAROLI_AI_BASE_URL 만 있으면 형식에 맞는 경로(`/chat/completions` 또는 `/responses`)를 붙인다.
 * - PAROLI_AI_FORMAT 은 chat 또는 responses 이며, 비어 있으면 기존 동작대로 chat 이다.
 * - 주소는 HTTPS 여야 하고 키·모델·형식이 모두 계약을 충족해야 한다. 제공자를 임의로 고르지 않는다.
 */
export function readAiConfig(env: NodeJS.ProcessEnv = process.env): AiConfig | null {
  const url = (env.PAROLI_AI_URL ?? '').trim();
  const baseUrl = (env.PAROLI_AI_BASE_URL ?? '').trim();
  const rawFormat = (env.PAROLI_AI_FORMAT ?? '').trim();
  const apiKey = (env.PAROLI_AI_API_KEY ?? '').trim();
  const model = (env.PAROLI_AI_MODEL ?? '').trim();

  let format: AiFormat = 'chat';
  if (rawFormat !== '') {
    if (rawFormat !== 'chat' && rawFormat !== 'responses') return null;
    format = rawFormat;
  }

  if (!apiKey || !model) return null;

  if (url !== '') {
    if (!isHttpsUrl(url)) return null;
    return { url, apiKey, model, format };
  }

  if (baseUrl !== '') {
    if (!isHttpsUrl(baseUrl)) return null;
    const suffix = format === 'responses' ? 'responses' : 'chat/completions';
    return { url: `${baseUrl.replace(/\/+$/, '')}/${suffix}`, apiKey, model, format };
  }

  return null;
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

function readResponsesContent(payload: unknown): string {
  const outputText = (payload as { output_text?: unknown })?.output_text;
  if (typeof outputText === 'string' && outputText.trim().length > 0) return outputText;

  const output = (payload as { output?: unknown })?.output;
  if (Array.isArray(output)) {
    const parts: string[] = [];
    for (const item of output) {
      const content = (item as { content?: unknown })?.content;
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        const typed = part as { type?: unknown; text?: unknown };
        if (typed.type !== 'output_text') continue;
        if (typeof typed.text === 'string') parts.push(typed.text);
      }
    }
    if (parts.join('').trim().length > 0) return parts.join('');
  }

  throw new ExplanationFailure(502, 'AI 응답 형식이 올바르지 않습니다.');
}

function readResponseContent(payload: unknown, format: AiFormat): string {
  return format === 'responses' ? readResponsesContent(payload) : readCompletionContent(payload);
}

/** 일부 모델이 거부하는 선택 옵션. 400 이 지목하면 그 필드만 빼고 한 번 재시도한다. */
const OPTIONAL_FIELDS: Record<AiFormat, { field: string; param: RegExp; mentions: RegExp }[]> = {
  chat: [
    {
      field: 'response_format',
      param: /(?:^|\.)response_format$/i,
      mentions: /response_format|json_object|json mode/i,
    },
    { field: 'temperature', param: /(?:^|\.)temperature$/i, mentions: /temperature/i },
  ],
  responses: [
    {
      field: 'text',
      param: /(?:^|\.)text(?:\.format)?$/i,
      mentions: /text\.format|json_object|json mode/i,
    },
    { field: 'temperature', param: /(?:^|\.)temperature$/i, mentions: /temperature/i },
  ],
};

/** 옵션을 '지원하지 않는다'는 뜻이 분명한 표현만 거절로 본다. 값 범위 검증 오류는 재시도하지 않는다. */
const OPTION_REJECTED =
  /unsupported|not\s+supported|does\s+not\s+support|doesn't\s+support|can(?:not|'t)\s+be\s+used|not\s+allowed|not\s+permitted|not\s+available|not\s+recognized|not\s+recognised|unrecognized|unrecognised|unknown\s+(?:parameter|argument|field|option)|invalid\s+(?:parameter|argument|field|option)|unexpected\s+(?:parameter|argument|field|option)|reject|refus/i;

/**
 * 400 응답 본문에서 명시적으로 거절된 선택 옵션 필드를 찾는다.
 * `error.param` 이 필드를 지목하거나 `error.message` 가 필드 이름과 거절을 함께 말해야 한다.
 */
function readRejectedFields(
  body: Record<string, unknown>,
  responseText: string,
  format: AiFormat,
): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(responseText);
  } catch {
    return [];
  }

  const error = (parsed as { error?: unknown })?.error;
  const message = (error as { message?: unknown })?.message;
  const param = (error as { param?: unknown })?.param;
  const messageText = typeof message === 'string' ? message : '';
  const paramText = typeof param === 'string' ? param : '';
  const evidence = `${paramText} ${messageText}`;
  if (evidence.trim() === '' || !OPTION_REJECTED.test(evidence)) return [];

  const rejected: string[] = [];
  for (const option of OPTIONAL_FIELDS[format]) {
    if (!(option.field in body)) continue;
    const namedByParam = paramText !== '' && option.param.test(paramText);
    const namedByMessage = option.mentions.test(messageText);
    if (namedByParam || namedByMessage) rejected.push(option.field);
  }
  return rejected;
}

function isOpenCodeChatHost(url: string): boolean {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return hostname === 'opencode.ai' || hostname.endsWith('.opencode.ai');
  } catch {
    return false;
  }
}

function buildRequestBody(request: ExplanationRequest, config: AiConfig): Record<string, unknown> {
  if (config.format === 'responses') {
    return {
      model: config.model,
      instructions: systemPrompt(request.kind),
      input: userPrompt(request),
      temperature: 0.2,
      text: { format: { type: 'json_object' } },
    };
  }

  return {
    model: config.model,
    temperature: 0.2,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: systemPrompt(request.kind) },
      { role: 'user', content: userPrompt(request) },
    ],
  };
}

export async function requestExplanation(
  request: ExplanationRequest,
  config: AiConfig,
): Promise<ExplanationResult> {
  const body = buildRequestBody(request, config);
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    authorization: `Bearer ${config.apiKey}`,
  };
  // OpenCode 는 세션 헤더가 없으면 요청을 거부한다. 논리 호출마다 새 ID, 재시도에는 같은 ID 를 쓴다.
  if (config.format === 'chat' && isOpenCodeChatHost(config.url)) {
    headers['x-opencode-session'] = crypto.randomUUID();
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    for (let attempt = 0; ; attempt += 1) {
      const response = await fetch(config.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
        redirect: 'manual',
      });

      if (!response.ok) {
        if (response.status === 400 && attempt === 0) {
          const responseText = await response.text().catch(() => '');
          const rejected = readRejectedFields(body, responseText, config.format);
          if (rejected.length > 0) {
            for (const field of rejected) delete body[field];
            continue;
          }
        }
        throw new ExplanationFailure(502, 'AI 제공자가 요청을 처리하지 못했습니다.');
      }

      const payload: unknown = await response.json();
      const parsed = extractJson(readResponseContent(payload, config.format));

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
    }
  } catch (error) {
    if (error instanceof ExplanationFailure) throw error;
    throw new ExplanationFailure(502, 'AI 요청이 실패했습니다. 잠시 후 다시 시도해 주세요.');
  } finally {
    clearTimeout(timer);
  }
}
