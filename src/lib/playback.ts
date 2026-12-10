/**
 * 재생 시계·구간 판정·반복 제어.
 *
 * 계약 (docs/plans/paroli-mvp.md)
 * - PlayerAdapter 는 play/pause/seek/currentTimeMs/durationMs/availableRates/setRate/구독/dispose.
 *   IFrame 과 <video> 의 시계를 밀리초 하나로 맞춘다.
 * - activeSegment(segments, timeMs, offsetMs) 는 [start+offset, end+offset) 로 판정하고,
 *   겹치면 시작이 가장 늦은 구간(동률은 파일 순)을 고른다. 공백에서는 null.
 * - 보정은 ±10초, 100ms 단위. `timeMs + offsetMs` 가 구간에 드는지로 판정하므로
 *   양수 보정은 자막을 앞당긴다. 이동 위치는 영상 유효 범위로 제한.
 * - 반복은 선택 구간을 잠그고 종료 지점에서 시작으로 한 번만 이동한다.
 *   앱에서 구간을 바꾸거나, 사용자가 반복 범위를 벗어나 탐색하거나, 닫으면 해제한다.
 * - 진행 중에는 실제 시계를 최대 100ms 간격으로 읽고, 탐색 완료 전 중복 탐색을 막는다.
 */

import type { Segment } from './captions';

export type PlayerStatus = 'loading' | 'ready' | 'playing' | 'paused' | 'ended' | 'error';

export interface PlayerSnapshot {
  timeMs: number;
  durationMs: number;
  paused: boolean;
  rate: number;
  status: PlayerStatus;
  error: string | null;
}

export interface PlayerAdapter {
  play(): Promise<void>;
  pause(): void;
  seek(ms: number): Promise<void>;
  currentTimeMs(): number;
  durationMs(): number;
  availableRates(): number[];
  setRate(rate: number): void;
  /** 구독 즉시 현재 상태로 한 번 호출한 뒤, 상태가 바뀔 때마다 호출한다. */
  subscribe(listener: (snapshot: PlayerSnapshot) => void): () => void;
  dispose(): void;
}

export type RepeatReleaseReason = 'segment-change' | 'seek-outside' | 'dispose';

/** 화면에서 확정한 문장/문단 반복 범위. 자막 시계(보정 전) 기준이다. */
export interface RepeatRange {
  id: string;
  startMs: number;
  endMs: number;
}

export interface PlaybackState extends PlayerSnapshot {
  offsetMs: number;
  repeatSegmentId: string | null;
  repeatRange: RepeatRange | null;
}

export interface PlaybackEngineOptions {
  pollIntervalMs?: number;
  onRepeatReleased?: (reason: RepeatReleaseReason) => void;
}

export interface PlaybackEngine {
  getState(): PlaybackState;
  subscribe(listener: (state: PlaybackState) => void): () => void;
  play(): Promise<void>;
  pause(): void;
  /** 사용자가 고른 위치로 이동한다. 반복 범위를 벗어나면 반복을 해제한다. */
  seekTo(timeMs: number): Promise<void>;
  /** 앱에서 구간을 고를 때 사용한다. 다른 구간을 고르면 반복을 해제한다. */
  seekToSegment(segment: Segment): Promise<void>;
  setRate(rate: number): boolean;
  getOffsetMs(): number;
  setOffsetMs(offsetMs: number): void;
  /** 사용자 동작에서 호출한다. 시작 지점으로 이동한 뒤 재생을 요청한다. */
  enableRepeat(segment: Segment): Promise<void>;
  /**
   * 확정한 문장/문단 범위를 반복한다. 시작 지점으로 이동한 뒤 재생을 요청한다.
   * 유효하지 않거나 길이가 0인 범위는 재생하지 않고 거절한다.
   */
  enableRangeRepeat(range: RepeatRange): Promise<void>;
  /** 단일 구간을 한 번만 재생하고 끝 지점에서 자동 일시정지한다. */
  playClip(range: { startMs: number; endMs: number }): Promise<void>;
  disableRepeat(): void;
  getRepeatSegmentId(): string | null;
  getRepeatRange(): RepeatRange | null;
  dispose(): void;
}

export const MAX_OFFSET_MS = 10_000;
export const OFFSET_STEP_MS = 100;

