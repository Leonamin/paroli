'use client';

/**
 * 영상 위에 겹치는 Paroli 자체 컨트롤. 로컬 파일, 서버에 받은 영상, YouTube 모두 같은 모양이다.
 *
 * - 화면을 누르면 재생·일시정지. YouTube 는 첫 재생 전까지 누르기를 영상에 넘겨
 *   브라우저가 직접 누른 재생으로 인정하게 한다.
 * - 재생바에 자막 구간을 옅게 표시하고, 끌면 그 위치로 이동한다.
 * - 전체 화면에서는 현재 문장을 영상 위에 보여 준다.
 */

import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';

import type { Segment } from '@/lib/captions';

import { formatTimecode } from './ui';

export interface PlayerControlsProps {
  timeMs: number;
  durationMs: number;
  playing: boolean;
  /** 아직 한 번도 재생하지 않았는지. YouTube 첫 재생에서 누르기를 영상에 넘길지 정한다. */
  started: boolean;
  passThroughUntilStarted: boolean;
  /**
   * YouTube 재생기가 띄우는 제목·로고·다른 동영상 줄을 가린다.
   * 재생 전에는 poster 로 덮고, 일시정지 중에는 위아래 띠로 덮는다. 둘 다 누르기를 막지 않는다.
   */
  coverYouTubeChrome?: boolean;
  /** 사용자가 멈춘 상태(일시정지·끝남)인지. 버퍼링 중에는 덮지 않아 깜빡이지 않는다. */
  stopped?: boolean;
  poster?: string | null;
  segments: readonly Segment[];
  offsetMs: number;
  activeSegmentId: string | null;
  caption: string | null;
  containerRef: RefObject<HTMLDivElement | null>;
  onTogglePlay: () => void;
  onSeek: (timeMs: number) => void;
}

type FullscreenElement = HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void };
type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type IosVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };

