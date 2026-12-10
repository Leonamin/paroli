'use client';

/**
 * 학습 화면. 상단 컴팩트 헤더 + 고정 영상 + 중앙 독립 스크롤 가사 + 하단 엄지 컨트롤 독.
 *
 * - 다른 문장을 탭하면 즉시 이동하고, 현재 문장의 단어를 누르면 스프링 바텀시트가 열린다.
 * - AI 동의는 기기당 최초 1회만 확인받고 이후에는 원탭 즉시 조회한다. 직접 뜻 메모도 지원한다.
 * - '문장 연습' 시트에서 단어 맞추기와 쉐도잉을 마친 문장은 학습 완료로 기록하고 핵심 표현 담기를 제안한다.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';

import { BottomSheet } from '@/components/bottom-sheet';
import { MediaPlayer } from '@/components/media-player';
import { PlayerControls } from '@/components/player-controls';
import { PracticeSheet } from '@/components/practice-sheet';
import {
  StudyReader,
  type CaptionViewMode,
  type RangeHandle,
  type RangeUnit,
  type VocabularyMode,
} from '@/components/study-reader';
import { Alert, Button, NavLink } from '@/components/ui';
import { grantAiConsent, hasAiConsent } from '@/lib/ai-consent';
import type { Segment } from '@/lib/captions';
import {
  ensureSaved,
  getItem,
  markSegmentPracticed,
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
  displaySegment,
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
import { serverVideoUrl, useServerVideo } from '@/lib/server-video';
import { tokenizeWithOffsets } from '@/lib/srs';
import { subscribeSyncStatus } from '@/lib/sync-client';
import {
  buildReadingBlocks,
  expandSelectionToParagraphs,
  selectionToWindow,
} from '@/lib/study-range';
import { classifyWord, type VocabularyBand } from '@/lib/study-vocabulary';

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

const BAND_LABEL: Record<VocabularyBand, string> = {
  basic: '기초 어휘',
  intermediate: '중급 어휘',
  advanced: '고급 어휘',
};

type SaveState = 'idle' | 'saving' | 'saved' | 'removed' | 'error';

interface RangeDraft {
  firstId: string;
  lastId: string;
  unit: RangeUnit;
  /** 문장 모드에서 마지막으로 고른 경계. 문단 모드를 껐다 켜도 되돌아온다. */
  sentenceFirstId: string;
  sentenceLastId: string;
}

