'use client';

/**
 * 학습 화면에 붙는 미디어 표면.
 *
 * - 로컬 파일은 <video> 로 재생하고, 파일 객체 URL 과 이벤트 리스너는 정리한다.
 * - YouTube 는 IFrame API 로만 재생하며 기본 UI·광고·브랜딩을 가리지 않는다.
 * - 두 경우 모두 PlayerAdapter 의 밀리초 계약으로 감싸 학습 UI 에 넘긴다.
 */

import { useEffect, useRef, type ReactNode, type RefObject } from 'react';

import {
  clampSeek,
  type PlayerAdapter,
  type PlayerSnapshot,
  type PlayerStatus,
} from '@/lib/playback';
import type { MediaSource } from '@/lib/sources';

/** HTML 영상에서 제안하는 배속. 실제 적용은 adapter.setRate 로만 한다. */
export const HTML_PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

const YOUTUBE_FALLBACK_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

function describeVideoError(error: MediaError | null): string {
  switch (error?.code) {
    case 1:
      return '영상 재생이 중단되었습니다. 다시 시도해 주세요.';
    case 2:
      return '네트워크 문제로 영상을 불러오지 못했습니다.';
    case 3:
      return '이 영상 형식을 브라우저가 재생할 수 없습니다. MP4 또는 WebM 파일을 선택해 주세요.';
    case 4:
      return '이 브라우저에서 지원하지 않는 영상 형식입니다. MP4 또는 WebM 파일을 선택해 주세요.';
    default:
      return '영상을 재생하지 못했습니다. 다른 파일을 선택해 주세요.';
  }
}

function readVideoSnapshot(video: HTMLVideoElement): PlayerSnapshot {
  const durationMs = Number.isFinite(video.duration) ? video.duration * 1000 : 0;
  const timeMs = Number.isFinite(video.currentTime) ? video.currentTime * 1000 : 0;
  const failed = video.error !== null;

  let status: PlayerStatus;
  if (failed) status = 'error';
  else if (video.readyState < 1) status = 'loading';
  else if (video.ended) status = 'ended';
  else if (video.paused) status = 'paused';
  else status = 'playing';

  return {
    timeMs,
    durationMs,
    paused: video.paused,
    rate: video.playbackRate,
    status,
    error: failed ? describeVideoError(video.error) : null,
  };
}

const VIDEO_EVENTS = [
  'loadedmetadata',
  'durationchange',
  'timeupdate',
  'play',
  'pause',
  'ended',
  'seeked',
  'ratechange',
  'canplay',
  'error',
] as const;

export function createHtmlVideoAdapter(video: HTMLVideoElement): PlayerAdapter {
  const listeners = new Set<(snapshot: PlayerSnapshot) => void>();
  let disposed = false;

  const emit = () => {
    if (disposed) return;
    const snapshot = readVideoSnapshot(video);
    for (const listener of listeners) listener(snapshot);
  };

  for (const event of VIDEO_EVENTS) video.addEventListener(event, emit);

  return {
    async play() {
      await video.play();
    },
    pause() {
      video.pause();
    },
    seek(ms) {
      return new Promise<void>((resolve) => {
        if (disposed) {
          resolve();
          return;
        }

        const target = clampSeek(ms, video.duration * 1000) / 1000;
        if (Math.abs(video.currentTime - target) < 0.05) {
          resolve();
          return;
        }

        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;

        const finish = () => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          video.removeEventListener('seeked', finish);
          resolve();
        };

        timer = setTimeout(finish, 2000);
        video.addEventListener('seeked', finish);

        try {
          video.currentTime = target;
        } catch {
          finish();
        }
      });
    },
    currentTimeMs: () => (Number.isFinite(video.currentTime) ? video.currentTime * 1000 : 0),
    durationMs: () => (Number.isFinite(video.duration) ? video.duration * 1000 : 0),
    availableRates: () => [...HTML_PLAYBACK_RATES],
    setRate(rate) {
      video.playbackRate = rate;
    },
    subscribe(listener) {
      listeners.add(listener);
      listener(readVideoSnapshot(video));
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const event of VIDEO_EVENTS) video.removeEventListener(event, emit);
      listeners.clear();
    },
  };
}

/* ------------------------------------------------------------------ */
/* YouTube IFrame API                                                  */
/* ------------------------------------------------------------------ */

