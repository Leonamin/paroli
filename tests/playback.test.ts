import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  activeSegment,
  displaySegment,
  createPlaybackEngine,
  type PlayerAdapter,
  type PlayerSnapshot,
} from '@/lib/playback';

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

/**
 * 구간 반복 계약 (docs/plans/paroli-lyrics-reader.md)
 *
 * enableRangeRepeat({ id, startMs, endMs }) -> Promise<void>
 * - 사용자가 확정한 범위를 잠그고 시작 위치로 이동한 뒤 재생한다.
 * - 보정값은 기존 segmentWindow 와 같은 방향으로 한 번만 적용한다(시작·끝 모두 -offset).
 * - 영상 길이를 알면 양쪽을 영상 범위로 제한하고, 길이가 0 이면 재생을 거절한다.
 * - 범위 끝에 도달하면 시작으로 한 번 이동한다. 일시정지·탐색 중에는 이동하지 않는다.
 * - 범위 밖으로 이동하거나 다른 구간을 고르면 해제한다. 범위 안 이동은 유지한다.
 * - 기존 enableRepeat(segment) 도 같은 내부 경로를 쓴다.
 */
function createAdapter(options: { timeMs?: number; durationMs?: number } = {}) {
  let timeMs = options.timeMs ?? 0;
  let durationMs = options.durationMs ?? 60_000;
  let paused = true;
  const seeks: number[] = [];
  let playCalls = 0;
  let listener: ((snapshot: PlayerSnapshot) => void) | null = null;

  const snapshot = (): PlayerSnapshot => ({
    timeMs,
    durationMs,
    paused,
    rate: 1,
    status: 'ready',
    error: null,
  });

  const adapter: PlayerAdapter = {
    async play() {
      playCalls += 1;
      paused = false;
      listener?.(snapshot());
    },
    pause() {
      paused = true;
      listener?.(snapshot());
    },
    async seek(target: number) {
      timeMs = target;
      seeks.push(target);
      listener?.(snapshot());
    },
    currentTimeMs: () => timeMs,
    durationMs: () => durationMs,
    availableRates: () => [1],
    setRate() {},
    subscribe(next) {
      listener = next;
      next(snapshot());
      return () => {
        listener = null;
      };
    },
    dispose() {},
  };

  return {
    adapter,
    seeks,
    playCalls: () => playCalls,
    setTime(next: number) {
      timeMs = next;
      listener?.(snapshot());
    },
    isPaused: () => paused,
  };
}

