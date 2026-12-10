'use client';

/**
 * 서버 다운로드 상태를 읽고 요청한다. 받는 중이면 2초마다 다시 확인한다.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

export type ServerVideoStatus = 'queued' | 'downloading' | 'ready' | 'failed';

export interface ServerVideo {
  videoId: string;
  status: ServerVideoStatus;
  title: string | null;
  progress: number;
  sizeBytes: number | null;
  error: string | null;
}

export function serverVideoUrl(videoId: string): string {
  return `/api/videos/${encodeURIComponent(videoId)}/file`;
}

const POLL_MS = 2000;

export function useServerVideo(videoId: string | null, enabled: boolean) {
  const [video, setVideo] = useState<ServerVideo | null>(null);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  const read = useCallback(async () => {
    if (!videoId) return;
    try {
      const response = await fetch(`/api/videos/${encodeURIComponent(videoId)}`, {
        credentials: 'same-origin',
      });
      if (!response.ok) throw new Error();
      const body = (await response.json()) as { video: ServerVideo | null };
      setVideo(body.video);
      setError(null);
    } catch {
      setError('서버 영상 상태를 확인하지 못했습니다.');
    } finally {
      setChecked(true);
    }
  }, [videoId]);

  useEffect(() => {
    setVideo(null);
    setChecked(false);
    if (!enabled || !videoId) return;
    void read();
  }, [enabled, videoId, read]);

  const busy = video?.status === 'queued' || video?.status === 'downloading';

  useEffect(() => {
    if (!busy) return;
    timerRef.current = window.setTimeout(() => void read(), POLL_MS);
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, [busy, video, read]);

  const request = useCallback(async () => {
    if (!videoId) return;
    setError(null);
    try {
      const response = await fetch('/api/videos', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ videoId }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        video?: ServerVideo;
        error?: string;
      };
      if (!response.ok || !body.video) throw new Error(body.error ?? '저장을 요청하지 못했습니다.');
      setVideo(body.video);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '저장을 요청하지 못했습니다.');
    }
  }, [videoId]);

  return { video, checked, error, request };
}
