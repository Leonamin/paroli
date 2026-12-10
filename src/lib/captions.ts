/**
 * SRT / WebVTT 자막 파서와 학습 구간 병합기.
 *
 * 계약 (docs/plans/paroli-mvp.md — 착수 검토에서 고정한 계약)
 * - parseCaptions(text, format) -> { cues, warnings }
 *   Cue = { id, startMs, endMs, text }
 * - 형식 불일치, 유효 큐 없음, 2 MiB(UTF-8 바이트) 초과는 Error 를 던진다.
 * - VTT 는 `WEBVTT` 헤더를 요구하고 SRT 는 그 헤더를 거부한다.
 * - 큐 ID 는 파일 내 입력 순번(`cue-<n>`)으로 결정해 정렬·재파싱 시 바뀌지 않는다.
 * - toSegments(cues) 는 원본 큐 경계를 유지한 채 학습 구간을 만든다.
 *   구간 ID 는 첫 큐 ID 로 결정한다(`seg-<첫 큐 ID>`).
 */

export type CaptionFormat = 'srt' | 'vtt';

export interface Cue {
  id: string;
  startMs: number;
  endMs: number;
  text: string;
}

export interface Segment {
  id: string;
  cueIds: string[];
  startMs: number;
  endMs: number;
  text: string;
}

export interface ParseResult {
  cues: Cue[];
  warnings: string[];
}

/** 자막 파일 최대 크기. 파일 입력에서도 `File.size` 로 미리 확인한다. */
export const MAX_CAPTION_BYTES = 2 * 1024 * 1024;

/** 구간 병합 시 허용하는 큐 사이의 최대 틈. 이 값을 넘으면 새 구간을 시작한다. */
export const MAX_SEGMENT_GAP_MS = 500;

/** 병합 결과 구간의 최대 길이. 단일 큐가 이보다 길면 쪼개지 않고 그대로 둔다. */
export const MAX_SEGMENT_MS = 12_000;