describe('구간 반복', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('확정하면 범위 시작으로 이동하고 재생을 요청한다', async () => {
    const device = createAdapter();
    const engine = createPlaybackEngine(device.adapter, { pollIntervalMs: 50 });

    await engine.enableRangeRepeat({ id: 'range-1', startMs: 5000, endMs: 7000 });

    expect(device.seeks).toEqual([5000]);
    expect(device.playCalls()).toBe(1);
    expect(engine.getRepeatSegmentId()).toBe('range-1');

    engine.dispose();
  });

  it('범위 끝에 닿으면 시작으로 되돌린다', async () => {
    const device = createAdapter();
    const engine = createPlaybackEngine(device.adapter, { pollIntervalMs: 50 });

    await engine.enableRangeRepeat({ id: 'range-1', startMs: 5000, endMs: 7000 });
    device.setTime(7000);
    await vi.advanceTimersByTimeAsync(60);

    expect(device.seeks).toEqual([5000, 5000]);

    engine.dispose();
  });

  it('보정값을 시작과 끝에 같은 방향으로 한 번만 적용한다', async () => {
    const device = createAdapter();
    const engine = createPlaybackEngine(device.adapter, { pollIntervalMs: 50 });

    engine.setOffsetMs(1000);
    await engine.enableRangeRepeat({ id: 'range-1', startMs: 5000, endMs: 7000 });

    expect(device.seeks).toEqual([4000]);

    device.setTime(6000);
    await vi.advanceTimersByTimeAsync(60);
    expect(device.seeks).toEqual([4000, 4000]);

    device.setTime(5999);
    await vi.advanceTimersByTimeAsync(60);
    expect(device.seeks).toEqual([4000, 4000]);

    engine.dispose();
  });

  it('영상 길이를 알면 범위를 영상 안으로 제한한다', async () => {
    const device = createAdapter({ durationMs: 6000 });
    const engine = createPlaybackEngine(device.adapter, { pollIntervalMs: 50 });

    await engine.enableRangeRepeat({ id: 'range-1', startMs: 5000, endMs: 7000 });
    expect(device.seeks).toEqual([5000]);

    device.setTime(6000);
    await vi.advanceTimersByTimeAsync(60);
    expect(device.seeks).toEqual([5000, 5000]);

    engine.dispose();
  });

  it('영상 길이가 0 이면 반복 재생을 거절한다', async () => {
    const device = createAdapter({ durationMs: 0 });
    const engine = createPlaybackEngine(device.adapter, { pollIntervalMs: 50 });

    await expect(
      engine.enableRangeRepeat({ id: 'range-1', startMs: 1000, endMs: 2000 }),
    ).rejects.toThrow();

    expect(device.playCalls()).toBe(0);
    expect(engine.getRepeatSegmentId()).toBeNull();

    engine.dispose();
  });

  it('일시정지 중에는 끝을 지나도 새로 이동하지 않는다', async () => {
    const device = createAdapter();
    const engine = createPlaybackEngine(device.adapter, { pollIntervalMs: 50 });

    await engine.enableRangeRepeat({ id: 'range-1', startMs: 5000, endMs: 7000 });
    engine.pause();
    expect(device.isPaused()).toBe(true);

    device.setTime(7500);
    await vi.advanceTimersByTimeAsync(120);

    expect(device.seeks).toEqual([5000]);

    engine.dispose();
  });

  it('범위 밖으로 이동하면 해제하고, 범위 안 이동은 유지한다', async () => {
    const device = createAdapter();
    const engine = createPlaybackEngine(device.adapter, { pollIntervalMs: 50 });

    await engine.enableRangeRepeat({ id: 'range-1', startMs: 5000, endMs: 7000 });

    await engine.seekTo(6000);
    expect(engine.getRepeatSegmentId()).toBe('range-1');

    await engine.seekTo(8000);
    expect(engine.getRepeatSegmentId()).toBeNull();

    engine.dispose();
  });

  it('다른 구간을 고르면 해제하고 같은 구간이면 유지한다', async () => {
    const device = createAdapter();
    const engine = createPlaybackEngine(device.adapter, { pollIntervalMs: 50 });
    const same = segment('same', 5000, 7000);
    const other = segment('other', 9000, 10_000);

    await engine.enableRangeRepeat({ id: 'same', startMs: same.startMs, endMs: same.endMs });

    await engine.seekToSegment(same);
    expect(engine.getRepeatSegmentId()).toBe('same');

    await engine.seekToSegment(other);
    expect(engine.getRepeatSegmentId()).toBeNull();

    engine.dispose();
  });

  it('기존 문장 반복도 같은 경로로 동작한다', async () => {
    const device = createAdapter();
    const engine = createPlaybackEngine(device.adapter, { pollIntervalMs: 50 });
    const first = segment('s1', 0, 4000);

    await engine.enableRepeat(first);

    expect(device.seeks).toEqual([0]);
    expect(device.playCalls()).toBe(1);
    expect(engine.getRepeatSegmentId()).toBe('s1');

    await engine.enableRangeRepeat({ id: 'range-1', startMs: 5000, endMs: 7000 });
    expect(engine.getRepeatSegmentId()).toBe('range-1');

    engine.disableRepeat();
    expect(engine.getRepeatSegmentId()).toBeNull();

    engine.dispose();
  });

  it('playClip 은 구간 시작에서 재생해 끝 지점에서 자동으로 일시정지한다', async () => {
    const device = createAdapter();
    const engine = createPlaybackEngine(device.adapter, { pollIntervalMs: 50 });

    await engine.playClip({ startMs: 1000, endMs: 3000 });
    expect(device.seeks).toEqual([1000]);
    expect(device.isPaused()).toBe(false);

    device.setTime(2500);
    await vi.advanceTimersByTimeAsync(60);
    expect(device.isPaused()).toBe(false);

    device.setTime(3000);
    await vi.advanceTimersByTimeAsync(60);
    expect(device.isPaused()).toBe(true);

    engine.dispose();
  });
});

describe('연속 탐색', () => {
  it('이동이 끝나기 전에 다른 문장을 고르면 마지막으로 고른 위치에 도착한다', async () => {
    const device = createAdapter();
    let release: (() => void) | null = null;
    const originalSeek = device.adapter.seek;
    device.adapter.seek = async (target: number) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      await originalSeek(target);
    };
    const engine = createPlaybackEngine(device.adapter, { pollIntervalMs: 50 });

    const first = engine.seekTo(5000);
    const second = engine.seekTo(9000);
    const third = engine.seekTo(12_000);

    while (device.seeks.at(-1) !== 12_000) {
      await Promise.resolve();
      if (release) {
        const next: () => void = release;
        release = null;
        next();
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await Promise.all([first, second, third]);

    expect(device.seeks).toEqual([5000, 12_000]);
    expect(device.adapter.currentTimeMs()).toBe(12_000);

    engine.dispose();
  });
});

describe('displaySegment', () => {
  const segments = [segment('a', 0, 2000), segment('b', 3000, 5000)];

  it('구간 사이와 마지막 뒤에서는 바로 앞 구간을 유지한다', () => {
    expect(displaySegment(segments, 1000, 0)?.id).toBe('a');
    expect(displaySegment(segments, 2500, 0)?.id).toBe('a');
    expect(displaySegment(segments, 9000, 0)?.id).toBe('b');
  });

  it('첫 구간 전에는 없다', () => {
    expect(displaySegment([segment('late', 1000, 2000)], 500, 0)).toBeNull();
  });
});
