'use client';

/**
 * 복습 & 저장한 표현 `/saved`.
 *
 * - 상단: 오늘 복습 대상(또는 전체 덱)을 문맥 빈칸 카드 + 원문 구간 클립 + 3단계 SRS 로 복습한다.
 * - 하단: 숙련도 필터(`전체` · `학습 중` · `익숙함` · `마스터`)와 함께 원문 구간으로 돌아가는 목록.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { MediaPlayer } from '@/components/media-player';
import { recallLocalFile } from '@/components/study-player';
import { Alert, AppHeader, Button, LinkButton, NavLink, Timecode } from '@/components/ui';
import type { Segment } from '@/lib/captions';
import {
  countDueReviews,
  listItems,
  onRemoteChange,
  reviewSavedExpression,
  toggleSaved,
  type LibraryItem,
  type SavedExpression,
} from '@/lib/library';
import {
  createPlaybackEngine,
  type PlaybackEngine,
  type PlayerAdapter,
} from '@/lib/playback';
import { loadSampleFile, sampleExpression, sampleTranslation } from '@/lib/sample';
import {
  DAY_MS,
  getMasteryTier,
  isExpressionDue,
  type MasteryTier,
  type SrsRating,
} from '@/lib/srs';

interface SavedRow {
  rowId: string;
  item: LibraryItem;
  expression: SavedExpression;
  segment: Segment | null;
  meaningKo: string | null;
  translationKo: string | null;
  tier: MasteryTier;
  due: boolean;
}

const TIER_LABEL: Record<MasteryTier, string> = {
  learning: '학습 중',
  familiar: '익숙함',
  mastered: '마스터',
};

const DISTRACTOR_POOL = ['moment', 'steady', 'whisper', 'journey', 'glance', 'bright'];

function makeRowId(itemId: string, expression: SavedExpression): string {
  return `${itemId}:${expression.segmentId}:${expression.key}`;
}

function hashSeed(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function buildChoices(targetRow: SavedRow, allRows: readonly SavedRow[]): string[] {
  const target = targetRow.expression.expression.trim();
  const targetKey = target.toLowerCase();
  const distractors: string[] = [];
  const seen = new Set<string>([targetKey]);

  for (const row of allRows) {
    const candidate = row.expression.expression.trim();
    const key = candidate.toLowerCase();
    if (!candidate || seen.has(key)) continue;
    seen.add(key);
    distractors.push(candidate);
    if (distractors.length >= 3) break;
  }

  if (distractors.length < 3 && targetRow.segment) {
    const words = targetRow.segment.text
      .split(/\s+/)
      .map((w) => w.replace(/^[^a-zA-Z']+|[^a-zA-Z']+$/g, ''))
      .filter((w) => w.length >= 3);
    for (const word of words) {
      const key = word.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      distractors.push(word);
      if (distractors.length >= 3) break;
    }
  }

  for (const word of DISTRACTOR_POOL) {
    if (distractors.length >= 3) break;
    if (seen.has(word)) continue;
    seen.add(word);
    distractors.push(word);
  }

  const options = [target, ...distractors.slice(0, 3)];
  let seed = hashSeed(targetRow.rowId);
  for (let i = options.length - 1; i > 0; i -= 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [options[i], options[j]] = [options[j], options[i]];
  }
  return options;
}

function splitCloze(sentence: string, expression: string): {
  before: string;
  match: string;
  after: string;
} | null {
  const index = sentence.toLowerCase().indexOf(expression.trim().toLowerCase());
  if (index < 0) return null;

  const length = expression.trim().length;
  return {
    before: sentence.slice(0, index),
    match: sentence.slice(index, index + length),
    after: sentence.slice(index + length),
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 정답 공개 전에는 뜻 설명 앞의 '표현:' 접두어나 정답 영단어를 가려 인출 연습이 되게 한다. */
function maskAnswerHint(meaningKo: string, expression: string): string {
  const target = expression.trim();
  if (!target) return meaningKo;

  const strippedPrefix = meaningKo.replace(
    new RegExp(`^${escapeRegExp(target)}\\s*:\\s*`, 'i'),
    '',
  );
  const masked = strippedPrefix.replace(new RegExp(escapeRegExp(target), 'gi'), '____');
  return masked.trim() || '문맥을 떠올려 빈칸을 채워 보세요.';
}