interface YouTubePlayer {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  getPlaybackRate(): number;
  setPlaybackRate(rate: number): void;
  getAvailablePlaybackRates?(): number[];
  /** 재생을 시작하지 않고 영상과 시작 지점만 준비한다. */
  cueVideoById(options: { videoId: string; startSeconds?: number }): void;
  /** 자막 모듈 제어. 공식 문서에는 없지만 IFrame API 가 노출한다. 없을 수도 있어 선택으로 둔다. */
  setOption?(module: string, option: string, value: unknown): void;
  unloadModule?(module: string): void;
  destroy(): void;
}

/**
 * YouTube 자막을 끈다. cc_load_policy: 0 이어도 브라우저 언어나 계정 설정에 따라
 * 자동 번역 자막이 켜진 채 열리고, 탐색·재생 시작 때 다시 켜지기도 해서 그때마다 부른다.
 */
function hideYouTubeCaptions(player: YouTubePlayer): void {
  try {
    player.setOption?.('captions', 'track', {});
    player.unloadModule?.('captions');
    player.unloadModule?.('cc');
  } catch {
    /* 재생기가 아직 준비되지 않았으면 다음 상태 변화에서 다시 시도한다. */
  }
}

interface YouTubePlayerEvent {
  data: number;
}

interface YouTubeApi {
  Player: new (
    element: HTMLElement,
    options: {
      videoId: string;
      host?: string;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: () => void;
        onStateChange?: (event: YouTubePlayerEvent) => void;
        onApiChange?: () => void;
        onError?: (event: YouTubePlayerEvent) => void;
      };
    },
  ) => YouTubePlayer;
}

type YouTubeWindow = Window & {
  YT?: YouTubeApi;
  onYouTubeIframeAPIReady?: () => void;
};

let youtubeApiPromise: Promise<YouTubeApi> | null = null;

function loadYouTubeApi(): Promise<YouTubeApi> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('브라우저에서만 영상을 재생할 수 있습니다.'));
  }

  const scope = window as YouTubeWindow;
  if (scope.YT?.Player) return Promise.resolve(scope.YT);
  if (youtubeApiPromise) return youtubeApiPromise;

  youtubeApiPromise = new Promise<YouTubeApi>((resolve, reject) => {
    const previousReady = scope.onYouTubeIframeAPIReady;
    scope.onYouTubeIframeAPIReady = () => {
      previousReady?.();
      if (scope.YT?.Player) resolve(scope.YT);
      else reject(new Error('YouTube 재생기를 불러오지 못했습니다.'));
    };

    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.onerror = () => {
      youtubeApiPromise = null;
      reject(new Error('YouTube 재생기를 불러오지 못했습니다. 네트워크를 확인해 주세요.'));
    };
    document.head.appendChild(script);
  });

  return youtubeApiPromise;
}

function youtubeErrorMessage(code: number): string {
  switch (code) {
    case 2:
      return 'YouTube 주소가 올바르지 않습니다. 링크를 확인해 주세요.';
    case 5:
      return '이 브라우저에서 YouTube 영상을 재생할 수 없습니다.';
    case 100:
      return '영상을 찾을 수 없습니다. 삭제되었거나 비공개일 수 있습니다.';
    case 101:
    case 150:
      return '이 영상은 다른 사이트에서 재생할 수 없습니다. 다른 영상을 선택해 주세요.';
    default:
      return 'YouTube 영상을 재생하지 못했습니다.';
  }
}

function youtubeStatus(state: number): PlayerStatus {
  switch (state) {
    case 1:
      return 'playing';
    case 2:
      return 'paused';
    case 0:
      return 'ended';
    case 3:
      return 'loading';
    default:
      return 'ready';
  }
}

