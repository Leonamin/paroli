/**
 * YouTube 공개 영어 자막 조회.
 *
 * 계약 (docs/plans/paroli-youtube-captions.md)
 * - 공개 영상 페이지의 `ytInitialPlayerResponse` 만 읽고 JS 는 실행하지 않는다.
 * - 플레이어 응답의 영상 ID 가 요청과 다르거나, 재생 불가 상태면 다른 접근을 시도하지 않는다.
 * - 영어(`en`, `en-*`) 트랙 중 제작 자막을 먼저, 기계 자막(`kind: 'asr'`)을 다음으로 쓴다.
 * - 자막 주소는 YouTube 공식 호스트의 `/api/timedtext` HTTPS 주소만 허용하고 리다이렉트를 따르지 않는다.
 * - `fmt=json3` 의 실제 `tStartMs`·`dDurationMs`·`segs[].utf8` 만 큐로 정규화한다.
 * - 영상 페이지 4MiB, 자막 2MiB 를 스트리밍으로 제한하고 전체 8초 안에 끝낸다.
 * - 프로세스당 동시 2건, 분당 12건을 넘으면 대기시키지 않고 거절한다.
 */

import type { Cue } from './captions';

export interface YouTubeCaptionProvenance {
  kind: 'youtube-auto';
  label: string;
}

export interface YouTubeCaptionResult {
  title: string | null;
  cues: Cue[];
  provenance: YouTubeCaptionProvenance;
}

export class YouTubeCaptionFailure extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'YouTubeCaptionFailure';
    this.status = status;
  }
}

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const MAX_VIDEO_PAGE_BYTES = 4 * 1024 * 1024;
const MAX_CAPTION_BYTES = 2 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 8000;
const MAX_TITLE_LENGTH = 160;
const MAX_TRACK_ATTEMPTS = 2;

const AUTHORED_LABEL = '유튜브 제작 영어 자막';
const AUTO_LABEL = '유튜브 자동 생성 영어 자막';

const MESSAGE_INVALID = '영상 ID가 올바르지 않습니다.';
const MESSAGE_NO_TRACK = '이 영상에서 가져올 수 있는 영어 자막을 찾지 못했습니다.';
const MESSAGE_DENIED = '비공개이거나 로그인이 필요한 영상이라 자막을 가져올 수 없습니다.';
const MESSAGE_UNAVAILABLE = '유튜브 자막을 가져오지 못했습니다. 잠시 후 다시 시도해 주세요.';
/** 로컬 동시·분당 제한과 구분되는, 유튜브 쪽이 돌려준 429 안내. */
const MESSAGE_UPSTREAM_LIMITED = '유튜브가 자막 조회를 제한했습니다. 잠시 후 다시 시도해 주세요.';

