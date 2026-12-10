'use client';

/**
 * 콘텐츠 추가 `/add` — 'YouTube 링크 + 자막' 또는 '내 영상 파일 + 자막'.
 * 고른 방식에 해당하는 입력만 보이고, 자막 오류는 원인과 다시 고를 행동을 함께 알린다.
 * YouTube 는 자막을 '자동으로 가져오기'(기본) 또는 '직접 넣기' 중 하나만 고른다.
 * 자동은 제출할 때 한 번만 서버에 조회하고, 실패하면 링크를 남긴 채 직접 넣기로 전환할 수 있다.
 * 직접 넣기는 SRT/VTT 파일이나 시간 포함 스크립트 붙여넣기를 쓰며 서버를 부르지 않는다.
 * 영상 원본은 서버로 보내지 않고 브라우저에서만 읽는다.
 */

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';

import { AppHeader, Alert, Button, Field } from '@/components/ui';
import { toSegments, type Cue } from '@/lib/captions';
import { createItem } from '@/lib/library';
import { rememberLocalFile } from '@/components/study-player';
import {
  captionFormatFromFileName,
  isCaptionFileTooLarge,
  MediaSource,
  PASTE_CAPTION_SOURCE,
  parseYouTubeUrl,
  transcriptProvider,
  type CaptionSource,
} from '@/lib/sources';
import { parsePastedTranscript } from '@/lib/transcript-paste';

type ImportMode = 'youtube' | 'local';
type CaptionMode = 'auto' | 'manual';
type ManualKind = 'file' | 'paste';