function formatDueBadge(row: SavedRow, now: number): string {
  if (row.due) return '오늘 복습';
  const remainingDays = Math.max(
    1,
    Math.ceil(((row.expression.nextReviewAt ?? now) - now) / DAY_MS),
  );
  return `${remainingDays}일 뒤 복습`;
}

function ReviewClipPlayer({
  row,
  playTrigger,
}: {
  row: SavedRow;
  playTrigger: number;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [adapter, setAdapter] = useState<PlayerAdapter | null>(null);
  const [engine, setEngine] = useState<PlaybackEngine | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastTriggerRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);

    if (row.item.captionSource.kind === 'sample') {
      loadSampleFile()
        .then((loaded) => {
          if (!cancelled) setFile(loaded);
        })
        .catch(() => {
          if (!cancelled) setError('샘플 영상을 불러오지 못했습니다.');
        });
    } else if (row.item.media.kind === 'local') {
      const recalled = recallLocalFile(row.item.id);
      setFile(recalled);
      if (!recalled) {
        setError('로컬 파일은 세션마다 다시 골라야 재생됩니다.');
      }
    } else {
      setFile(null);
    }

    return () => {
      cancelled = true;
    };
  }, [row.item.id, row.item.captionSource.kind, row.item.media.kind]);

  useEffect(() => {
    if (!adapter) return;
    const nextEngine = createPlaybackEngine(adapter);
    nextEngine.setOffsetMs(row.item.offsetMs);
    setEngine(nextEngine);

    return () => {
      nextEngine.dispose();
      setEngine(null);
    };
  }, [adapter, row.item.offsetMs]);

  useEffect(() => {
    if (!engine || !row.segment || playTrigger === 0 || playTrigger === lastTriggerRef.current) {
      return;
    }
    lastTriggerRef.current = playTrigger;
    void engine
      .playClip({ startMs: row.segment.startMs, endMs: row.segment.endMs })
      .catch(() => setError('브라우저에서 클립 재생이 막혔습니다. 재생 버튼을 눌러 주세요.'));
  }, [engine, row.segment, playTrigger]);

  if (error) {
    return (
      <div className="review-clip-fallback">
        <p className="muted small">{error}</p>
        <LinkButton
          href={`/watch/${row.item.id}?segment=${encodeURIComponent(row.expression.segmentId)}`}
          variant="ghost"
        >
          원문 화면에서 열기
        </LinkButton>
      </div>
    );
  }

  return (
    <div className="review-clip-player">
      <MediaPlayer
        source={row.item.media}
        file={file}
        startAtMs={row.segment?.startMs ?? 0}
        onAdapterChange={setAdapter}
        onError={setError}
      />
    </div>
  );
}