function failure(status: number, message: string): YouTubeCaptionFailure {
  return new YouTubeCaptionFailure(status, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isValidYouTubeVideoId(value: unknown): value is string {
  return typeof value === 'string' && VIDEO_ID.test(value);
}

function readLimitedText(
  response: Response,
  maxBytes: number,
  tooLarge: () => YouTubeCaptionFailure,
): Promise<string> {
  return (async () => {
    const declared = response.headers.get('content-length');
    if (declared !== null && Number(declared) > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw tooLarge();
    }

    if (!response.body) {
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength > maxBytes) throw tooLarge();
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
        if (total > maxBytes) throw tooLarge();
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

async function fetchLimitedText(
  url: string,
  maxBytes: number,
  signal: AbortSignal,
): Promise<string> {
  const response = await fetch(url, {
    method: 'GET',
    redirect: 'manual',
    signal,
    credentials: 'omit',
    cache: 'no-store',
  });

  if (response.status === 401 || response.status === 403) {
    throw failure(403, MESSAGE_DENIED);
  }
  // 유튜브가 스스로 제한한 경우에는 다른 트랙으로 재시도하지 않고 원인을 그대로 전한다.
  if (response.status === 429) {
    await response.body?.cancel().catch(() => undefined);
    throw failure(429, MESSAGE_UPSTREAM_LIMITED);
  }
  if (response.status >= 300 && response.status < 400) {
    throw failure(502, MESSAGE_UNAVAILABLE);
  }
  if (!response.ok) {
    throw failure(502, MESSAGE_UNAVAILABLE);
  }

  return readLimitedText(response, maxBytes, () => failure(502, MESSAGE_UNAVAILABLE));
}

/**
 * HTML 안의 `ytInitialPlayerResponse` 객체 리터럴을 문자열 상태를 추적하며 잘라 낸다.
 * 문자열 안의 중괄호·이스케이프는 세지 않는다.
 */
function readBalancedObject(source: string, start: number): string | null {
  if (source[start] !== '{') return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = start; index < source.length; index += 1) {
    const character = source[index];

    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }

    if (character === '"') {
      inString = true;
      continue;
    }

    if (character === '{') {
      depth += 1;
      continue;
    }

    if (character === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
      if (depth < 0) return null;
    }
  }

  return null;
}

function extractPlayerResponse(html: string): Record<string, unknown> | null {
  const marker = /ytInitialPlayerResponse["']?\s*\]?\s*[:=]\s*\{/g;
  let match: RegExpExecArray | null;

  while ((match = marker.exec(html)) !== null) {
    const start = match.index + match[0].length - 1;
    const raw = readBalancedObject(html, start);
    if (!raw) continue;

    try {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed)) return parsed;
    } catch {
      // 다음 후보를 찾는다. 원격 응답 내용은 오류에 담지 않는다.
    }
  }

  return null;
}

function readPlayerResponse(html: string, videoId: string): Record<string, unknown> {
  const payload = extractPlayerResponse(html);
  if (!payload) throw failure(502, MESSAGE_UNAVAILABLE);

  const details = payload.videoDetails;
  if (isRecord(details)) {
    const declaredId = details.videoId;
    if (declaredId !== undefined && declaredId !== videoId) {
      throw failure(502, MESSAGE_UNAVAILABLE);
    }
  }

  const playability = payload.playabilityStatus;
  if (isRecord(playability) && playability.status !== undefined && playability.status !== 'OK') {
    throw failure(403, MESSAGE_DENIED);
  }

  return payload;
}

function readTitle(payload: Record<string, unknown>): string | null {
  const details = payload.videoDetails;
  if (!isRecord(details)) return null;

  const title = details.title;
  if (typeof title !== 'string') return null;

  const trimmed = title.trim();
  if (trimmed.length === 0) return null;

  return trimmed.slice(0, MAX_TITLE_LENGTH);
}

interface CaptionTrack {
  url: string;
  machine: boolean;
}

function readEnglishTracks(payload: Record<string, unknown>): CaptionTrack[] {
  const captions = payload.captions;
  if (!isRecord(captions)) return [];

  const renderer = captions.playerCaptionsTracklistRenderer;
  if (!isRecord(renderer)) return [];

  const rawTracks = renderer.captionTracks;
  if (!Array.isArray(rawTracks)) return [];

  const tracks: CaptionTrack[] = [];

  for (const rawTrack of rawTracks) {
    if (!isRecord(rawTrack)) continue;

    const languageCode = rawTrack.languageCode;
    const baseUrl = rawTrack.baseUrl;
    if (typeof languageCode !== 'string' || typeof baseUrl !== 'string') continue;

    const code = languageCode.toLowerCase();
    if (code !== 'en' && !code.startsWith('en-')) continue;

    tracks.push({ url: baseUrl, machine: rawTrack.kind === 'asr' });
  }

  // 안정 정렬이라 같은 분류 안에서는 페이지에 나온 순서를 지킨다.
  tracks.sort((left, right) => Number(left.machine) - Number(right.machine));
  return tracks;
}

/**
 * 공개된 트랙 주소만 사용한다. 허용 호스트·경로·포트·사용자 정보를 확인하고,
 * 자막 주소에 `v` 가 있으면 요청한 영상 ID 와 같아야 한다.
 */
function safeCaptionUrl(rawUrl: string, videoId: string): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  if (url.port !== '') return null;
  if (url.hostname !== 'www.youtube.com' && url.hostname !== 'youtube.com') return null;
  if (url.pathname !== '/api/timedtext') return null;

  const declaredVideo = url.searchParams.get('v');
  if (declaredVideo !== null && declaredVideo !== videoId) return null;

  url.searchParams.set('fmt', 'json3');
  return url.toString();
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&');
}

function cleanCaptionText(raw: string): string {
  return decodeEntities(raw)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function readCues(payload: unknown): Cue[] | null {
  if (!isRecord(payload)) return null;

  const events = payload.events;
  if (!Array.isArray(events)) return null;

  const collected: { startMs: number; endMs: number; text: string }[] = [];

  for (const rawEvent of events) {
    if (!isRecord(rawEvent)) continue;

    const startMs = rawEvent.tStartMs;
    const durationMs = rawEvent.dDurationMs;
    if (typeof startMs !== 'number' || !Number.isInteger(startMs) || startMs < 0) continue;
    if (typeof durationMs !== 'number' || !Number.isInteger(durationMs) || durationMs <= 0) continue;

    const segments = rawEvent.segs;
    if (!Array.isArray(segments)) continue;

    let rawText = '';
    for (const segment of segments) {
      if (!isRecord(segment)) continue;
      const value = segment.utf8;
      if (typeof value === 'string') rawText += value;
    }

    const text = cleanCaptionText(rawText);
    if (text.length === 0) continue;

    const endMs = startMs + durationMs;
    if (!Number.isInteger(endMs) || endMs <= startMs) continue;

    collected.push({ startMs, endMs, text });
  }

  collected.sort((left, right) => left.startMs - right.startMs);

  const seen = new Set<string>();
  const cues: Cue[] = [];

  for (const item of collected) {
    const key = `${item.startMs}|${item.text}`;
    if (seen.has(key)) continue;
    seen.add(key);

    cues.push({
      id: `cue-${cues.length + 1}`,
      startMs: item.startMs,
      endMs: item.endMs,
      text: item.text,
    });
  }

  return cues;
}

function parseCaptionCues(raw: string): Cue[] | null {
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return null;
  }

  return readCues(payload);
}

export async function loadYouTubeCaptions(videoId: string): Promise<YouTubeCaptionResult> {
  if (!isValidYouTubeVideoId(videoId)) throw failure(400, MESSAGE_INVALID);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const html = await fetchLimitedText(
      `https://www.youtube.com/watch?v=${videoId}`,
      MAX_VIDEO_PAGE_BYTES,
      controller.signal,
    );

    const payload = readPlayerResponse(html, videoId);
    const title = readTitle(payload);
    const tracks = readEnglishTracks(payload);

    if (tracks.length === 0) throw failure(404, MESSAGE_NO_TRACK);

    for (const track of tracks.slice(0, MAX_TRACK_ATTEMPTS)) {
      const requestUrl = safeCaptionUrl(track.url, videoId);
      if (!requestUrl) continue;

      const rawCaptions = await fetchLimitedText(
        requestUrl,
        MAX_CAPTION_BYTES,
        controller.signal,
      );
      if (rawCaptions.trim().length === 0) continue;

      const cues = parseCaptionCues(rawCaptions);
      if (!cues || cues.length === 0) continue;

      return {
        title,
        cues,
        provenance: {
          kind: 'youtube-auto',
          label: track.machine ? AUTO_LABEL : AUTHORED_LABEL,
        },
      };
    }

    throw failure(502, MESSAGE_UNAVAILABLE);
  } catch (error) {
    if (error instanceof YouTubeCaptionFailure) throw error;
    throw failure(502, MESSAGE_UNAVAILABLE);
  } finally {
    clearTimeout(timer);
    // 성공·실패와 무관하게 남은 원격 본문 다운로드를 멈춘다.
    controller.abort();
  }
}

export interface YouTubeCaptionGate {
  tryAcquire(): boolean;
  release(): void;
}

export function createYouTubeCaptionGate(
  options: {
    maxActive?: number;
    maxPerMinute?: number;
    windowMs?: number;
    now?: () => number;
  } = {},
): YouTubeCaptionGate {
  const maxActive = options.maxActive ?? 2;
  const maxPerMinute = options.maxPerMinute ?? 12;
  const windowMs = options.windowMs ?? 60_000;
  const now = options.now ?? Date.now;

  let active = 0;
  const starts: number[] = [];

  return {
    tryAcquire() {
      if (active >= maxActive) return false;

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

/** 단일 프로세스 기준 제한. 서버 인스턴스마다 따로 유지된다. */
export const youtubeCaptionGate = createYouTubeCaptionGate();
