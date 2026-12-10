/**
 * IndexedDB 기반 보관함.
 *
 * 계약 (docs/plans/paroli-mvp.md)
 * - DB 이름 `paroli`, v1, `items` 저장소(키 `id`) 하나에 항목과 진행·보정·표현·번역·설명을 함께 둔다.
 * - createItem / getItem / listItems / setProgress / setOffset / toggleSaved / deleteItem
 * - 쓰기는 같은 readwrite 트랜잭션에서 현재 레코드를 읽어 고친다.
 *   진행 저장과 표현 저장이 동시에 일어나도 서로의 값을 덮지 않는다.
 * - toggleSaved 는 앞뒤·연속 공백과 대소문자를 정규화해 항목 내 구간별 중복을 확인하고
 *   `{ saved }` 를 돌려준다. 표시에는 처음 저장한 원문을 쓴다.
 * - 번역은 구간, 문맥 설명은 구간+표현 단위로 보관한다. 필드가 없는 예전 항목은 빈 상태로 다룬다.
 * - 항목을 지우면 연결된 자료도 함께 사라진다(항목 하나가 한 레코드).
 * - 캐시한 연결은 versionchange/blocked 에서 닫아 테스트의 DB 초기화를 막지 않는다.
 */

import type { Cue, Segment } from './captions';
import type { CaptionSource, FileIdentity, MediaSource } from './sources';
import { computeNextSrs, isExpressionDue, type SrsRating } from './srs';

/* ------------------------------------------------------------------ */
/* 변경 알림: 동기화가 보낼 항목을 알 수 있게 한다.                         */
/* ------------------------------------------------------------------ */

export type LocalChange = { id: string; deletedAt: number | null };
const changeListeners = new Set<(change: LocalChange) => void>();

/** 이 기기에서 항목을 만들거나 고치거나 지울 때 호출된다. 동기화로 받은 변경은 알리지 않는다. */
export function onLocalChange(listener: (change: LocalChange) => void): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

function notifyChange(change: LocalChange): void {
  for (const listener of changeListeners) listener(change);
}

/** 화면이 동기화로 바뀐 보관함을 다시 읽을 수 있게 알린다. */
const remoteListeners = new Set<() => void>();

export function onRemoteChange(listener: () => void): () => void {
  remoteListeners.add(listener);
  return () => {
    remoteListeners.delete(listener);
  };
}

export function notifyRemoteChange(): void {
  for (const listener of remoteListeners) listener();
}

export interface SavedExpression {
  segmentId: string;
  /** 처음 저장한 표기 그대로. 목록 표시에 사용한다. */
  expression: string;
  /** 중복 확인용 정규화 키(소문자·공백 정리). */
  key: string;
  createdAt: number;
  /** 경량 SRS 단계(0: 학습 중, 1~2: 익숙함, 3: 마스터). 미정의는 0으로 본다. */
  srsStage?: number;
  /** 다음 복습 예정 시각(ms). 미정의는 즉시 복습 대상이다. */
  nextReviewAt?: number;
  lastReviewedAt?: number;
  reviewCount?: number;
}

/** 한 구간에 대해 저장해 둔 AI 결과. 없으면 빈 상태로 본다. */
export interface SegmentNotes {
  /** 구간 전체의 한국어 번역. */
  textKo?: string;
  /** 표현(정규화 키)별 문맥 뜻. */
  meanings?: Record<string, string>;
  updatedAt: number;
}

export interface LibraryItem {
  id: string;
  title: string;
  media: MediaSource;
  captionSource: CaptionSource;
  cues: Cue[];
  segments: Segment[];
  progressMs: number;
  offsetMs: number;
  savedExpressions: SavedExpression[];
  /** 연습을 마친 구간 ID 목록. 예전 항목에는 없다. */
  practicedSegmentIds?: string[];
  /** 예전 항목에는 없다. 항상 `item.segmentNotes ?? {}` 로 읽는다. */
  segmentNotes?: Record<string, SegmentNotes>;
  createdAt: number;
  /** 마지막으로 바꾼 시각. 동기화 병합에 쓴다. 예전 항목에는 없다. */
  updatedAt?: number;
  progressUpdatedAt?: number;
  offsetUpdatedAt?: number;
  /** 저장을 해제한 표현과 해제 시각. 다른 기기의 사본이 되살리지 않게 한다. */
  removedExpressions?: Record<string, number>;
}

export interface NewItemInput {
  title: string;
  media: MediaSource;
  captionSource: CaptionSource;
  cues: Cue[];
  segments: Segment[];
}

const DB_NAME = 'paroli';
const DB_VERSION = 1;
const STORE_NAME = 'items';

let databasePromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise;

  databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };

    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => {
        database.close();
        databasePromise = null;
      };
      database.onclose = () => {
        databasePromise = null;
      };
      resolve(database);
    };

    request.onerror = () => {
      databasePromise = null;
      reject(request.error ?? new Error('보관함을 열지 못했습니다.'));
    };

    request.onblocked = () => {
      databasePromise = null;
      reject(new Error('다른 탭이 보관함을 사용 중입니다. 이 탭을 닫고 다시 시도해 주세요.'));
    };
  });

  return databasePromise;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('보관함 요청이 실패했습니다.'));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('보관함 저장이 실패했습니다.'));
    transaction.onabort = () => reject(transaction.error ?? new Error('보관함 저장이 취소되었습니다.'));
  });
}

