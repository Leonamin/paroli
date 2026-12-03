'use client';

/**
 * 학습 화면. 영상 → 현재 문장/번역 → 자막 목록 → 하단 고정 컨트롤.
 *
 * - 자막 행을 고르면 그 구간으로 이동하고 자동 따라가기를 잠시 멈춘다('현재 문장으로' 제공).
 * - 현재 문장의 단어를 누르거나 원문 일부를 선택하면 설명 시트가 열리고 영상은 멈춘다.
 * - 번역·설명은 사용자가 확인 버튼을 누른 뒤에만 AI 로 보낸다. 저장해 둔 결과는 바로 보여 준다.
 * - 재생 중 2초 간격, 명시적 일시정지 시 위치를 저장하고 복원 뒤에는 자동 재생하지 않는다.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { MediaPlayer } from '@/components/media-player';
import { Alert, Button, Timecode, formatTimecode } from '@/components/ui';
import type { Segment } from '@/lib/captions';
import {
  getItem,
  matchesFileIdentity,
  setMeaning as saveMeaning,
  setOffset,
  setProgress,
  setTranslation as saveTranslation,
  toggleSaved,
  type LibraryItem,
  type SegmentNotes,
} from '@/lib/library';
import {
  activeSegment,
  createPlaybackEngine,
  OFFSET_STEP_MS,
  type PlaybackEngine,
  type PlaybackState,
  type PlayerAdapter,
} from '@/lib/playback';
import {
  loadSampleFile,
  SAMPLE_EXPRESSIONS,
  sampleExpression,
  sampleTranslation,
} from '@/lib/sample';

/**
 * 방금 고른 로컬 파일을 이 탭 안에서만 기억한다.
 * 파일은 저장하지 않으므로 새로고침 뒤에는 다시 골라야 한다(계약: 원본 파일 미저장).
 */
const localFiles = new Map<string, File>();

export function rememberLocalFile(itemId: string, file: File): void {
  localFiles.set(itemId, file);
}

export function recallLocalFile(itemId: string): File | null {
  return localFiles.get(itemId) ?? null;
}

const PROGRESS_INTERVAL_MS = 2000;

type SaveState = 'idle' | 'saving' | 'saved' | 'removed' | 'error';

