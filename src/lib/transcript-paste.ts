/**
 * 붙여넣은 스크립트 파서.
 *
 * 계약 (docs/plans/paroli-caption-modes.md)
 * - `parsePastedTranscript(text) -> Cue[]`
 * - `m:ss` / `mm:ss` / `h:mm:ss` 가 단독 행이거나 공백 뒤 문장이 붙은 행을 인식한다.
 *   뒤따르는 한 줄 또는 여러 줄은 다음 시간표시 전까지 합친다.
 * - BOM, CRLF, 첫 타임스탬프 앞의 머리말과 빈 줄은 무시한다.
 * - 초는 00~59, 시가 있을 때 분은 00~59 이고 총 시각은 안전한 정수여야 한다.
 * - 빈 입력·유효 블록 없음·텍스트 없는 타임스탬프·중복/역순 시각·2 MiB 초과는 Error.
 * - 종료는 min(다음 시작, 현재 시작+8초)로 추정하고 마지막 큐는 시작+4초로 잡는다.
 *   원본에 종료 시각이 없으므로 UI 에서 추정값임을 알린다.
 * - 큐 ID 는 입력 순번(`cue-1`)으로 결정한다.
 * - 문장은 문자열로만 다루고 HTML 로 해석하지 않는다.
 */

import { MAX_CAPTION_BYTES, type Cue } from './captions';

const HOURS_TIMESTAMP = /^(\d{1,3}):(\d{2}):(\d{2})(?:[ \t]+(.*))?$/;
const MINUTES_TIMESTAMP = /^(\d{1,2}):(\d{2})(?:[ \t]+(.*))?$/;

/** 다음 시간표시가 8초보다 멀면 큐 종료를 시작+8초로 자른다. */
const MAX_ESTIMATED_CUE_MS = 8_000;
/** 마지막 큐는 다음 시작이 없어 시작+4초로 추정한다. */
const LAST_CUE_MS = 4_000;

const MESSAGE_TOO_LARGE = '붙여넣은 스크립트가 2 MiB 를 넘습니다. 더 작은 내용을 붙여넣어 주세요.';
const MESSAGE_EMPTY = '붙여넣은 스크립트가 비어 있습니다. 시간 표시와 자막 문장을 함께 붙여넣어 주세요.';
const MESSAGE_NO_BLOCK =
  '시간 표시가 있는 자막을 찾지 못했습니다. "0:00"처럼 시작 시각이 있는 스크립트를 붙여넣어 주세요.';
const MESSAGE_MISSING_TEXT =
  '타임스탬프 뒤에 자막 문장이 없습니다. 시간표시 다음 줄에 문장을 넣어 주세요.';
const MESSAGE_DUPLICATE_OR_REVERSED =
  '시간 표시가 중복되거나 뒤로 갑니다. 시작 시각이 앞으로만 늘어나게 정리해 주세요.';
const MESSAGE_INVALID_TIMESTAMP =
  '시간 표기를 읽지 못했습니다. 초는 00~59, 시가 있을 때 분은 00~59로 적어 주세요.';

interface ParsedTimestamp {
  startMs: number;
  inlineText: string;
}

function readTimestampLine(line: string): ParsedTimestamp | null {
  const trimmed = line.trim();

  const hoursMatch = HOURS_TIMESTAMP.exec(trimmed);
  if (hoursMatch) {
    const hours = Number(hoursMatch[1]);
    const minutes = Number(hoursMatch[2]);
    const seconds = Number(hoursMatch[3]);

    if (minutes > 59 || seconds > 59) throw new Error(MESSAGE_INVALID_TIMESTAMP);

    const startMs = ((hours * 60 + minutes) * 60 + seconds) * 1000;
    if (!Number.isSafeInteger(startMs)) throw new Error(MESSAGE_INVALID_TIMESTAMP);

    return { startMs, inlineText: (hoursMatch[4] ?? '').trim() };
  }

  const minutesMatch = MINUTES_TIMESTAMP.exec(trimmed);
  if (minutesMatch) {
    const minutes = Number(minutesMatch[1]);
    const seconds = Number(minutesMatch[2]);

    if (seconds > 59) throw new Error(MESSAGE_INVALID_TIMESTAMP);

    const startMs = (minutes * 60 + seconds) * 1000;
    if (!Number.isSafeInteger(startMs)) throw new Error(MESSAGE_INVALID_TIMESTAMP);

    return { startMs, inlineText: (minutesMatch[3] ?? '').trim() };
  }

  return null;
}

function joinText(lines: string[]): string {
  return lines
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parsePastedTranscript(text: string): Cue[] {
  if (typeof text !== 'string') {
    throw new Error('붙여넣은 스크립트를 문자열로 읽지 못했습니다.');
  }

  const byteLength = new TextEncoder().encode(text).byteLength;
  if (byteLength > MAX_CAPTION_BYTES) throw new Error(MESSAGE_TOO_LARGE);

  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (normalized.trim().length === 0) throw new Error(MESSAGE_EMPTY);

  const collected: { startMs: number; text: string }[] = [];
  let pending: { startMs: number; lines: string[] } | null = null;

  const finishPending = () => {
    if (!pending) return;

    const value = joinText(pending.lines);
    if (value.length === 0) throw new Error(MESSAGE_MISSING_TEXT);

    collected.push({ startMs: pending.startMs, text: value });
    pending = null;
  };

  for (const line of normalized.split('\n')) {
    const timestamp = readTimestampLine(line);

    if (!timestamp) {
      // 첫 타임스탬프 앞의 머리말과 빈 줄은 버린다.
      if (pending) pending.lines.push(line);
      continue;
    }

    finishPending();

    const previous = collected[collected.length - 1];
    if (previous && timestamp.startMs <= previous.startMs) {
      throw new Error(MESSAGE_DUPLICATE_OR_REVERSED);
    }

    pending = {
      startMs: timestamp.startMs,
      lines: timestamp.inlineText.length > 0 ? [timestamp.inlineText] : [],
    };
  }

  finishPending();

  if (collected.length === 0) throw new Error(MESSAGE_NO_BLOCK);

  return collected.map((item, index) => {
    const next = collected[index + 1];
    const endMs = next
      ? Math.min(next.startMs, item.startMs + MAX_ESTIMATED_CUE_MS)
      : item.startMs + LAST_CUE_MS;

    return {
      id: `cue-${index + 1}`,
      startMs: item.startMs,
      endMs,
      text: item.text,
    };
  });
}