const TIMESTAMP = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/;
const VTT_META_BLOCK = /^(NOTE|STYLE|REGION)\b/;
const VTT_HEADER = /^WEBVTT(?:[ \t].*)?$/;
const HTML_TAG = /<[^>]*>/g;
const ASS_TAG = /\{\\[^}]*\}/g;
const SENTENCE_END = /[.!?…。？！]["'”’)\]]*$/;

function parseTimestamp(raw: string): number | null {
  const match = TIMESTAMP.exec(raw.trim());
  if (!match) return null;

  const [, rawHours, rawMinutes, rawSeconds, fraction] = match;
  const hours = Number(rawHours ?? '0');
  const minutes = Number(rawMinutes);
  const seconds = Number(rawSeconds);
  const millis = Number(fraction.padEnd(3, '0'));

  if (minutes > 59 || seconds > 59) return null;

  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis;
}

function decodeEntities(value: string): string {
  const codePoint = (code: number, fallback: string): string => {
    try {
      return Number.isInteger(code) ? String.fromCodePoint(code) : fallback;
    } catch {
      return fallback;
    }
  };

  return value
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&#(\d+);/g, (match, code: string) => codePoint(Number(code), match))
    .replace(/&#x([0-9a-f]+);/gi, (match, code: string) => codePoint(parseInt(code, 16), match))
    .replace(/&amp;/g, '&');
}

/**
 * 표시용 태그를 제거하고 한 줄로 정리한다.
 * 원시 HTML 을 렌더링하지 않기 위해 태그는 남기지 않고, 남은 문자는 평문으로 다룬다.
 */
function cleanCueText(raw: string): string {
  const withoutMarkup = raw.replace(HTML_TAG, '').replace(ASS_TAG, '');

  return decodeEntities(withoutMarkup)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseCaptions(text: string, format: CaptionFormat): ParseResult {
  if (typeof text !== 'string') {
    throw new Error('자막 내용을 문자열로 읽지 못했습니다.');
  }

  const byteLength = new TextEncoder().encode(text).byteLength;
  if (byteLength > MAX_CAPTION_BYTES) {
    throw new Error('자막 파일이 2 MiB 를 넘습니다. 더 작은 파일을 선택해 주세요.');
  }

  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const firstLine = normalized.trimStart().split('\n', 1)[0] ?? '';

  if (format === 'vtt') {
    if (!VTT_HEADER.test(firstLine)) {
      throw new Error('WebVTT 파일의 첫 줄에 WEBVTT 헤더가 없습니다.');
    }
  } else if (format === 'srt' && firstLine.trimStart().startsWith('WEBVTT')) {
    throw new Error('WebVTT 파일을 SRT 로 읽을 수 없습니다. 형식을 확인해 주세요.');
  }

  const cues: Cue[] = [];
  const warnings: string[] = [];
  let cueNumber = 0;

  for (const block of normalized.split(/\n{2,}/)) {
    const lines = block.split('\n').filter((line) => line.trim().length > 0);
    if (lines.length === 0) continue;

    const firstBlockLine = lines[0].trim();
    if (firstBlockLine.startsWith('WEBVTT')) continue;
    if (format === 'vtt' && VTT_META_BLOCK.test(firstBlockLine)) continue;

    const timingIndex = lines.findIndex((line) => line.includes('-->'));
    if (timingIndex === -1) {
      warnings.push('시간 표기가 없는 자막 블록을 건너뛰었습니다.');
      continue;
    }

    cueNumber += 1;

    const timingLine = lines[timingIndex];
    const [rawStart, rawRest = ''] = timingLine.split('-->');
    const rawEnd = rawRest.trim().split(/\s+/)[0] ?? '';
    const startMs = parseTimestamp(rawStart);
    const endMs = parseTimestamp(rawEnd);

    if (startMs === null || endMs === null || endMs <= startMs) {
      warnings.push(`${cueNumber}번째 큐의 시간 표기를 읽지 못해 건너뛰었습니다.`);
      continue;
    }

    const cueText = cleanCueText(lines.slice(timingIndex + 1).join('\n'));
    if (cueText.length === 0) {
      warnings.push(`${cueNumber}번째 큐의 문구가 비어 있어 건너뛰었습니다.`);
      continue;
    }

    cues.push({ id: `cue-${cueNumber}`, startMs, endMs, text: cueText });
  }

  if (cues.length === 0) {
    throw new Error('읽을 수 있는 자막 큐가 없습니다. 자막 파일을 확인해 주세요.');
  }

  // 시작 시간 순으로 정렬하되, 같은 시작 시간은 파일에 나온 순서를 지킨다.
  const ordered = cues.map((cue, order) => ({ cue, order }));
  ordered.sort((left, right) => left.cue.startMs - right.cue.startMs || left.order - right.order);

  return { cues: ordered.map(({ cue }) => cue), warnings };
}

function endsSentence(text: string): boolean {
  return SENTENCE_END.test(text.trim());
}

interface SegmentBuilder {
  firstCue: Cue;
  cues: Cue[];
  texts: string[];
}

function finishSegment(builder: SegmentBuilder): Segment {
  const lastCue = builder.cues[builder.cues.length - 1];

  return {
    id: `seg-${builder.firstCue.id}`,
    cueIds: builder.cues.map((cue) => cue.id),
    startMs: builder.firstCue.startMs,
    endMs: lastCue.endMs,
    text: builder.texts.join(' '),
  };
}

/**
 * 연속 큐를 문장부호까지 병합해 학습 구간을 만든다.
 * 틈이 500ms 를 넘거나, 병합 결과가 12초를 넘거나, 앞 큐가 문장을 끝냈으면 새 구간을 시작한다.
 * 큐 내부는 쪼개거나 시간을 보간하지 않는다.
 */
export function toSegments(cues: Cue[]): Segment[] {
  const segments: Segment[] = [];
  let current: SegmentBuilder | null = null;

  for (const cue of cues) {
    if (!current) {
      current = { firstCue: cue, cues: [cue], texts: [cue.text] };
      continue;
    }

    const previousCue = current.cues[current.cues.length - 1];
    const gapMs = cue.startMs - previousCue.endMs;
    const mergedLengthMs = cue.endMs - current.firstCue.startMs;
    const startsNewSegment =
      gapMs > MAX_SEGMENT_GAP_MS ||
      mergedLengthMs > MAX_SEGMENT_MS ||
      endsSentence(previousCue.text);

    if (startsNewSegment) {
      segments.push(finishSegment(current));
      current = { firstCue: cue, cues: [cue], texts: [cue.text] };
      continue;
    }

    current.cues.push(cue);
    current.texts.push(cue.text);
  }

  if (current) segments.push(finishSegment(current));

  return segments;
}