function fullscreenElement(): Element | null {
  const doc = document as FullscreenDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

export function PlayerControls({
  timeMs,
  durationMs,
  playing,
  started,
  passThroughUntilStarted,
  coverYouTubeChrome = false,
  stopped = false,
  poster = null,
  segments,
  offsetMs,
  activeSegmentId,
  caption,
  containerRef,
  onTogglePlay,
  onSeek,
}: PlayerControlsProps) {
  const [dragMs, setDragMs] = useState<number | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [canFullscreen, setCanFullscreen] = useState(false);
  const [active, setActive] = useState(true);
  const [posterFailed, setPosterFailed] = useState(false);
  const hideTimerRef = useRef<number | null>(null);

  /* 재생 중에는 잠시 뒤 컨트롤을 숨기고, 화면을 만지면 다시 보여 준다. */
  function wake() {
    setActive(true);
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => setActive(false), 2500);
  }

  useEffect(() => {
    if (!playing) {
      setActive(true);
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
      return;
    }
    wake();
  }, [playing]);

  useEffect(
    () => () => {
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    const container = containerRef.current as FullscreenElement | null;
    const video = container?.querySelector('video') as IosVideo | null;
    setCanFullscreen(
      Boolean(
        container?.requestFullscreen ||
          container?.webkitRequestFullscreen ||
          video?.webkitEnterFullscreen,
      ),
    );

    const update = () => setFullscreen(fullscreenElement() === containerRef.current);
    document.addEventListener('fullscreenchange', update);
    document.addEventListener('webkitfullscreenchange', update);
    return () => {
      document.removeEventListener('fullscreenchange', update);
      document.removeEventListener('webkitfullscreenchange', update);
    };
  }, [containerRef]);

  async function toggleFullscreen() {
    const container = containerRef.current as FullscreenElement | null;
    if (!container) return;

    if (fullscreenElement()) {
      const doc = document as FullscreenDocument;
      await (doc.exitFullscreen?.() ?? doc.webkitExitFullscreen?.());
      return;
    }

    try {
      if (container.requestFullscreen) await container.requestFullscreen();
      else if (container.webkitRequestFullscreen) await container.webkitRequestFullscreen();
      else (container.querySelector('video') as IosVideo | null)?.webkitEnterFullscreen?.();
    } catch {
      (container.querySelector('video') as IosVideo | null)?.webkitEnterFullscreen?.();
    }
  }

  const safeDuration = durationMs > 0 && Number.isFinite(durationMs) ? durationMs : 0;
  const shownMs = dragMs ?? timeMs;
  const percent = safeDuration > 0 ? Math.min(100, (shownMs / safeDuration) * 100) : 0;

  const marks = useMemo(() => {
    if (safeDuration <= 0) return [];
    return segments.map((segment) => {
      const start = Math.max(0, segment.startMs - offsetMs);
      const end = Math.max(start, segment.endMs - offsetMs);
      return {
        id: segment.id,
        left: (start / safeDuration) * 100,
        width: Math.max(0.3, ((end - start) / safeDuration) * 100),
      };
    });
  }, [segments, offsetMs, safeDuration]);

  const passThrough = passThroughUntilStarted && !started;

  function commitSeek(value: number) {
    setDragMs(null);
    onSeek(value);
  }

  return (
    <div
      className="player-overlay"
      data-fullscreen={fullscreen ? 'true' : 'false'}
      data-controls={active || !playing ? 'shown' : 'hidden'}
      onPointerMove={wake}
      onPointerDown={wake}
      onFocusCapture={wake}
    >
      {/* 재생 전과 일시정지 중에는 YouTube 의 제목·로고·추천 영상이 영상 전체를 덮으므로 포스터로 가린다. */}
      {coverYouTubeChrome && (!started || stopped) ? (
        <div
          className="player-poster"
          data-testid="player-poster"
          data-paused={started ? 'true' : 'false'}
          aria-hidden="true"
        >
          {poster && !posterFailed ? (
            // eslint-disable-next-line @next/next/no-img-element -- 외부 썸네일 한 장, 최적화 대상 아님
            <img src={poster} alt="" onError={() => setPosterFailed(true)} />
          ) : null}
          <span className="player-poster-play">
            <svg viewBox="0 0 24 24">
              <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z" />
            </svg>
          </span>
        </div>
      ) : null}

      <button
        type="button"
        className="player-tap"
        data-testid="player-tap"
        aria-label={playing ? '일시정지' : '재생'}
        tabIndex={-1}
        style={passThrough ? { pointerEvents: 'none' } : undefined}
        onClick={() => {
          // 숨겨진 상태에서 처음 누르면 컨트롤만 다시 보여 준다.
          if (playing && !active) {
            wake();
            return;
          }
          onTogglePlay();
        }}
      />

      {fullscreen && caption ? (
        <p className="player-caption" data-testid="player-caption">
          {caption}
        </p>
      ) : null}

      <div className="player-bar" data-testid="player-bar">
        <button
          type="button"
          className="player-button"
          data-testid="player-play"
          aria-label={playing ? '일시정지' : '재생'}
          onClick={onTogglePlay}
        >
          {playing ? (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="6" y="5" width="4" height="14" rx="1" />
              <rect x="14" y="5" width="4" height="14" rx="1" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z" />
            </svg>
          )}
        </button>

        <span className="player-time" data-testid="player-time">
          {formatTimecode(shownMs)}
        </span>

        <div className="player-seek" style={{ '--seek-ratio': String(percent / 100) } as CSSProperties}>
          <div className="player-seek-track" aria-hidden="true">
            {marks.map((mark) => (
              <span
                key={mark.id}
                className={`player-seek-mark${mark.id === activeSegmentId ? ' is-active' : ''}`}
                style={{ left: `${mark.left}%`, width: `${mark.width}%` }}
              />
            ))}
            <span className="player-seek-fill" />
          </div>
          <input
            type="range"
            className="player-seek-input"
            data-testid="player-seek"
            aria-label="재생 위치"
            aria-valuetext={`${formatTimecode(shownMs)} / ${formatTimecode(safeDuration)}`}
            min={0}
            max={Math.max(1, Math.round(safeDuration))}
            step={100}
            value={Math.round(Math.min(shownMs, safeDuration || shownMs))}
            disabled={safeDuration <= 0}
            onChange={(event) => setDragMs(Number(event.target.value))}
            onPointerUp={(event) => commitSeek(Number(event.currentTarget.value))}
            onKeyUp={(event) => commitSeek(Number(event.currentTarget.value))}
            onBlur={() => {
              if (dragMs !== null) commitSeek(dragMs);
            }}
          />
        </div>

        <span className="player-time player-time-total">{formatTimecode(safeDuration)}</span>

        {canFullscreen ? (
          <button
            type="button"
            className="player-button"
            data-testid="player-fullscreen"
            aria-label={fullscreen ? '전체 화면 끝내기' : '전체 화면'}
            onClick={() => void toggleFullscreen()}
          >
            {fullscreen ? (
              <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
              </svg>
            )}
          </button>
        ) : null}
      </div>
    </div>
  );
}
