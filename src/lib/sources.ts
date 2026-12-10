/**
 * 영상·자막 출처 식별과 자막 로딩.
 *
 * 계약 (docs/plans/paroli-mvp.md)
 * - parseYouTubeUrl(url) -> videoId | null
 *   HTTPS + 호스트 정확 일치(youtube.com, www.youtube.com, m.youtube.com, youtu.be).
 *   /watch?v=, /shorts/<id>, youtu.be/<id> 만 허용한다.
 * - MediaSource.youtube(videoId) / MediaSource.local({ name, size, lastModified })
 *   영상 종류와 자막 출처는 따로 보관한다.
 * - TranscriptProvider.load(input) -> ok | missing | unauthorized | invalid | unavailable
 *   P0 는 사용자가 준 파일과 자체 제작 샘플만 실제로 읽는다.
 */

import { MAX_CAPTION_BYTES, parseCaptions, type CaptionFormat, type Cue } from './captions';

export interface FileIdentity {
  name: string;
  size: number;
  lastModified: number;
}

export type MediaSource =
  | { kind: 'youtube'; videoId: string }
  | { kind: 'local'; fileIdentity: FileIdentity };

export const MediaSource = {
  youtube(videoId: string): MediaSource {
    return { kind: 'youtube', videoId };
  },
  local(fileIdentity: FileIdentity): MediaSource {
    return {
      kind: 'local',
      fileIdentity: {
        name: fileIdentity.name,
        size: fileIdentity.size,
        lastModified: fileIdentity.lastModified,
      },
    };
  },
};

/** 어떤 자막을 어디서 가져왔는지 구분한다. 자동 취득 결과를 섞지 않기 위한 값이다. */
export interface CaptionSource {
  kind: 'sample' | 'user-file' | 'user-paste' | 'youtube-auto';
  label: string;
}

const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com']);
const SHORT_HOST = 'youtu.be';
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

export function parseYouTubeUrl(input: string): string | null {
  if (typeof input !== 'string') return null;

  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }

  if (url.protocol !== 'https:') return null;

  const host = url.hostname.toLowerCase();
  const pathname = url.pathname.replace(/\/+$/, '');

  if (host === SHORT_HOST) {
    const videoId = pathname.replace(/^\//, '');
    return VIDEO_ID.test(videoId) ? videoId : null;
  }

  if (!YOUTUBE_HOSTS.has(host)) return null;

  if (pathname === '/watch') {
    const videoId = url.searchParams.get('v') ?? '';
    return VIDEO_ID.test(videoId) ? videoId : null;
  }

  const shorts = /^\/shorts\/([^/]+)$/.exec(pathname);
  if (shorts && VIDEO_ID.test(shorts[1])) return shorts[1];

  return null;
}

export type TranscriptResult =
  | { status: 'ok'; cues: Cue[]; warnings: string[]; provenance: CaptionSource }
  | { status: 'missing'; message: string }
  | { status: 'unauthorized'; message: string }
  | { status: 'invalid'; message: string }
  | { status: 'unavailable'; message: string };

export type TranscriptInput =
  | { kind: 'user-file'; text: string; format: CaptionFormat; label: string }
  | { kind: 'sample'; text: string; format: CaptionFormat };

export interface TranscriptProvider {
  load(input: TranscriptInput): TranscriptResult;
}

export const SAMPLE_CAPTION_SOURCE: CaptionSource = {
  kind: 'sample',
  label: '자체 제작 샘플',
};

export const PASTE_CAPTION_SOURCE: CaptionSource = {
  kind: 'user-paste',
  label: '붙여넣은 스크립트',
};

export const transcriptProvider: TranscriptProvider = {
  load(input) {
    try {
      const { cues, warnings } = parseCaptions(input.text, input.format);
      const provenance: CaptionSource =
        input.kind === 'sample'
          ? SAMPLE_CAPTION_SOURCE
          : { kind: 'user-file', label: input.label };

      return { status: 'ok', cues, warnings, provenance };
    } catch (error) {
      return {
        status: 'invalid',
        message: error instanceof Error ? error.message : '자막을 읽지 못했습니다.',
      };
    }
  },
};

/** 파일 이름으로 자막 형식을 고른다. 지원하지 않는 확장자는 null. */
export function captionFormatFromFileName(name: string): CaptionFormat | null {
  const lower = name.toLowerCase();
  if (lower.endsWith('.vtt')) return 'vtt';
  if (lower.endsWith('.srt')) return 'srt';
  return null;
}

/** 파일 입력에서 파서를 부르기 전에 크기를 확인한다. */
export function isCaptionFileTooLarge(size: number): boolean {
  return size > MAX_CAPTION_BYTES;
}
