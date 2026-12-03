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

export interface PlaybackState extends PlayerSnapshot {
  offsetMs: number;
  repeatSegmentId: string | null;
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
  disableRepeat(): void;
  getRepeatSegmentId(): string | null;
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
  let seekInFlight: Promise<void> | null = null;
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
      repeatSegmentId: repeatSegment?.id ?? null,
    };
  }

  function publish(): void {
    const state = getState();
    for (const listener of listeners) listener(state);
  }

  function releaseRepeat(reason: RepeatReleaseReason): void {
    if (!repeatSegment) return;

    repeatSegment = null;
    publish();
    options.onRepeatReleased?.(reason);
  }

  function performSeek(timeMs: number): Promise<void> {
    // 탐색이 끝나기 전에 또 요청하면 진행 중인 탐색을 그대로 돌려준다.
    if (seekInFlight) return seekInFlight;

    const target = clampSeek(timeMs, adapter.durationMs());
    seekInFlight = adapter
      .seek(target)
      .finally(() => {
        seekInFlight = null;
      });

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

    if (!repeatSegment || seekInFlight || Date.now() < repeatCooldownUntil) return;

    const window = segmentWindow(repeatSegment, offsetMs);
    if (timeMs >= window.endMs) {
      repeatCooldownUntil = Date.now() + REPEAT_COOLDOWN_MS;
      void performSeek(window.startMs);
    }
  }

  const timer = setInterval(tick, pollIntervalMs);

  async function play(): Promise<void> {
    try {
      await adapter.play();
    } catch {
      throw new Error('브라우저가 자동 재생을 막았습니다. 재생 버튼을 눌러 주세요.');
    }
  }

  async function seekTo(timeMs: number): Promise<void> {
    const target = clampSeek(timeMs, adapter.durationMs());

    if (repeatSegment) {
      const window = segmentWindow(repeatSegment, offsetMs);
      if (target < window.startMs || target >= window.endMs) releaseRepeat('seek-outside');
    }

    await performSeek(target);
  }

  async function seekToSegment(segment: Segment): Promise<void> {
    if (repeatSegment && repeatSegment.id !== segment.id) {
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
    repeatSegment = segment;
    publish();

    await performSeek(segmentWindow(segment, offsetMs).startMs);
    await play();
  }

  function disableRepeat(): void {
    if (!repeatSegment) return;

    repeatSegment = null;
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
    disableRepeat,
    getRepeatSegmentId: () => repeatSegment?.id ?? null,
    dispose,
  };
}