function normalizeExpression(expression: string): string {
  return expression.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * 저장된 문맥 뜻을 찾는다.
 * `constructor`·`__proto__` 처럼 객체 프로토타입에서 상속되는 이름은
 * 직접 저장한 적이 없으면 미저장 표현으로 본다.
 */
function storedMeaning(
  notes: Record<string, SegmentNotes>,
  segmentId: string,
  expression: string,
): string | null {
  if (!Object.hasOwn(notes, segmentId)) return null;

  const meanings = notes[segmentId]?.meanings;
  if (!meanings) return null;

  const key = normalizeExpression(expression);
  if (!Object.hasOwn(meanings, key)) return null;

  const value = meanings[key];
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

/** 샘플 사전도 상속된 이름을 걸러 내고 문자열만 쓴다. */
function sampleMeaning(expression: string): string | null {
  const key = normalizeExpression(expression);
  if (!Object.hasOwn(SAMPLE_EXPRESSIONS, key)) return null;

  const value = sampleExpression(expression);
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function ConsentPrompt({
  scope,
  description,
  onConfirm,
  onCancel,
}: {
  scope: 'translation' | 'meaning';
  description: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      className="alert alert-info"
      data-testid={`${scope}-consent`}
      role="group"
      aria-label="AI 전송 확인"
    >
      <p>
        {description} 현재 문장과 고른 표현만 AI 로 보냅니다. 영상 주소·전체 자막은 보내지
        않습니다.
      </p>
      <div className="button-row">
        <Button
          data-testid={`${scope}-consent-confirm`}
          variant="primary"
          onClick={onConfirm}
        >
          AI로 보내기
        </Button>
        <Button
          data-testid={`${scope}-consent-cancel`}
          variant="ghost"
          onClick={onCancel}
        >
          취소
        </Button>
      </div>
    </div>
  );
}

export interface StudyPlayerProps {
  item: LibraryItem;
  initialSegmentId?: string | null;
}

export function StudyPlayer({ item, initialSegmentId = null }: StudyPlayerProps) {
  const [file, setFile] = useState<File | null>(null);
  const [adapter, setAdapter] = useState<PlayerAdapter | null>(null);
  const [engine, setEngine] = useState<PlaybackEngine | null>(null);
  const [playback, setPlayback] = useState<PlaybackState | null>(null);
  const [follow, setFollow] = useState(true);
  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(null);
  const [segmentNotes, setSegmentNotes] = useState<Record<string, SegmentNotes>>(
    item.segmentNotes ?? {},
  );
  const [translationVisible, setTranslationVisible] = useState(false);
  const [translation, setTranslation] = useState<string | null>(null);
  const [translationConfirm, setTranslationConfirm] = useState(false);
  const [translationLoading, setTranslationLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sheetExpression, setSheetExpression] = useState<string | null>(null);
  const [sheetMeaning, setSheetMeaning] = useState<string | null>(null);
  const [sheetConfirm, setSheetConfirm] = useState(false);
  const [sheetLoading, setSheetLoading] = useState(false);
  const [savedExpressions, setSavedExpressions] = useState(item.savedExpressions);
  const [saveState, setSaveState] = useState<SaveState>('idle');

  const offsetRef = useRef(item.offsetMs);
  const sheetRef = useRef<HTMLElement | null>(null);
  const sentenceRef = useRef<HTMLParagraphElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const lastSaveAtRef = useRef(0);
  const wasPlayingRef = useRef(false);
  const initialSegmentAppliedRef = useRef(false);
  const displayedIdRef = useRef<string | null>(null);
  const sheetExpressionRef = useRef<string | null>(null);
  const translationRequestRef = useRef(0);
  const sheetRequestRef = useRef(0);

  /* 샘플은 정적 자산을 읽어 재생하고, 로컬 항목은 방금 고른 파일을 재사용한다. */
  useEffect(() => {
    let cancelled = false;

    if (item.captionSource.kind === 'sample') {
      loadSampleFile()
        .then((sampleFile) => {
          if (!cancelled) setFile(sampleFile);
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          setMediaError(
            error instanceof Error ? error.message : '샘플 영상을 불러오지 못했습니다.',
          );
        });
    } else if (item.media.kind === 'local') {
      setFile(recallLocalFile(item.id));
    }

    return () => {
      cancelled = true;
    };
  }, [item]);

  /* 플레이어 어댑터가 준비되면 반복·보정을 포함한 재생 엔진을 붙인다. */
  useEffect(() => {
    if (!adapter) return;

    const nextEngine = createPlaybackEngine(adapter, {
      onRepeatReleased: (reason) => {
        if (reason === 'dispose') return;
        setNotice('반복을 해제했습니다.');
      },
    });
    nextEngine.setOffsetMs(offsetRef.current);

    setEngine(nextEngine);
    const unsubscribe = nextEngine.subscribe((state) => setPlayback(state));

    return () => {
      unsubscribe();
      nextEngine.dispose();
      setEngine(null);
      setPlayback(null);
    };
  }, [adapter]);

  /* 진행 위치 저장: 재생 중 2초 간격, 재생이 멈출 때 즉시. */
  useEffect(() => {
    if (!playback) return;

    const now = Date.now();
    if (playback.status === 'playing' && !playback.paused) {
      wasPlayingRef.current = true;
      if (now - lastSaveAtRef.current >= PROGRESS_INTERVAL_MS) {
        lastSaveAtRef.current = now;
        void setProgress(item.id, playback.timeMs).catch(() => undefined);
      }
      return;
    }

    if (wasPlayingRef.current) {
      wasPlayingRef.current = false;
      lastSaveAtRef.current = now;
      void setProgress(item.id, playback.timeMs).catch(() => undefined);
    }
  }, [playback, item.id]);

  /* 저장 목록에서 넘어온 구간 링크를 한 번만 적용한다. */
  useEffect(() => {
    if (!engine || initialSegmentAppliedRef.current) return;
    // URL 을 아직 읽지 않았으면 기다린다. 링크가 없으면 이어보기로 둔다.
    if (!initialSegmentId) return;

    initialSegmentAppliedRef.current = true;

    const segment = item.segments.find((candidate) => candidate.id === initialSegmentId);
    if (!segment) return;

    setSelectedSegmentId(segment.id);
    setFollow(false);
    void engine.seekToSegment(segment);
  }, [engine, initialSegmentId, item.segments]);

  /* 시트가 열리면 초점을 옮기고, 닫히면 원래 버튼으로 돌려준다. */
  useEffect(() => {
    sheetExpressionRef.current = sheetExpression;
    if (!sheetExpression) sheetRequestRef.current += 1;

    if (!sheetExpression) return;

    const saveButton = sheetRef.current?.querySelector<HTMLElement>(
      '[data-testid="save-expression"]',
    );
    saveButton?.focus();

    return () => {
      openerRef.current?.focus();
    };
  }, [sheetExpression]);

  const offsetMs = playback?.offsetMs ?? item.offsetMs;
  const timeMs = playback?.timeMs ?? item.progressMs;
  const active = useMemo(
    () => activeSegment(item.segments, timeMs, offsetMs),
    [item.segments, timeMs, offsetMs],
  );
  const selected = useMemo(
    () =>
      selectedSegmentId
        ? (item.segments.find((segment) => segment.id === selectedSegmentId) ?? null)
        : null,
    [item.segments, selectedSegmentId],
  );
  const displayed = follow ? active : (selected ?? active);
  const displayedIndex = displayed
    ? item.segments.findIndex((segment) => segment.id === displayed.id)
    : -1;
  const displayedId = displayed?.id ?? null;

  displayedIdRef.current = displayedId;

  /* 문장이 바뀌면 이전 문장의 번역·요청은 화면에서 내린다. 늦게 온 응답도 버린다. */
  useEffect(() => {
    translationRequestRef.current += 1;
    setTranslationVisible(false);
    setTranslation(null);
    setTranslationConfirm(false);
    setTranslationLoading(false);
  }, [displayedId]);

  const repeatId = playback?.repeatSegmentId ?? null;
  const isRepeating = repeatId !== null && repeatId === displayed?.id;
  const isPlaying = playback ? !playback.paused && playback.status !== 'ended' : false;
  const rate = playback?.rate ?? 1;
  const availableRates = adapter?.availableRates() ?? [1];

  const handleAdapterChange = useCallback((next: PlayerAdapter | null) => {
    setAdapter(next);
  }, []);

  function handleReselect(nextFile: File | null) {
    if (!nextFile || item.media.kind !== 'local') return;

    const identity = {
      name: nextFile.name,
      size: nextFile.size,
      lastModified: nextFile.lastModified,
    };

    if (!matchesFileIdentity(item.media.fileIdentity, identity)) {
      setNotice('이전과 다른 파일입니다. 자막 위치가 어긋날 수 있습니다.');
    } else {
      setNotice(null);
    }

    rememberLocalFile(item.id, nextFile);
    setMediaError(null);
    setFile(nextFile);
  }

  function selectSegment(segment: Segment) {
    setSelectedSegmentId(segment.id);
    setFollow(false);
    void engine?.seekToSegment(segment);
  }

  function jumpToActive() {
    setFollow(true);
    setSelectedSegmentId(null);
    if (active) void engine?.seekToSegment(active);
  }

  function stepSegment(direction: -1 | 1) {
    if (item.segments.length === 0) return;

    const currentIndex = displayedIndex >= 0 ? displayedIndex : 0;
    const nextIndex = Math.min(
      item.segments.length - 1,
      Math.max(0, currentIndex + direction),
    );

    selectSegment(item.segments[nextIndex]);
  }

  async function togglePlay() {
    if (!engine) return;
    if (isPlaying) {
      engine.pause();
      return;
    }
    try {
      await engine.play();
      setNotice(null);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '재생을 시작하지 못했습니다.');
    }
  }

  async function replayCurrent() {
    if (!engine || !displayed) return;
    await engine.seekToSegment(displayed);
    try {
      await engine.play();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '재생을 시작하지 못했습니다.');
    }
  }

  async function toggleRepeat() {
    if (!engine || !displayed) return;

    if (isRepeating) {
      engine.disableRepeat();
      return;
    }

    setNotice(null);
    try {
      await engine.enableRepeat(displayed);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '반복을 시작하지 못했습니다.');
    }
  }

  function changeOffset(deltaMs: number) {
    if (!engine) return;

    engine.setOffsetMs(offsetRef.current + deltaMs);
    const next = engine.getOffsetMs();
    offsetRef.current = next;
    void setOffset(item.id, next).catch(() => undefined);
  }

  function changeRate(nextRate: number) {
    if (!engine) return;
    if (!engine.setRate(nextRate)) {
      setNotice('이 영상에서 지원하지 않는 배속입니다.');
    }
  }

  function applyNotes(nextNotes: Record<string, SegmentNotes>) {
    setSegmentNotes(nextNotes);
  }

  function openSheet(expression: string, opener: HTMLElement | null) {
    if (!displayed) return;

    const segmentId = displayed.id;
    const stored = storedMeaning(segmentNotes, segmentId, expression);

    openerRef.current = opener;
    sheetExpressionRef.current = expression;
    setSheetExpression(expression);
    setSheetMeaning(stored);
    setSheetConfirm(false);
    setSheetLoading(false);
    setAiError(null);
    setSaveState('idle');
    engine?.pause();

    if (stored) return;

    if (item.captionSource.kind === 'sample') {
      setSheetMeaning(sampleMeaning(expression));
      return;
    }

    setSheetConfirm(true);
  }

  function closeSheet() {
    sheetRequestRef.current += 1;
    sheetExpressionRef.current = null;
    setSheetExpression(null);
    setSheetMeaning(null);
    setSheetConfirm(false);
    setSheetLoading(false);
    setSaveState('idle');
  }

  async function requestMeaning(expression: string, text: string, segmentId: string) {
    const requestId = ++sheetRequestRef.current;
    setSheetLoading(true);

    try {
      const response = await fetch('/api/explain', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'context', text, expression }),
      });

      const stillCurrent =
        sheetRequestRef.current === requestId &&
        sheetExpressionRef.current === expression &&
        displayedIdRef.current === segmentId;

      if (!response.ok) {
        if (!stillCurrent) return;
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        setSheetLoading(false);
        setAiError(
          payload?.error ?? '표현 설명을 받지 못했습니다. AI 기능이 설정되어 있지 않습니다.',
        );
        return;
      }

      const payload = (await response.json()) as { meaningKo?: string };
      if (!payload.meaningKo) {
        if (!stillCurrent) return;
        setSheetLoading(false);
        setAiError('표현 설명을 받지 못했습니다.');
        return;
      }

      // 응답은 요청했던 구간·표현에 저장한다. 화면이 바뀌었으면 표시만 하지 않는다.
      const updated = await saveMeaning(item.id, segmentId, expression, payload.meaningKo);
      applyNotes(updated.segmentNotes ?? {});

      if (!stillCurrent) return;

      setSheetMeaning(payload.meaningKo);
      setSheetLoading(false);
      setAiError(null);
    } catch {
      if (sheetRequestRef.current !== requestId) return;
      setSheetLoading(false);
      setAiError('표현 설명을 받지 못했습니다. 네트워크를 확인해 주세요.');
    }
  }

  async function requestTranslation(text: string, segmentId: string) {
    const requestId = ++translationRequestRef.current;
    setTranslationLoading(true);

    try {
      const response = await fetch('/api/explain', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'translation', text }),
      });

      const stillCurrent =
        translationRequestRef.current === requestId && displayedIdRef.current === segmentId;

      if (!response.ok) {
        if (!stillCurrent) return;
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        setTranslationLoading(false);
        setAiError(payload?.error ?? '번역을 받지 못했습니다. AI 기능이 설정되어 있지 않습니다.');
        return;
      }

      const payload = (await response.json()) as { textKo?: string };
      if (!payload.textKo) {
        if (!stillCurrent) return;
        setTranslationLoading(false);
        setAiError('번역을 받지 못했습니다.');
        return;
      }

      // 응답은 요청했던 구간에 저장한다. 화면이 바뀌었으면 표시만 하지 않는다.
      const updated = await saveTranslation(item.id, segmentId, payload.textKo);
      applyNotes(updated.segmentNotes ?? {});

      if (!stillCurrent) return;

      setTranslation(payload.textKo);
      setTranslationVisible(true);
      setTranslationLoading(false);
      setAiError(null);
    } catch {
      if (translationRequestRef.current !== requestId) return;
      setTranslationLoading(false);
      setAiError('번역을 받지 못했습니다. 네트워크를 확인해 주세요.');
    }
  }

  function toggleTranslation() {
    if (!displayed) return;
    setAiError(null);

    if (translationVisible) {
      setTranslationVisible(false);
      return;
    }

    const stored = segmentNotes[displayed.id]?.textKo;
    if (stored) {
      setTranslation(stored);
      setTranslationVisible(true);
      setTranslationConfirm(false);
      return;
    }

    if (item.captionSource.kind === 'sample') {
      const text = sampleTranslation(displayedIndex);
      if (text) {
        setTranslation(text);
        setTranslationVisible(true);
      } else {
        setAiError('이 문장의 샘플 번역이 아직 없습니다.');
      }
      return;
    }

    setTranslationConfirm(true);
  }

  function confirmTranslation() {
    if (!displayed) return;

    setTranslationConfirm(false);
    void requestTranslation(displayed.text, displayed.id);
  }

  function confirmMeaning() {
    if (!displayed || !sheetExpression) return;

    setSheetConfirm(false);
    void requestMeaning(sheetExpression, displayed.text, displayed.id);
  }

  function handleSentenceSelection() {
    const selection = window.getSelection();
    const text = selection?.toString().trim() ?? '';

    if (!text || text.length > 80 || !text.includes(' ')) return;

    openSheet(text, sentenceRef.current);
    selection?.removeAllRanges();
  }

  async function handleSaveExpression() {
    if (!displayed || !sheetExpression || saveState === 'saving') return;

    setSaveState('saving');
    setAiError(null);

    try {
      const result = await toggleSaved(item.id, displayed.id, sheetExpression);
      const refreshed = await getItem(item.id);

      setSavedExpressions(refreshed?.savedExpressions ?? []);
      if (refreshed) applyNotes(refreshed.segmentNotes ?? {});
      setSaveState(result.saved ? 'saved' : 'removed');
    } catch (error) {
      setSaveState('error');
      setAiError(error instanceof Error ? error.message : '표현을 저장하지 못했습니다.');
    }
  }

  const normalizedSheetExpression = sheetExpression ? normalizeExpression(sheetExpression) : '';
  const isSaved = Boolean(
    displayed &&
      normalizedSheetExpression &&
      savedExpressions.some(
        (entry) => entry.segmentId === displayed.id && entry.key === normalizedSheetExpression,
      ),
  );

  const showReselect =
    item.captionSource.kind !== 'sample' && item.media.kind === 'local' && !file;

  return (
    <div className="study">
      <div className="study-main">
        <div className="study-stage">
          {mediaError ? <Alert>{mediaError}</Alert> : null}
          {notice ? <Alert tone="info">{notice}</Alert> : null}

          {showReselect ? (
            <div className="reselect">
              <p>
                영상 원본은 저장하지 않습니다. 이어 보려면 같은 파일을 다시 골라 주세요.
              </p>
              <label className="field-label" htmlFor="reselect-video">
                영상 파일 다시 선택
              </label>
              <input
                id="reselect-video"
                data-testid="reselect-video"
                type="file"
                accept="video/mp4,video/webm"
                onChange={(event) => handleReselect(event.target.files?.[0] ?? null)}
              />
            </div>
          ) : null}

          <MediaPlayer
            source={item.media}
            file={file}
            startAtMs={item.progressMs}
            onAdapterChange={handleAdapterChange}
            onError={setMediaError}
          />

          {displayed ? (
            <section className="current" aria-label="현재 문장">
              <div className="current-meta">
                <span className="segment-number">
                  {String(displayedIndex + 1).padStart(2, '0')}
                </span>
                <Timecode ms={displayed.startMs} />
                {!follow ? (
                  <Button
                    data-testid="current-sentence-jump"
                    variant="ghost"
                    onClick={jumpToActive}
                  >
                    현재 문장으로
                  </Button>
                ) : null}
              </div>

              <p
                className="sentence"
                data-testid="current-sentence"
                ref={sentenceRef}
                onMouseUp={handleSentenceSelection}
              >
                {displayed.text.split(/\s+/).map((word, index) => (
                  <span key={`${word}-${index}`}>
                    {index > 0 ? ' ' : null}
                    <button
                      type="button"
                      data-testid="word"
                      className="word"
                      onClick={(event) => openSheet(word, event.currentTarget)}
                    >
                      {word}
                    </button>
                  </span>
                ))}
              </p>

              {translationConfirm ? (
                <ConsentPrompt
                  scope="translation"
                  description="이 문장의 한국어 번역을 받을까요?"
                  onConfirm={confirmTranslation}
                  onCancel={() => setTranslationConfirm(false)}
                />
              ) : null}

              {translationLoading ? <p className="muted">번역을 받는 중…</p> : null}

              {translationVisible && translation ? (
                <p className="translation" data-testid="translation">
                  {translation}
                </p>
              ) : null}

              <div className="current-actions">
                <Button
                  data-testid="translation-toggle"
                  aria-pressed={translationVisible}
                  onClick={toggleTranslation}
                  disabled={translationLoading}
                >
                  {translationVisible ? '번역 숨기기' : '번역 보기'}
                </Button>
              </div>

              {aiError ? <Alert testId="explain-error">{aiError}</Alert> : null}

              {item.captionSource.kind !== 'sample' ? (
                <p className="muted small">
                  번역·설명은 확인을 거쳐 현재 문장과 고른 표현만 AI 로 보냅니다. 영상 주소·전체
                  자막은 보내지 않습니다.
                </p>
              ) : null}
            </section>
          ) : (
            <p className="muted">자막 구간이 없습니다. 자막 파일을 다시 확인해 주세요.</p>
          )}
        </div>

        <section className="study-list" aria-label="자막 목록">
          <h2 className="section-title">자막</h2>
          <ol className="segment-list">
            {item.segments.map((segment, index) => {
              const isCurrent = displayed?.id === segment.id;

              return (
                <li key={segment.id}>
                  <button
                    type="button"
                    data-testid="segment-row"
                    className="segment-row"
                    aria-current={isCurrent ? 'true' : undefined}
                    onClick={() => selectSegment(segment)}
                  >
                    <span className="segment-number">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <span className="segment-text">{segment.text}</span>
                    <span className="segment-side">
                      {isCurrent ? <span className="segment-state">현재</span> : null}
                      <span className="timecode">{formatTimecode(segment.startMs)}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </section>
      </div>

      <div className="study-controls" data-testid="controls">
        <div className="control-row">
          <Button
            data-testid="prev-sentence"
            aria-label="이전 문장"
            onClick={() => stepSegment(-1)}
            disabled={!engine}
          >
            이전
          </Button>
          <Button
            data-testid="play-toggle"
            aria-pressed={isPlaying}
            variant="primary"
            onClick={togglePlay}
            disabled={!engine}
          >
            {isPlaying ? '일시정지' : '재생'}
          </Button>
          <Button
            data-testid="next-sentence"
            aria-label="다음 문장"
            onClick={() => stepSegment(1)}
            disabled={!engine}
          >
            다음
          </Button>
          <Button aria-label="현재 문장 다시 듣기" onClick={replayCurrent} disabled={!engine}>
            다시 듣기
          </Button>
          <Button
            data-testid="repeat-toggle"
            aria-pressed={isRepeating}
            onClick={toggleRepeat}
            disabled={!engine || !displayed}
          >
            {isRepeating ? '반복 중' : '반복'}
          </Button>
        </div>

        <details className="control-more">
          <summary>자막·속도 조정</summary>
          <div className="control-more-body">
            <div className="control-group">
              <span className="control-label">자막 보정</span>
              <Button
                aria-label="자막 보정값 0.1초 줄이기"
                onClick={() => changeOffset(-OFFSET_STEP_MS)}
                disabled={!engine}
              >
                −0.1초
              </Button>
              <span className="timecode">{formatOffset(offsetMs)}</span>
              <Button
                aria-label="자막 보정값 0.1초 늘리기"
                onClick={() => changeOffset(OFFSET_STEP_MS)}
                disabled={!engine}
              >
                +0.1초
              </Button>
              <span className="control-label">
                값이 클수록 자막이 영상보다 먼저 표시됩니다.
              </span>
            </div>

            <div className="control-group">
              <label className="control-label" htmlFor="playback-rate">
                속도
              </label>
              <select
                id="playback-rate"
                value={rate}
                onChange={(event) => changeRate(Number(event.target.value))}
                disabled={!engine}
              >
                {availableRates.map((option) => (
                  <option key={option} value={option}>
                    {option}×
                  </option>
                ))}
              </select>
            </div>
          </div>
        </details>
      </div>

      {sheetExpression ? (
        <section
          className="explain-sheet"
          data-testid="explain-sheet"
          role="dialog"
          aria-label="표현 설명"
          ref={sheetRef}
        >
          <div className="explain-head">
            <p className="explain-expression">{sheetExpression}</p>
            <Button variant="ghost" onClick={closeSheet}>
              닫기
            </Button>
          </div>

          {sheetConfirm ? (
            <ConsentPrompt
              scope="meaning"
              description={`‘${sheetExpression}’의 문맥 속 뜻을 물어볼까요?`}
              onConfirm={confirmMeaning}
              onCancel={() => setSheetConfirm(false)}
            />
          ) : sheetLoading ? (
            <p className="muted">뜻을 찾는 중…</p>
          ) : sheetMeaning ? (
            <p className="explain-meaning">{sheetMeaning}</p>
          ) : (
            <p className="muted">이 표현의 설명이 아직 없습니다.</p>
          )}

          <Button
            data-testid="save-expression"
            variant="primary"
            onClick={handleSaveExpression}
            disabled={!displayed || saveState === 'saving'}
          >
            {saveState === 'saving' ? '저장 중…' : isSaved ? '저장 해제' : '표현 저장'}
          </Button>

          {saveState === 'saved' || saveState === 'removed' ? (
            <Alert tone="info" testId="save-status">
              {saveState === 'saved' ? '표현을 저장했습니다.' : '저장을 해제했습니다.'}
            </Alert>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

function formatOffset(offsetMs: number): string {
  const sign = offsetMs > 0 ? '+' : offsetMs < 0 ? '−' : '';
  const absolute = Math.abs(offsetMs) / 1000;
  return `${sign}${absolute.toFixed(1)}초`;
}
