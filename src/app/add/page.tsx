'use client';

/**
 * 콘텐츠 추가 `/add` — 'YouTube 링크 + 자막' 또는 '내 영상 파일 + 자막'.
 * 고른 방식에 해당하는 입력만 보이고, 자막 오류는 원인과 다시 고를 행동을 함께 알린다.
 * 영상 원본은 서버로 보내지 않고 브라우저에서만 읽는다.
 */

import { useRouter } from 'next/navigation';
import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';

import { AppHeader, Alert, Button, Field } from '@/components/ui';
import { toSegments } from '@/lib/captions';
import { createItem } from '@/lib/library';
import { rememberLocalFile } from '@/components/study-player';
import {
  captionFormatFromFileName,
  isCaptionFileTooLarge,
  MediaSource,
  parseYouTubeUrl,
  transcriptProvider,
} from '@/lib/sources';

type ImportMode = 'youtube' | 'local';

export default function AddPage() {
  const router = useRouter();
  const [mode, setMode] = useState<ImportMode>('local');
  const [youtubeUrl, setYoutubeUrl] = useState('');
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [captionFile, setCaptionFile] = useState<File | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [confirmedWarnings, setConfirmedWarnings] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // 이벤트 처리기가 붙기 전에 폼이 제출되면 파일 입력이 기본 제출로 사라진다.
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setHydrated(true);
  }, []);

  function changeMode(nextMode: ImportMode) {
    setMode(nextMode);
    setError(null);
    setWarnings([]);
    setConfirmedWarnings(false);
  }

  function changeCaptionFile(event: ChangeEvent<HTMLInputElement>) {
    setCaptionFile(event.target.files?.[0] ?? null);
    setWarnings([]);
    setConfirmedWarnings(false);
    setError(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (!captionFile) {
      setError(
        '자막 파일(SRT 또는 VTT)을 함께 골라 주세요. 자막이 없으면 학습 구간을 만들 수 없습니다.',
      );
      return;
    }

    if (isCaptionFileTooLarge(captionFile.size)) {
      setError('자막 파일이 2 MiB 를 넘습니다. 더 작은 파일을 골라 주세요.');
      return;
    }

    const format = captionFormatFromFileName(captionFile.name);
    if (!format) {
      setError('SRT(.srt) 또는 VTT(.vtt) 자막만 읽을 수 있습니다. 다른 파일을 골라 주세요.');
      return;
    }

    setBusy(true);

    try {
      const text = await captionFile.text();
      const loaded = transcriptProvider.load({
        kind: 'user-file',
        text,
        format,
        label: captionFile.name,
      });

      if (loaded.status !== 'ok') {
        setError(loaded.message);
        return;
      }

      if (loaded.warnings.length > 0 && !confirmedWarnings) {
        setWarnings(loaded.warnings);
        setConfirmedWarnings(true);
        return;
      }

      const segments = toSegments(loaded.cues);

      if (mode === 'youtube') {
        const videoId = parseYouTubeUrl(youtubeUrl);
        if (!videoId) {
          setError(
            'YouTube 주소를 확인해 주세요. https://www.youtube.com/watch?v=… 또는 https://youtu.be/… 형식만 열 수 있습니다.',
          );
          return;
        }

        const item = await createItem({
          title: `YouTube ${videoId}`,
          media: MediaSource.youtube(videoId),
          captionSource: loaded.provenance,
          cues: loaded.cues,
          segments,
        });

        router.push(`/watch/${item.id}`);
        return;
      }

      if (!videoFile) {
        setError('영상 파일(MP4 또는 WebM)을 골라 주세요.');
        return;
      }

      const playable =
        /\.(mp4|webm)$/i.test(videoFile.name) ||
        videoFile.type === 'video/mp4' ||
        videoFile.type === 'video/webm';

      if (!playable) {
        setError('MP4 또는 WebM 영상만 재생할 수 있습니다. 다른 파일을 골라 주세요.');
        return;
      }

      const item = await createItem({
        title: videoFile.name,
        media: MediaSource.local({
          name: videoFile.name,
          size: videoFile.size,
          lastModified: videoFile.lastModified,
        }),
        captionSource: loaded.provenance,
        cues: loaded.cues,
        segments,
      });

      rememberLocalFile(item.id, videoFile);
      router.push(`/watch/${item.id}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '콘텐츠를 추가하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <AppHeader />

      <main className="page-body">
        <h1 className="page-title">영상 추가</h1>
        <p className="muted">
          영상은 재생만 하고 원본을 서버에 올리지 않습니다. 자막과 진행 기록만 이 기기에 남습니다.
        </p>

        <form className="add-form" onSubmit={handleSubmit}>
          <fieldset className="mode-group">
            <legend className="field-label">가져오기 방식</legend>
            <label className="radio-row">
              <input
                type="radio"
                name="import-mode"
                value="local"
                data-testid="mode-local"
                checked={mode === 'local'}
                disabled={!hydrated}
                onChange={() => changeMode('local')}
              />
              내 영상 파일 + 자막
            </label>
            <label className="radio-row">
              <input
                type="radio"
                name="import-mode"
                value="youtube"
                data-testid="mode-youtube"
                checked={mode === 'youtube'}
                disabled={!hydrated}
                onChange={() => changeMode('youtube')}
              />
              YouTube 링크 + 자막
            </label>
          </fieldset>

          {mode === 'youtube' ? (
            <Field
              id="youtube-url"
              label="YouTube 주소"
              hint="watch·shorts 주소와 youtu.be 주소만 받습니다. 자막은 자동으로 가져오지 않습니다."
            >
              <input
                key="youtube-url"
                id="youtube-url"
                data-testid="youtube-url"
                type="url"
                inputMode="url"
                placeholder="https://www.youtube.com/watch?v=…"
                value={youtubeUrl}
                disabled={!hydrated}
                onChange={(event) => setYoutubeUrl(event.target.value)}
                aria-describedby="youtube-url-hint"
              />
            </Field>
          ) : (
            <Field
              id="video-input"
              label="영상 파일"
              hint="MP4 또는 WebM. 이 브라우저가 재생할 수 있는 파일만 열립니다."
            >
              <input
                key="video-input"
                id="video-input"
                data-testid="video-input"
                type="file"
                accept="video/mp4,video/webm"
                disabled={!hydrated}
                onChange={(event) => setVideoFile(event.target.files?.[0] ?? null)}
                aria-describedby="video-input-hint"
              />
            </Field>
          )}

          <Field
            id="caption-input"
            label="자막 파일"
            hint="SRT 또는 VTT, 2 MiB 이내. 자막이 없으면 학습 구간을 만들 수 없습니다."
          >
            <input
              id="caption-input"
              data-testid="caption-input"
              type="file"
              accept=".srt,.vtt,text/vtt,application/x-subrip"
              disabled={!hydrated}
              onChange={changeCaptionFile}
              aria-describedby="caption-input-hint"
            />
          </Field>

          {warnings.length > 0 ? (
            <Alert tone="info">
              일부 자막 큐를 건너뛰었습니다. {warnings.join(' ')} 이대로 추가하려면 같은 버튼을 한 번
              더 눌러 주세요.
            </Alert>
          ) : null}

          {error ? <Alert testId="add-error">{error}</Alert> : null}

          <div className="button-row">
            <Button
              data-testid="submit-add"
              type="submit"
              variant="primary"
              disabled={!hydrated || busy}
            >
              {busy ? '추가하는 중…' : warnings.length > 0 ? '이대로 추가' : '학습 시작'}
            </Button>
            <Button variant="ghost" type="button" onClick={() => router.push('/')}>
              돌아가기
            </Button>
          </div>
        </form>
      </main>
    </div>
  );
}
