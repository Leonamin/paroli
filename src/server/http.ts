/** 라우트 핸들러 공용 응답·입력 도우미. */

import { AuthError, requestUser, type User } from './auth';

export const NO_STORE = { 'cache-control': 'no-store' } as const;

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...NO_STORE, ...headers } });
}

export function errorJson(status: number, message: string): Response {
  return json({ error: message }, status);
}

export async function readJson(request: Request, maxBytes: number): Promise<unknown> {
  const length = Number(request.headers.get('content-length') ?? '0');
  if (length > maxBytes) throw new AuthError(413, '요청이 너무 큽니다.');
  const text = await request.text();
  if (text.length > maxBytes) throw new AuthError(413, '요청이 너무 큽니다.');
  try {
    return JSON.parse(text);
  } catch {
    throw new AuthError(400, '요청 형식이 올바르지 않습니다.');
  }
}

/** 로그인한 사용자를 돌려주거나 401 응답을 던진다. */
export function requireUser(request: Request): User {
  const user = requestUser(request);
  if (!user) throw new AuthError(401, '로그인이 필요합니다.');
  return user;
}

/** AuthError 는 상태 코드 그대로, 그 밖의 오류는 500 으로 바꾼다. */
export async function handle(run: () => Promise<Response> | Response): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof AuthError) return errorJson(error.status, error.message);
    console.error('[paroli] 서버 오류', error);
    return errorJson(500, '서버에서 문제가 생겼습니다.');
  }
}

/** 같은 주소에서 짧은 시간에 로그인 실패가 몰리면 막는다. 프로세스 메모리에만 둔다. */
const failures = new Map<string, { count: number; resetAt: number }>();
const WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILURES = 10;

export function clientKey(request: Request): string {
  return (
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') ||
    'local'
  );
}

export function checkLoginRate(key: string, now = Date.now()): void {
  const entry = failures.get(key);
  if (entry && entry.resetAt > now && entry.count >= MAX_FAILURES) {
    throw new AuthError(429, '로그인 시도가 너무 많습니다. 10분 뒤 다시 시도해 주세요.');
  }
}

export function recordLoginFailure(key: string, now = Date.now()): void {
  const entry = failures.get(key);
  if (!entry || entry.resetAt <= now) failures.set(key, { count: 1, resetAt: now + WINDOW_MS });
  else entry.count += 1;
}

/** `Range: bytes=a-b` 를 해석한다. 없으면 null, 만족할 수 없으면 'invalid'. */
export function parseRange(header: string | null, size: number): { start: number; end: number } | null | 'invalid' {
  if (!header) return null;
  const match = header.match(/^bytes=(\d*)-(\d*)$/);
  if (!match || (match[1] === '' && match[2] === '')) return 'invalid';

  let start: number;
  let end: number;
  if (match[1] === '') {
    const suffix = Number(match[2]);
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  }
  if (start > end || start >= size) return 'invalid';
  return { start, end };
}

/**
 * 돈이 드는 외부 API(TranscriptAPI, AI 번역·설명)를 이 요청에 써도 되는지.
 * 인터넷에 공개한 서버는 PAROLI_PAID_APIS_REQUIRE_LOGIN=1 로 로그인한 사람에게만 허용한다.
 */
export function paidApisAllowed(request: Request): boolean {
  if (process.env.PAROLI_PAID_APIS_REQUIRE_LOGIN !== '1') return true;
  return requestUser(request) !== null;
}