function createItemId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `item-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeExpression(expression: string): string {
  return expression.trim().replace(/\s+/g, ' ').toLowerCase();
}

export async function createItem(input: NewItemInput): Promise<LibraryItem> {
  const item: LibraryItem = {
    id: createItemId(),
    title: input.title,
    media: input.media,
    captionSource: input.captionSource,
    cues: input.cues,
    segments: input.segments,
    progressMs: 0,
    offsetMs: 0,
    savedExpressions: [],
    segmentNotes: {},
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const database = await openDatabase();
  const transaction = database.transaction(STORE_NAME, 'readwrite');
  transaction.objectStore(STORE_NAME).add(item);
  await transactionDone(transaction);

  notifyChange({ id: item.id, deletedAt: null });
  return item;
}

export async function getItem(id: string): Promise<LibraryItem | null> {
  const database = await openDatabase();
  const store = database.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME);
  const item = await requestResult<LibraryItem | undefined>(store.get(id));

  return item ?? null;
}

export async function listItems(): Promise<LibraryItem[]> {
  const database = await openDatabase();
  const store = database.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME);
  const items = await requestResult<LibraryItem[]>(store.getAll());

  return items.sort((left, right) => right.createdAt - left.createdAt);
}

/**
 * 현재 레코드를 같은 readwrite 트랜잭션에서 읽어 고친다.
 * 읽기와 쓰기 사이에 다른 저장이 끼어들면 진행 위치나 표현이 사라질 수 있어서,
 * 트랜잭션을 나눠 쓰지 않는다.
 */
async function updateItem(
  id: string,
  mutate: (item: LibraryItem) => LibraryItem | void,
): Promise<LibraryItem> {
  const database = await openDatabase();
  const transaction = database.transaction(STORE_NAME, 'readwrite');
  const store = transaction.objectStore(STORE_NAME);
  const existing = await requestResult<LibraryItem | undefined>(store.get(id));

  if (!existing) {
    transaction.abort();
    throw new Error('항목을 찾을 수 없습니다.');
  }

  const updated = mutate(existing) ?? existing;
  updated.updatedAt = Math.max(Date.now(), (updated.updatedAt ?? 0) + 1);
  store.put(updated);
  await transactionDone(transaction);

  notifyChange({ id, deletedAt: null });
  return updated;
}

export async function setProgress(id: string, progressMs: number): Promise<LibraryItem> {
  if (!Number.isFinite(progressMs) || progressMs < 0) {
    throw new Error('진행 위치는 0 이상의 밀리초여야 합니다.');
  }

  return updateItem(id, (item) => {
    item.progressMs = Math.round(progressMs);
    item.progressUpdatedAt = Date.now();
  });
}

export async function setOffset(id: string, offsetMs: number): Promise<LibraryItem> {
  if (!Number.isFinite(offsetMs)) {
    throw new Error('자막 보정값이 올바르지 않습니다.');
  }

  return updateItem(id, (item) => {
    item.offsetMs = Math.round(offsetMs);
    item.offsetUpdatedAt = Date.now();
  });
}

export async function toggleSaved(
  id: string,
  segmentId: string,
  expression: string,
): Promise<{ saved: boolean }> {
  const key = normalizeExpression(expression);
  if (key.length === 0) {
    throw new Error('저장할 표현이 비어 있습니다.');
  }

  let saved = false;

  await updateItem(id, (item) => {
    const existingIndex = item.savedExpressions.findIndex(
      (entry) => entry.segmentId === segmentId && entry.key === key,
    );

    if (existingIndex >= 0) {
      item.savedExpressions = item.savedExpressions.filter((_, index) => index !== existingIndex);
      item.removedExpressions = {
        ...(item.removedExpressions ?? {}),
        [`${segmentId}\u0000${key}`]: Date.now(),
      };
      saved = false;
      return;
    }

    item.savedExpressions = [
      ...item.savedExpressions,
      {
        segmentId,
        expression: expression.trim().replace(/\s+/g, ' '),
        key,
        createdAt: Date.now(),
      },
    ];
    saved = true;
  });

  return { saved };
}

/** 이미 저장돼 있으면 유지하고, 없으면 새로 저장한다(연습 후 원탭 담기용). */
export async function ensureSaved(
  id: string,
  segmentId: string,
  expression: string,
): Promise<{ saved: boolean; alreadyExisted: boolean }> {
  const key = normalizeExpression(expression);
  if (key.length === 0) {
    throw new Error('저장할 표현이 비어 있습니다.');
  }

  let alreadyExisted = false;

  await updateItem(id, (item) => {
    const exists = item.savedExpressions.some(
      (entry) => entry.segmentId === segmentId && entry.key === key,
    );
    if (exists) {
      alreadyExisted = true;
      return;
    }

    item.savedExpressions = [
      ...item.savedExpressions,
      {
        segmentId,
        expression: expression.trim().replace(/\s+/g, ' '),
        key,
        createdAt: Date.now(),
      },
    ];
  });

  return { saved: true, alreadyExisted };
}

/** 구간 연습을 완료한 문장을 기록한다. */
export async function markSegmentPracticed(id: string, segmentId: string): Promise<LibraryItem> {
  if (!segmentId) {
    throw new Error('구간 정보가 비어 있습니다.');
  }

  return updateItem(id, (item) => {
    const current = item.practicedSegmentIds ?? [];
    if (current.includes(segmentId)) return;
    item.practicedSegmentIds = [...current, segmentId];
  });
}

/** 복습 평가('hard' | 'good' | 'easy')에 따라 다음 SRS 일정을 갱신한다. */
export async function reviewSavedExpression(
  id: string,
  segmentId: string,
  expression: string,
  rating: SrsRating,
  now = Date.now(),
): Promise<LibraryItem> {
  const key = normalizeExpression(expression);
  if (key.length === 0) {
    throw new Error('복습할 표현이 비어 있습니다.');
  }

  return updateItem(id, (item) => {
    let found = false;
    item.savedExpressions = item.savedExpressions.map((entry) => {
      if (entry.segmentId !== segmentId || entry.key !== key) return entry;
      found = true;
      const schedule = computeNextSrs(entry.srsStage, entry.reviewCount, rating, now);
      return { ...entry, ...schedule };
    });

    if (!found) {
      throw new Error('저장된 표현을 찾을 수 없습니다.');
    }
  });
}

/** 오늘 복습이 필요한 표현 총 개수를 센다. */
export function countDueReviews(items: readonly LibraryItem[], now = Date.now()): number {
  let count = 0;
  for (const item of items) {
    for (const entry of item.savedExpressions) {
      if (isExpressionDue(entry, now)) count += 1;
    }
  }
  return count;
}

/** 구간 번역을 항목에 남긴다. 다음 방문에는 네트워크 없이 보여 준다. */
export async function setTranslation(
  id: string,
  segmentId: string,
  textKo: string,
): Promise<LibraryItem> {
  const value = textKo.trim();
  if (value.length === 0) {
    throw new Error('저장할 번역이 비어 있습니다.');
  }

  return updateItem(id, (item) => {
    const notes = { ...(item.segmentNotes ?? {}) };
    notes[segmentId] = { ...notes[segmentId], textKo: value, updatedAt: Date.now() };
    item.segmentNotes = notes;
  });
}

/** 표현의 문맥 뜻을 구간+표현 단위로 남긴다. */
export async function setMeaning(
  id: string,
  segmentId: string,
  expression: string,
  meaningKo: string,
): Promise<LibraryItem> {
  const value = meaningKo.trim();
  const key = normalizeExpression(expression);

  if (value.length === 0) {
    throw new Error('저장할 설명이 비어 있습니다.');
  }
  if (key.length === 0) {
    throw new Error('설명을 저장할 표현이 비어 있습니다.');
  }

  return updateItem(id, (item) => {
    const notes = { ...(item.segmentNotes ?? {}) };
    const current = notes[segmentId] ?? { updatedAt: Date.now() };

    notes[segmentId] = {
      ...current,
      meanings: { ...(current.meanings ?? {}), [key]: value },
      updatedAt: Date.now(),
    };
    item.segmentNotes = notes;
  });
}

export async function deleteItem(id: string): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction(STORE_NAME, 'readwrite');
  transaction.objectStore(STORE_NAME).delete(id);
  await transactionDone(transaction);

  notifyChange({ id, deletedAt: Date.now() });
}

/**
 * 동기화로 받은 항목을 이 기기의 사본과 합쳐 저장하고 합친 결과를 돌려준다. 변경 알림은 보내지 않는다.
 * merge 는 같은 트랜잭션 안에서 현재 사본을 읽어 호출하므로, 그사이 로컬 저장을 덮지 않는다.
 */
export async function applyRemoteItem(
  remote: LibraryItem,
  merge: (local: LibraryItem, remote: LibraryItem) => LibraryItem,
): Promise<LibraryItem> {
  const database = await openDatabase();
  const transaction = database.transaction(STORE_NAME, 'readwrite');
  const store = transaction.objectStore(STORE_NAME);
  const existing = await requestResult<LibraryItem | undefined>(store.get(remote.id));

  const next = existing ? merge(existing, remote) : remote;
  store.put(next);
  await transactionDone(transaction);

  return next;
}

/** 다른 기기에서 지운 항목을 이 기기에서도 지운다. 변경 알림은 보내지 않는다. */
export async function applyRemoteDelete(id: string): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction(STORE_NAME, 'readwrite');
  transaction.objectStore(STORE_NAME).delete(id);
  await transactionDone(transaction);
}

/** 로컬 영상 재선택이 같은 파일인지 비교한다. 실제 내용 검증이 아니다. */
export function matchesFileIdentity(identity: FileIdentity, file: FileIdentity): boolean {
  return (
    identity.name === file.name &&
    identity.size === file.size &&
    identity.lastModified === file.lastModified
  );
}
