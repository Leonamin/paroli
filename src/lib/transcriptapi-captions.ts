/**
 * TranscriptAPI 보조 영어 자막 조회.
 *
 * 계약 (docs/plans/paroli-transcriptapi-fallback.md)
 * - 고정 주소 `https://transcriptapi.com/api/v2/youtube/transcript` 만 사용하고
 *   `video_url` 에는 검증한 영상 ID 만 넣는다.
 * - `language=en`, `format=json`, `include_timestamp=true`, `send_metadata=true`.
 * - 키는 서버 Authorization 헤더에만 넣고 로그·응답에 남기지 않는다.
 * - 리다이렉트·재시도를 따르지 않고, 8초·2MiB 를 넘으면 중단한다.
 * - 응답의 `video_id` 는 입력과 같아야 하고, `language` 는 영어 계열만 성공으로 본다.
 * - `transcript[].start`/`duration`(초)을 ms 로 반올림하되 `endMs > startMs`,
 *   안전한 정수인 큐만 유지한다. 빈 큐는 실패다.
 * - 출처는 기존 학습 화면이 그대로 받는 `{ kind: 'youtube-auto', label }` 이다.
 */

import type { Cue } from './captions';
import {
  isValidYouTubeVideoId,
  YouTubeCaptionFailure,
  type YouTubeCaptionResult,
} from './youtube-captions';

const ENDPOINT = 'https://transcriptapi.com/api/v2/youtube/transcript';
const REQUEST_TIMEOUT_MS = 8000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_TITLE_LENGTH = 160;
const PROVENANCE_LABEL = 'TranscriptAPI 영어 자막';

const MESSAGE_INVALID = '영상 ID가 올바르지 않습니다.';
const MESSAGE_UNAVAILABLE = '유튜브 자막을 가져오지 못했습니다. 잠시 후 다시 시도해 주세요.';

function failure(status: number, message: string): YouTubeCaptionFailure {
  return new YouTubeCaptionFailure(status, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readLimitedText(response: Response): Promise<string> {
  return (async () => {
    const declared = response.headers.get('content-length');
    if (declared !== null && Number(declared) > MAX_RESPONSE_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      throw failure(502, MESSAGE_UNAVAILABLE);
    }

    if (!response.body) {
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength > MAX_RESPONSE_BYTES) throw failure(502, MESSAGE_UNAVAILABLE);
      return new TextDecoder().decode(buffer);
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > MAX_RESPONSE_BYTES) throw failure(502, MESSAGE_UNAVAILABLE);
        chunks.push(value);
      }
    } catch (error) {
      // 크기 초과·중단·네트워크 오류 모두 남은 원격 본문을 더 받지 않게 한다.
      await reader.cancel().catch(() => undefined);
      throw error;
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // 이미 닫힌 스트림은 무시한다.
      }
    }

    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(merged);
  })();
}

/** `en`, `en-*`, `asr-en`, `asr-en-*` 만 영어 자막으로 인정한다. */
function isEnglishLanguage(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const code = value.trim().toLowerCase();
  return (
    code === 'en' || code.startsWith('en-') || code === 'asr-en' || code.startsWith('asr-en-')
  );
}

function readTitle(payload: Record<string, unknown>): string | null {
  const metadata = payload.metadata;
  if (!isRecord(metadata)) return null;

  const title = metadata.title;
  if (typeof title !== 'string') return null;

  const trimmed = title.trim();
  if (trimmed.length === 0) return null;

  return trimmed.slice(0, MAX_TITLE_LENGTH);
}

function readCues(payload: Record<string, unknown>): Cue[] | null {
  const transcript = payload.transcript;
  if (!Array.isArray(transcript)) return null;

  const collected: { startMs: number; endMs: number; text: string }[] = [];

  for (const raw of transcript) {
    if (!isRecord(raw)) continue;

    const { text, start, duration } = raw;
    if (typeof text !== 'string') continue;
    if (typeof start !== 'number' || !Number.isFinite(start) || start < 0) continue;
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) continue;

    const cleaned = text.replace(/\s+/g, ' ').trim();
    if (cleaned.length === 0) continue;

    const startMs = Math.round(start * 1000);
    const endMs = Math.round((start + duration) * 1000);
    if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs)) continue;
    if (startMs < 0 || endMs <= startMs) continue;

    collected.push({ startMs, endMs, text: cleaned });
  }

  collected.sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);

  return collected.map((item, index) => ({
    id: `cue-${index + 1}`,
    startMs: item.startMs,
    endMs: item.endMs,
    text: item.text,
  }));
}

function parsePayload(raw: string, videoId: string): YouTubeCaptionResult {
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw failure(502, MESSAGE_UNAVAILABLE);
  }

  if (!isRecord(payload)) throw failure(502, MESSAGE_UNAVAILABLE);

  if (payload.video_id !== undefined && payload.video_id !== videoId) {
    throw failure(502, MESSAGE_UNAVAILABLE);
  }

  if (!isEnglishLanguage(payload.language)) throw failure(502, MESSAGE_UNAVAILABLE);

  const cues = readCues(payload);
  if (!cues || cues.length === 0) throw failure(502, MESSAGE_UNAVAILABLE);

  return {
    title: readTitle(payload),
    cues,
    provenance: { kind: 'youtube-auto', label: PROVENANCE_LABEL },
  };
}

export async function loadTranscriptApiCaptions(
  videoId: string,
  apiKey: string,
): Promise<YouTubeCaptionResult> {
  if (!isValidYouTubeVideoId(videoId)) throw failure(400, MESSAGE_INVALID);

  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (key.length === 0) throw failure(502, MESSAGE_UNAVAILABLE);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const url = new URL(ENDPOINT);
    url.searchParams.set('video_url', videoId);
    url.searchParams.set('language', 'en');
    url.searchParams.set('format', 'json');
    url.searchParams.set('include_timestamp', 'true');
    url.searchParams.set('send_metadata', 'true');

    const response = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        authorization: `Bearer ${key}`,
        accept: 'application/json',
      },
      redirect: 'manual',
      signal: controller.signal,
      credentials: 'omit',
      cache: 'no-store',
    });

    if (!response.ok) {
      // 원격 오류 본문은 읽지도, 남기지도 않는다.
      await response.body?.cancel().catch(() => undefined);
      throw failure(502, MESSAGE_UNAVAILABLE);
    }

    const raw = await readLimitedText(response);
    return parsePayload(raw, videoId);
  } catch (error) {
    if (error instanceof YouTubeCaptionFailure) throw error;
    throw failure(502, MESSAGE_UNAVAILABLE);
  } finally {
    clearTimeout(timer);
    // 성공·실패와 무관하게 남은 원격 연결을 닫는다.
    controller.abort();
  }
}
