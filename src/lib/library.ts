/**
 * IndexedDB 기반 보관함.
 *
 * 계약 (docs/plans/paroli-mvp.md)
 * - DB 이름 `paroli`, v1, `items` 저장소(키 `id`) 하나에 항목과 진행·보정·표현·선택적 설명을 함께 둔다.
 * - createItem / getItem / listItems / setProgress / setOffset / toggleSaved / deleteItem
 * - toggleSaved 는 앞뒤·연속 공백과 대소문자를 정규화해 항목 내 구간별 중복을 확인하고
 *   `{ saved }` 를 돌려준다. 표시에는 처음 저장한 원문을 쓴다.
 * - 항목을 지우면 연결된 자료도 함께 사라진다(항목 하나가 한 레코드).
 * - 캐시한 연결은 versionchange/blocked 에서 닫아 테스트의 DB 초기화를 막지 않는다.
 */

import type { Cue, Segment } from './captions';
import type { CaptionSource, FileIdentity, MediaSource } from './sources';

export interface SavedExpression {
  segmentId: string;
  /** 처음 저장한 표기 그대로. 목록 표시에 사용한다. */
  expression: string;
  /** 중복 확인용 정규화 키(소문자·공백 정리). */
  key: string;
  createdAt: number;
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
  createdAt: number;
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

/**
 * 저장 직후 다른 화면으로 이동하면 브라우저가 IndexedDB 트랜잭션을 중단해 기록이 사라질 수 있다.
 * 그래서 `put` 을 걸기 전에 같은 항목을 localStorage 에 동기로 적어 두고,
 * 커밋이 끝나면 지운다. 다음 화면이 열릴 때 남은 항목을 IndexedDB 로 옮긴다.
 * 저장소는 여전히 IndexedDB 하나이고, 이 일지는 커밋 전 임시 기록일 뿐이다.
 */
const JOURNAL_KEY = 'paroli.pending-items.v1';

let databasePromise: Promise<IDBDatabase> | null = null;
let cachedDatabase: IDBDatabase | null = null;

/**
 * 최근에 읽거나 쓴 항목을 기억한다.
 * 저장 버튼을 누른 직후 다른 화면으로 이동해도 읽기 왕복 없이 바로 `put` 을 걸어 기록을 남기기 위함이다.
 * 저장소는 여전히 IndexedDB 하나이고, 이 캐시는 같은 탭의 읽기/쓰기 지름길일 뿐이다.
 */
const itemCache = new Map<string, LibraryItem>();

function rememberItem(item: LibraryItem): LibraryItem {
  itemCache.set(item.id, item);
  return item;
}

function readJournal(): Record<string, LibraryItem> {
  if (typeof localStorage === 'undefined') return {};

  try {
    const raw = localStorage.getItem(JOURNAL_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, LibraryItem>) : {};
  } catch {
    return {};
  }
}

function writeJournal(journal: Record<string, LibraryItem>): void {
  if (typeof localStorage === 'undefined') return;

  try {
    if (Object.keys(journal).length === 0) localStorage.removeItem(JOURNAL_KEY);
    else localStorage.setItem(JOURNAL_KEY, JSON.stringify(journal));
  } catch {
    // 저장 공간이 없으면 IndexedDB 쓰기만 남긴다.
  }
}

function journalItem(item: LibraryItem): void {
  const journal = readJournal();
  journal[item.id] = item;
  writeJournal(journal);
}

function unjournalItem(id: string): void {
  const journal = readJournal();
  if (!(id in journal)) return;

  delete journal[id];
  writeJournal(journal);
}

async function flushJournal(): Promise<void> {
  const journal = readJournal();
  const entries = Object.values(journal);
  if (entries.length === 0) return;

  const database = await openDatabase();
  const transaction = database.transaction(STORE_NAME, 'readwrite');
  const store = transaction.objectStore(STORE_NAME);
  for (const item of entries) store.put(item);
  await transactionDone(transaction);

  for (const item of entries) {
    unjournalItem(item.id);
    rememberItem(item);
  }
}

let journalFlushed = false;

/** 읽기 전에 남아 있는 일지를 IndexedDB 로 옮긴다. 페이지마다 한 번만 시도한다. */
async function ensureJournalFlushed(): Promise<void> {
  if (journalFlushed) return;

  journalFlushed = true;
  try {
    await flushJournal();
  } catch {
    journalFlushed = false;
  }
}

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
      cachedDatabase = database;
      database.onversionchange = () => {
        database.close();
        databasePromise = null;
        cachedDatabase = null;
        itemCache.clear();
      };
      database.onclose = () => {
        databasePromise = null;
        cachedDatabase = null;
        itemCache.clear();
      };
      resolve(database);
    };

    request.onerror = () => {
      databasePromise = null;
      cachedDatabase = null;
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
    createdAt: Date.now(),
  };

  const database = await openDatabase();
  const transaction = database.transaction(STORE_NAME, 'readwrite');
  transaction.objectStore(STORE_NAME).add(item);
  journalItem(item);
  await transactionDone(transaction);
  unjournalItem(item.id);
  rememberItem(item);

  return item;
}

