import 'fake-indexeddb/auto';

import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  countDueReviews,
  createItem,
  deleteItem,
  ensureSaved,
  getItem,
  listItems,
  markSegmentPracticed,
  reviewSavedExpression,
  setOffset,
  setProgress,
  toggleSaved,
} from '@/lib/library';
import { DAY_MS } from '@/lib/srs';

/**
 * 보관 계약
 * - createItem(input) -> Item: { id, title, media, captionSource, cues, segments,
 *   progressMs, offsetMs, savedExpressions, createdAt }
 * - setProgress(id, ms) / setOffset(id, ms): 항목의 진행 위치(ms)·보정값(ms)
 * - toggleSaved(id, segmentId, expression) -> { saved: boolean }
 *   앞뒤·연속 공백과 대소문자를 정규화해 항목+구간별 중복을 확인하고 저장/해제한다.
 *   표시에는 처음 저장할 때 넘긴 원문을 쓴다.
 * - deleteItem(id): 항목과 연결된 진행·보정·표현을 함께 삭제
 * - 자막 출처는 { kind: 'sample' | 'user-file', label: string } 로 구별한다.
 * - 저장소 이름은 'paroli' (테스트가 초기화에 사용한다)
 * 테스트는 매 케이스마다 deleteDatabase('paroli') 로 초기화한다.
 * 라이브러리는 캐시한 연결에서 'versionchange'/'blocked' 를 받으면 연결을 닫아
 * 초기화가 막히지 않게 해야 한다.
 */
const DB_NAME = 'paroli';

async function resetDatabase() {
  const names = new Set<string>([DB_NAME]);
  const databases = await indexedDB.databases?.();
  for (const info of databases ?? []) {
    if (info.name) names.add(info.name);
  }
  for (const name of names) {
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    });
  }
}

/** 삭제가 연결 자료까지 지웠는지 확인하기 위해 저장소 전체를 훑는다. */
async function dumpDatabase(): Promise<string> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  const records: unknown[] = [];
  const storeNames = Array.from(db.objectStoreNames);
  for (const storeName of storeNames) {
    const store = db.transaction(storeName, 'readonly').objectStore(storeName);
    const entries = await new Promise<unknown[]>((resolve, reject) => {
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result as unknown[]);
      request.onerror = () => reject(request.error);
    });
    records.push(...entries);
  }
  db.close();
  return JSON.stringify(records);
}

const sampleItem = (title: string) => ({
  title,
  media: {
    kind: 'local' as const,
    fileIdentity: { name: 'intro.mp4', size: 2048, lastModified: 1_700_000_000_000 },
  },
  captionSource: { kind: 'user-file' as const, label: 'sample.srt' },
  cues: [
    { id: 'cue-1', startMs: 0, endMs: 1500, text: 'The city wakes' },
    { id: 'cue-2', startMs: 1500, endMs: 3000, text: 'slowly.' },
  ],
  segments: [
    { id: 'seg-1', cueIds: ['cue-1', 'cue-2'], startMs: 0, endMs: 3000, text: 'The city wakes slowly.' },
  ],
});

beforeAll(() => {
  expect(typeof indexedDB).toBe('object');
});

beforeEach(async () => {
  await resetDatabase();
});

