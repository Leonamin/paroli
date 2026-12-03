import { describe, expect, it } from 'vitest';

import { activeSegment } from '@/lib/playback';

/**
 * 재생 계약
 * activeSegment(segments, timeMs, offsetMs) -> Segment | null
 * - [start + offset, end + offset) 구간으로 판정한다.
 * - 여러 구간이 겹치면 시작이 가장 늦은 구간, 시작이 같으면 배열 순서가 앞선 구간.
 * - 어떤 구간에도 속하지 않으면 null.
 */
const segment = (id: string, startMs: number, endMs: number) => ({
  id,
  cueIds: [`cue-${id}`],
  startMs,
  endMs,
  text: id,
});

const segments = [
  segment('s1', 0, 1000),
  segment('s2', 1000, 2000),
  segment('s3', 3000, 4000),
];

describe('activeSegment', () => {
  it('구간 안의 시간이면 그 구간을 고른다', () => {
    expect(activeSegment(segments, 1500, 0)?.id).toBe('s2');
  });

  it('시작은 포함하고 끝은 포함하지 않는다', () => {
    expect(activeSegment(segments, 1000, 0)?.id).toBe('s2');
    expect(activeSegment(segments, 2000, 0)).toBeNull();
  });

  it('구간 사이의 공백에서는 현재 자막이 없다', () => {
    expect(activeSegment(segments, 2500, 0)).toBeNull();
  });

  it('겹치면 시작이 가장 늦은 구간을 고른다', () => {
    const overlapping = [segment('wide', 0, 5000), segment('narrow', 1200, 1800)];

    expect(activeSegment(overlapping, 1500, 0)?.id).toBe('narrow');
    expect(activeSegment(overlapping, 3000, 0)?.id).toBe('wide');
  });

  it('시작이 같으면 배열에서 앞선 구간을 고른다', () => {
    const tied = [segment('first', 500, 1500), segment('second', 500, 1200)];

    expect(activeSegment(tied, 800, 0)?.id).toBe('first');
  });

  it('보정값을 더한 위치로 판정한다', () => {
    expect(activeSegment(segments, 500, 1000)?.id).toBe('s2');
    expect(activeSegment(segments, 1500, -1000)?.id).toBe('s1');
    expect(activeSegment(segments, 500, -5000)).toBeNull();
  });

  it('빈 목록에서는 null 이다', () => {
    expect(activeSegment([], 1000, 0)).toBeNull();
  });
});
