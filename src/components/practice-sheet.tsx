'use client';

/**
 * 2단계 즉석 문장 연습 바텀시트.
 *
 * - 탭 1(단어 맞추기): 키보드 없이 섞인 단어 칩을 눌러 들은 문장을 재구성한다.
 * - 탭 2(쉐도잉): 실시간 음량 파형과 함께 녹음하고 원본 구간과 내 목소리를 번갈아 비교한다.
 * - 연습을 마치면 완료 체크와 함께 '핵심 표현 복습에 담기' 원탭 제안을 보여 준다.
 */

import { useEffect, useMemo, useRef, useState } from 'react';

import { BottomSheet } from '@/components/bottom-sheet';
import { Alert, Button } from '@/components/ui';
import type { Segment } from '@/lib/captions';
import {
  suggestCoreExpressions,
  tokenizeSentenceForPractice,
  type PracticeToken,
} from '@/lib/srs';

export type PracticeTab = 'assemble' | 'shadow';

interface WordChip extends PracticeToken {
  chipId: string;
  originalIndex: number;
}

export interface PracticeSheetProps {
  open: boolean;
  segment: Segment | null;
  translationText: string | null;
  savedKeys: ReadonlySet<string>;
  rate: number;
  availableRates: readonly number[];
  onClose: () => void;
  onPlayClip: (segment: Segment, rateOverride?: number) => Promise<void>;
  onPauseMedia: () => void;
  onCompletePractice: (segmentId: string) => Promise<void> | void;
  onQuickSaveExpression: (expression: string) => Promise<void>;
}

const WAVE_BAR_COUNT = 12;
const INITIAL_BARS = Array.from({ length: WAVE_BAR_COUNT }, () => 0.16);

function buildShuffledChips(tokens: readonly PracticeToken[], salt: number): WordChip[] {
  const chips: WordChip[] = tokens.map((token, index) => ({
    ...token,
    chipId: `chip-${salt}-${index}`,
    originalIndex: index,
  }));

  for (let i = chips.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [chips[i], chips[j]] = [chips[j], chips[i]];
  }

  if (chips.length >= 2 && chips.every((chip, index) => chip.originalIndex === index)) {
    [chips[0], chips[chips.length - 1]] = [chips[chips.length - 1], chips[0]];
  }

  return chips;
}

function pickSlowRate(availableRates: readonly number[]): number {
  if (availableRates.includes(0.75)) return 0.75;
  const slower = availableRates.filter((option) => option < 1).sort((a, b) => b - a);
  return slower[0] ?? 1;
}

