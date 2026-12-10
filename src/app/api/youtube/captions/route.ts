/**
 * POST /api/youtube/captions — 공개 YouTube 영어 자막 조회.
 *
 * 검사 순서: 입력 유효성(400) → 동시·분당 제한(429) → 조회.
 * 성공은 `{ title, cues, provenance }` 이고, 그 외에는 원격 응답 세부나 자막 주소 없이
 * 상태 코드별 안내 문구만 돌려준다. 요청과 응답 모두 저장·캐시하지 않는다.
 *
 * 자동 보조 경로 (docs/plans/paroli-transcriptapi-fallback.md)
 * - 직접 조회가 404·502 또는 유튜브 측 429 일 때만, `TRANSCRIPTAPI_API_KEY` 가 있을 때만
 *   TranscriptAPI 를 한 번 호출한다. 403·입력 오류·로컬 429 에서는 호출하지 않는다.
 * - 두 단계 모두 로컬 게이트를 놓기 전에 끝나며(각 8초), 보조 실패는 원래 상태·문구를 유지한다.
 */

import { loadTranscriptApiCaptions } from '@/lib/transcriptapi-captions';
import {
  isValidYouTubeVideoId,
  loadYouTubeCaptions,
  YouTubeCaptionFailure,
  youtubeCaptionGate,
} from '@/lib/youtube-captions';
import { paidApisAllowed } from '@/server/http';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'cache-control': 'no-store' } as const;

function errorResponse(status: number, message: string): Response {
  return Response.json({ error: message }, { status, headers: NO_STORE });
}

/** 직접 조회가 실패했을 때만 보조 제공자를 쓸 수 있는 상태인지 확인한다. */
function isFallbackStatus(status: number): boolean {
  return status === 404 || status === 502 || status === 429;
}

function readTranscriptApiKey(): string | null {
  const key = process.env.TRANSCRIPTAPI_API_KEY;
  if (typeof key !== 'string') return null;
  const trimmed = key.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const FALLBACK_MESSAGES: Record<number, string> = {
  400: '영상 ID가 올바르지 않습니다.',
  403: '비공개이거나 로그인이 필요한 영상이라 자막을 가져올 수 없습니다.',
  404: '이 영상에서 가져올 수 있는 영어 자막을 찾지 못했습니다.',
  429: '요청이 너무 잦습니다. 잠시 후 다시 시도해 주세요.',
  502: '유튜브 자막을 가져오지 못했습니다. 잠시 후 다시 시도해 주세요.',
};

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse(400, FALLBACK_MESSAGES[400]);
  }

  const videoId =
    typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>).videoId
      : undefined;

  if (!isValidYouTubeVideoId(videoId)) {
    return errorResponse(400, FALLBACK_MESSAGES[400]);
  }

  if (!youtubeCaptionGate.tryAcquire()) {
    return errorResponse(429, FALLBACK_MESSAGES[429]);
  }

  try {
    const result = await loadYouTubeCaptions(videoId);
    return Response.json(result, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof YouTubeCaptionFailure) {
      const apiKey =
        isFallbackStatus(error.status) && paidApisAllowed(request) ? readTranscriptApiKey() : null;
      if (apiKey) {
        try {
          const fallback = await loadTranscriptApiCaptions(videoId, apiKey);
          return Response.json(fallback, { headers: NO_STORE });
        } catch {
          // 보조 제공자 실패는 사용자에게 노출하지 않고 직접 조회 결과를 유지한다.
        }
      }

      // 유튜브가 돌려준 429 는 로컬 게이트 문구가 아니라 원인을 그대로 보여 준다.
      const message =
        error.status === 429 ? error.message : (FALLBACK_MESSAGES[error.status] ?? error.message);
      return errorResponse(error.status, message);
    }
    return errorResponse(502, FALLBACK_MESSAGES[502]);
  } finally {
    youtubeCaptionGate.release();
  }
}
