'use client';

/**
 * 가사형 읽기 화면.
 *
 * - 자막을 한 벌만 이어서 그린다. 현재 문장만 진한 잉크색으로 강조하고 앞뒤 문장은 보조색으로 둔다.
 * - 다른 문장을 탭하면 즉시 이동하고, 현재 문장 단어 탭(뜻/숙어 시트), 빈 여백 길게 누르기(구간 반복)를 지원한다.
 * - 듣기 블러 모드에서는 흐리게 가렸다가 탭하면 해당 문장을 부드럽게 드러낸다.
 */

import { useEffect, useMemo, useRef, type ReactNode } from 'react';

import type { Segment } from '@/lib/captions';
import { buildReadingBlocks } from '@/lib/study-range';
import {
  classifyWord,
  normalizeHeadword,
  type VocabularyBand,
} from '@/lib/study-vocabulary';

export type RangeUnit = 'sentence' | 'paragraph';
export type RangeHandle = 'start' | 'end';
export type VocabularyMode = 'core' | 'all' | 'off';
export type CaptionViewMode = 'en' | 'blind' | 'bilingual';

export interface ReaderRange {
  firstId: string;
  lastId: string;
  unit: RangeUnit;
}

export interface ReaderRepeatRange {
  firstId: string;
  lastId: string;
}

export interface StudyReaderProps {
  segments: readonly Segment[];
  displayedId: string | null;
  follow: boolean;
  vocabulary: VocabularyMode;
  captionMode?: CaptionViewMode;
  peekedId?: string | null;
  practicedIds?: ReadonlySet<string>;
  translations?: Readonly<Record<string, string>>;
  translationVisible?: boolean;
  selectedTokenSpan?: { start: number; end: number } | null;
  range: ReaderRange | null;
  repeatRange: ReaderRepeatRange | null;
  onSelectSegment: (segment: Segment) => void;
  onOpenWord: (word: string, opener: HTMLElement, tokenIndex: number) => void;
  onSelectText: (text: string, opener: HTMLElement) => void;
  onTogglePeek?: (segmentId: string) => void;
  onStartRange: (segmentId: string, opener: HTMLElement | null) => void;
  onMoveHandle: (handle: RangeHandle, segmentId: string) => void;
  onStepHandle: (handle: RangeHandle, direction: -1 | 1) => void;
  onScrollAway: () => void;
  onJumpToCurrent: () => void;
  /** 현재 문장 아래(번역·동의·현재 문장 조작)에 들어갈 내용. */
  children?: ReactNode;
}

const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_PX = 10;
const AUTO_SCROLL_GUARD_MS = 1200;
const CLICK_SUPPRESS_MS = 500;

const BAND_LABEL: Record<VocabularyBand, string> = {
  basic: '기초',
  intermediate: '중급',
  advanced: '고급',
};

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function indexOfId(segments: readonly Segment[], id: string): number {
  return segments.findIndex((segment) => segment.id === id);
}

function inSelection(index: number, firstIndex: number, lastIndex: number): boolean {
  return firstIndex !== -1 && lastIndex !== -1 && index >= firstIndex && index <= lastIndex;
}

/**
 * 한 문장 안에서 강조할 어휘를 고른다.
 * 핵심 모드는 문장당 최대 4개, 같은 표제어는 처음 한 번만. 등급이 확실한 단어만 쓴다.
 */
function vocabularyBand(
  word: string,
  mode: VocabularyMode,
  seen: Set<string>,
): VocabularyBand | null {
  if (mode === 'off') return null;

  const band = classifyWord(word);
  if (!band) return null;

  const headword = normalizeHeadword(word);
  if (headword.length === 0 || seen.has(headword)) return null;
  if (mode === 'core' && seen.size >= 4) return null;

  seen.add(headword);
  return band;
}

