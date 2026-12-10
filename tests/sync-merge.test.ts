import { describe, expect, it } from 'vitest';

import type { LibraryItem } from '@/lib/library';
import { expressionKey, mergeDocs, mergeItems } from '@/lib/sync-merge';

function item(overrides: Partial<LibraryItem> = {}): LibraryItem {
  return {
    id: 'item-1',
    title: 'Sample',
    media: { kind: 'youtube', videoId: 'abcdefghijk' },
    captionSource: { kind: 'youtube-auto', label: 'YouTube 자막' },
    cues: [],
    segments: [],
    progressMs: 0,
    offsetMs: 0,
    savedExpressions: [],
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('mergeItems', () => {
  it('진행 위치와 보정값은 각자 늦게 바뀐 쪽을 쓴다', () => {
    const phone = item({ progressMs: 30_000, progressUpdatedAt: 5000, offsetMs: 0, updatedAt: 5000 });
    const pc = item({ progressMs: 10_000, progressUpdatedAt: 3000, offsetMs: 400, offsetUpdatedAt: 4000, updatedAt: 4000 });

    const merged = mergeItems(phone, pc);
    expect(merged.progressMs).toBe(30_000);
    expect(merged.offsetMs).toBe(400);
    expect(merged.updatedAt).toBe(5000);
  });

  it('저장 표현은 합치고 같은 표현은 나중에 복습한 일정을 남긴다', () => {
    const base = { segmentId: 's1', expression: 'wake', key: 'wake', createdAt: 2000 };
    const phone = item({
      savedExpressions: [{ ...base, srsStage: 2, lastReviewedAt: 9000, nextReviewAt: 99_000 }],
    });
    const pc = item({
      savedExpressions: [
        { ...base, srsStage: 1, lastReviewedAt: 4000 },
        { segmentId: 's2', expression: 'rain', key: 'rain', createdAt: 3000 },
      ],
    });

    const merged = mergeItems(phone, pc);
    expect(merged.savedExpressions.map((entry) => entry.key)).toEqual(['wake', 'rain']);
    expect(merged.savedExpressions[0].srsStage).toBe(2);
  });

  it('한 기기에서 해제한 표현은 다른 기기의 사본이 되살리지 않는다', () => {
    const saved = { segmentId: 's1', expression: 'wake', key: 'wake', createdAt: 2000 };
    const removedOnPhone = item({
      savedExpressions: [],
      removedExpressions: { [expressionKey('s1', 'wake')]: 6000 },
    });
    const stalePc = item({ savedExpressions: [saved] });

    expect(mergeItems(removedOnPhone, stalePc).savedExpressions).toEqual([]);

    const savedAgain = item({ savedExpressions: [{ ...saved, createdAt: 7000 }] });
    expect(mergeItems(removedOnPhone, savedAgain).savedExpressions).toHaveLength(1);
  });

  it('연습한 문장과 구간 메모를 합친다', () => {
    const phone = item({
      practicedSegmentIds: ['s1'],
      segmentNotes: { s1: { textKo: '폰 번역', meanings: { wake: '깨다' }, updatedAt: 5000 } },
    });
    const pc = item({
      practicedSegmentIds: ['s2', 's1'],
      segmentNotes: {
        s1: { textKo: '예전 번역', meanings: { slowly: '천천히' }, updatedAt: 2000 },
        s2: { textKo: 'PC 번역', updatedAt: 2000 },
      },
    });

    const merged = mergeItems(phone, pc);
    expect(merged.practicedSegmentIds).toEqual(['s1', 's2']);
    expect(merged.segmentNotes?.s1.textKo).toBe('폰 번역');
    expect(merged.segmentNotes?.s1.meanings).toEqual({ wake: '깨다', slowly: '천천히' });
    expect(merged.segmentNotes?.s2.textKo).toBe('PC 번역');
  });

  it('순서를 바꿔 합쳐도 결과가 같다', () => {
    const left = item({
      progressMs: 5,
      progressUpdatedAt: 10,
      practicedSegmentIds: ['a'],
      savedExpressions: [{ segmentId: 's', expression: 'x', key: 'x', createdAt: 5 }],
    });
    const right = item({
      title: 'Other',
      progressMs: 9,
      progressUpdatedAt: 10,
      practicedSegmentIds: ['b'],
      savedExpressions: [{ segmentId: 's', expression: 'X', key: 'x', createdAt: 5 }],
    });

    expect(mergeItems(left, right)).toEqual(mergeItems(right, left));
  });
});

describe('mergeDocs', () => {
  it('삭제가 마지막 수정보다 늦으면 삭제가 이긴다', () => {
    const doc = { id: 'item-1', item: item({ updatedAt: 4000 }), deletedAt: null };
    const deleted = { id: 'item-1', item: null, deletedAt: 5000 };
    expect(mergeDocs(doc, deleted)).toEqual({ id: 'item-1', item: null, deletedAt: 5000 });
  });

  it('삭제 뒤에 다른 기기에서 고친 항목은 살아남는다', () => {
    const doc = { id: 'item-1', item: item({ updatedAt: 8000 }), deletedAt: null };
    const deleted = { id: 'item-1', item: null, deletedAt: 5000 };
    const merged = mergeDocs(deleted, doc);
    expect(merged.item?.updatedAt).toBe(8000);
    expect(merged.deletedAt).toBeNull();
  });
});