interface ConfirmedRange {
  firstId: string;
  lastId: string;
}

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
        {description} 현재 문장과 고른 표현만 보냅니다.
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
  const [resyncTick, setResyncTick] = useState(0);
  const [segmentNotes, setSegmentNotes] = useState<Record<string, SegmentNotes>>(
    item.segmentNotes ?? {},
  );
  const [practicedSegmentIds, setPracticedSegmentIds] = useState<string[]>(
    item.practicedSegmentIds ?? [],
  );
  const [captionMode, setCaptionMode] = useState<CaptionViewMode>('en');
  const [peekedId, setPeekedId] = useState<string | null>(null);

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
  const [selectedTokenSpan, setSelectedTokenSpan] = useState<{ start: number; end: number } | null>(
    null,
  );
  const [memoDraft, setMemoDraft] = useState('');
  const [memoSavedNotice, setMemoSavedNotice] = useState(false);

  const [practiceSegment, setPracticeSegment] = useState<Segment | null>(null);

  const [savedExpressions, setSavedExpressions] = useState(item.savedExpressions);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [vocabularyMode, setVocabularyMode] = useState<VocabularyMode>('core');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [rangeMoreOpen, setRangeMoreOpen] = useState(false);
  const [rangeDraft, setRangeDraft] = useState<RangeDraft | null>(null);
  const [signedIn, setSignedIn] = useState(false);
  const [streamUrl, setStreamUrl] = useState<string | null>(null);
  const [mediaStartMs, setMediaStartMs] = useState(item.progressMs);
  const [hasStarted, setHasStarted] = useState(false);
  const mediaContainerRef = useRef<HTMLDivElement | null>(null);
  const autoStreamCheckedRef = useRef(false);
  const [confirmedRange, setConfirmedRange] = useState<ConfirmedRange | null>(null);

  const offsetRef = useRef(item.offsetMs);
  const normalRateRef = useRef(1);
  const sheetRef = useRef<HTMLElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const rangeOpenerRef = useRef<HTMLElement | null>(null);
  const rangeReturnRef = useRef<{ selectedSegmentId: string | null; follow: boolean } | null>(null);
  const lastSaveAtRef = useRef(0);
  const wasPlayingRef = useRef(false);
  const initialSegmentAppliedRef = useRef(false);
  /** 문장을 눌러 이동한 뒤, 재생 시계가 그 문장에 닿으면 다시 따라가기로 돌아가기 위한 표시. */
  const resyncRef = useRef<{ segmentId: string; seekDone: boolean } | null>(null);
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

  useEffect(
    () => subscribeSyncStatus((next) => setSignedIn(Boolean(next.user))),
    [],
  );

  const youtubeId = item.media.kind === 'youtube' ? item.media.videoId : null;
  const serverVideo = useServerVideo(youtubeId, signedIn);

  /* 처음 열 때 이미 서버에 받아 둔 영상이면 그 파일로 재생한다. 재생 중에는 바꾸지 않는다. */
  useEffect(() => {
    if (autoStreamCheckedRef.current || !serverVideo.checked || !youtubeId) return;
    autoStreamCheckedRef.current = true;
    if (serverVideo.video?.status === 'ready') setStreamUrl(serverVideoUrl(youtubeId));
  }, [serverVideo.checked, serverVideo.video, youtubeId]);

  /* 받는 중이던 영상이 다 받아지면 한 번 알려 준다. */
  const lastVideoStatusRef = useRef<string | null>(null);
  useEffect(() => {
    const status = serverVideo.video?.status ?? null;
    const previous = lastVideoStatusRef.current;
    lastVideoStatusRef.current = status;
    if (status === 'ready' && (previous === 'downloading' || previous === 'queued') && !streamUrl) {
      setNotice('서버 저장이 끝났습니다. 설정에서 저장한 영상으로 볼 수 있어요.');
    }
  }, [serverVideo.video?.status, streamUrl]);

  function switchToServerVideo() {
    if (!youtubeId) return;
    setMediaStartMs(playback?.timeMs ?? item.progressMs);
    setHasStarted(false);
    setStreamUrl(serverVideoUrl(youtubeId));
    setSettingsOpen(false);
  }

  useEffect(() => {
    setHasStarted(false);
  }, [adapter]);

  useEffect(() => {
    if (playback?.status === 'playing') setHasStarted(true);
  }, [playback?.status]);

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
    if (!initialSegmentId) return;

    initialSegmentAppliedRef.current = true;

    const segment = item.segments.find((candidate) => candidate.id === initialSegmentId);
    if (!segment) return;

    setSelectedSegmentId(segment.id);
    setFollow(false);
    void engine.seekToSegment(segment);
  }, [engine, initialSegmentId, item.segments]);


  const isSheetOpen = Boolean(sheetExpression);

  useEffect(() => {
    sheetExpressionRef.current = sheetExpression;
    if (!sheetExpression) sheetRequestRef.current += 1;
  }, [sheetExpression]);

  /* 시트가 열리면 저장 버튼으로 초점을 옮기고, 닫히면 원래 버튼으로 돌려준다. */
  useEffect(() => {
    if (!isSheetOpen) return;

    const frame = window.requestAnimationFrame(() => {
      const saveButton = sheetRef.current?.querySelector<HTMLElement>(
        '[data-testid="save-expression"]',
      );
      saveButton?.focus();
    });

    return () => {
      window.cancelAnimationFrame(frame);
      openerRef.current?.focus();
    };
  }, [isSheetOpen]);

  const offsetMs = playback?.offsetMs ?? item.offsetMs;
  const timeMs = playback?.timeMs ?? item.progressMs;
  const active = useMemo(
    () => displaySegment(item.segments, timeMs, offsetMs),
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

  const activeId = active?.id ?? null;
  const clockPlaying = playback ? !playback.paused && playback.status === 'playing' : false;

  /* 고른 문장으로 이동이 끝나면 재생 위치 따라가기로 돌아간다. */
  useEffect(() => {
    const pending = resyncRef.current;
    if (!pending) return;
    if (activeId === pending.segmentId || (pending.seekDone && clockPlaying)) {
      resyncRef.current = null;
      setSelectedSegmentId(null);
      setFollow(true);
    }
  }, [activeId, clockPlaying, resyncTick]);

  /* 문장이 바뀌면 이전 문장의 번역·요청과 블러 잠깐 보기를 내린다. */
  useEffect(() => {
    translationRequestRef.current += 1;
    setTranslationVisible(false);
    setTranslation(null);
    setTranslationConfirm(false);
    setTranslationLoading(false);
    setPeekedId(null);
  }, [displayedId]);

  const practicedSet = useMemo(() => new Set(practicedSegmentIds), [practicedSegmentIds]);

  const translationsMap = useMemo(() => {
    const map: Record<string, string> = {};
    item.segments.forEach((segment, index) => {
      const savedKo = segmentNotes[segment.id]?.textKo;
      if (savedKo) {
        map[segment.id] = savedKo;
        return;
      }
      if (item.captionSource.kind === 'sample') {
        const ko = sampleTranslation(index);
        if (ko) map[segment.id] = ko;
      }
    });
    return map;
  }, [item.segments, item.captionSource.kind, segmentNotes]);

  const displayedTokens = useMemo(
    () => (displayed ? tokenizeWithOffsets(displayed.text) : []),
    [displayed],
  );

  const savedKeysForDisplayed = useMemo(() => {
    const keys = new Set<string>();
    if (!displayed) return keys;
    for (const entry of savedExpressions) {
      if (entry.segmentId === displayed.id) keys.add(entry.key);
    }
    return keys;
  }, [displayed, savedExpressions]);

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

  /**
   * 문장을 누르면 그 위치로 이동한다. 이동하는 동안만 고른 문장을 붙잡아 두고,
   * 재생 시계가 그 문장에 닿거나 이동을 마친 뒤 재생 중이면 다시 재생 위치를 따라간다.
   */
  function selectSegment(segment: Segment) {
    setSelectedSegmentId(segment.id);
    setFollow(false);
    if (!engine) return;

    const pending = { segmentId: segment.id, seekDone: false };
    resyncRef.current = pending;
    void engine.seekToSegment(segment).finally(() => {
      if (resyncRef.current !== pending) return;
      pending.seekDone = true;
      setResyncTick((value) => value + 1);
    });
  }

  function cancelResync() {
    resyncRef.current = null;
  }

  /** 재생바로 옮기면 고른 문장 고정을 풀고 새 위치를 따라간다. */
  function seekFromBar(timeMs: number) {
    cancelResync();
    setSelectedSegmentId(null);
    setFollow(true);
    void engine?.seekTo(timeMs);
  }

  /** 목록만 현재 위치로 스크롤한다. 재생 시계는 건드리지 않는다. */
  function jumpToActive() {
    cancelResync();
    setFollow(true);
    setSelectedSegmentId(null);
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

  async function playPracticeClip(segment: Segment, rateOverride?: number) {
    if (!engine) return;
    if (typeof rateOverride === 'number' && Math.abs(rateOverride - rate) > 0.01) {
      engine.setRate(rateOverride);
    }
    try {
      await engine.playClip({ startMs: segment.startMs, endMs: segment.endMs });
      setNotice(null);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '구간을 재생하지 못했습니다.');
    }
  }

  async function toggleRepeat() {
    if (!engine || !displayed) return;

    if (playback?.repeatRange) {
      engine.disableRepeat();
      setConfirmedRange(null);
      setNotice('반복을 해제했습니다.');
      return;
    }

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

  /* 키보드 단축키. 이벤트는 한 번만 걸고, 최신 동작은 ref 로 읽는다. */
  const shortcutRef = useRef<{ enabled: boolean; run: (key: string) => boolean }>({
    enabled: false,
    run: () => false,
  });
  shortcutRef.current = {
    enabled: Boolean(engine) && !settingsOpen && !sheetExpression && !practiceSegment && !rangeDraft,
    run(key) {
      switch (key) {
        case ' ':
          void togglePlay();
          return true;
        case 'a':
        case 'arrowleft':
          stepSegment(-1);
          return true;
        case 'd':
        case 'arrowright':
          stepSegment(1);
          return true;
        case 's':
          void replayCurrent();
          return true;
        case 'r':
          void toggleRepeat();
          return true;
        default:
          return false;
      }
    },
  };

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (!shortcutRef.current.enabled) return;

      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="slider"]')) return;
      // 버튼·링크에 초점이 있으면 Space 는 그 요소를 누르는 키로 남긴다.
      if (event.key === ' ' && target?.closest('button, a')) return;

      if (shortcutRef.current.run(event.key.toLowerCase())) event.preventDefault();
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  function changeOffset(deltaMs: number) {
    if (!engine) return;

    engine.setOffsetMs(offsetRef.current + deltaMs);
    const next = engine.getOffsetMs();
    offsetRef.current = next;
    void setOffset(item.id, next).catch(() => undefined);
  }

  function changeRate(nextRate: number) {
    if (!engine) return;
    normalRateRef.current = nextRate;
    if (!engine.setRate(nextRate)) {
      setNotice('이 영상에서 지원하지 않는 배속입니다.');
    }
  }

  function applyNotes(nextNotes: Record<string, SegmentNotes>) {
    setSegmentNotes(nextNotes);
  }

  function loadExpressionIntoSheet(expression: string, segment: Segment) {
    const stored = storedMeaning(segmentNotes, segment.id, expression);
    sheetExpressionRef.current = expression;
    setSheetExpression(expression);
    setSheetMeaning(stored);
    setMemoDraft(stored ?? '');
    setMemoSavedNotice(false);
    setSheetConfirm(false);
    setSheetLoading(false);
    setAiError(null);
    setSaveState('idle');

    if (stored) return;

    if (item.captionSource.kind === 'sample') {
      const sample = sampleMeaning(expression);
      setSheetMeaning(sample);
      setMemoDraft(sample ?? '');
      return;
    }

    if (hasAiConsent()) {
      void requestMeaning(expression, segment.text, segment.id);
      return;
    }

    setSheetConfirm(true);
  }

  function openSheet(expression: string, opener: HTMLElement | null, tokenIndex?: number) {
    if (!displayed) return;

    openerRef.current = opener;
    engine?.pause();

    if (typeof tokenIndex === 'number' && displayedTokens[tokenIndex]) {
      setSelectedTokenSpan({ start: tokenIndex, end: tokenIndex });
    } else {
      setSelectedTokenSpan(null);
    }

    loadExpressionIntoSheet(expression, displayed);
  }

  function adjustTokenSpan(tokenIndex: number) {
    if (!displayed || !displayedTokens[tokenIndex]) return;

    let nextStart = tokenIndex;
    let nextEnd = tokenIndex;

    if (selectedTokenSpan) {
      const { start, end } = selectedTokenSpan;
      if (tokenIndex < start) {
        nextStart = tokenIndex;
        nextEnd = end;
      } else if (tokenIndex > end) {
        nextStart = start;
        nextEnd = tokenIndex;
      } else if (start === end && tokenIndex === start) {
        nextStart = start;
        nextEnd = end;
      } else if (tokenIndex === start) {
        nextStart = start + 1;
        nextEnd = end;
      } else if (tokenIndex === end) {
        nextStart = start;
        nextEnd = end - 1;
      } else {
        nextStart = tokenIndex;
        nextEnd = tokenIndex;
      }
    }

    const startOffset = displayedTokens[nextStart]?.start ?? 0;
    const endOffset = displayedTokens[nextEnd]?.end ?? displayed.text.length;
    const nextExpression = displayed.text.slice(startOffset, endOffset);

    setSelectedTokenSpan({ start: nextStart, end: nextEnd });
    loadExpressionIntoSheet(nextExpression, displayed);
  }

  function closeSheet() {
    sheetRequestRef.current += 1;
    sheetExpressionRef.current = null;
    setSheetExpression(null);
    setSheetMeaning(null);
    setSelectedTokenSpan(null);
    setMemoDraft('');
    setMemoSavedNotice(false);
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
          payload?.error ?? '표현 설명을 받지 못했습니다.',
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
      setMemoDraft(payload.meaningKo);
      setSheetLoading(false);
      setAiError(null);
    } catch {
      if (sheetRequestRef.current !== requestId) return;
      setSheetLoading(false);
      setAiError('표현 설명을 받지 못했습니다. 네트워크를 확인하거나 직접 메모해 주세요.');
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

    if (hasAiConsent()) {
      void requestTranslation(displayed.text, displayed.id);
      return;
    }

    setTranslationConfirm(true);
  }

  function confirmTranslation() {
    if (!displayed) return;

    grantAiConsent();
    setTranslationConfirm(false);
    void requestTranslation(displayed.text, displayed.id);
  }

  function confirmMeaning() {
    if (!displayed || !sheetExpression) return;

    grantAiConsent();
    setSheetConfirm(false);
    void requestMeaning(sheetExpression, displayed.text, displayed.id);
  }

  function handleSentenceSelection(text: string, opener: HTMLElement) {
    if (!text || text.length > 80 || !text.includes(' ')) return;

    openSheet(text, opener);
  }

  async function persistSampleNotesIfNeeded(segment: Segment, expression: string) {
    if (item.captionSource.kind !== 'sample') return;

    const segIndex = item.segments.findIndex((candidate) => candidate.id === segment.id);
    const ko = segIndex >= 0 ? sampleTranslation(segIndex) : null;
    if (ko && !segmentNotes[segment.id]?.textKo) {
      const updated = await saveTranslation(item.id, segment.id, ko);
      applyNotes(updated.segmentNotes ?? {});
    }

    const meaning = sampleMeaning(expression);
    if (meaning && !storedMeaning(segmentNotes, segment.id, expression)) {
      const updated = await saveMeaning(item.id, segment.id, expression, meaning);
      applyNotes(updated.segmentNotes ?? {});
    }
  }

  async function handleSaveExpression() {
    if (!displayed || !sheetExpression || saveState === 'saving') return;

    setSaveState('saving');
    setAiError(null);

    try {
      const result = await toggleSaved(item.id, displayed.id, sheetExpression);
      if (result.saved) {
        await persistSampleNotesIfNeeded(displayed, sheetExpression);
      }
      const refreshed = await getItem(item.id);

      setSavedExpressions(refreshed?.savedExpressions ?? []);
      if (refreshed) applyNotes(refreshed.segmentNotes ?? {});
      setSaveState(result.saved ? 'saved' : 'removed');
    } catch (error) {
      setSaveState('error');
      setAiError(error instanceof Error ? error.message : '표현을 저장하지 못했습니다.');
    }
  }

  async function handleSaveCustomMemo(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!displayed || !sheetExpression) return;

    const trimmed = memoDraft.trim();
    if (!trimmed) return;

    try {
      const updated = await saveMeaning(item.id, displayed.id, sheetExpression, trimmed);
      applyNotes(updated.segmentNotes ?? {});
      setSheetMeaning(trimmed);
      setSheetConfirm(false);
      setAiError(null);
      setMemoSavedNotice(true);
    } catch (error) {
      setAiError(error instanceof Error ? error.message : '메모를 저장하지 못했습니다.');
    }
  }

  function openPractice(segment: Segment) {
    engine?.pause();
    normalRateRef.current = rate;
    setPracticeSegment(segment);
  }

  function closePractice() {
    setPracticeSegment(null);
    if (engine && Math.abs(normalRateRef.current - rate) > 0.01) {
      engine.setRate(normalRateRef.current);
    }
  }

  async function handleCompletePractice(segmentId: string) {
    try {
      const updated = await markSegmentPracticed(item.id, segmentId);
      setPracticedSegmentIds(updated.practicedSegmentIds ?? []);
    } catch {
      // 일시적인 저장 오류가 나도 연습 화면은 유지한다.
    }
  }

  async function handleQuickSaveFromPractice(expression: string) {
    if (!practiceSegment) return;

    await ensureSaved(item.id, practiceSegment.id, expression);
    await persistSampleNotesIfNeeded(practiceSegment, expression);

    if (
      item.captionSource.kind !== 'sample' &&
      hasAiConsent() &&
      !storedMeaning(segmentNotes, practiceSegment.id, expression)
    ) {
      try {
        const response = await fetch('/api/explain', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            kind: 'context',
            text: practiceSegment.text,
            expression,
          }),
        });
        if (response.ok) {
          const payload = (await response.json().catch(() => null)) as { meaningKo?: string } | null;
          if (payload?.meaningKo) {
            await saveMeaning(item.id, practiceSegment.id, expression, payload.meaningKo);
          }
        }
      } catch {
        // AI 부가 설명이 실패해도 표현 저장 자체는 완료한다.
      }
    }

    const refreshed = await getItem(item.id);
    if (refreshed) {
      setSavedExpressions(refreshed.savedExpressions);
      applyNotes(refreshed.segmentNotes ?? {});
    }
  }

  const sheetBand = sheetExpression ? classifyWord(sheetExpression) : null;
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

  const readingBlocks = useMemo(() => buildReadingBlocks(item.segments), [item.segments]);
  const activeRepeatIds = playback?.repeatRange ? confirmedRange : null;
  const rangePreview = useMemo(() => {
    if (!rangeDraft) return null;

    const firstIndex = item.segments.findIndex((segment) => segment.id === rangeDraft.firstId);
    const lastIndex = item.segments.findIndex((segment) => segment.id === rangeDraft.lastId);
    if (firstIndex === -1 || lastIndex === -1 || firstIndex > lastIndex) return null;

    let paragraphCount = 0;
    if (rangeDraft.unit === 'paragraph') {
      const firstBlock = readingBlocks.findIndex((block) =>
        block.segmentIds.includes(rangeDraft.firstId),
      );
      const lastBlock = readingBlocks.findIndex((block) =>
        block.segmentIds.includes(rangeDraft.lastId),
      );
      paragraphCount = Math.max(1, lastBlock - firstBlock + 1);
    }

    return {
      firstIndex,
      lastIndex,
      count: lastIndex - firstIndex + 1,
      paragraphCount,
    };
  }, [item.segments, rangeDraft, readingBlocks]);

  /* 반복이 풀리면 확인해 둔 범위 표시도 함께 지운다. */
  useEffect(() => {
    if (playback && !playback.repeatRange) setConfirmedRange(null);
  }, [playback]);

  /* 편집 중 Escape 는 취소와 같은 동작이다. */
  useEffect(() => {
    if (!rangeDraft) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;

      event.preventDefault();
      cancelRangeEditing();
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [rangeDraft]);

  function startRangeEditing(segmentId: string, opener: HTMLElement | null) {
    engine?.pause();
    rangeOpenerRef.current = opener;
    cancelResync();
    rangeReturnRef.current = { selectedSegmentId, follow };
    setSelectedSegmentId(segmentId);
    setFollow(false);
    setNotice(null);
    setSettingsOpen(false);
    setRangeMoreOpen(false);
    setRangeDraft({
      firstId: segmentId,
      lastId: segmentId,
      unit: 'sentence',
      sentenceFirstId: segmentId,
      sentenceLastId: segmentId,
    });
  }

  function changeRangeUnit(unit: RangeUnit) {
    if (!rangeDraft || rangeDraft.unit === unit) return;

    if (unit === 'paragraph') {
      const expanded = expandSelectionToParagraphs(item.segments, rangeDraft);
      if (expanded) {
        setRangeDraft({ ...rangeDraft, ...expanded, unit });
        return;
      }

      setRangeDraft({ ...rangeDraft, unit });
      return;
    }

    setRangeDraft({
      ...rangeDraft,
      unit,
      firstId: rangeDraft.sentenceFirstId,
      lastId: rangeDraft.sentenceLastId,
    });
  }

  function moveRangeHandle(handle: RangeHandle, segmentId: string) {
    if (!rangeDraft) return;

    const targetIndex = item.segments.findIndex((segment) => segment.id === segmentId);
    if (targetIndex === -1) return;

    const firstIndex = item.segments.findIndex((segment) => segment.id === rangeDraft.firstId);
    const lastIndex = item.segments.findIndex((segment) => segment.id === rangeDraft.lastId);
    if (firstIndex === -1 || lastIndex === -1) return;

    let nextFirst = firstIndex;
    let nextLast = lastIndex;

    if (rangeDraft.unit === 'paragraph') {
      const firstBlock = readingBlocks.findIndex((block) => block.segmentIds.includes(rangeDraft.firstId));
      const lastBlock = readingBlocks.findIndex((block) => block.segmentIds.includes(rangeDraft.lastId));
      const targetBlock = readingBlocks.findIndex((block) => block.segmentIds.includes(segmentId));
      if (firstBlock === -1 || lastBlock === -1 || targetBlock === -1) return;

      if (handle === 'start') {
        const block = Math.min(targetBlock, lastBlock);
        nextFirst = item.segments.findIndex(
          (segment) => segment.id === readingBlocks[block].startId,
        );
      } else {
        const block = Math.max(targetBlock, firstBlock);
        nextLast = item.segments.findIndex(
          (segment) => segment.id === readingBlocks[block].endId,
        );
      }
    } else if (handle === 'start') {
      nextFirst = Math.min(targetIndex, lastIndex);
    } else {
      nextLast = Math.max(targetIndex, firstIndex);
    }

    if (nextFirst === firstIndex && nextLast === lastIndex) return;

    setRangeDraft({
      ...rangeDraft,
      firstId: item.segments[nextFirst].id,
      lastId: item.segments[nextLast].id,
      ...(rangeDraft.unit === 'sentence'
        ? {
            sentenceFirstId: item.segments[nextFirst].id,
            sentenceLastId: item.segments[nextLast].id,
          }
        : null),
    });
  }

  function stepRangeHandle(handle: RangeHandle, direction: -1 | 1) {
    if (!rangeDraft) return;

    const firstIndex = item.segments.findIndex((segment) => segment.id === rangeDraft.firstId);
    const lastIndex = item.segments.findIndex((segment) => segment.id === rangeDraft.lastId);
    if (firstIndex === -1 || lastIndex === -1) return;

    if (rangeDraft.unit === 'paragraph') {
      const firstBlock = readingBlocks.findIndex((block) => block.segmentIds.includes(rangeDraft.firstId));
      const lastBlock = readingBlocks.findIndex((block) => block.segmentIds.includes(rangeDraft.lastId));
      if (firstBlock === -1 || lastBlock === -1) return;

      if (handle === 'start') {
        const block = Math.max(0, Math.min(lastBlock, firstBlock + direction));
        const nextFirst = item.segments.findIndex(
          (segment) => segment.id === readingBlocks[block].startId,
        );
        if (nextFirst === firstIndex) return;
        setRangeDraft({ ...rangeDraft, firstId: item.segments[nextFirst].id });
        return;
      }

      const block = Math.min(readingBlocks.length - 1, Math.max(firstBlock, lastBlock + direction));
      const nextLast = item.segments.findIndex(
        (segment) => segment.id === readingBlocks[block].endId,
      );
      if (nextLast === lastIndex) return;
      setRangeDraft({ ...rangeDraft, lastId: item.segments[nextLast].id });
      return;
    }

    if (handle === 'start') {
      const nextFirst = Math.max(0, Math.min(lastIndex, firstIndex + direction));
      if (nextFirst === firstIndex) return;
      setRangeDraft({
        ...rangeDraft,
        firstId: item.segments[nextFirst].id,
        sentenceFirstId: item.segments[nextFirst].id,
      });
      return;
    }

    const nextLast = Math.min(
      item.segments.length - 1,
      Math.max(firstIndex, lastIndex + direction),
    );
    if (nextLast === lastIndex) return;
    setRangeDraft({
      ...rangeDraft,
      lastId: item.segments[nextLast].id,
      sentenceLastId: item.segments[nextLast].id,
    });
  }

  function cancelRangeEditing() {
    engine?.pause();
    setRangeDraft(null);

    const previous = rangeReturnRef.current;
    rangeReturnRef.current = null;
    if (previous) {
      setSelectedSegmentId(previous.selectedSegmentId);
      setFollow(previous.follow);
    }

    const opener = rangeOpenerRef.current;
    rangeOpenerRef.current = null;
    window.requestAnimationFrame(() => opener?.focus?.());
  }

  async function confirmRangeEditing() {
    if (!engine || !rangeDraft) return;

    const selectionWindow = selectionToWindow(item.segments, rangeDraft);
    if (!selectionWindow) {
      setNotice('반복할 구간을 확인하지 못했습니다. 범위를 다시 골라 주세요.');
      return;
    }

    const id = `range-${rangeDraft.firstId}-${rangeDraft.lastId}`;
    setNotice(null);

    try {
      await engine.enableRangeRepeat({ id, ...selectionWindow });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '구간 반복을 시작하지 못했습니다.');
      return;
    } finally {
      if (engine.getRepeatRange()?.id === id) {
        setConfirmedRange({ firstId: rangeDraft.firstId, lastId: rangeDraft.lastId });
        setRangeDraft(null);
        rangeReturnRef.current = null;
      }
    }

    window.requestAnimationFrame(() => {
      document.querySelector<HTMLElement>('[data-testid="repeat-toggle"]')?.focus();
    });
  }

  const practiceTranslation = practiceSegment
    ? (translationsMap[practiceSegment.id] ?? null)
    : null;

  return (
    <div className="study" data-range-editing={rangeDraft ? 'true' : 'false'}>
      <header className="watch-topbar">
        <NavLink className="watch-back-link" href="/">
          <span aria-hidden="true">‹</span>
          <span>홈</span>
        </NavLink>
        <span className="watch-title">{item.title}</span>
        <div className="watch-topbar-right">
          <span
            className="watch-progress-pill"
            data-testid="watch-progress"
            aria-label={`학습한 문장 ${practicedSet.size} / ${item.segments.length}`}
          >
            {practicedSet.size}/{item.segments.length}
          </span>
        </div>
      </header>

      <div className="study-main">
        <div className="study-stage">
          {mediaError ? <Alert>{mediaError}</Alert> : null}
          {notice ? <Alert tone="info">{notice}</Alert> : null}

          {showReselect ? (
            <div className="reselect">
              <p>
                이어 보려면 같은 파일을 다시 골라 주세요.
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
            streamUrl={streamUrl}
            containerRef={mediaContainerRef}
            startAtMs={mediaStartMs}
            onAdapterChange={handleAdapterChange}
            onError={setMediaError}
            overlay={
              adapter ? (
                <PlayerControls
                  timeMs={timeMs}
                  durationMs={playback?.durationMs ?? 0}
                  playing={isPlaying}
                  started={hasStarted}
                  passThroughUntilStarted={item.media.kind === 'youtube' && !streamUrl}
                  coverYouTubeChrome={item.media.kind === 'youtube' && !streamUrl}
                  stopped={playback?.status === 'paused' || playback?.status === 'ended'}
                  poster={youtubeId ? `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg` : null}
                  segments={item.segments}
                  offsetMs={offsetMs}
                  activeSegmentId={active?.id ?? null}
                  caption={active?.text ?? null}
                  containerRef={mediaContainerRef}
                  onTogglePlay={() => void togglePlay()}
                  onSeek={seekFromBar}
                />
              ) : null
            }
          />
        </div>

        {item.segments.length > 0 ? (
          <StudyReader
            segments={item.segments}
            displayedId={displayed?.id ?? null}
            follow={follow}
            vocabulary={vocabularyMode}
            captionMode={captionMode}
            peekedId={peekedId}
            practicedIds={practicedSet}
            translations={translationsMap}
            translationVisible={translationVisible}
            selectedTokenSpan={selectedTokenSpan}
            range={rangeDraft}
            repeatRange={activeRepeatIds}
            onSelectSegment={selectSegment}
            onOpenWord={openSheet}
            onSelectText={handleSentenceSelection}
            onTogglePeek={(segmentId) =>
              setPeekedId((prev) => (prev === segmentId ? null : segmentId))
            }
            onStartRange={startRangeEditing}
            onMoveHandle={moveRangeHandle}
            onStepHandle={stepRangeHandle}
            onScrollAway={() => {
              cancelResync();
              setFollow(false);
            }}
            onJumpToCurrent={jumpToActive}
          >
            {displayed ? (
              <>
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

                {aiError && !sheetExpression ? <Alert testId="explain-error">{aiError}</Alert> : null}

                <div className="reader-actions">
                  <Button
                    data-testid="open-practice"
                    className="button-practice"
                    onClick={() => openPractice(displayed)}
                    disabled={Boolean(rangeDraft)}
                  >
                    문장 연습
                  </Button>
                  <Button
                    data-testid="translation-toggle"
                    aria-pressed={translationVisible}
                    onClick={toggleTranslation}
                    disabled={translationLoading || Boolean(rangeDraft)}
                  >
                    {translationVisible ? '번역 숨기기' : '번역 보기'}
                  </Button>
                  <Button
                    onClick={replayCurrent}
                    aria-keyshortcuts="S"
                    title="다시 듣기 (S)"
                    disabled={!engine || Boolean(rangeDraft)}
                  >
                    다시 듣기
                  </Button>
                  <Button
                    data-testid="range-select"
                    aria-pressed={Boolean(rangeDraft)}
                    onClick={(event) => startRangeEditing(displayed.id, event.currentTarget)}
                    disabled={!engine || Boolean(rangeDraft)}
                  >
                    구간 선택
                  </Button>
                </div>
              </>
            ) : null}
          </StudyReader>
        ) : (
          <p className="muted">자막 구간이 없습니다. 자막 파일을 다시 확인해 주세요.</p>
        )}
      </div>

      <div className="study-controls" data-testid="controls" aria-label="재생 제어">
        <div className="controls-rail">
          {rangeDraft ? (
            <div
              className="range-editor"
              role="group"
              aria-label="구간 선택 편집"
              data-motion="range-editor"
            >
              <div className="range-editor-row">
                <span className="control-label">범위 단위</span>
                <Button
                  data-testid="range-unit-sentence"
                  aria-pressed={rangeDraft.unit === 'sentence'}
                  onClick={() => changeRangeUnit('sentence')}
                >
                  문장
                </Button>
                <Button
                  data-testid="range-unit-paragraph"
                  aria-pressed={rangeDraft.unit === 'paragraph'}
                  onClick={() => changeRangeUnit('paragraph')}
                >
                  문단
                </Button>
                <span
                  className="range-preview"
                  data-testid="range-preview"
                  aria-live="polite"
                >
                  {rangePreview
                    ? `${rangePreview.count}개 문장 선택${
                        rangePreview.paragraphCount > 0
                          ? `, 문단 ${rangePreview.paragraphCount}개`
                          : ''
                      }`
                    : '범위를 확인하지 못했습니다'}
                </span>
              </div>

              <div className="range-editor-row range-editor-actions">
                <Button data-testid="range-cancel" onClick={cancelRangeEditing}>
                  취소
                </Button>
                <Button
                  data-testid="range-repeat"
                  variant="primary"
                  onClick={confirmRangeEditing}
                  disabled={!engine}
                >
                  구간 반복
                </Button>
              </div>

              <div className="range-editor-more">
                <button
                  type="button"
                  className="chip-button range-more-toggle"
                  aria-expanded={rangeMoreOpen}
                  onClick={() => setRangeMoreOpen((prev) => !prev)}
                >
                  {rangeMoreOpen ? '경계 미세 조절 닫기' : '경계 미세 조절'}
                </button>
                {rangeMoreOpen ? (
                  <div className="range-editor-more-body">
                    <div className="range-editor-row">
                      <span className="control-label">시작</span>
                      <Button
                        aria-label="시작 경계를 한 단위 앞으로"
                        onClick={() => stepRangeHandle('start', -1)}
                      >
                        −1
                      </Button>
                      <Button
                        aria-label="시작 경계를 한 단위 뒤로"
                        onClick={() => stepRangeHandle('start', 1)}
                      >
                        +1
                      </Button>
                      <span className="control-label">끝</span>
                      <Button
                        aria-label="끝 경계를 한 단위 앞으로"
                        onClick={() => stepRangeHandle('end', -1)}
                      >
                        −1
                      </Button>
                      <Button
                        aria-label="끝 경계를 한 단위 뒤로"
                        onClick={() => stepRangeHandle('end', 1)}
                      >
                        +1
                      </Button>
                    </div>

                  </div>
                ) : null}
              </div>
            </div>
          ) : (
            <>
              <div className="control-row mode-row">
                <div className="caption-mode-pills" role="group" aria-label="자막 보기 모드">
                  <button
                    type="button"
                    data-testid="caption-mode-view-en"
                    className={`caption-mode-pill${captionMode === 'en' ? ' is-active' : ''}`}
                    aria-pressed={captionMode === 'en'}
                    onClick={() => setCaptionMode('en')}
                  >
                    영어
                  </button>
                  <button
                    type="button"
                    data-testid="caption-mode-view-blind"
                    className={`caption-mode-pill${captionMode === 'blind' ? ' is-active' : ''}`}
                    aria-pressed={captionMode === 'blind'}
                    onClick={() => setCaptionMode('blind')}
                  >
                    블러
                  </button>
                  <button
                    type="button"
                    data-testid="caption-mode-view-bilingual"
                    className={`caption-mode-pill${captionMode === 'bilingual' ? ' is-active' : ''}`}
                    aria-pressed={captionMode === 'bilingual'}
                    onClick={() => setCaptionMode('bilingual')}
                  >
                    한영
                  </button>
                </div>
              </div>
              <div className="control-row transport-row">
                <div className="transport-side transport-side-start">
                  <Button
                    data-testid="open-settings"
                    className="transport-button settings-trigger"
                    aria-label="재생 속도 및 자막 설정"
                    aria-expanded={settingsOpen}
                    onClick={() => setSettingsOpen(true)}
                  >
                    <svg
                      className="settings-trigger-icon"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <line x1="4" y1="8" x2="20" y2="8" />
                      <line x1="4" y1="16" x2="20" y2="16" />
                      <circle cx="9" cy="8" r="2" fill="currentColor" />
                      <circle cx="15" cy="16" r="2" fill="currentColor" />
                    </svg>
                    <span>{rate}×</span>
                  </Button>
                  <Button
                    data-testid="prev-sentence"
                    className="transport-button"
                    aria-keyshortcuts="A ArrowLeft"
                    title="이전 문장 (A, ←)"
                    aria-label="이전 문장"
                    onClick={() => stepSegment(-1)}
                    disabled={!engine}
                  >
                    이전
                  </Button>
                </div>
                <Button
                  data-testid="play-toggle"
                  aria-keyshortcuts="Space"
                  title="재생/일시정지 (Space)"
                  aria-pressed={isPlaying}
                  variant="primary"
                  className="play-button"
                  onClick={togglePlay}
                  disabled={!engine}
                >
                  {isPlaying ? '일시정지' : '재생'}
                </Button>
                <div className="transport-side transport-side-end">
                  <Button
                    data-testid="next-sentence"
                    className="transport-button"
                    aria-keyshortcuts="D ArrowRight"
                    title="다음 문장 (D, →)"
                    aria-label="다음 문장"
                    onClick={() => stepSegment(1)}
                    disabled={!engine}
                  >
                    다음
                  </Button>
                  <Button
                    data-testid="repeat-toggle"
                    className="transport-button"
                    aria-keyshortcuts="R"
                    title="반복 (R)"
                    aria-pressed={Boolean(playback?.repeatRange) || isRepeating}
                    onClick={toggleRepeat}
                    disabled={!engine || !displayed}
                  >
                    <span className="transport-label-long">
                      {playback?.repeatRange ? '반복 해제' : isRepeating ? '반복 중' : '반복'}
                    </span>
                    <span className="transport-label-short">
                      {playback?.repeatRange || isRepeating ? '해제' : '반복'}
                    </span>
                  </Button>
                </div>
              </div>

              {playback?.repeatRange ? (
                <span className="repeat-status" data-testid="repeat-status" role="status">
                  반복 중
                </span>
              ) : null}
            </>
          )}
        </div>
      </div>

      <BottomSheet
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title="재생 설정"
        testId="settings-sheet"
        motionId="settings-sheet"
      >
        <div className="settings-sheet-grid">
          {youtubeId && signedIn ? (
            <section className="settings-card" aria-label="서버 저장">
              <div className="settings-card-head">
                <span className="settings-card-title">서버 저장</span>
              </div>
              <div className="media-source-row" data-testid="server-video">
                {streamUrl ? (
                  <span>서버에 저장한 영상으로 재생 중</span>
                ) : serverVideo.video?.status === 'ready' ? (
                  <Button data-testid="server-video-play" onClick={switchToServerVideo}>
                    저장한 영상으로 보기
                  </Button>
                ) : serverVideo.video?.status === 'queued' ? (
                  <span>저장 대기 중</span>
                ) : serverVideo.video?.status === 'downloading' ? (
                  <span data-testid="server-video-progress">
                    서버에 저장 중 {serverVideo.video.progress}%
                  </span>
                ) : (
                  <>
                    <Button
                      data-testid="server-video-request"
                      onClick={() => void serverVideo.request()}
                      disabled={!serverVideo.checked}
                    >
                      {serverVideo.video?.status === 'failed' ? '다시 저장' : '서버에 저장'}
                    </Button>
                    {serverVideo.video?.status === 'failed' && serverVideo.video.error ? (
                      <span>{serverVideo.video.error}</span>
                    ) : null}
                  </>
                )}
                {serverVideo.error ? <span>{serverVideo.error}</span> : null}
              </div>
              {!streamUrl ? (
                <p className="field-hint">저장한 영상은 YouTube 화면 요소 없이 재생됩니다.</p>
              ) : null}
            </section>
          ) : null}

          <section className="settings-card" aria-label="재생 속도">
            <div className="settings-card-head">
              <span className="settings-card-title">재생 속도</span>
              <span className="settings-card-value">{rate}×</span>
            </div>
            <div className="rate-chips-grid" role="group" aria-label="배속 선택">
              {availableRates.map((option) => {
                const selectedRate = Math.abs(option - rate) < 0.001;
                return (
                  <button
                    key={option}
                    type="button"
                    data-testid="rate-option"
                    data-rate={option}
                    className={`chip-button rate-chip${selectedRate ? ' is-selected' : ''}`}
                    aria-pressed={selectedRate}
                    disabled={!engine}
                    onClick={() => changeRate(option)}
                  >
                    {option}×
                  </button>
                );
              })}
            </div>
          </section>

          <section className="settings-card" aria-label="자막 싱크 보정">
            <div className="settings-card-head">
              <span className="settings-card-title">자막 싱크 보정</span>
              <div className="settings-card-value-row">
                <span className="timecode settings-offset-value" data-testid="offset-value">
                  {formatOffset(offsetMs)}
                </span>
                {offsetMs !== 0 ? (
                  <button
                    type="button"
                    className="chip-button"
                    disabled={!engine}
                    onClick={() => changeOffset(-offsetMs)}
                  >
                    초기화
                  </button>
                ) : null}
              </div>
            </div>
            <div className="offset-stepper-row">
              <Button
                variant="secondary"
                aria-label="자막 보정값 0.5초 줄이기"
                onClick={() => changeOffset(-OFFSET_STEP_MS * 5)}
                disabled={!engine}
              >
                −0.5초
              </Button>
              <Button
                variant="secondary"
                aria-label="자막 보정값 0.1초 줄이기"
                onClick={() => changeOffset(-OFFSET_STEP_MS)}
                disabled={!engine}
              >
                −0.1초
              </Button>
              <Button
                variant="secondary"
                aria-label="자막 보정값 0.1초 늘리기"
                onClick={() => changeOffset(OFFSET_STEP_MS)}
                disabled={!engine}
              >
                +0.1초
              </Button>
              <Button
                variant="secondary"
                aria-label="자막 보정값 0.5초 늘리기"
                onClick={() => changeOffset(OFFSET_STEP_MS * 5)}
                disabled={!engine}
              >
                +0.5초
              </Button>
            </div>
            <p className="field-hint">값이 클수록 자막이 영상보다 먼저 표시됩니다.</p>
          </section>

          <section className="settings-card" aria-label="어휘 강조">
            <div className="settings-card-head">
              <span className="settings-card-title">어휘 밑줄</span>
              <span className="vocab-legend" aria-label="어휘 등급 범례">
                <span className="vocab-legend-item level-basic">기초</span>
                <span className="vocab-legend-item level-intermediate">중급</span>
                <span className="vocab-legend-item level-advanced">고급</span>
              </span>
            </div>
            <div className="segmented-control segmented-control-3" role="group" aria-label="어휘 강조 범위">
              <button
                type="button"
                data-testid="vocab-core"
                className={`segmented-option${vocabularyMode === 'core' ? ' is-active' : ''}`}
                aria-pressed={vocabularyMode === 'core'}
                onClick={() => setVocabularyMode('core')}
              >
                핵심
              </button>
              <button
                type="button"
                data-testid="vocab-all"
                className={`segmented-option${vocabularyMode === 'all' ? ' is-active' : ''}`}
                aria-pressed={vocabularyMode === 'all'}
                onClick={() => setVocabularyMode('all')}
              >
                전체
              </button>
              <button
                type="button"
                data-testid="vocab-off"
                className={`segmented-option${vocabularyMode === 'off' ? ' is-active' : ''}`}
                aria-pressed={vocabularyMode === 'off'}
                onClick={() => setVocabularyMode('off')}
              >
                끄기
              </button>
            </div>
          </section>
        </div>
      </BottomSheet>

      <BottomSheet
        open={Boolean(sheetExpression)}
        onClose={closeSheet}
        title={sheetExpression ?? ''}
        subtitle={sheetBand ? BAND_LABEL[sheetBand] : undefined}
        testId="explain-sheet"
        motionId="expression-sheet"
        sheetRef={sheetRef}
      >
        {displayed && displayedTokens.length > 1 ? (
          <div className="token-span-section">
            <p className="muted small">앞뒤 단어를 눌러 범위를 넓히세요</p>
            <div className="token-span-picker" role="group" aria-label="표현 범위 확장">
              {displayedTokens.map((entry) => {
                const selectedToken =
                  selectedTokenSpan !== null &&
                  entry.index >= selectedTokenSpan.start &&
                  entry.index <= selectedTokenSpan.end;
                return (
                  <button
                    key={`${entry.index}-${entry.token}`}
                    type="button"
                    data-testid="idiom-token"
                    className={`chip-button${selectedToken ? ' is-selected' : ''}`}
                    aria-pressed={selectedToken}
                    onClick={() => adjustTokenSpan(entry.index)}
                  >
                    {entry.token}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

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
          <p className="muted">저장된 뜻이 없습니다.</p>
        )}

        {aiError ? <Alert testId="explain-error">{aiError}</Alert> : null}

        <form className="meaning-memo-form" onSubmit={handleSaveCustomMemo}>
          <label className="sr-only" htmlFor="meaning-memo-input">
            직접 뜻 메모
          </label>
          <input
            id="meaning-memo-input"
            data-testid="meaning-memo-input"
            type="text"
            placeholder="뜻이나 메모"
            value={memoDraft}
            onChange={(event) => {
              setMemoDraft(event.target.value);
              setMemoSavedNotice(false);
            }}
          />
          <Button type="submit" disabled={memoDraft.trim().length === 0}>
            메모 저장
          </Button>
        </form>

        {memoSavedNotice ? (
          <Alert tone="success">뜻 메모를 저장했습니다.</Alert>
        ) : null}

        <div className="sheet-primary-action">
          <Button
            data-testid="save-expression"
            variant="primary"
            onClick={handleSaveExpression}
            disabled={!displayed || saveState === 'saving'}
          >
            {saveState === 'saving' ? '저장 중…' : isSaved ? '저장 해제' : '표현 저장'}
          </Button>
        </div>

        {saveState === 'saved' || saveState === 'removed' ? (
          <Alert tone="info" testId="save-status">
            {saveState === 'saved' ? '표현을 저장했습니다.' : '저장을 해제했습니다.'}
          </Alert>
        ) : null}
      </BottomSheet>

      <PracticeSheet
        open={Boolean(practiceSegment)}
        segment={practiceSegment}
        translationText={practiceTranslation}
        savedKeys={savedKeysForDisplayed}
        rate={rate}
        availableRates={availableRates}
        onClose={closePractice}
        onPlayClip={playPracticeClip}
        onPauseMedia={() => engine?.pause()}
        onCompletePractice={handleCompletePractice}
        onQuickSaveExpression={handleQuickSaveFromPractice}
      />
    </div>
  );
}

function formatOffset(offsetMs: number): string {
  const sign = offsetMs > 0 ? '+' : offsetMs < 0 ? '−' : '';
  const absolute = Math.abs(offsetMs) / 1000;
  return `${sign}${absolute.toFixed(1)}초`;
}