/**
 * 보정값을 적용한 영상 시계 기준 구간 창.
 * 자막 시각 `[start, end)` 는 영상 시계에서 `[start - offset, end - offset)` 에 해당한다.
 * 즉 보정값이 +1000 이면 같은 자막이 1초 앞당겨진다.
 */
export function segmentWindow(segment: Segment, offsetMs: number): { startMs: number; endMs: number } {
  return {
    startMs: segment.startMs - offsetMs,
    endMs: segment.endMs - offsetMs,
  };
}

/**
 * 보정값을 적용한 반복 범위 창. `segmentWindow` 와 같은 규칙을 한 번만 적용한다.
 * 자막 시각 `[start, end)` 는 영상 시계에서 `[start - offset, end - offset)` 이다.
 */
export function rangeWindow(range: RepeatRange, offsetMs: number): { startMs: number; endMs: number } {
  return {
    startMs: range.startMs - offsetMs,
    endMs: range.endMs - offsetMs,
  };
}

/**
 * 반복 범위를 영상 유효 범위로 제한한다.
 * 영상 길이를 모르거나 0 이면 재생을 거절하고(`null`), 알면 양쪽을 제한한다.
 * 제한 뒤 길이가 0 이 되는 범위도 거절한다.
 */
export function clampRepeatRange(range: RepeatRange, durationMs: number): RepeatRange | null {
  if (
    typeof range.id !== 'string' ||
    range.id.length === 0 ||
    !Number.isFinite(range.startMs) ||
    !Number.isFinite(range.endMs)
  ) {
    return null;
  }

  // 영상 길이를 모르거나 0 이면 반복 재생을 시작할 수 없다.
  if (!Number.isFinite(durationMs) || durationMs <= 0) return null;

  const startMs = Math.min(Math.max(0, range.startMs), durationMs);
  const endMs = Math.min(Math.max(0, range.endMs), durationMs);

  if (endMs <= startMs) return null;

  return { id: range.id, startMs, endMs };
}

/**
 * 현재 영상 시각이 속한 구간을 고른다(보정값 적용).
 * 겹치면 시작이 가장 늦은 구간, 시작이 같으면 배열에서 앞선 구간.
 */
export function activeSegment(
  segments: readonly Segment[],
  timeMs: number,
  offsetMs: number,
): Segment | null {
  let best: Segment | null = null;
  let bestStart = Number.NEGATIVE_INFINITY;

  for (const segment of segments) {
    const { startMs, endMs } = segmentWindow(segment, offsetMs);
    if (timeMs < startMs || timeMs >= endMs) continue;

    if (segment.startMs > bestStart) {
      best = segment;
      bestStart = segment.startMs;
    }
  }

  return best;
}

/**
 * 화면에 보여 줄 문장. 구간 안이면 그 구간, 구간 사이·마지막 뒤에서는 바로 앞에 시작한 구간을 유지한다.
 * 첫 구간 전에는 null 이다.
 */
export function displaySegment(
  segments: readonly Segment[],
  timeMs: number,
  offsetMs: number,
): Segment | null {
  const inside = activeSegment(segments, timeMs, offsetMs);
  if (inside) return inside;

  let previous: Segment | null = null;
  for (const segment of segments) {
    const { startMs } = segmentWindow(segment, offsetMs);
    if (startMs <= timeMs && (!previous || segment.startMs > previous.startMs)) previous = segment;
  }
  return previous;
}

/** 보정값을 ±10초 범위의 100ms 단위로 맞춘다. */
export function clampOffset(offsetMs: number): number {
  if (!Number.isFinite(offsetMs)) return 0;

  const bounded = Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, offsetMs));
  return Math.round(bounded / OFFSET_STEP_MS) * OFFSET_STEP_MS;
}

/**
 * 이동 위치를 영상의 유효 범위로 제한한다.
 * 길이를 아직 모르면(0) 요청한 위치를 그대로 두고, 로드된 뒤 다시 제한한다.
 */
export function clampSeek(timeMs: number, durationMs: number): number {
  if (!Number.isFinite(timeMs)) return 0;

  const start = Math.max(0, timeMs);
  if (!Number.isFinite(durationMs) || durationMs <= 0) return start;

  return Math.min(start, durationMs);
}

/** 지원 목록에 있는 배속만 돌려준다. 없으면 null(변경하지 않음). */
export function resolveRate(availableRates: readonly number[], desired: number): number | null {
  const match = availableRates.find((rate) => Math.abs(rate - desired) < 0.001);
  return match ?? null;
}

