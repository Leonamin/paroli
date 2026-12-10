/**
 * POST /api/explain — 번역과 문맥 설명.
 *
 * 검사 순서: 입력 유효성(400) → AI 미설정(503) → 동시 호출·분당 제한(429) → 외부 실패(502).
 * 영상 주소·전체 자막·학습 이력은 받지도, 외부로 보내지도, 로그에 남기지도 않는다.
 */

import {
  explainRequestGate,
  ExplanationFailure,
  parseExplanationRequest,
  readAiConfig,
  requestExplanation,
} from '@/lib/explanations';
import { paidApisAllowed } from '@/server/http';

function errorResponse(status: number, message: string): Response {
  return Response.json({ error: message }, { status });
}

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse(400, '요청 본문이 JSON 이 아닙니다.');
  }

  const validation = parseExplanationRequest(body);
  if (!validation.ok) {
    return errorResponse(400, validation.message);
  }

  const config = readAiConfig();
  if (!config) {
    return errorResponse(503, '번역·설명 기능이 아직 설정되지 않았습니다.');
  }

  if (!paidApisAllowed(request)) {
    return errorResponse(401, '번역·설명은 로그인하면 쓸 수 있습니다.');
  }

  if (!explainRequestGate.tryAcquire()) {
    return errorResponse(429, '요청이 너무 잦습니다. 잠시 후 다시 시도해 주세요.');
  }

  try {
    const result = await requestExplanation(validation.request, config);
    return Response.json(result);
  } catch (error) {
    if (error instanceof ExplanationFailure) {
      return errorResponse(error.status, error.message);
    }
    return errorResponse(502, 'AI 요청이 실패했습니다. 잠시 후 다시 시도해 주세요.');
  } finally {
    explainRequestGate.release();
  }
}