export async function getItem(id: string): Promise<LibraryItem | null> {
  await ensureJournalFlushed();

  const database = await openDatabase();
  const store = database.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME);
  const item = await requestResult<LibraryItem | undefined>(store.get(id));

  if (!item) {
    itemCache.delete(id);
    return null;
  }

  return rememberItem(item);
}

export async function listItems(): Promise<LibraryItem[]> {
  await ensureJournalFlushed();

  const database = await openDatabase();
  const store = database.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME);
  const items = await requestResult<LibraryItem[]>(store.getAll());

  for (const item of items) rememberItem(item);

  return items.sort((left, right) => right.createdAt - left.createdAt);
}

async function updateItem(
  id: string,
  mutate: (item: LibraryItem) => LibraryItem | void,
): Promise<LibraryItem> {
  // 캐시에 있으면 읽기 왕복 없이 바로 put 을 건다. 화면을 옮겨도 기록이 남는다.
  const database = cachedDatabase ?? (await openDatabase());
  const transaction = database.transaction(STORE_NAME, 'readwrite');
  const store = transaction.objectStore(STORE_NAME);
  const cached = itemCache.get(id);
  const source = cached
    ? structuredClone(cached)
    : await requestResult<LibraryItem | undefined>(store.get(id));

  if (!source) {
    transaction.abort();
    throw new Error('항목을 찾을 수 없습니다.');
  }

  const updated = mutate(source) ?? source;
  journalItem(updated);
  store.put(updated);
  const done = transactionDone(transaction);
  await done;
  unjournalItem(updated.id);
  rememberItem(updated);

  return updated;
}

export async function setProgress(id: string, progressMs: number): Promise<LibraryItem> {
  if (!Number.isFinite(progressMs) || progressMs < 0) {
    throw new Error('진행 위치는 0 이상의 밀리초여야 합니다.');
  }

  return updateItem(id, (item) => {
    item.progressMs = Math.round(progressMs);
  });
}

export async function setOffset(id: string, offsetMs: number): Promise<LibraryItem> {
  if (!Number.isFinite(offsetMs)) {
    throw new Error('자막 보정값이 올바르지 않습니다.');
  }

  return updateItem(id, (item) => {
    item.offsetMs = Math.round(offsetMs);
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

export async function deleteItem(id: string): Promise<void> {
  unjournalItem(id);

  const database = await openDatabase();
  const transaction = database.transaction(STORE_NAME, 'readwrite');
  transaction.objectStore(STORE_NAME).delete(id);
  await transactionDone(transaction);
  itemCache.delete(id);
}

/** 로컬 영상 재선택이 같은 파일인지 비교한다. 실제 내용 검증이 아니다. */
export function matchesFileIdentity(identity: FileIdentity, file: FileIdentity): boolean {
  return (
    identity.name === file.name &&
    identity.size === file.size &&
    identity.lastModified === file.lastModified
  );
}