export default function SavedPage() {
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);

  const [filterTier, setFilterTier] = useState<'all' | MasteryTier>('all');
  const [sessionMode, setSessionMode] = useState<'due' | 'all'>('due');
  const [queueIds, setQueueIds] = useState<string[] | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [wrongChoice, setWrongChoice] = useState<string | null>(null);
  const [clipOpen, setClipOpen] = useState(false);
  const [clipPlayTrigger, setClipPlayTrigger] = useState(0);
  const [ratingBusy, setRatingBusy] = useState(false);

  const wrongTimerRef = useRef<number | null>(null);

  const load = useCallback(async () => {
    try {
      const loaded = await listItems();
      setItems(loaded);
      setStatus('ready');
    } catch {
      setStatus('error');
    }
  }, []);

  useEffect(() => {
    void load();
    const unsubscribe = onRemoteChange(() => void load());
    return () => {
      unsubscribe();
      if (wrongTimerRef.current !== null) window.clearTimeout(wrongTimerRef.current);
    };
  }, [load]);

  const now = Date.now();

  const rows = useMemo<SavedRow[]>(() => {
    const next: SavedRow[] = [];

    for (const item of items) {
      const notes = item.segmentNotes ?? {};
      for (const expression of item.savedExpressions) {
        const segmentIndex = item.segments.findIndex(
          (candidate) => candidate.id === expression.segmentId,
        );
        const segment = segmentIndex >= 0 ? item.segments[segmentIndex] : null;
        const storedMeaning = notes[expression.segmentId]?.meanings?.[expression.key];
        const meaningKo =
          storedMeaning ??
          (item.captionSource.kind === 'sample'
            ? sampleExpression(expression.expression)
            : null);
        const storedKo = notes[expression.segmentId]?.textKo;
        const translationKo =
          storedKo ??
          (item.captionSource.kind === 'sample' && segmentIndex >= 0
            ? sampleTranslation(segmentIndex)
            : null);

        next.push({
          rowId: makeRowId(item.id, expression),
          item,
          expression,
          segment,
          meaningKo,
          translationKo,
          tier: getMasteryTier(expression.srsStage),
          due: isExpressionDue(expression, now),
        });
      }
    }

    next.sort((left, right) => right.expression.createdAt - left.expression.createdAt);
    return next;
  }, [items, now]);

  const rowMap = useMemo(() => new Map(rows.map((row) => [row.rowId, row])), [rows]);

  /* 초기 진입 시 오늘 복습 대상 큐를 구성한다. */
  useEffect(() => {
    if (status !== 'ready') return;
    setQueueIds((prev) => {
      if (prev !== null) {
        return prev.filter((id) => rowMap.has(id));
      }
      const dueIds = rows.filter((row) => row.due).map((row) => row.rowId);
      return dueIds;
    });
  }, [status, rows, rowMap]);

  const activeQueue = useMemo(() => {
    if (!queueIds) return [];
    return queueIds.map((id) => rowMap.get(id)).filter((row): row is SavedRow => Boolean(row));
  }, [queueIds, rowMap]);

  const currentCard = activeQueue[0] ?? null;

  const currentChoices = useMemo(
    () => (currentCard ? buildChoices(currentCard, rows) : []),
    [currentCard, rows],
  );

  const dueCount = useMemo(() => countDueReviews(items, now), [items, now]);

  const counts = useMemo(() => {
    let learning = 0;
    let familiar = 0;
    let mastered = 0;
    for (const row of rows) {
      if (row.tier === 'learning') learning += 1;
      else if (row.tier === 'familiar') familiar += 1;
      else mastered += 1;
    }
    return { learning, familiar, mastered };
  }, [rows]);

  const filteredRows = useMemo(() => {
    if (filterTier === 'all') return rows;
    return rows.filter((row) => row.tier === filterTier);
  }, [rows, filterTier]);

  function resetCardUi() {
    setRevealed(false);
    setWrongChoice(null);
    setClipOpen(false);
    setClipPlayTrigger(0);
  }

  function startAllReviewSession() {
    setSessionMode('all');
    setQueueIds(rows.map((row) => row.rowId));
    resetCardUi();
  }

  function restartDueSession() {
    setSessionMode('due');
    setQueueIds(rows.filter((row) => row.due).map((row) => row.rowId));
    resetCardUi();
  }

  function handleChoicePick(choice: string) {
    if (!currentCard || revealed) return;

    if (choice.trim().toLowerCase() === currentCard.expression.expression.trim().toLowerCase()) {
      setRevealed(true);
      setWrongChoice(null);
      return;
    }

    setWrongChoice(choice);
    if (wrongTimerRef.current !== null) window.clearTimeout(wrongTimerRef.current);
    wrongTimerRef.current = window.setTimeout(() => setWrongChoice(null), 380);
  }

  async function handleRate(rating: SrsRating) {
    if (!currentCard || ratingBusy) return;

    setRatingBusy(true);
    try {
      await reviewSavedExpression(
        currentCard.item.id,
        currentCard.expression.segmentId,
        currentCard.expression.expression,
        rating,
      );
      await load();

      setQueueIds((prev) => {
        if (!prev || prev.length === 0) return [];
        const [head, ...rest] = prev;
        return rating === 'hard' && rest.length > 0 ? [...rest, head] : rest;
      });
      resetCardUi();
    } catch {
      setMessage({ text: '복습 결과를 저장하지 못했습니다.', tone: 'error' });
    } finally {
      setRatingBusy(false);
    }
  }

  async function unsave(row: SavedRow) {
    if (pendingKey) return;

    setPendingKey(row.rowId);
    setMessage(null);

    try {
      await toggleSaved(row.item.id, row.expression.segmentId, row.expression.expression);
      await load();
      setQueueIds((prev) => (prev ? prev.filter((id) => id !== row.rowId) : prev));
      setMessage({ text: '저장을 해제했습니다.', tone: 'info' });
    } catch {
      setMessage({
        text: '저장을 해제하지 못했습니다. 잠시 후 다시 시도해 주세요.',
        tone: 'error',
      });
    } finally {
      setPendingKey(null);
    }
  }

  const cloze = currentCard?.segment
    ? splitCloze(currentCard.segment.text, currentCard.expression.expression)
    : null;

  return (
    <div className="page">
      <AppHeader section="saved" dueCount={dueCount} />

      <main className="page-body saved-page">
        <div className="saved-header-row">
          <h1 className="page-title">저장한 표현</h1>
          {rows.length > 0 ? (
            <div className="saved-summary-pills" aria-label="복습 현황">
              <span className="summary-pill summary-pill-lime">오늘 {dueCount}개</span>
              <span className="summary-pill">학습 중 {counts.learning}</span>
              <span className="summary-pill">익숙함 {counts.familiar}</span>
              <span className="summary-pill">마스터 {counts.mastered}</span>
            </div>
          ) : null}
        </div>

        {status === 'error' ? (
          <Alert>저장한 표현을 읽지 못했습니다. 잠시 후 다시 시도해 주세요.</Alert>
        ) : null}

        {message ? (
          <Alert tone={message.tone} testId="saved-status">
            {message.text}
          </Alert>
        ) : null}

        {status === 'loading' ? <p className="muted">불러오는 중…</p> : null}

        {status === 'ready' && rows.length === 0 ? (
          <section className="empty-card">
            <p className="empty-card-title">아직 담은 표현이 없어요</p>
            <p className="muted">
              영상에서 단어를 눌러 저장하면 여기서 복습할 수 있어요.
            </p>
            <div className="button-row">
              <LinkButton href="/" variant="primary">
                홈으로 가기
              </LinkButton>
            </div>
          </section>
        ) : null}

        {status === 'ready' && rows.length > 0 ? (
          <section className="review-deck" data-testid="review-deck" aria-label="문맥 복습 카드">
            {currentCard ? (
              <article key={currentCard.rowId} className="review-card" data-motion="review-card">
                <div className="review-card-top">
                  <span className="review-tier-badge">{TIER_LABEL[currentCard.tier]}</span>
                  <span className="review-meta-source">
                    {currentCard.item.title}
                    {currentCard.segment ? (
                      <>
                        {' '}
                        <Timecode ms={currentCard.segment.startMs} />
                      </>
                    ) : null}
                  </span>
                  <span className="review-queue-count">남은 카드 {activeQueue.length}</span>
                </div>

                <div className="review-prompt">
                  {cloze ? (
                    <p className="review-sentence">
                      {cloze.before}
                      <span
                        className={`cloze-blank${revealed ? ' is-revealed' : ''}`}
                        data-testid="review-blank"
                        data-revealed={revealed ? 'true' : 'false'}
                      >
                        {revealed ? cloze.match : '____'}
                      </span>
                      {cloze.after}
                    </p>
                  ) : (
                    <p className="review-sentence">
                      {currentCard.segment?.text ?? currentCard.expression.expression}
                    </p>
                  )}

                  {currentCard.meaningKo ? (
                    <p className="review-hint-meaning">
                      {revealed
                        ? currentCard.meaningKo
                        : maskAnswerHint(currentCard.meaningKo, currentCard.expression.expression)}
                    </p>
                  ) : (
                    <p className="muted small">뜻 메모가 없습니다.</p>
                  )}

                  {currentCard.translationKo ? (
                    <p className="review-hint-ko">{currentCard.translationKo}</p>
                  ) : null}
                </div>

                <div className="review-clip-bar">
                  <Button
                    data-testid="review-play-clip"
                    variant="secondary"
                    onClick={() => {
                      setClipOpen(true);
                      setClipPlayTrigger((prev) => prev + 1);
                    }}
                    disabled={!currentCard.segment}
                  >
                    원문 클립 듣기
                  </Button>
                  {!revealed ? (
                    <Button
                      data-testid="review-reveal"
                      variant="ghost"
                      onClick={() => setRevealed(true)}
                    >
                      정답 보기
                    </Button>
                  ) : null}
                </div>

                {clipOpen ? (
                  <ReviewClipPlayer row={currentCard} playTrigger={clipPlayTrigger} />
                ) : null}

                {!revealed ? (
                  <div className="review-choices" role="group" aria-label="빈칸 보기">
                    {currentChoices.map((choice) => (
                      <button
                        key={choice}
                        type="button"
                        data-testid="review-choice"
                        className={`practice-chip${
                          wrongChoice === choice ? ' is-wrong-shake' : ''
                        }`}
                        onClick={() => handleChoicePick(choice)}
                      >
                        {choice}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="review-answer-panel">
                    <p className="review-answer-word">
                      정답: <strong>{currentCard.expression.expression}</strong>
                    </p>
                    <p className="muted small">얼마나 잘 떠올랐나요?</p>
                    <div className="srs-rating-row">
                      <Button
                        data-testid="srs-hard"
                        onClick={() => void handleRate('hard')}
                        disabled={ratingBusy}
                      >
                        어려움
                        <span className="srs-rating-when">오늘</span>
                      </Button>
                      <Button
                        data-testid="srs-good"
                        variant="primary"
                        onClick={() => void handleRate('good')}
                        disabled={ratingBusy}
                      >
                        알겠음
                        <span className="srs-rating-when">1~3일 뒤</span>
                      </Button>
                      <Button
                        data-testid="srs-easy"
                        onClick={() => void handleRate('easy')}
                        disabled={ratingBusy}
                      >
                        완벽
                        <span className="srs-rating-when">3~7일 뒤</span>
                      </Button>
                    </div>
                  </div>
                )}
              </article>
            ) : (
              <div className="review-done-card" data-testid="review-complete">
                <p className="review-done-title">
                  {sessionMode === 'due'
                    ? '오늘 복습을 모두 마쳤어요'
                    : '모든 카드를 한 번씩 봤어요'}
                </p>
                <div className="button-row">
                  <Button variant="primary" onClick={startAllReviewSession}>
                    전체 카드 다시 복습하기
                  </Button>
                  {dueCount > 0 ? (
                    <Button variant="ghost" onClick={restartDueSession}>
                      오늘 카드만 보기 ({dueCount})
                    </Button>
                  ) : null}
                </div>
              </div>
            )}
          </section>
        ) : null}

        {rows.length > 0 ? (
          <section className="saved-library-section" aria-label="저장한 표현 목록">
            <div className="saved-list-head">
              <h2 className="section-title">보관한 표현 ({rows.length})</h2>
              <div className="filter-pills" role="group" aria-label="숙련도 필터">
                {(
                  [
                    ['all', '전체'],
                    ['learning', '학습 중'],
                    ['familiar', '익숙함'],
                    ['mastered', '마스터'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={`chip-button${filterTier === value ? ' is-selected' : ''}`}
                    aria-pressed={filterTier === value}
                    onClick={() => setFilterTier(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <ul className="saved-list" data-testid="saved-list">
              {filteredRows.map((row) => {
                const pending = pendingKey === row.rowId;

                return (
                  <li key={row.rowId}>
                    <div className="saved-row">
                      <NavLink
                        className="saved-expression"
                        data-testid="saved-expression"
                        href={`/watch/${row.item.id}?segment=${encodeURIComponent(
                          row.expression.segmentId,
                        )}`}
                      >
                        <div className="saved-text-row">
                          <span className="saved-text">{row.expression.expression}</span>
                          <span className={`tier-pill tier-${row.tier}`}>
                            {TIER_LABEL[row.tier]}
                          </span>
                          <span className="saved-due">{formatDueBadge(row, now)}</span>
                        </div>
                        {row.meaningKo ? (
                          <span className="saved-meaning">{row.meaningKo}</span>
                        ) : null}
                        <span className="saved-meta">
                          {row.item.title}
                          {row.segment ? (
                            <>
                              {' '}
                              <Timecode ms={row.segment.startMs} />
                            </>
                          ) : null}
                        </span>
                      </NavLink>

                      <button
                        type="button"
                        className="button button-ghost"
                        data-testid="unsave-expression"
                        onClick={() => unsave(row)}
                        disabled={pending}
                      >
                        {pending ? '해제 중…' : `‘${row.expression.expression}’ 저장 해제`}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
      </main>
    </div>
  );
}