function createYouTubeAdapter(
  player: YouTubePlayer,
  videoId: string,
  registerStateListener: (listener: () => void) => () => void,
): PlayerAdapter {
  const listeners = new Set<(snapshot: PlayerSnapshot) => void>();
  let disposed = false;

  const read = (): PlayerSnapshot => {
    const state = player.getPlayerState();
    return {
      timeMs: player.getCurrentTime() * 1000,
      durationMs: player.getDuration() * 1000,
      paused: state !== 1,
      rate: player.getPlaybackRate(),
      status: youtubeStatus(state),
      error: null,
    };
  };

  const emit = () => {
    if (disposed) return;
    const snapshot = read();
    for (const listener of listeners) listener(snapshot);
  };

  const unregister = registerStateListener(emit);

  return {
    async play() {
      player.playVideo();
    },
    pause() {
      player.pauseVideo();
    },
    seek(ms) {
      return new Promise<void>((resolve) => {
        if (disposed) {
          resolve();
          return;
        }

        const durationMs = player.getDuration() * 1000;
        const target = durationMs > 0 ? clampSeek(ms, durationMs) : Math.max(0, ms);
        const state = player.getPlayerState();

        // 재생 중이거나 일시정지 상태면 재생 상태를 유지하며 이동한다.
        // 아직 시작하지 않았거나 종료된 상태에서는 cue 로만 준비해 자동 재생을 만들지 않는다.
        if (state === 1 || state === 2 || state === 3) {
          player.seekTo(target / 1000, true);
        } else {
          player.cueVideoById({ videoId, startSeconds: target / 1000 });
        }

        // IFrame 에는 seeked 이벤트가 없어 실제 시계가 목표 근처에 오는지 확인한다.
        const deadline = Date.now() + 2000;
        const check = () => {
          if (disposed || Date.now() >= deadline) {
            resolve();
            return;
          }
          if (Math.abs(player.getCurrentTime() * 1000 - target) <= 400) {
            resolve();
            return;
          }
          setTimeout(check, 100);
        };
        setTimeout(check, 100);
      });
    },
    currentTimeMs: () => player.getCurrentTime() * 1000,
    durationMs: () => player.getDuration() * 1000,
    availableRates() {
      const rates = player.getAvailablePlaybackRates?.() ?? YOUTUBE_FALLBACK_RATES;
      const usable = rates.filter((rate) => Number.isFinite(rate) && rate > 0);
      return usable.length > 0 ? usable : [...YOUTUBE_FALLBACK_RATES];
    },
    setRate(rate) {
      player.setPlaybackRate(rate);
    },
    subscribe(listener) {
      listeners.add(listener);
      listener(read());
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unregister();
      listeners.clear();
    },
  };
}

/* ------------------------------------------------------------------ */
/* Component                                                           */
/* ------------------------------------------------------------------ */

export interface MediaPlayerProps {
  source: MediaSource | null;
  /** 로컬 재생에 쓸 파일. 없으면 재선택 안내를 화면에서 처리한다. */
  file?: File | null;
  /** 서버에 받아 둔 영상 주소. 있으면 YouTube 대신 이 파일을 <video> 로 재생한다. */
  streamUrl?: string | null;
  /** 영상 위에 겹칠 자체 컨트롤. 전체 화면에서도 함께 보이도록 같은 상자 안에 둔다. */
  overlay?: ReactNode;
  /** 전체 화면 대상. 컨트롤이 requestFullscreen 을 부를 때 쓴다. */
  containerRef?: RefObject<HTMLDivElement | null>;
  /** 처음 위치(ms). 복원 후에는 자동 재생하지 않는다. */
  startAtMs?: number;
  onAdapterChange?: (adapter: PlayerAdapter | null) => void;
  onError?: (message: string) => void;
}