export function PracticeSheet({
  open,
  segment,
  translationText,
  savedKeys,
  rate,
  availableRates,
  onClose,
  onPlayClip,
  onPauseMedia,
  onCompletePractice,
  onQuickSaveExpression,
}: PracticeSheetProps) {
  const [tab, setTab] = useState<PracticeTab>('assemble');
  const [shuffleSalt, setShuffleSalt] = useState(0);
  const [placedChipIds, setPlacedChipIds] = useState<string[]>([]);
  const [wrongChipId, setWrongChipId] = useState<string | null>(null);
  const [completed, setCompleted] = useState(false);
  const [savingWord, setSavingWord] = useState<string | null>(null);
  const [slowMode, setSlowMode] = useState(false);

  /* 쉐도잉 녹음 상태(메모리 내 오디오만 유지하고 서버나 DB 에 저장하지 않는다). */
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [recordedUrl, setRecordedUrl] = useState<string | null>(null);
  const [recordError, setRecordError] = useState<string | null>(null);
  const [bars, setBars] = useState<number[]>(INITIAL_BARS);
  const [comparing, setComparing] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const wrongTimerRef = useRef<number | null>(null);
  const compareTimerRef = useRef<number | null>(null);
  const recordTickRef = useRef<number | null>(null);

  const tokens = useMemo(
    () => (segment ? tokenizeSentenceForPractice(segment.text) : []),
    [segment],
  );
  const chips = useMemo(() => buildShuffledChips(tokens, shuffleSalt), [tokens, shuffleSalt]);
  const suggestions = useMemo(
    () => (segment ? suggestCoreExpressions(segment.text) : []),
    [segment],
  );
  const slowRate = useMemo(() => pickSlowRate(availableRates), [availableRates]);

  function stopWaveform() {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
    setBars(INITIAL_BARS);
  }

  function stopRecordingHardware() {
    if (recordTickRef.current !== null) {
      window.clearInterval(recordTickRef.current);
      recordTickRef.current = null;
    }
    stopWaveform();
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        // 이미 중지된 녹음기는 무시한다.
      }
    }
    recorderRef.current = null;
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
    setRecording(false);
  }

  function stopComparePlayback() {
    if (compareTimerRef.current !== null) {
      window.clearTimeout(compareTimerRef.current);
      compareTimerRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    setComparing(false);
  }

  /* 문장이 바뀌거나 시트가 닫힐 때 상태와 임시 오디오 자원을 정리한다. */
  useEffect(() => {
    setPlacedChipIds([]);
    setWrongChipId(null);
    setCompleted(false);
    setRecordError(null);
    setRecordSeconds(0);
    stopComparePlayback();
    stopRecordingHardware();

    setRecordedUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  }, [segment?.id, open]);

  useEffect(() => {
    return () => {
      if (wrongTimerRef.current !== null) window.clearTimeout(wrongTimerRef.current);
      stopComparePlayback();
      stopRecordingHardware();
    };
  }, []);

  const placedSet = useMemo(() => new Set(placedChipIds), [placedChipIds]);
  const chipById = useMemo(
    () => new Map(chips.map((chip) => [chip.chipId, chip])),
    [chips],
  );

  function markDone() {
    if (!segment) return;
    setCompleted(true);
    void onCompletePractice(segment.id);
  }

  function handleChipPick(chip: WordChip) {
    if (!segment || placedSet.has(chip.chipId)) return;

    const nextIndex = placedChipIds.length;
    const target = tokens[nextIndex];
    if (!target) return;

    if (chip.normalized === target.normalized) {
      const nextPlaced = [...placedChipIds, chip.chipId];
      setPlacedChipIds(nextPlaced);
      setWrongChipId(null);
      if (nextPlaced.length === tokens.length) {
        markDone();
      }
      return;
    }

    setWrongChipId(chip.chipId);
    if (wrongTimerRef.current !== null) window.clearTimeout(wrongTimerRef.current);
    wrongTimerRef.current = window.setTimeout(() => {
      setWrongChipId(null);
    }, 380);
  }

  function handleHint() {
    if (!segment) return;
    const target = tokens[placedChipIds.length];
    if (!target) return;

    const candidate = chips.find(
      (chip) => !placedSet.has(chip.chipId) && chip.normalized === target.normalized,
    );
    if (!candidate) return;

    const nextPlaced = [...placedChipIds, candidate.chipId];
    setPlacedChipIds(nextPlaced);
    if (nextPlaced.length === tokens.length) {
      markDone();
    }
  }

  function handleResetAssemble() {
    setPlacedChipIds([]);
    setWrongChipId(null);
    setCompleted(false);
    setShuffleSalt((prev) => prev + 1);
  }

  async function handlePlaySegment(useSlow = slowMode) {
    if (!segment) return;
    stopComparePlayback();
    await onPlayClip(segment, useSlow ? slowRate : rate);
  }

  async function toggleSlowMode() {
    const next = !slowMode;
    setSlowMode(next);
    if (segment) {
      await onPlayClip(segment, next ? slowRate : 1);
    }
  }

  async function toggleRecording() {
    if (recording) {
      stopRecordingHardware();
      return;
    }

    setRecordError(null);
    stopComparePlayback();
    onPauseMedia();

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setRecordError(
        '이 브라우저에서는 마이크 녹음을 지원하지 않습니다. 원본 듣기로 따라 읽어 보세요.',
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const chunks: Blob[] = [];
      const recorder = new MediaRecorder(stream);
      recorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };

      recorder.onstop = () => {
        if (chunks.length > 0) {
          const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
          const nextUrl = URL.createObjectURL(blob);
          setRecordedUrl((prev) => {
            if (prev) URL.revokeObjectURL(prev);
            return nextUrl;
          });
        }
        if (streamRef.current) {
          for (const track of streamRef.current.getTracks()) track.stop();
          streamRef.current = null;
        }
        stopWaveform();
        setRecording(false);
      };

      const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        try {
          const audioCtx = new AudioCtx();
          audioCtxRef.current = audioCtx;
          const source = audioCtx.createMediaStreamSource(stream);
          const analyser = audioCtx.createAnalyser();
          analyser.fftSize = 64;
          source.connect(analyser);

          const buffer = new Uint8Array(analyser.frequencyBinCount);
          const draw = () => {
            if (!audioCtxRef.current) return;
            analyser.getByteFrequencyData(buffer);
            const nextBars = Array.from({ length: WAVE_BAR_COUNT }, (_, idx) => {
              const sample = buffer[Math.min(buffer.length - 1, idx * 2)] ?? 0;
              return Math.max(0.16, Math.min(1, sample / 190));
            });
            setBars(nextBars);
            rafRef.current = window.requestAnimationFrame(draw);
          };
          rafRef.current = window.requestAnimationFrame(draw);
        } catch {
          // 오디오 시각화 실패 시에도 녹음 자체는 계속 진행한다.
        }
      }

      setRecordSeconds(0);
      if (recordTickRef.current !== null) window.clearInterval(recordTickRef.current);
      recordTickRef.current = window.setInterval(() => {
        setRecordSeconds((prev) => prev + 1);
      }, 1000);

      recorder.start();
      setRecording(true);
    } catch {
      stopRecordingHardware();
      setRecordError('마이크 권한을 확인해 주세요. 권한이 없으면 녹음할 수 없습니다.');
    }
  }

  function playRecordedAudio() {
    if (!recordedUrl || !audioRef.current) return;
    onPauseMedia();
    audioRef.current.currentTime = 0;
    void audioRef.current.play().catch(() => {
      setRecordError('녹음된 음성을 재생하지 못했습니다.');
    });
  }

  async function runComparePlayback() {
    if (!segment || !recordedUrl) return;
    stopComparePlayback();
    setComparing(true);

    const clipDurationMs = Math.max(600, segment.endMs - segment.startMs);
    await onPlayClip(segment, 1);

    compareTimerRef.current = window.setTimeout(() => {
      compareTimerRef.current = null;
      setComparing(false);
      playRecordedAudio();
    }, clipDurationMs + 250);
  }

  async function handleSaveSuggestion(word: string) {
    if (savingWord) return;
    setSavingWord(word);
    try {
      await onQuickSaveExpression(word);
    } finally {
      setSavingWord(null);
    }
  }

  return (
    <BottomSheet
      open={open && Boolean(segment)}
      onClose={onClose}
      title="문장 연습"
      subtitle="듣고 채운 뒤 따라 읽기"
      testId="practice-sheet"
      motionId="practice-sheet"
      headerExtra={
        segment ? (
          <div className="practice-audio-tools">
            <button
              type="button"
              className="chip-button"
              onClick={() => void handlePlaySegment()}
            >
              다시 듣기
            </button>
            {slowRate < 1 ? (
              <button
                type="button"
                className="chip-button"
                aria-pressed={slowMode}
                onClick={() => void toggleSlowMode()}
              >
                {slowRate}×
              </button>
            ) : null}
          </div>
        ) : null
      }
    >
      {segment ? (
        <div className="practice-body">
          <div className="segmented-control" role="tablist" aria-label="문장 연습 방식">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'assemble'}
              className={`segmented-option${tab === 'assemble' ? ' is-active' : ''}`}
              data-testid="practice-tab-assemble"
              onClick={() => setTab('assemble')}
            >
              단어 맞추기
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'shadow'}
              className={`segmented-option${tab === 'shadow' ? ' is-active' : ''}`}
              data-testid="practice-tab-shadow"
              onClick={() => setTab('shadow')}
            >
              쉐도잉 녹음
            </button>
          </div>

          {tab === 'assemble' ? (
            <div className="practice-assemble">
              <div className="practice-slots" aria-label="문장 채우기">
                {tokens.map((token, slotIndex) => {
                  const placedId = placedChipIds[slotIndex];
                  const chip = placedId ? chipById.get(placedId) : undefined;
                  const isNext = slotIndex === placedChipIds.length;

                  return (
                    <span
                      key={`slot-${slotIndex}`}
                      data-testid="practice-slot"
                      data-filled={chip ? 'true' : 'false'}
                      className={[
                        'practice-slot',
                        chip ? 'is-filled' : null,
                        isNext ? 'is-next' : null,
                      ]
                        .filter(Boolean)
                        .join(' ')}
                    >
                      {chip ? chip.display : '____'}
                    </span>
                  );
                })}
              </div>

              {translationText ? (
                <p className="practice-hint-ko">{translationText}</p>
              ) : null}

              {!completed ? (
                <>
                  <div className="practice-bank" aria-label="단어 조각">
                    {chips.map((chip) => {
                      const used = placedSet.has(chip.chipId);
                      const isWrong = wrongChipId === chip.chipId;
                      return (
                        <button
                          key={chip.chipId}
                          type="button"
                          data-testid="practice-word-chip"
                          className={[
                            'practice-chip',
                            used ? 'is-used' : null,
                            isWrong ? 'is-wrong-shake' : null,
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          disabled={used}
                          onClick={() => handleChipPick(chip)}
                        >
                          {chip.display}
                        </button>
                      );
                    })}
                  </div>

                  <div className="practice-actions-row">
                    <Button
                      variant="ghost"
                      data-testid="practice-hint"
                      onClick={handleHint}
                      disabled={placedChipIds.length >= tokens.length}
                    >
                      다음 단어 힌트
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={handleResetAssemble}
                      disabled={placedChipIds.length === 0}
                    >
                      초기화
                    </Button>
                  </div>
                </>
              ) : null}
            </div>
          ) : (
            <div className="practice-shadow">
              <p className="practice-target-quote">{segment.text}</p>
              {translationText ? (
                <p className="practice-hint-ko">{translationText}</p>
              ) : null}

              <div className="shadow-recorder-card">
                <div className="waveform-row" aria-hidden="true">
                  {bars.map((level, index) => (
                    <span
                      key={`bar-${index}`}
                      className={`waveform-bar${recording ? ' is-live' : ''}`}
                      style={{ transform: `scaleY(${level})` }}
                    />
                  ))}
                </div>

                <div className="shadow-recorder-controls">
                  <Button
                    data-testid="shadow-record-toggle"
                    variant={recording ? 'secondary' : 'primary'}
                    onClick={() => void toggleRecording()}
                  >
                    {recording ? `녹음 멈춤 (${recordSeconds}초)` : recordedUrl ? '다시 녹음' : '따라 말하기 녹음'}
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => void handlePlaySegment(false)}
                  >
                    원본 듣기
                  </Button>
                </div>

                {recordError ? <Alert tone="warning">{recordError}</Alert> : null}

                {recordedUrl ? (
                  <div className="shadow-compare-row">
                    <audio ref={audioRef} src={recordedUrl} preload="metadata" />
                    <Button onClick={playRecordedAudio}>내 목소리</Button>
                    <Button
                      data-testid="shadow-compare"
                      variant="primary"
                      onClick={() => void runComparePlayback()}
                      disabled={comparing}
                    >
                      {comparing ? '비교 재생 중…' : '원본 → 내 녹음 비교'}
                    </Button>
                  </div>
                ) : null}
              </div>

              {!completed ? (
                <Button
                  data-testid="shadow-complete"
                  variant="primary"
                  onClick={markDone}
                >
                  이 문장 연습 완료 ✓
                </Button>
              ) : null}
            </div>
          )}

          {completed ? (
            <div className="practice-complete-box" data-testid="practice-complete">
              <p className="practice-complete-title">문장 연습을 마쳤어요 ✓</p>
              <p className="muted small">
                복습 카드에 담아 두고 나중에 빈칸 퀴즈로 다시 꺼내 볼 핵심 표현을 골라 보세요.
              </p>

              {suggestions.length > 0 ? (
                <div className="practice-suggestions">
                  {suggestions.map((word) => {
                    const saved = savedKeys.has(word.trim().toLowerCase());
                    return (
                      <button
                        key={word}
                        type="button"
                        data-testid="practice-save-suggestion"
                        className={`chip-button chip-button-lime${saved ? ' is-selected' : ''}`}
                        disabled={saved || savingWord === word}
                        onClick={() => void handleSaveSuggestion(word)}
                      >
                        {saved ? `${word} · 담김 ✓` : `+ ${word}`}
                      </button>
                    );
                  })}
                </div>
              ) : null}

              <div className="practice-complete-footer">
                <Button variant="ghost" onClick={handleResetAssemble}>
                  다시 연습
                </Button>
                <Button variant="primary" onClick={onClose}>
                  계속 시청하기
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </BottomSheet>
  );
}
