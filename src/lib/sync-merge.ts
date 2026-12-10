/**
 * 기기 간 동기화에서 같은 항목의 두 사본을 합친다. 클라이언트와 서버가 같은 함수를 쓴다.
 *
 * 규칙 (docs/plans/paroli-server-sync.md)
 * - 진행 위치·보정값: 각자 바꾼 시각이 늦은 쪽.
 * - 저장 표현: 합집합. 같은 표현은 마지막으로 바뀐 쪽. 해제 기록보다 늦게 저장된 것만 남긴다.
 * - 연습한 문장: 합집합.
 * - 구간 메모: 구간별로 updatedAt 이 늦은 쪽을 기준으로 하고 뜻은 표현별로 합친다.
 * - 삭제: 삭제 시각이 상대 사본의 마지막 수정 이후면 삭제가 이긴다.
 * - 같은 입력이면 순서와 관계없이 같은 결과를 낸다.
 */

import type { LibraryItem, SavedExpression, SegmentNotes } from './library';

/** 동기화로 주고받는 문서. 삭제한 항목은 item 없이 deletedAt 만 보낸다. */
export interface SyncDoc {
  id: string;
  item: LibraryItem | null;
  deletedAt: number | null;
}

export function expressionKey(segmentId: string, key: string): string {
  return `${segmentId}\u0000${key}`;
}

/** 키 순서와 undefined 필드를 무시하고 비교할 수 있게 직렬화한다. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => {
    if (!inner || typeof inner !== 'object' || Array.isArray(inner)) return inner;
    return Object.fromEntries(
      Object.entries(inner as Record<string, unknown>)
        .filter(([, field]) => field !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
  });
}

/** 두 사본이 내용상 같은지. 같으면 다시 보낼 필요가 없다. */
export function sameItem(left: LibraryItem, right: LibraryItem): boolean {
  return canonical(left) === canonical(right);
}

/** 항목을 마지막으로 바꾼 시각. 예전 항목은 만든 시각으로 본다. */
export function itemUpdatedAt(item: LibraryItem): number {
  return item.updatedAt ?? item.createdAt;
}

function expressionTouchedAt(entry: SavedExpression): number {
  return Math.max(entry.createdAt, entry.lastReviewedAt ?? 0);
}

function pickLater<T>(left: T, leftAt: number, right: T, rightAt: number, tieLeft: boolean): T {
  if (leftAt > rightAt) return left;
  if (rightAt > leftAt) return right;
  return tieLeft ? left : right;
}

/** 같은 시각이면 id·문자열 비교로 한쪽을 고정해 병합이 순서에 따라 달라지지 않게 한다. */
function stableTie(left: unknown, right: unknown): boolean {
  return canonical(left) >= canonical(right);
}

function mergeRemoved(
  left: Record<string, number> | undefined,
  right: Record<string, number> | undefined,
): Record<string, number> {
  const result: Record<string, number> = { ...(left ?? {}) };
  for (const [key, at] of Object.entries(right ?? {})) {
    result[key] = Math.max(result[key] ?? 0, at);
  }
  return result;
}

function mergeExpressions(
  left: readonly SavedExpression[],
  right: readonly SavedExpression[],
  removed: Record<string, number>,
): SavedExpression[] {
  const byKey = new Map<string, SavedExpression>();

  for (const entry of [...left, ...right]) {
    const key = expressionKey(entry.segmentId, entry.key);
    const current = byKey.get(key);
    if (!current) {
      byKey.set(key, entry);
      continue;
    }
    byKey.set(
      key,
      pickLater(
        current,
        expressionTouchedAt(current),
        entry,
        expressionTouchedAt(entry),
        stableTie(current, entry),
      ),
    );
  }

  return [...byKey.entries()]
    .filter(([key, entry]) => entry.createdAt > (removed[key] ?? 0))
    .map(([, entry]) => entry)
    .sort((a, b) => a.createdAt - b.createdAt || a.key.localeCompare(b.key));
}

function mergeNotes(
  left: Record<string, SegmentNotes> | undefined,
  right: Record<string, SegmentNotes> | undefined,
): Record<string, SegmentNotes> {
  const result: Record<string, SegmentNotes> = { ...(left ?? {}) };

  for (const [segmentId, incoming] of Object.entries(right ?? {})) {
    const current = result[segmentId];
    if (!current) {
      result[segmentId] = incoming;
      continue;
    }

    const newer = pickLater(
      current,
      current.updatedAt,
      incoming,
      incoming.updatedAt,
      stableTie(current, incoming),
    );
    const older = newer === current ? incoming : current;
    const meanings = { ...(older.meanings ?? {}), ...(newer.meanings ?? {}) };

    result[segmentId] = {
      ...older,
      ...newer,
      ...(Object.keys(meanings).length > 0 ? { meanings } : {}),
      updatedAt: Math.max(current.updatedAt, incoming.updatedAt),
    };
  }

  return result;
}

/** 같은 id 의 두 사본을 합친다. */
export function mergeItems(left: LibraryItem, right: LibraryItem): LibraryItem {
  const leftAt = itemUpdatedAt(left);
  const rightAt = itemUpdatedAt(right);
  const base = pickLater(left, leftAt, right, rightAt, stableTie(left, right));

  const progress = pickLater(
    left.progressMs,
    left.progressUpdatedAt ?? 0,
    right.progressMs,
    right.progressUpdatedAt ?? 0,
    left.progressMs >= right.progressMs,
  );
  const offset = pickLater(
    left.offsetMs,
    left.offsetUpdatedAt ?? 0,
    right.offsetMs,
    right.offsetUpdatedAt ?? 0,
    left.offsetMs >= right.offsetMs,
  );

  const removed = mergeRemoved(left.removedExpressions, right.removedExpressions);
  const practiced = [
    ...new Set([...(left.practicedSegmentIds ?? []), ...(right.practicedSegmentIds ?? [])]),
  ].sort();

  const merged: LibraryItem = {
    ...base,
    progressMs: progress,
    progressUpdatedAt: Math.max(left.progressUpdatedAt ?? 0, right.progressUpdatedAt ?? 0),
    offsetMs: offset,
    offsetUpdatedAt: Math.max(left.offsetUpdatedAt ?? 0, right.offsetUpdatedAt ?? 0),
    savedExpressions: mergeExpressions(left.savedExpressions, right.savedExpressions, removed),
    practicedSegmentIds: practiced,
    segmentNotes: mergeNotes(left.segmentNotes, right.segmentNotes),
    createdAt: Math.min(left.createdAt, right.createdAt),
    updatedAt: Math.max(leftAt, rightAt),
  };
  if (Object.keys(removed).length > 0) merged.removedExpressions = removed;
  else delete merged.removedExpressions;

  return merged;
}

/** 두 동기화 문서를 합친다. 삭제가 상대의 마지막 수정 이후면 삭제가 이긴다. */
export function mergeDocs(left: SyncDoc, right: SyncDoc): SyncDoc {
  const deletedAt = Math.max(left.deletedAt ?? 0, right.deletedAt ?? 0) || null;
  const items = [left.item, right.item].filter((item): item is LibraryItem => item !== null);

  if (items.length === 0) return { id: left.id, item: null, deletedAt };

  const item = items.length === 2 ? mergeItems(items[0], items[1]) : items[0];
  if (deletedAt !== null && deletedAt >= itemUpdatedAt(item)) {
    return { id: left.id, item: null, deletedAt };
  }
  return { id: left.id, item, deletedAt: null };
}