describe('library', () => {
  it('항목을 만들고 다시 읽고 목록으로 돌려준다', async () => {
    const created = await createItem(sampleItem('intro.mp4'));

    expect(created.id).toBeTruthy();
    expect(created.title).toBe('intro.mp4');
    expect(created.media.kind).toBe('local');

    const loaded = await getItem(created.id);
    expect(loaded?.id).toBe(created.id);
    expect(loaded?.segments).toHaveLength(1);

    const list = await listItems();
    expect(list.map(({ id }) => id)).toContain(created.id);
  });

  it('항목마다 다른 ID 를 만든다', async () => {
    const first = await createItem(sampleItem('first.mp4'));
    const second = await createItem(sampleItem('second.mp4'));

    expect(first.id).not.toBe(second.id);
    const list = await listItems();
    expect(list).toHaveLength(2);
  });

  it('진행 위치와 자막 보정값을 저장한다', async () => {
    const item = await createItem(sampleItem('intro.mp4'));

    await setProgress(item.id, 1250);
    await setOffset(item.id, -300);

    const loaded = await getItem(item.id);
    expect(loaded?.progressMs).toBe(1250);
    expect(loaded?.offsetMs).toBe(-300);
  });

  it('진행 저장과 표현 저장이 동시에 일어나도 서로의 값을 덮지 않는다', async () => {
    const item = await createItem(sampleItem('intro.mp4'));

    const [, saved] = await Promise.all([
      setProgress(item.id, 4200),
      toggleSaved(item.id, 'seg-1', 'listen to'),
    ]);
    expect(saved).toEqual({ saved: true });

    const loaded = await getItem(item.id);
    expect(loaded?.progressMs).toBe(4200);
    expect(loaded?.savedExpressions ?? []).toHaveLength(1);

    await Promise.all([setProgress(item.id, 4800), setOffset(item.id, 250)]);

    const again = await getItem(item.id);
    expect(again?.progressMs).toBe(4800);
    expect(again?.offsetMs).toBe(250);
    expect(again?.savedExpressions ?? []).toHaveLength(1);
  });

  it('표현을 저장하고 같은 표현을 다시 누르면 해제한다', async () => {
    const item = await createItem(sampleItem('intro.mp4'));

    const saved = await toggleSaved(item.id, 'seg-1', 'Listen to');
    expect(saved).toEqual({ saved: true });

    const afterSave = await getItem(item.id);
    const expressions = afterSave?.savedExpressions ?? [];
    expect(expressions).toHaveLength(1);
    expect(expressions[0]).toMatchObject({ segmentId: 'seg-1', expression: 'Listen to' });

    const removed = await toggleSaved(item.id, 'seg-1', 'Listen to');
    expect(removed).toEqual({ saved: false });

    const afterRemove = await getItem(item.id);
    expect(afterRemove?.savedExpressions ?? []).toHaveLength(0);
  });

  it('공백과 대소문자가 다른 같은 표현은 중복 저장하지 않고 해제한다', async () => {
    const item = await createItem(sampleItem('intro.mp4'));

    expect(await toggleSaved(item.id, 'seg-1', 'Listen to')).toEqual({ saved: true });

    const replayed = await toggleSaved(item.id, 'seg-1', '  listen   TO  ');
    expect(replayed).toEqual({ saved: false });

    const after = await getItem(item.id);
    expect(after?.savedExpressions ?? []).toHaveLength(0);
  });

  it('같은 표현이라도 구간이 다르면 따로 저장한다', async () => {
    const item = await createItem({
      ...sampleItem('intro.mp4'),
      segments: [
        {
          id: 'seg-1',
          cueIds: ['cue-1', 'cue-2'],
          startMs: 0,
          endMs: 3000,
          text: 'The city wakes slowly.',
        },
        { id: 'seg-2', cueIds: ['cue-2'], startMs: 3000, endMs: 4000, text: 'Again.' },
      ],
    });

    expect(await toggleSaved(item.id, 'seg-1', 'listen to')).toEqual({ saved: true });
    expect(await toggleSaved(item.id, 'seg-2', 'listen to')).toEqual({ saved: true });

    const after = await getItem(item.id);
    expect(after?.savedExpressions ?? []).toHaveLength(2);
  });

  it('항목을 지우면 진행·보정·저장 표현도 함께 사라진다', async () => {
    const item = await createItem(sampleItem('intro.mp4'));
    await setProgress(item.id, 2000);
    await setOffset(item.id, 150);
    await toggleSaved(item.id, 'seg-1', 'listen to');

    expect(await dumpDatabase()).toContain(item.id);

    await deleteItem(item.id);

    expect(await getItem(item.id)).toBeNull();
    expect((await listItems()).map(({ id }) => id)).not.toContain(item.id);
    const remaining = await dumpDatabase();
    expect(remaining).not.toContain(item.id);
    expect(remaining).not.toContain('listen to');
  });

  it('연습 완료 문장을 중복 없이 기록하고 ensureSaved 로 기존 저장을 유지한다', async () => {
    const item = await createItem(sampleItem('intro.mp4'));

    await markSegmentPracticed(item.id, 'seg-1');
    await markSegmentPracticed(item.id, 'seg-1');
    const firstEnsure = await ensureSaved(item.id, 'seg-1', 'Listen to');
    const secondEnsure = await ensureSaved(item.id, 'seg-1', '  listen to ');

    expect(firstEnsure).toEqual({ saved: true, alreadyExisted: false });
    expect(secondEnsure).toEqual({ saved: true, alreadyExisted: true });

    const loaded = await getItem(item.id);
    expect(loaded?.practicedSegmentIds).toEqual(['seg-1']);
    expect(loaded?.savedExpressions).toHaveLength(1);
  });

  it('복습 평가에 따라 다음 복습 예정과 오늘 복습 건수를 갱신한다', async () => {
    const now = 1_700_000_000_000;
    const item = await createItem(sampleItem('intro.mp4'));
    await toggleSaved(item.id, 'seg-1', 'wakes');
    await toggleSaved(item.id, 'seg-1', 'slowly');

    expect(countDueReviews([((await getItem(item.id))!)], now)).toBe(2);

    await reviewSavedExpression(item.id, 'seg-1', 'wakes', 'good', now);
    const updated = (await getItem(item.id))!;

    expect(countDueReviews([updated], now)).toBe(1);
    expect(countDueReviews([updated], now + DAY_MS)).toBe(2);
    const wakesEntry = updated.savedExpressions.find((entry) => entry.key === 'wakes');
    expect(wakesEntry?.srsStage).toBe(1);
  });
});