export function StudyReader({
  segments,
  displayedId,
  follow,
  vocabulary,
  captionMode = 'en',
  peekedId = null,
  practicedIds,
  translations,
  translationVisible = false,
  selectedTokenSpan = null,
  range,
  repeatRange,
  onSelectSegment,
  onOpenWord,
  onSelectText,
  onTogglePeek,
  onStartRange,
  onMoveHandle,
  onStepHandle,
  onScrollAway,
  onJumpToCurrent,
  children,
}: StudyReaderProps) {
  const listRef = useRef<HTMLOListElement | null>(null);
  const startHandleRef = useRef<HTMLButtonElement | null>(null);
  const autoScrollUntilRef = useRef(0);
  const suppressClickUntilRef = useRef(0);
  const longPressRef = useRef<{
    timer: number;
    startX: number;
    startY: number;
    pointerId: number;
    element: HTMLElement;
  } | null>(null);
  const dragRef = useRef<{ handle: RangeHandle; pointerId: number } | null>(null);
  const scrollAwayRef = useRef(onScrollAway);
  scrollAwayRef.current = onScrollAway;

  const rangeIndices = useMemo(() => {
    if (!range) return null;
    return {
      first: indexOfId(segments, range.firstId),
      last: indexOfId(segments, range.lastId),
    };
  }, [range, segments]);

  const repeatIndices = useMemo(() => {
    if (!repeatRange) return null;
    return {
      first: indexOfId(segments, repeatRange.firstId),
      last: indexOfId(segments, repeatRange.lastId),
    };
  }, [repeatRange, segments]);

  /* 문단 모델에서 각 읽기 문단의 첫 문장을 표시해 문단 사이 여백을 준다. */
  const paragraphStartIds = useMemo(() => {
    const starts = new Set<string>();
    const blocks = buildReadingBlocks(segments);
    for (let index = 1; index < blocks.length; index += 1) {
      starts.add(blocks[index].segmentIds[0]);
    }
    return starts;
  }, [segments]);

  const wasEditingRef = useRef(false);

  /*
   * 편집을 처음 열 때 시작 손잡이를 가시 영역 가운데로 옮기고 초점을 둔다.
   * 짧은 첫 문장은 이때 문장과 시작·끝 손잡이가 함께 보인다.
   */
  useEffect(() => {
    const start = startHandleRef.current;
    if (range && !wasEditingRef.current && start) {
      start.focus({ preventScroll: true });
      start.scrollIntoView({
        block: 'center',
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
    }
    wasEditingRef.current = Boolean(range);
  }, [range]);

  /* 현재 문장을 따라간다. 직접 스크롤하면 부모가 따라가기를 멈춘다. */
  useEffect(() => {
    if (!follow || !displayedId) return;

    const row = listRef.current?.querySelector<HTMLElement>(
      `[data-segment-id="${CSS.escape(displayedId)}"]`,
    );
    if (!row) return;

    autoScrollUntilRef.current = Date.now() + AUTO_SCROLL_GUARD_MS;
    row.scrollIntoView({
      block: 'center',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  }, [displayedId, follow]);

  function notifyScrollAway() {
    if (Date.now() < autoScrollUntilRef.current) return;
    scrollAwayRef.current();
  }

  useEffect(() => {
    function handleWindowScroll() {
      notifyScrollAway();
    }

    window.addEventListener('scroll', handleWindowScroll, true);
    return () => window.removeEventListener('scroll', handleWindowScroll, true);
  }, []);

  function clearLongPress(): void {
    if (!longPressRef.current) return;
    window.clearTimeout(longPressRef.current.timer);
    longPressRef.current = null;
  }

  /* 길게 누르기: 이동·스크롤·포커스 해제·언마운트에서 타이머를 정리한다. */
  useEffect(() => {
    function handlePointerMove(event: PointerEvent) {
      const pending = longPressRef.current;
      if (!pending) return;

      if (
        Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY) >
        LONG_PRESS_MOVE_PX
      ) {
        clearLongPress();
      }
    }

    const cancel = () => clearLongPress();

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', cancel);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('scroll', cancel, true);
    window.addEventListener('blur', cancel);

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', cancel);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('scroll', cancel, true);
      window.removeEventListener('blur', cancel);
      window.clearTimeout(longPressRef.current?.timer);
      longPressRef.current = null;
    };
  }, []);

  function handleLongPressStart(event: React.PointerEvent<HTMLLIElement>, segmentId: string) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;

    const target = event.target as HTMLElement;
    // 단어·탐색·손잡이 조작은 길게 누르기에서 제외한다.
    if (target.closest('button, a, input, select, textarea')) return;
    if (window.getSelection()?.toString().trim()) return;

    clearLongPress();
    const element = event.currentTarget;

    const timer = window.setTimeout(() => {
      longPressRef.current = null;
      suppressClickUntilRef.current = Date.now() + CLICK_SUPPRESS_MS;
      onStartRange(segmentId, element);
    }, LONG_PRESS_MS);

    longPressRef.current = {
      timer,
      startX: event.clientX,
      startY: event.clientY,
      pointerId: event.pointerId,
      element,
    };
  }

  function handleClickCapture(event: React.MouseEvent<HTMLOListElement>) {
    if (Date.now() >= suppressClickUntilRef.current) return;

    suppressClickUntilRef.current = 0;
    event.preventDefault();
    event.stopPropagation();
  }

  function handleContextMenu(event: React.MouseEvent<HTMLOListElement>) {
    if (Date.now() < suppressClickUntilRef.current) event.preventDefault();
  }

  function handleHandlePointerDown(event: React.PointerEvent<HTMLButtonElement>, handle: RangeHandle) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;

    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = { handle, pointerId: event.pointerId };
  }

  function handleHandlePointerMove(event: React.PointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    // 화면에 실제로 그려진 문장 경계로 다시 판정한다(리사이즈·글자 확대 포함).
    const target = document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null;
    const row = target?.closest<HTMLElement>('[data-segment-id]');
    const segmentId = row?.dataset.segmentId;
    if (segmentId) onMoveHandle(drag.handle, segmentId);
  }

  function handleHandlePointerUp(event: React.PointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag) return;

    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    } catch {
      // 이미 해제된 포인터는 무시한다.
    }
  }

  function handleHandleKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, handle: RangeHandle) {
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      onStepHandle(handle, -1);
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      onStepHandle(handle, 1);
    }
  }

  function renderSentence(
    segment: Segment,
    isDisplayed: boolean,
    isRepeating: boolean,
    wordsInteractive: boolean,
  ) {
    const seen = new Set<string>();
    const showBands = vocabulary !== 'core' || isDisplayed || isRepeating;
    let tokenIndex = -1;

    return segment.text.split(/(\s+)/).map((part, partIndex) => {
      if (part.length === 0) return null;
      if (/^\s+$/.test(part)) return part;

      tokenIndex += 1;
      const currentTokenIndex = tokenIndex;
      const band = showBands ? vocabularyBand(part, vocabulary, seen) : null;
      const isSelectedToken =
        isDisplayed &&
        selectedTokenSpan !== null &&
        currentTokenIndex >= selectedTokenSpan.start &&
        currentTokenIndex <= selectedTokenSpan.end;
      const className = [
        'reader-word',
        band ? `level-${band}` : null,
        isSelectedToken ? 'is-selected-token' : null,
      ]
        .filter(Boolean)
        .join(' ');

      if (wordsInteractive) {
        return (
          <button
            key={`${part}-${partIndex}`}
            type="button"
            data-testid="word"
            data-level={band ?? undefined}
            className={`reader-word-button ${className}`}
            aria-label={band ? `${part} (${BAND_LABEL[band]} 어휘)` : part}
            onClick={(event) => onOpenWord(part, event.currentTarget, currentTokenIndex)}
          >
            {part}
          </button>
        );
      }

      return (
        <span
          key={`${part}-${partIndex}`}
          data-level={band ?? undefined}
          className={className}
        >
          {part}
        </span>
      );
    });
  }

  function renderHandle(handle: RangeHandle, segmentIndex: number) {
    const isStart = handle === 'start';

    return (
      <div className={`range-handle-row range-handle-row-${handle}`}>
        <button
          type="button"
          ref={isStart ? startHandleRef : undefined}
          data-testid={`range-${handle}-handle`}
          className="range-handle"
          aria-label={`${isStart ? '시작' : '끝'} 문장 경계 (${segmentIndex + 1}번째 문장)`}
          onPointerDown={(event) => handleHandlePointerDown(event, handle)}
          onPointerMove={handleHandlePointerMove}
          onPointerUp={handleHandlePointerUp}
          onPointerCancel={handleHandlePointerUp}
          onKeyDown={(event) => handleHandleKeyDown(event, handle)}
        >
          <span className="range-handle-grip" aria-hidden="true" />
          <span className="range-handle-text">
            {segmentIndex + 1}번째 문장 {isStart ? '시작' : '끝'}
          </span>
        </button>
      </div>
    );
  }

  return (
    <section className="study-reader" aria-label="가사형 자막">
      {!range && !follow ? (
        <div className="reader-toolbar">
          <button
            type="button"
            data-testid="current-sentence-jump"
            className="reader-jump-current"
            onClick={onJumpToCurrent}
          >
            현재 문장으로
          </button>
        </div>
      ) : null}

      <div className="reader-scroll" onScroll={notifyScrollAway}>
        <ol
          ref={listRef}
          className="reader-list"
          onClickCapture={handleClickCapture}
          onContextMenu={handleContextMenu}
        >
          {segments.map((segment, index) => {
            const isDisplayed = segment.id === displayedId;
            const isInRange = rangeIndices
              ? inSelection(index, rangeIndices.first, rangeIndices.last)
              : false;
            const isRepeating =
              repeatIndices !== null &&
              inSelection(index, repeatIndices.first, repeatIndices.last);
            const isPracticed = practicedIds?.has(segment.id) ?? false;
            const isPeeked = peekedId === segment.id;
            const isBlurred = captionMode === 'blind' && !isPeeked && !range;
            const wordsInteractive = isDisplayed && !range && !isBlurred;
            const bilingualText =
              captionMode === 'bilingual' && !(isDisplayed && translationVisible)
                ? translations?.[segment.id]
                : undefined;

            const classes = [
              'reader-line',
              isDisplayed ? 'reader-line-current' : null,
              isInRange ? 'reader-line-in-range' : null,
              isRepeating ? 'reader-line-repeat' : null,
              isPracticed ? 'reader-line-practiced' : null,
              paragraphStartIds.has(segment.id) ? 'reader-line-paragraph-start' : null,
            ]
              .filter(Boolean)
              .join(' ');

            return (
              <li
                key={segment.id}
                data-segment-id={segment.id}
                data-in-range={range ? String(isInRange) : undefined}
                data-practiced={isPracticed ? 'true' : 'false'}
                className={classes}
                onPointerDown={(event) => handleLongPressStart(event, segment.id)}
              >
                {range && range.firstId === segment.id ? renderHandle('start', index) : null}

                <div className="reader-row">
                  <p
                    className={[
                      'reader-sentence',
                      !isDisplayed && !range ? 'reader-sentence-selectable' : null,
                      isBlurred ? 'is-blurred' : null,
                      captionMode === 'blind' && isPeeked ? 'is-peeked' : null,
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    data-motion={isDisplayed ? 'active-lyric' : undefined}
                    data-testid={isDisplayed ? 'current-sentence' : undefined}
                    data-blurred={isBlurred ? 'true' : 'false'}
                    tabIndex={isDisplayed ? -1 : undefined}
                    onClick={() => {
                      if (range) return;
                      if (!isDisplayed) {
                        onSelectSegment(segment);
                        return;
                      }
                      if (captionMode === 'blind' && onTogglePeek) {
                        onTogglePeek(segment.id);
                      }
                    }}
                    onMouseUp={(event) => {
                      if (!wordsInteractive) return;

                      const text = window.getSelection()?.toString().trim() ?? '';
                      if (!text || text.length > 80 || !text.includes(' ')) return;

                      onSelectText(text, event.currentTarget);
                      window.getSelection()?.removeAllRanges();
                    }}
                  >
                    {renderSentence(segment, isDisplayed, isRepeating, wordsInteractive)}
                  </p>

                  <div className="reader-row-side">
                    {isPracticed ? (
                      <span
                        className="reader-practiced-badge"
                        data-testid="segment-practiced"
                        aria-label="문장 연습 완료"
                        title="연습 완료"
                      >
                        ✓
                      </span>
                    ) : null}
                    <button
                      type="button"
                      data-testid="segment-row"
                      className="reader-jump"
                      aria-label={`${index + 1}번째 문장부터 재생`}
                      disabled={Boolean(range)}
                      onClick={() => onSelectSegment(segment)}
                    >
                      <span aria-hidden="true">▸</span>
                      <span className="reader-jump-text">이 문장부터</span>
                    </button>
                  </div>
                </div>

                {isDisplayed && captionMode === 'blind' && !range ? (
                  <div className="reader-peek-row">
                    <button
                      type="button"
                      data-testid="blind-peek"
                      className="chip-button"
                      aria-pressed={isPeeked}
                      onClick={() => onTogglePeek?.(segment.id)}
                    >
                      {isPeeked ? '다시 가리기' : '잠깐 보기'}
                    </button>
                  </div>
                ) : null}

                {bilingualText ? <p className="reader-line-ko">{bilingualText}</p> : null}

                {isDisplayed ? <div className="reader-extra">{children}</div> : null}

                {range && range.lastId === segment.id ? renderHandle('end', index) : null}
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}
