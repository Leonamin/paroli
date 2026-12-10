import { describe, expect, it } from 'vitest';

import {
  computeNextSrs,
  DAY_MS,
  getMasteryTier,
  isExpressionDue,
  suggestCoreExpressions,
  tokenizeSentenceForPractice,
  tokenizeWithOffsets,
} from '@/lib/srs';

describe('SRS 스케줄러 및 문장 연습 도우미', () => {
  it('새 표현과 예정 시각이 지난 표현은 오늘 복습 대상이다', () => {
    const now = 1_700_000_000_000;
    expect(isExpressionDue({}, now)).toBe(true);
    expect(isExpressionDue({ nextReviewAt: now }, now)).toBe(true);
    expect(isExpressionDue({ nextReviewAt: now - 1000 }, now)).toBe(true);
    expect(isExpressionDue({ nextReviewAt: now + 1000 }, now)).toBe(false);
  });

  it('hard / good / easy 평가에 따라 단계와 다음 복습 시각을 계산한다', () => {
    const now = 1_700_000_000_000;

    const hard = computeNextSrs(2, 3, 'hard', now);
    expect(hard.srsStage).toBe(0);
    expect(hard.nextReviewAt).toBe(now);
    expect(hard.reviewCount).toBe(4);
    expect(getMasteryTier(hard.srsStage)).toBe('learning');

    const good1 = computeNextSrs(0, 0, 'good', now);
    expect(good1.srsStage).toBe(1);
    expect(good1.nextReviewAt).toBe(now + DAY_MS);
    expect(getMasteryTier(good1.srsStage)).toBe('familiar');

    const good2 = computeNextSrs(1, 1, 'good', now);
    expect(good2.srsStage).toBe(2);
    expect(good2.nextReviewAt).toBe(now + 3 * DAY_MS);

    const good3 = computeNextSrs(2, 2, 'good', now);
    expect(good3.srsStage).toBe(3);
    expect(good3.nextReviewAt).toBe(now + 7 * DAY_MS);
    expect(getMasteryTier(good3.srsStage)).toBe('mastered');

    const easy1 = computeNextSrs(0, 0, 'easy', now);
    expect(easy1.srsStage).toBe(2);
    expect(easy1.nextReviewAt).toBe(now + 3 * DAY_MS);

    const easy2 = computeNextSrs(1, 1, 'easy', now);
    expect(easy2.srsStage).toBe(3);
    expect(easy2.nextReviewAt).toBe(now + 7 * DAY_MS);
  });

  it('단어 맞추기용 토큰과 구두점 제거 비교키를 만든다', () => {
    const tokens = tokenizeSentenceForPractice('The city wakes slowly, in light.');
    expect(tokens).toEqual([
      { display: 'The', normalized: 'the' },
      { display: 'city', normalized: 'city' },
      { display: 'wakes', normalized: 'wakes' },
      { display: 'slowly,', normalized: 'slowly' },
      { display: 'in', normalized: 'in' },
      { display: 'light.', normalized: 'light' },
    ]);
  });

  it('숙어 범위 확장용 원문 오프셋을 정확히 계산한다', () => {
    const text = 'I listen to the rain.';
    const spans = tokenizeWithOffsets(text);
    expect(spans).toHaveLength(5);
    expect(text.slice(spans[1].start, spans[2].end)).toBe('listen to');
  });

  it('핵심 표현 추천은 기능어를 거르고 중복 없이 최대 4개를 돌려준다', () => {
    const picked = suggestCoreExpressions('Every small pause helps me hear the words again.');
    expect(picked.length).toBeGreaterThan(0);
    expect(picked.length).toBeLessThanOrEqual(4);
    expect(picked).not.toContain('the');
    expect(picked).not.toContain('me');
  });
});
