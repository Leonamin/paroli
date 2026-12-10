import { describe, expect, it } from 'vitest';

import type { Segment } from '@/lib/captions';
import { buildReadingBlocks, selectionToWindow } from '@/lib/study-range';

/**
 * 읽기 블록·선택 구간 계약 (docs/plans/paroli-lyrics-reader.md)
 *
 * buildReadingBlocks(segments) -> ReadingBlock[]
 * - 자막 배열 순서를 그대로 따른다.
 * - 다음 구간 앞의 무음이 900ms 이상이면 새 블록을 시작한다.
 * - 블록이 3개 구간을 넘어가려 하거나, 블록 길이가 18초를 넘어가려 하면 새 블록을 시작한다.
 * - 첫 구간 하나가 18초보다 길어도 쪼개지 않는다(블록 하나에 구간 하나).
 * - ReadingBlock = { startId, endId, segmentIds, startMs, endMs }
 *   segmentIds 는 블록에 든 구간 ID 를 순서대로, startMs/endMs 는 첫 구간 시작~마지막 구간 끝.
 *
 * selectionToWindow(segments, { firstId, lastId }) -> { startMs, endMs } | null
 * - firstId 구간 시작부터 lastId 구간 끝까지만 돌려준다.
 * - ID 가 없거나, 배열 순서가 뒤집혔거나, 시간이 유효하지 않으면 null.
 */

const segment = (id: string, startMs: number, endMs: number): Segment => ({
  id,
  cueIds: [`cue-${id}`],
  startMs,
  endMs,
  text: id,
});

describe('buildReadingBlocks', () => {
  it('빈 목록은 빈 블록 목록이다', () => {
    expect(buildReadingBlocks([])).toEqual([]);
  });

  it('900ms 미만 간격은 한 블록으로 잇는다', () => {
    const segments = [
      segment('a', 0, 1000),
      segment('b', 1899, 3000),
      segment('c', 3899, 5000),
    ];

    const blocks = buildReadingBlocks(segments);

    expect(blocks).toHaveLength(1);
    expect(blocks[0].segmentIds).toEqual(['a', 'b', 'c']);
    expect(blocks[0].startId).toBe('a');
    expect(blocks[0].endId).toBe('c');
    expect(blocks[0].startMs).toBe(0);
    expect(blocks[0].endMs).toBe(5000);
  });

  it('900ms 이상 무음이면 새 블록을 시작한다', () => {
    const segments = [
      segment('a', 0, 1000),
      segment('b', 1900, 3000),
    ];

    const blocks = buildReadingBlocks(segments);

    expect(blocks.map((block) => block.segmentIds)).toEqual([['a'], ['b']]);
    expect(blocks.map((block) => block.startId)).toEqual(['a', 'b']);
    expect(blocks.map((block) => block.endId)).toEqual(['a', 'b']);
  });

  it('네 번째 구간부터는 새 블록으로 넘긴다', () => {
    const segments = [
      segment('a', 0, 1000),
      segment('b', 1000, 2000),
      segment('c', 2000, 3000),
      segment('d', 3000, 4000),
      segment('e', 4000, 5000),
    ];

    const blocks = buildReadingBlocks(segments);

    expect(blocks.map((block) => block.segmentIds)).toEqual([
      ['a', 'b', 'c'],
      ['d', 'e'],
    ]);
  });

  it('블록 길이가 18초를 넘어가려 하면 새 블록을 시작한다', () => {
    const segments = [
      segment('a', 0, 9000),
      segment('b', 9000, 17_000),
      segment('c', 17_000, 18_500),
    ];

    const blocks = buildReadingBlocks(segments);

    expect(blocks.map((block) => block.segmentIds)).toEqual([['a', 'b'], ['c']]);
    expect(blocks[0].startMs).toBe(0);
    expect(blocks[0].endMs).toBe(17_000);
    expect(blocks[1].startMs).toBe(17_000);
    expect(blocks[1].endMs).toBe(18_500);
  });

  it('18초를 넘는 단일 구간은 쪼개지 않고 한 블록으로 둔다', () => {
    const segments = [segment('long', 0, 30_000), segment('next', 30_000, 31_000)];

    const blocks = buildReadingBlocks(segments);

    expect(blocks.map((block) => block.segmentIds)).toEqual([['long'], ['next']]);
    expect(blocks[0].startMs).toBe(0);
    expect(blocks[0].endMs).toBe(30_000);
  });
});

describe('selectionToWindow', () => {
  const segments = [
    segment('s1', 0, 2000),
    segment('s2', 2000, 4000),
    segment('s3', 4000, 6000),
    segment('s4', 8000, 9000),
  ];

  it('첫 선택 시작부터 마지막 선택 끝까지만 돌려준다', () => {
    expect(selectionToWindow(segments, { firstId: 's2', lastId: 's3' })).toEqual({
      startMs: 2000,
      endMs: 6000,
    });
  });

  it('한 구간만 고르면 그 구간 창과 같다', () => {
    expect(selectionToWindow(segments, { firstId: 's3', lastId: 's3' })).toEqual({
      startMs: 4000,
      endMs: 6000,
    });
  });

  it('사이에 빈 구간이 있어도 선택 범위를 넓힌다', () => {
    expect(selectionToWindow(segments, { firstId: 's3', lastId: 's4' })).toEqual({
      startMs: 4000,
      endMs: 9000,
    });
  });

  it('없는 ID 는 거절한다', () => {
    expect(selectionToWindow(segments, { firstId: 'nope', lastId: 's3' })).toBeNull();
    expect(selectionToWindow(segments, { firstId: 's1', lastId: 'nope' })).toBeNull();
  });

  it('배열 순서가 뒤집힌 선택은 거절한다', () => {
    expect(selectionToWindow(segments, { firstId: 's3', lastId: 's1' })).toBeNull();
    expect(selectionToWindow(segments, { firstId: 's4', lastId: 's2' })).toBeNull();
  });

  it('시간이 유효하지 않은 구간은 거절한다', () => {
    const broken = [
      segment('ok', 0, 2000),
      segment('nan', Number.NaN, 4000),
      segment('reversed', 6000, 5000),
    ];

    expect(selectionToWindow(broken, { firstId: 'ok', lastId: 'nan' })).toBeNull();
    expect(selectionToWindow(broken, { firstId: 'ok', lastId: 'reversed' })).toBeNull();
    expect(selectionToWindow(broken, { firstId: 'nan', lastId: 'nan' })).toBeNull();
  });

  it('빈 목록은 거절한다', () => {
    expect(selectionToWindow([], { firstId: 's1', lastId: 's1' })).toBeNull();
  });
});
