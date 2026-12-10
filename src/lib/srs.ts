/**
 * 경량 간격 반복(SRS) 스케줄러 및 문장 연습 토큰·핵심 표현 도우미.
 *
 * - 새 표현(nextReviewAt 미지정)은 즉시 오늘 복습 대상(due)으로 본다.
 * - 평가는 3단계('hard' | 'good' | 'easy')로 오늘·1일·3일·7일 주기를 계산한다.
 */

import { classifyWord, normalizeHeadword, type VocabularyBand } from './study-vocabulary';

export type SrsRating = 'hard' | 'good' | 'easy';
export type MasteryTier = 'learning' | 'familiar' | 'mastered';

export const DAY_MS = 86_400_000;

export interface SrsSchedule {
  srsStage: number;
  nextReviewAt: number;
  lastReviewedAt: number;
  reviewCount: number;
}

export interface PracticeToken {
  display: string;
  normalized: string;
}

export interface SentenceTokenSpan {
  token: string;
  start: number;
  end: number;
  index: number;
}

/** 문장의 공백 제외 토큰과 원문 내 문자 오프셋을 순서대로 돌려준다. */
export function tokenizeWithOffsets(text: string): SentenceTokenSpan[] {
  const result: SentenceTokenSpan[] = [];
  const pattern = /\S+/g;
  let match = pattern.exec(text);
  let index = 0;

  while (match) {
    result.push({
      token: match[0],
      start: match.index,
      end: match.index + match[0].length,
      index,
    });
    index += 1;
    match = pattern.exec(text);
  }

  return result;
}

export function getMasteryTier(srsStage?: number): MasteryTier {
  if (typeof srsStage !== 'number' || srsStage <= 0) return 'learning';
  if (srsStage <= 2) return 'familiar';
  return 'mastered';
}

export function isExpressionDue(entry: { nextReviewAt?: number }, now = Date.now()): boolean {
  if (typeof entry.nextReviewAt !== 'number' || !Number.isFinite(entry.nextReviewAt)) {
    return true;
  }
  return entry.nextReviewAt <= now;
}

export function computeNextSrs(
  currentStage: number | undefined,
  currentCount: number | undefined,
  rating: SrsRating,
  now = Date.now(),
): SrsSchedule {
  const stage = typeof currentStage === 'number' && Number.isFinite(currentStage)
    ? Math.max(0, Math.floor(currentStage))
    : 0;
  const count = typeof currentCount === 'number' && Number.isFinite(currentCount)
    ? Math.max(0, Math.floor(currentCount))
    : 0;

  let nextStage: number;
  let intervalDays: number;

  if (rating === 'hard') {
    nextStage = 0;
    intervalDays = 0;
  } else if (rating === 'good') {
    if (stage === 0) {
      nextStage = 1;
      intervalDays = 1;
    } else if (stage === 1) {
      nextStage = 2;
      intervalDays = 3;
    } else {
      nextStage = 3;
      intervalDays = 7;
    }
  } else {
    if (stage === 0) {
      nextStage = 2;
      intervalDays = 3;
    } else {
      nextStage = 3;
      intervalDays = 7;
    }
  }

  return {
    srsStage: nextStage,
    nextReviewAt: now + intervalDays * DAY_MS,
    lastReviewedAt: now,
    reviewCount: count + 1,
  };
}

export function normalizePracticeToken(token: string): string {
  const stripped = token
    .trim()
    .toLowerCase()
    .replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, '');
  return stripped.length > 0 ? stripped : token.trim().toLowerCase();
}

export function tokenizeSentenceForPractice(text: string): PracticeToken[] {
  return text
    .trim()
    .split(/\s+/)
    .filter((part) => part.length > 0)
    .map((display) => ({
      display,
      normalized: normalizePracticeToken(display),
    }));
}

const BAND_PRIORITY: Record<VocabularyBand, number> = {
  advanced: 3,
  intermediate: 2,
  basic: 1,
};

function cleanExpressionToken(token: string): string {
  return token.trim().replace(/^[^a-zA-Z0-9']+|[^a-zA-Z0-9']+$/g, '');
}

/**
 * 문장에서 복습 카드에 담기 좋은 핵심 표현을 최대 4개 추천한다.
 * CEFR 등급이 높은 단어를 우선하고, 등급 단어가 없으면 길이 4자 이상 단어로 폴백한다.
 */
export function suggestCoreExpressions(sentenceText: string): string[] {
  const tokens = sentenceText.trim().split(/\s+/).filter(Boolean);
  const candidates: { word: string; key: string; priority: number; index: number }[] = [];
  const seen = new Set<string>();

  tokens.forEach((raw, index) => {
    const clean = cleanExpressionToken(raw);
    const key = normalizeHeadword(clean);
    if (!clean || !key || seen.has(key)) return;

    const band = classifyWord(clean);
    if (!band) return;

    seen.add(key);
    candidates.push({
      word: clean,
      key,
      priority: BAND_PRIORITY[band],
      index,
    });
  });

  if (candidates.length > 0) {
    return candidates
      .sort((a, b) => (b.priority !== a.priority ? b.priority - a.priority : a.index - b.index))
      .slice(0, 4)
      .map((entry) => entry.word);
  }

  const fallback: string[] = [];
  const fallbackSeen = new Set<string>();
  for (const raw of tokens) {
    const clean = cleanExpressionToken(raw);
    const key = clean.toLowerCase();
    if (!clean || key.length < 4 || fallbackSeen.has(key)) continue;
    fallbackSeen.add(key);
    fallback.push(clean);
    if (fallback.length >= 2) break;
  }

  return fallback;
}