interface YouTubeCaptionsPayload {
  title: string | null;
  cues: Cue[];
  provenance: CaptionSource;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCue(value: unknown): value is Cue {
  if (!isRecord(value)) return false;

  return (
    typeof value.id === 'string' &&
    typeof value.text === 'string' &&
    value.text.trim().length > 0 &&
    typeof value.startMs === 'number' &&
    Number.isInteger(value.startMs) &&
    value.startMs >= 0 &&
    typeof value.endMs === 'number' &&
    Number.isInteger(value.endMs) &&
    value.endMs > value.startMs
  );
}

function isYouTubeCaptionsPayload(value: unknown): value is YouTubeCaptionsPayload {
  if (!isRecord(value)) return false;

  const { title, cues, provenance } = value;
  if (!(title === null || typeof title === 'string')) return false;
  if (!Array.isArray(cues) || cues.length === 0 || !cues.every(isCue)) return false;
  if (!isRecord(provenance)) return false;
  if (
    provenance.kind !== 'youtube-auto' ||
    typeof provenance.label !== 'string' ||
    provenance.label.trim().length === 0
  ) {
    return false;
  }

  return true;
}

const DIRECT_CAPTION_HINT =
  '직접 넣기에서 자막 파일을 고르거나 스크립트를 붙여넣을 수 있습니다.';

function withDirectCaptionHint(message: string): string {
  return message.includes('직접 넣기') ? message : `${message} ${DIRECT_CAPTION_HINT}`;
}

function readYouTubeCaptionError(payload: unknown, status: number): string {
  if (isRecord(payload) && typeof payload.error === 'string' && payload.error.trim().length > 0) {
    return withDirectCaptionHint(payload.error);
  }

  switch (status) {
    case 403:
      return withDirectCaptionHint(
        '비공개이거나 로그인이 필요한 영상이라 자막을 가져올 수 없습니다.',
      );
    case 404:
      return withDirectCaptionHint(
        '이 영상에서 가져올 수 있는 영어 자막을 찾지 못했습니다.',
      );
    case 429:
      return withDirectCaptionHint('요청이 너무 잦습니다. 잠시 후 다시 시도해 주세요.');
    default:
      return withDirectCaptionHint('유튜브 자막을 가져오지 못했습니다.');
  }
}

/** 화면 갱신 뒤에 원래 조작하던 입력으로 초점을 돌려준다. */
function focusAfterRender(target: () => HTMLElement | null | undefined) {
  if (typeof window === 'undefined') return;
  window.requestAnimationFrame(() => target()?.focus());
}

export default function AddPage() {
  const router = useRouter();
  const [mode, setMode] = useState<ImportMode>('youtube');
  const [captionMode, setCaptionMode] = useState<CaptionMode>('auto');
  const [manualKind, setManualKind] = useState<ManualKind>('file');
  const [youtubeUrl, setYoutubeUrl] = useState('');
  const [clipboardMessage, setClipboardMessage] = useState<string | null>(null);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [captionFile, setCaptionFile] = useState<File | null>(null);
  const [pastedText, setPastedText] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [confirmedWarnings, setConfirmedWarnings] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoFailed, setAutoFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  // 이벤트 처리기가 붙기 전에 폼이 제출되면 파일 입력이 기본 제출로 사라진다.
  const [hydrated, setHydrated] = useState(false);

  const youtubeInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const captionInputRef = useRef<HTMLInputElement>(null);
  const pasteInputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setHydrated(true);
  }, []);

  function clearFeedback() {
    setError(null);
    setWarnings([]);
    setConfirmedWarnings(false);
    setAutoFailed(false);
    setClipboardMessage(null);
  }

  async function pasteYouTubeClipboard() {
    setClipboardMessage(null);
    if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) {
      youtubeInputRef.current?.focus();
      setClipboardMessage('입력칸을 길게 눌러 붙여넣어 주세요.');
      return;
    }
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        setClipboardMessage('클립보드가 비어 있습니다.');
        youtubeInputRef.current?.focus();
        return;
      }
      setYoutubeUrl(text);
      setError(null);
      setAutoFailed(false);
    } catch {
      youtubeInputRef.current?.focus();
      setClipboardMessage('클립보드 권한이 없어 입력칸을 선택했습니다.');
    }
  }

  function changeMode(nextMode: ImportMode) {
    if (busy) return;

    setMode(nextMode);
    clearFeedback();
  }

  function changeCaptionMode(nextMode: CaptionMode) {
    if (busy) return;

    setCaptionMode(nextMode);
    clearFeedback();
  }

  function changeManualKind(nextKind: ManualKind) {
    if (busy) return;

    setManualKind(nextKind);
    clearFeedback();
  }

  function changePastedText(event: ChangeEvent<HTMLTextAreaElement>) {
    setPastedText(event.target.value);
    setWarnings([]);
    setConfirmedWarnings(false);
    setError(null);
  }

  /** 자동 조회가 실패했을 때 링크를 남긴 채 파일 입력으로 이어 준다. */
  function switchToManual() {
    if (busy) return;

    setCaptionMode('manual');
    setManualKind('file');
    clearFeedback();
    focusAfterRender(() => captionInputRef.current);
  }

  function changeCaptionFile(event: ChangeEvent<HTMLInputElement>) {
    setCaptionFile(event.target.files?.[0] ?? null);
    setWarnings([]);
    setConfirmedWarnings(false);
    setError(null);
  }

  function focusAutoRecovery() {
    focusAfterRender(() =>
      document.querySelector<HTMLButtonElement>('[data-testid="caption-to-manual"]'),
    );
  }

  async function submitWithCaptionFile() {
    const file = captionFile;
    if (!file) return;

    if (isCaptionFileTooLarge(file.size)) {
      setError('자막 파일이 2 MiB 를 넘습니다. 더 작은 파일을 골라 주세요.');
      focusAfterRender(() => captionInputRef.current);
      return;
    }

    const format = captionFormatFromFileName(file.name);
    if (!format) {
      setError('SRT(.srt) 또는 VTT(.vtt) 자막만 읽을 수 있습니다. 다른 파일을 골라 주세요.');
      focusAfterRender(() => captionInputRef.current);
      return;
    }

    setBusy(true);

    try {
      const text = await file.text();
      const loaded = transcriptProvider.load({
        kind: 'user-file',
        text,
        format,
        label: file.name,
      });

      if (loaded.status !== 'ok') {
        setError(loaded.message);
        focusAfterRender(() => captionInputRef.current);
        return;
      }

      if (loaded.warnings.length > 0 && !confirmedWarnings) {
        setWarnings(loaded.warnings);
        setConfirmedWarnings(true);
        focusAfterRender(
          () => document.querySelector<HTMLButtonElement>('[data-testid="submit-add"]'),
        );
        return;
      }

      const segments = toSegments(loaded.cues);

      if (mode === 'youtube') {
        const videoId = parseYouTubeUrl(youtubeUrl);
        if (!videoId) {
          setError(
            'YouTube 주소를 확인해 주세요. https://www.youtube.com/watch?v=… 또는 https://youtu.be/… 형식만 열 수 있습니다.',
          );
          focusAfterRender(() => youtubeInputRef.current);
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
        focusAfterRender(() => videoInputRef.current);
        return;
      }

      const playable =
        /\.(mp4|webm)$/i.test(videoFile.name) ||
        videoFile.type === 'video/mp4' ||
        videoFile.type === 'video/webm';

      if (!playable) {
        setError('MP4 또는 WebM 영상만 재생할 수 있습니다. 다른 파일을 골라 주세요.');
        focusAfterRender(() => videoInputRef.current);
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
      focusAfterRender(() =>
        mode === 'youtube' ? youtubeInputRef.current : videoInputRef.current,
      );
    } finally {
      setBusy(false);
    }
  }

  async function submitYouTubeAuto() {
    const videoId = parseYouTubeUrl(youtubeUrl);
    if (!videoId) {
      setError(
        'YouTube 주소를 확인해 주세요. https://www.youtube.com/watch?v=… 또는 https://youtu.be/… 형식만 열 수 있습니다.',
      );
      focusAfterRender(() => youtubeInputRef.current);
      return;
    }

    setAutoFailed(false);
    setBusy(true);

    try {
      const response = await fetch('/api/youtube/captions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ videoId }),
      });

      const payload: unknown = await response.json().catch(() => null);

      if (!response.ok) {
        setError(readYouTubeCaptionError(payload, response.status));
        setAutoFailed(true);
        focusAutoRecovery();
        return;
      }

      if (!isYouTubeCaptionsPayload(payload)) {
        setError(
          withDirectCaptionHint('유튜브 자막 응답을 확인하지 못했습니다.'),
        );
        setAutoFailed(true);
        focusAutoRecovery();
        return;
      }

      const segments = toSegments(payload.cues);
      const title = payload.title?.trim() ? payload.title.trim() : `YouTube ${videoId}`;

      const item = await createItem({
        title,
        media: MediaSource.youtube(videoId),
        captionSource: payload.provenance,
        cues: payload.cues,
        segments,
      });

      router.push(`/watch/${item.id}`);
    } catch (caught) {
      const message =
        caught instanceof Error
          ? caught.message
          : '유튜브 자막을 가져오지 못했습니다. 잠시 후 다시 시도해 주세요.';
      setError(withDirectCaptionHint(message));
      setAutoFailed(true);
      focusAutoRecovery();
    } finally {
      setBusy(false);
    }
  }

  async function submitYouTubePaste() {
    const videoId = parseYouTubeUrl(youtubeUrl);
    if (!videoId) {
      setError(
        'YouTube 주소를 확인해 주세요. https://www.youtube.com/watch?v=… 또는 https://youtu.be/… 형식만 열 수 있습니다.',
      );
      focusAfterRender(() => youtubeInputRef.current);
      return;
    }

    setBusy(true);

    try {
      const cues = parsePastedTranscript(pastedText);
      const segments = toSegments(cues);

      const item = await createItem({
        title: `YouTube ${videoId}`,
        media: MediaSource.youtube(videoId),
        captionSource: PASTE_CAPTION_SOURCE,
        cues,
        segments,
      });

      router.push(`/watch/${item.id}`);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : '붙여넣은 스크립트를 읽지 못했습니다.',
      );
      focusAfterRender(() => pasteInputRef.current);
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;

    setError(null);

    if (mode === 'local') {
      if (!captionFile) {
        setError(
          '자막 파일(SRT 또는 VTT)을 함께 골라 주세요. 자막이 없으면 학습 구간을 만들 수 없습니다.',
        );
        focusAfterRender(() => captionInputRef.current);
        return;
      }

      await submitWithCaptionFile();
      return;
    }

    if (captionMode === 'auto') {
      await submitYouTubeAuto();
      return;
    }

    if (manualKind === 'file') {
      if (!captionFile) {
        setError(
          '자막 파일(SRT 또는 VTT)을 골라 주세요. 스크립트를 붙여넣으려면 입력 방식을 바꿔 주세요.',
        );
        focusAfterRender(() => captionInputRef.current);
        return;
      }

      await submitWithCaptionFile();
      return;
    }

    await submitYouTubePaste();
  }

  const inputsDisabled = !hydrated || busy;

  const captionFileField = (
    <Field
      id="caption-input"
      label="자막 파일"
      hint="SRT 또는 VTT, 2 MiB 이내. 파일에 적힌 시작·종료 시각을 그대로 씁니다."
    >
      <input
        id="caption-input"
        data-testid="caption-input"
        ref={captionInputRef}
        type="file"
        accept=".srt,.vtt,text/vtt,application/x-subrip"
        disabled={inputsDisabled}
        onChange={changeCaptionFile}
        aria-describedby="caption-input-hint"
      />
    </Field>
  );

  return (
    <div className="page">
      <AppHeader section="add" />

      <main className="page-body add-page">
        <h1 className="page-title">영상 추가</h1>
        <p className="muted add-intro">
          영상은 재생만 하고 원본을 서버에 올리지 않습니다. 자막과 진행 기록만 이 기기에 남습니다.
        </p>

        <form className="add-form" onSubmit={handleSubmit} aria-busy={busy}>
          <section className="step" aria-labelledby="add-step-video">
            <h2 className="step-title" id="add-step-video">
              영상
            </h2>

            <fieldset className="choice-field">
              <legend className="sr-only">가져오기 방식</legend>
              <div className="choice-group">
                <label className="choice-option">
                  <input
                    type="radio"
                    name="import-mode"
                    value="youtube"
                    data-testid="mode-youtube"
                    checked={mode === 'youtube'}
                    disabled={inputsDisabled}
                    onChange={() => changeMode('youtube')}
                  />
                  <span>YouTube 링크</span>
                </label>
                <label className="choice-option">
                  <input
                    type="radio"
                    name="import-mode"
                    value="local"
                    data-testid="mode-local"
                    checked={mode === 'local'}
                    disabled={inputsDisabled}
                    onChange={() => changeMode('local')}
                  />
                  <span>내 영상 파일</span>
                </label>
              </div>
            </fieldset>

            {mode === 'youtube' ? (
              <Field
                id="youtube-url"
                label="YouTube 주소"
                hint={
                  clipboardMessage ??
                  'watch·shorts·youtu.be 주소를 넣으면 공개 영어 자막을 자동으로 불러옵니다.'
                }
              >
                <div className="url-input-row">
                  <input
                    key="youtube-url"
                    id="youtube-url"
                    data-testid="youtube-url"
                    ref={youtubeInputRef}
                    type="url"
                    inputMode="url"
                    placeholder="https://www.youtube.com/watch?v=…"
                    value={youtubeUrl}
                    disabled={inputsDisabled}
                    onChange={(event) => {
                      setYoutubeUrl(event.target.value);
                      setClipboardMessage(null);
                    }}
                    aria-describedby="youtube-url-hint"
                  />
                  <Button
                    type="button"
                    data-testid="paste-youtube-url"
                    disabled={inputsDisabled}
                    onClick={() => void pasteYouTubeClipboard()}
                  >
                    붙여넣기
                  </Button>
                </div>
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
                  ref={videoInputRef}
                  type="file"
                  accept="video/mp4,video/webm"
                  disabled={inputsDisabled}
                  onChange={(event) => setVideoFile(event.target.files?.[0] ?? null)}
                  aria-describedby="video-input-hint"
                />
              </Field>
            )}
          </section>

          <section className="step" aria-labelledby="add-step-caption">
            <h2 className="step-title" id="add-step-caption">
              자막
            </h2>

            {mode === 'youtube' ? (
              <>
                <fieldset className="choice-field">
                  <legend className="sr-only">자막 가져오기 방식</legend>
                  <div className="choice-group">
                    <label className="choice-option">
                      <input
                        type="radio"
                        name="caption-mode"
                        value="auto"
                        data-testid="caption-mode-auto"
                        checked={captionMode === 'auto'}
                        disabled={inputsDisabled}
                        onChange={() => changeCaptionMode('auto')}
                      />
                      <span>자동으로 가져오기</span>
                    </label>
                    <label className="choice-option">
                      <input
                        type="radio"
                        name="caption-mode"
                        value="manual"
                        data-testid="caption-mode-manual"
                        checked={captionMode === 'manual'}
                        disabled={inputsDisabled}
                        onChange={() => changeCaptionMode('manual')}
                      />
                      <span>직접 넣기</span>
                    </label>
                  </div>
                </fieldset>

                {captionMode === 'manual' ? (
                  <>
                    <fieldset className="choice-field">
                      <legend className="sr-only">직접 넣기 방식</legend>
                      <div className="choice-group choice-group-quiet">
                        <label className="choice-option">
                          <input
                            type="radio"
                            name="manual-kind"
                            value="file"
                            data-testid="caption-manual-file"
                            checked={manualKind === 'file'}
                            disabled={inputsDisabled}
                            onChange={() => changeManualKind('file')}
                          />
                          <span>자막 파일</span>
                        </label>
                        <label className="choice-option">
                          <input
                            type="radio"
                            name="manual-kind"
                            value="paste"
                            data-testid="caption-manual-paste"
                            checked={manualKind === 'paste'}
                            disabled={inputsDisabled}
                            onChange={() => changeManualKind('paste')}
                          />
                          <span>스크립트 붙여넣기</span>
                        </label>
                      </div>
                    </fieldset>

                    {manualKind === 'file' ? captionFileField : null}
                    {manualKind === 'paste' ? (
                      <Field
                        id="caption-paste"
                        label="시간 포함 스크립트"
                        hint="각 문장 앞에 0:00처럼 시작 시각을 적습니다. 다음 시각 전까지의 줄을 한 문장으로 합치고, 종료 시각은 다음 시작이나 시작+8초, 마지막은 4초로 추정합니다."
                      >
                        <textarea
                          id="caption-paste"
                          data-testid="caption-paste"
                          ref={pasteInputRef}
                          rows={8}
                          placeholder={
                            '0:00 The city wakes slowly in the morning light.\n0:04 I make coffee and listen to the rain.'
                          }
                          value={pastedText}
                          disabled={inputsDisabled}
                          onChange={changePastedText}
                          aria-describedby="caption-paste-hint"
                        />
                      </Field>
                    ) : null}
                  </>
                ) : (
                  <p className="field-hint">
                    공개된 영어 자막을 한 번만 가져옵니다. 실패하면 링크를 남긴 채 직접 넣기로 바꿀 수
                    있습니다.
                  </p>
                )}
              </>
            ) : (
              captionFileField
            )}

            {warnings.length > 0 ? (
              <Alert tone="info">
                일부 자막 큐를 건너뛰었습니다. {warnings.join(' ')} 이대로 추가하려면 같은 버튼을 한
                번 더 눌러 주세요.
              </Alert>
            ) : null}

            {error ? <Alert testId="add-error">{error}</Alert> : null}

            {mode === 'youtube' && captionMode === 'auto' && autoFailed ? (
              <div className="button-row">
                <Button
                  data-testid="caption-to-manual"
                  type="button"
                  disabled={busy}
                  onClick={switchToManual}
                >
                  직접 넣기
                </Button>
              </div>
            ) : null}
          </section>

          <div className="form-actions">
            <Button
              data-testid="submit-add"
              type="submit"
              variant="primary"
              isLoading={busy}
              disabled={!hydrated}
            >
              {warnings.length > 0 ? '이대로 추가' : '학습 시작'}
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