export function MediaPlayer({
  source,
  file = null,
  streamUrl = null,
  overlay = null,
  containerRef,
  startAtMs = 0,
  onAdapterChange,
  onError,
}: MediaPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const youtubeHostRef = useRef<HTMLDivElement | null>(null);
  const startAtRef = useRef(startAtMs);
  const callbacksRef = useRef({ onAdapterChange, onError });

  startAtRef.current = startAtMs;
  callbacksRef.current = { onAdapterChange, onError };

  const sourceKind = source?.kind ?? null;
  // 서버에 받은 YouTube 영상은 로컬 파일과 같은 <video> 경로로 재생한다.
  const kind = sourceKind === 'youtube' && streamUrl ? 'stream' : sourceKind;
  const videoId = source?.kind === 'youtube' ? source.videoId : null;

  useEffect(() => {
    if (kind !== 'local' && kind !== 'stream') return;
    const video = videoRef.current;
    if (!video) return;
    if (kind === 'local' && !file) return;
    if (kind === 'stream' && !streamUrl) return;

    const objectUrl = kind === 'local' && file ? URL.createObjectURL(file) : null;
    video.src = objectUrl ?? streamUrl ?? '';

    const handleMetadata = () => {
      const startMs = startAtRef.current;
      if (startMs > 0) {
        video.currentTime = clampSeek(startMs, video.duration * 1000) / 1000;
      }
    };
    const handleError = () => {
      callbacksRef.current.onError?.(describeVideoError(video.error));
    };

    video.addEventListener('loadedmetadata', handleMetadata);
    video.addEventListener('error', handleError);

    const adapter = createHtmlVideoAdapter(video);
    callbacksRef.current.onAdapterChange?.(adapter);

    return () => {
      video.removeEventListener('loadedmetadata', handleMetadata);
      video.removeEventListener('error', handleError);
      callbacksRef.current.onAdapterChange?.(null);
      adapter.dispose();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      video.removeAttribute('src');
      video.load();
    };
  }, [kind, file, streamUrl]);

  useEffect(() => {
    if (kind !== 'youtube' || !videoId) return;
    const host = youtubeHostRef.current;
    if (!host) return;

    const mount = document.createElement('div');
    host.appendChild(mount);

    // 영상을 누르면 키보드 초점이 YouTube iframe 안으로 들어가 Paroli 단축키가 먹지 않는다.
    // 초점이 iframe 으로 넘어가면 바로 이 문서로 되돌린다. 누르기 자체는 YouTube 가 이미 받았다.
    const handleWindowBlur = () => {
      window.setTimeout(() => {
        const active = document.activeElement;
        if (active instanceof HTMLIFrameElement && host.contains(active)) {
          active.blur();
          host.focus({ preventScroll: true });
        }
      }, 0);
    };
    window.addEventListener('blur', handleWindowBlur);

    let cancelled = false;
    let player: YouTubePlayer | null = null;
    let adapter: PlayerAdapter | null = null;
    const stateListeners = new Set<() => void>();

    void loadYouTubeApi()
      .then((YT) => {
        if (cancelled) return;

        player = new YT.Player(mount, {
          videoId,
          host: 'https://www.youtube-nocookie.com',
          // 기본 컨트롤·키보드·전체 화면을 끄고 Paroli 컨트롤로만 조작한다.
          // hl 을 영어로 두면 브라우저 언어에 맞춘 자동 더빙 대신 원본 음성으로 시작한다.
          playerVars: {
            hl: 'en',
            playsinline: 1,
            rel: 0,
            controls: 0,
            disablekb: 1,
            fs: 0,
            cc_load_policy: 0,
            iv_load_policy: 3,
          },
          events: {
            onReady: () => {
              if (cancelled || !player) return;
              hideYouTubeCaptions(player);
              // 이어보기는 재생을 시작하지 않는 cue 로 준비한다.
              if (startAtRef.current > 0) {
                player.cueVideoById({ videoId, startSeconds: startAtRef.current / 1000 });
              }

              const readyPlayer = player;
              adapter = createYouTubeAdapter(readyPlayer, videoId, (listener) => {
                stateListeners.add(listener);
                return () => {
                  stateListeners.delete(listener);
                };
              });
              callbacksRef.current.onAdapterChange?.(adapter);
            },
            onStateChange: (event) => {
              // 재생 시작·버퍼링 때 자막 모듈이 다시 올라오므로 그때마다 내린다.
              if (player && (event.data === 1 || event.data === 3)) hideYouTubeCaptions(player);
              for (const listener of stateListeners) listener();
            },
            onApiChange: () => {
              if (player) hideYouTubeCaptions(player);
            },
            onError: (event) => {
              callbacksRef.current.onError?.(youtubeErrorMessage(event.data));
            },
          },
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        callbacksRef.current.onError?.(
          error instanceof Error ? error.message : 'YouTube 영상을 불러오지 못했습니다.',
        );
      });

    return () => {
      cancelled = true;
      window.removeEventListener('blur', handleWindowBlur);
      callbacksRef.current.onAdapterChange?.(null);
      adapter?.dispose();
      player?.destroy();
      mount.remove();
    };
  }, [kind, videoId]);

  if (kind === 'local' || kind === 'stream') {
    if (kind === 'local' && !file) return null;

    return (
      <div className="paroli-media" ref={containerRef} data-media-kind={kind}>
        <video
          ref={videoRef}
          className="paroli-video"
          playsInline
          preload="metadata"
          aria-label="학습 중인 영상"
        />
        {overlay}
      </div>
    );
  }

  if (kind === 'youtube' && videoId) {
    return (
      <div className="paroli-media" ref={containerRef} data-media-kind="youtube">
        <div ref={youtubeHostRef} className="paroli-youtube" tabIndex={-1} />
        {overlay}
      </div>
    );
  }

  return null;
}
