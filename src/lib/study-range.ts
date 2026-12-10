/**
 * 가사형 읽기 화면의 문단 묶음과 구간 선택 계산.
 *
 * 계약 (docs/plans/paroli-lyrics-reader.md)
 * - `buildReadingBlocks(segments)` 는 자막 순서를 유지한 채 읽기용 문단을 만든다.
 *   다음 구간 앞에 900ms 이상 무음이 있거나, 한 블록이 3개 구간 또는 18초를 넘어가려면
 *   새 블록을 시작한다. 한 구간 자체가 18초를 넘어도 쪼개지 않는다.
 *   이 묶음은 예측한 의미 단락이 아니라 긴 자막을 끊어 읽기 위한 화면 단위다.
 * - `selectionToWindow` 는 선택한 첫 구간의 시작부터 마지막 구간의 끝까지만 돌려준다.
 *   없는 ID, 순서가 뒤집힌 선택, 유효하지 않은 시간은 `null` 로 거절한다.
 * - `expandSelectionToParagraphs` 는 문단 모드에서 같은 `Segment.id` 공간으로 경계를 넓힌다.
 */

import type { Segment } from './captions';

/** 이만큼의 무음이 있으면 다음 구간을 새 문단으로 본다. */
export const READING_BLOCK_GAP_MS = 900;

/** 한 문단이 담을 수 있는 최대 구간 수. */
export const READING_BLOCK_MAX_SEGMENTS = 3;

/** 한 문단이 담을 수 있는 최대 길이. 단일 구간 자체가 길면 쪼개지 않는다. */
export const READING_BLOCK_MAX_MS = 18_000;

export interface ReadingBlock {
  startId: string;
  endId: string;
  segmentIds: string[];
  startMs: number;
  endMs: number;
}

export interface SegmentSelection {
  firstId: string;
  lastId: string;
}

export interface SelectionWindow {
  startMs: number;
  endMs: number;
}

function isUsableTime(startMs: number, endMs: number): boolean {
  return (
    Number.isFinite(startMs) &&
    Number.isFinite(endMs) &&
    startMs >= 0 &&
    endMs > startMs
  );
}

/**
 * 자막 순서 기준으로 읽기용 문단을 만든다.
 * 빈 목록은 빈 배열이며, 블록은 첫/마지막 구간 ID 로 식별한다.
 */
export function buildReadingBlocks(segments: readonly Segment[]): ReadingBlock[] {
  const blocks: ReadingBlock[] = [];
  let current: Segment[] = [];

  function flush(): void {
    if (current.length === 0) return;

    const last = current[current.length - 1];
    blocks.push({
      startId: current[0].id,
      endId: last.id,
      segmentIds: current.map((segment) => segment.id),
      startMs: current[0].startMs,
      endMs: last.endMs,
    });
    current = [];
  }

  for (const segment of segments) {
    if (current.length > 0) {
      const previous = current[current.length - 1];
      const gapMs = segment.startMs - previous.endMs;
      const nextCount = current.length + 1;
      const nextSpanMs = segment.endMs - current[0].startMs;

      if (
        gapMs >= READING_BLOCK_GAP_MS ||
        nextCount > READING_BLOCK_MAX_SEGMENTS ||
        nextSpanMs > READING_BLOCK_MAX_MS
      ) {
        flush();
      }
    }

    current.push(segment);
  }

  flush();
  return blocks;
}

function findIndexById(segments: readonly Segment[], id: string): number {
  return segments.findIndex((segment) => segment.id === id);
}

/**
 * 선택한 첫 구간 시작 ~ 마지막 구간 끝. 화면에서 필요한 시간만 계산한다.
 * 같은 구간을 고르면 그 구간 하나의 창이 된다.
 */
export function selectionToWindow(
  segments: readonly Segment[],
  selection: SegmentSelection,
): SelectionWindow | null {
  const firstIndex = findIndexById(segments, selection.firstId);
  const lastIndex = findIndexById(segments, selection.lastId);

  if (firstIndex === -1 || lastIndex === -1 || firstIndex > lastIndex) return null;

  const first = segments[firstIndex];
  const last = segments[lastIndex];
  if (!isUsableTime(first.startMs, first.endMs)) return null;
  if (!isUsableTime(last.startMs, last.endMs)) return null;

  const startMs = first.startMs;
  const endMs = last.endMs;
  if (!isUsableTime(startMs, endMs)) return null;

  return { startMs, endMs };
}

/**
 * 문단 모드: 선택한 문장을 포함하는 첫 문단의 첫 구간 ~ 마지막 문단의 마지막 구간.
 * 문단 계산은 `buildReadingBlocks` 와 같은 규칙을 쓴다.
 */
export function expandSelectionToParagraphs(
  segments: readonly Segment[],
  selection: SegmentSelection,
): SegmentSelection | null {
  const firstIndex = findIndexById(segments, selection.firstId);
  const lastIndex = findIndexById(segments, selection.lastId);

  if (firstIndex === -1 || lastIndex === -1 || firstIndex > lastIndex) return null;

  const blocks = buildReadingBlocks(segments);
  let firstBlockIndex = -1;
  let lastBlockIndex = -1;

  for (let index = 0; index < blocks.length; index += 1) {
    if (firstBlockIndex === -1 && blocks[index].segmentIds.includes(selection.firstId)) {
      firstBlockIndex = index;
    }
    if (blocks[index].segmentIds.includes(selection.lastId)) {
      lastBlockIndex = index;
    }
  }

  if (firstBlockIndex === -1 || lastBlockIndex === -1 || firstBlockIndex > lastBlockIndex) {
    return null;
  }

  const firstBlock = blocks[firstBlockIndex];
  const lastBlock = blocks[lastBlockIndex];

  return {
    firstId: firstBlock.segmentIds[0],
    lastId: lastBlock.segmentIds[lastBlock.segmentIds.length - 1],
  };
}