const REPEAT_COOLDOWN_MS = 300;

export function createPlaybackEngine(
  adapter: PlayerAdapter,
  options: PlaybackEngineOptions = {},
): PlaybackEngine {
  const pollIntervalMs = Math.max(50, options.pollIntervalMs ?? 100);
  const listeners = new Set<(state: PlaybackState) => void>();

  let adapterState: PlayerSnapshot = {
    timeMs: adapter.currentTimeMs(),
    durationMs: adapter.durationMs(),
    paused: true,
    rate: 1,
    status: 'loading',
    error: null,
  };
  let offsetMs = 0;
  let repeatSegment: Segment | null = null;
  let repeatRange: RepeatRange | null = null;
  let clipStopAtMs: number | null = null;
  let seekInFlight: Promise<void> | null = null;
  let pendingSeekMs: number | null = null;
  let repeatCooldownUntil = 0;
  let disposed = false;

  const unsubscribeAdapter = adapter.subscribe((snapshot) => {
    if (disposed) return;
    adapterState = snapshot;
    publish();
  });

  function getState(): PlaybackState {
    return {
      ...adapterState,
      offsetMs,
      // 기존 화면은 repeatSegmentId 하나로 '반복 중'을 판정하므로 범위 반복도 같은 id 를 준다.
      repeatSegmentId: repeatSegment?.id ?? repeatRange?.id ?? null,
      repeatRange,
    };
  }

  function publish(): void {
    const state = getState();
    for (const listener of listeners) listener(state);
  }

  function releaseRepeat(reason: RepeatReleaseReason): void {
    if (!repeatSegment && !repeatRange) return;

    repeatSegment = null;
    repeatRange = null;
    publish();
    options.onRepeatReleased?.(reason);
  }

  /** 현재 반복 중인 범위를 영상 시계 창으로 돌려준다. 반복이 없으면 null. */
  function activeRepeatWindow(): { startMs: number; endMs: number } | null {
    if (repeatRange) return rangeWindow(repeatRange, offsetMs);
    if (repeatSegment) return segmentWindow(repeatSegment, offsetMs);
    return null;
  }

  function performSeek(timeMs: number): Promise<void> {
    // 탐색이 끝나기 전에 또 요청하면 마지막 목표만 기억했다가 이어서 이동한다.
    // 중간 목표는 건너뛰고, 모든 호출은 마지막 목표에 도착했을 때 함께 끝난다.
    pendingSeekMs = timeMs;
    if (seekInFlight) return seekInFlight;

    seekInFlight = (async () => {
      try {
        while (pendingSeekMs !== null && !disposed) {
          const target = clampSeek(pendingSeekMs, adapter.durationMs());
          pendingSeekMs = null;
          await adapter.seek(target);
        }
      } finally {
        pendingSeekMs = null;
        seekInFlight = null;
      }
    })();

    return seekInFlight;
  }

  function tick(): void {
    if (disposed) return;

    const timeMs = adapter.currentTimeMs();
    const durationMs = adapter.durationMs();
    if (Math.abs(timeMs - adapterState.timeMs) >= 1 || durationMs !== adapterState.durationMs) {
      adapterState = { ...adapterState, timeMs, durationMs };
      publish();
    }

    // 일시정지·버퍼링·탐색 중에는 반복 때문에 시계를 새로 움직이지 않는다.
    // 영상이 끝난 경우는 사용자 일시정지가 아니므로, 범위 끝이 영상 끝과 같아도 다시 돈다.
    const ended = adapterState.status === 'ended';
    if ((adapterState.paused && !ended) || adapterState.status === 'loading') return;

    if (clipStopAtMs !== null && !seekInFlight && timeMs >= clipStopAtMs) {
      clipStopAtMs = null;
      adapter.pause();
      return;
    }

    const window = activeRepeatWindow();
    if (!window || seekInFlight || Date.now() < repeatCooldownUntil) return;

    if (timeMs >= window.endMs) {
      repeatCooldownUntil = Date.now() + REPEAT_COOLDOWN_MS;
      void performSeek(window.startMs).then(() => {
        if (ended) void startAdapterPlay();
      });
    }
  }

  const timer = setInterval(tick, pollIntervalMs);

  async function startAdapterPlay(): Promise<void> {
    try {
      await adapter.play();
    } catch {
      throw new Error('브라우저가 자동 재생을 막았습니다. 재생 버튼을 눌러 주세요.');
    }
  }

  async function play(): Promise<void> {
    clipStopAtMs = null;
    await startAdapterPlay();
  }

  async function seekTo(timeMs: number): Promise<void> {
    clipStopAtMs = null;
    const target = clampSeek(timeMs, adapter.durationMs());

    const window = activeRepeatWindow();
    if (window && (target < window.startMs || target >= window.endMs)) {
      releaseRepeat('seek-outside');
    }

    await performSeek(target);
  }

  async function seekToSegment(segment: Segment): Promise<void> {
    clipStopAtMs = null;
    if (repeatRange) {
      // 범위 안 문장을 고르면 반복을 유지하고, 범위 밖으로 나갈 때만 해제한다.
      const startMs = segmentWindow(segment, offsetMs).startMs;
      const window = rangeWindow(repeatRange, offsetMs);
      if (startMs < window.startMs || startMs >= window.endMs) {
        releaseRepeat('segment-change');
      }
    } else if (repeatSegment && repeatSegment.id !== segment.id) {
      releaseRepeat('segment-change');
    }

    await performSeek(segmentWindow(segment, offsetMs).startMs);
  }

  function setRate(rate: number): boolean {
    const resolved = resolveRate(adapter.availableRates(), rate);
    if (resolved === null) return false;

    adapter.setRate(resolved);
    return true;
  }

  function setOffsetMs(nextOffsetMs: number): void {
    offsetMs = clampOffset(nextOffsetMs);
    publish();
  }

  async function enableRepeat(segment: Segment): Promise<void> {
    clipStopAtMs = null;
    repeatRange = null;
    repeatSegment = segment;
    publish();

    await performSeek(segmentWindow(segment, offsetMs).startMs);
    await startAdapterPlay();
  }

  async function enableRangeRepeat(range: RepeatRange): Promise<void> {
    clipStopAtMs = null;
    const clamped = clampRepeatRange(range, adapter.durationMs());
    if (!clamped) {
      throw new Error('반복할 구간의 길이가 0입니다. 범위를 다시 골라 주세요.');
    }

    repeatSegment = null;
    repeatRange = clamped;
    publish();

    // 확정한 시점에만 시작 위치로 이동한다. 손잡이 드래그는 플레이어를 건드리지 않는다.
    await performSeek(rangeWindow(clamped, offsetMs).startMs);
    await startAdapterPlay();
  }

  async function playClip(range: { startMs: number; endMs: number }): Promise<void> {
    if (repeatSegment || repeatRange) {
      repeatSegment = null;
      repeatRange = null;
      publish();
    }

    const shiftedStart = Math.max(0, range.startMs - offsetMs);
    const shiftedEnd = range.endMs - offsetMs;
    const durationMs = adapter.durationMs();
    const boundedEnd =
      Number.isFinite(durationMs) && durationMs > 0
        ? Math.min(shiftedEnd, durationMs)
        : shiftedEnd;

    if (!Number.isFinite(shiftedStart) || !Number.isFinite(boundedEnd) || boundedEnd <= shiftedStart) {
      return;
    }

    clipStopAtMs = boundedEnd;
    await performSeek(shiftedStart);
    await startAdapterPlay();
  }

  function disableRepeat(): void {
    clipStopAtMs = null;
    if (!repeatSegment && !repeatRange) return;

    repeatSegment = null;
    repeatRange = null;
    publish();
  }

  function dispose(): void {
    if (disposed) return;

    releaseRepeat('dispose');
    disposed = true;
    clearInterval(timer);
    unsubscribeAdapter();
    listeners.clear();
    adapter.dispose();
  }

  return {
    getState,
    subscribe(listener) {
      listeners.add(listener);
      listener(getState());
      return () => {
        listeners.delete(listener);
      };
    },
    play,
    pause() {
      adapter.pause();
    },
    seekTo,
    seekToSegment,
    setRate,
    getOffsetMs: () => offsetMs,
    setOffsetMs,
    enableRepeat,
    enableRangeRepeat,
    playClip,
    disableRepeat,
    getRepeatSegmentId: () => repeatSegment?.id ?? repeatRange?.id ?? null,
    getRepeatRange: () => repeatRange,
    dispose,
  };
}
