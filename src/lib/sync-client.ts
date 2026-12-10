'use client';

/**
 * 브라우저 쪽 동기화 (docs/plans/paroli-server-sync.md).
 *
 * - 로그인한 동안 이 기기에서 바뀐 항목 id 를 localStorage 에 모아 두었다가 /api/sync 로 보낸다.
 * - 받은 문서는 이 기기의 사본과 합쳐 저장하고, 합친 결과가 서버와 다르면 다음 번에 다시 보낸다.
 * - 시작할 때, 화면이 다시 보일 때, 네트워크가 돌아올 때, 로컬 변경 3초 뒤, 1분마다 동기화한다.
 * - 로그아웃하면 남은 변경을 먼저 보내고 이 기기의 보관함을 비운다. 기록은 서버에 남는다.
 */

import {
  applyRemoteDelete,
  applyRemoteItem,
  getItem,
  listItems,
  notifyRemoteChange,
  onLocalChange,
} from './library';
import { itemUpdatedAt, mergeItems, sameItem, type SyncDoc } from './sync-merge';

export interface AccountUser {
  id: string;
  username: string;
}

export type SyncPhase = 'signed-out' | 'idle' | 'syncing' | 'offline' | 'error';

export interface SyncStatus {
  user: AccountUser | null;
  phase: SyncPhase;
  lastSyncedAt: number | null;
  error: string | null;
}

const STATE_KEY = 'paroli-sync-state-v1';
const BATCH = 100;
const DEBOUNCE_MS = 3000;
const INTERVAL_MS = 60_000;

interface StoredState {
  userId: string | null;
  cursor: number;
  /** 보낼 항목 id → 지운 시각(지운 경우) 또는 null. */
  dirty: Record<string, number | null>;
  lastSyncedAt: number | null;
}

function readState(): StoredState {
  try {
    const raw = window.localStorage.getItem(STATE_KEY);
    if (raw) return { userId: null, cursor: 0, dirty: {}, lastSyncedAt: null, ...JSON.parse(raw) };
  } catch {
    /* 손상된 값은 처음부터 다시 맞춘다. */
  }
  return { userId: null, cursor: 0, dirty: {}, lastSyncedAt: null };
}

function writeState(state: StoredState): void {
  try {
    window.localStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    /* 저장 공간이 없으면 다음 동기화에서 다시 모은다. */
  }
}

let status: SyncStatus = { user: null, phase: 'signed-out', lastSyncedAt: null, error: null };
const statusListeners = new Set<(next: SyncStatus) => void>();

function setStatus(patch: Partial<SyncStatus>): void {
  status = { ...status, ...patch };
  for (const listener of statusListeners) listener(status);
}

export function getSyncStatus(): SyncStatus {
  return status;
}

export function subscribeSyncStatus(listener: (next: SyncStatus) => void): () => void {
  statusListeners.add(listener);
  listener(status);
  return () => {
    statusListeners.delete(listener);
  };
}

function markDirty(id: string, deletedAt: number | null): void {
  const state = readState();
  state.dirty[id] = deletedAt;
  writeState(state);
}

let running: Promise<void> | null = null;
let rerun = false;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

async function buildChanges(ids: string[], dirty: StoredState['dirty']): Promise<SyncDoc[]> {
  const docs: SyncDoc[] = [];
  for (const id of ids) {
    const item = await getItem(id);
    if (item) docs.push({ id, item, deletedAt: null });
    else docs.push({ id, item: null, deletedAt: dirty[id] ?? Date.now() });
  }
  return docs;
}

async function applyDocs(docs: SyncDoc[]): Promise<boolean> {
  let changed = false;
  for (const doc of docs) {
    if (doc.item) {
      const merged = await applyRemoteItem(doc.item, mergeItems);
      if (!sameItem(merged, doc.item)) markDirty(doc.id, null);
      changed = true;
      continue;
    }

    const local = await getItem(doc.id);
    if (!local) continue;
    if (doc.deletedAt !== null && itemUpdatedAt(local) > doc.deletedAt) {
      // 다른 기기가 지운 뒤에 이 기기에서 고쳤다. 살려서 다시 보낸다.
      markDirty(doc.id, null);
      continue;
    }
    await applyRemoteDelete(doc.id);
    changed = true;
  }
  return changed;
}

async function syncOnce(): Promise<void> {
  const user = status.user;
  if (!user) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    setStatus({ phase: 'offline' });
    return;
  }

  setStatus({ phase: 'syncing', error: null });
  let changed = false;

  for (let round = 0; round < 50; round += 1) {
    const state = readState();
    const ids = Object.keys(state.dirty).slice(0, BATCH);
    const snapshot = Object.fromEntries(ids.map((id) => [id, state.dirty[id]]));
    const changes = await buildChanges(ids, state.dirty);

    const response = await fetch('/api/sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ cursor: state.cursor, changes }),
    });

    if (response.status === 401) {
      setStatus({ user: null, phase: 'signed-out', error: '로그인이 끝났습니다. 다시 로그인해 주세요.' });
      return;
    }
    if (!response.ok) throw new Error('동기화하지 못했습니다.');

    const body = (await response.json()) as { docs: SyncDoc[]; cursor: number; more: boolean };

    // 보내는 사이에 다시 바뀐 항목은 남겨 두고 다음 번에 보낸다.
    const after = readState();
    for (const id of ids) {
      if (after.dirty[id] === snapshot[id]) delete after.dirty[id];
    }
    after.cursor = body.cursor;
    writeState(after);

    if (await applyDocs(body.docs)) changed = true;

    const remaining = Object.keys(readState().dirty).length;
    if (!body.more && (remaining === 0 || ids.length === 0)) break;
  }

  const state = readState();
  state.lastSyncedAt = Date.now();
  writeState(state);
  setStatus({ phase: 'idle', lastSyncedAt: state.lastSyncedAt });
  if (changed) notifyRemoteChange();
}

/** 지금 동기화한다. 이미 돌고 있으면 끝난 뒤 한 번 더 돈다. */
export function syncNow(): Promise<void> {
  if (running) {
    rerun = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        rerun = false;
        await syncOnce();
      } while (rerun);
    } catch (error) {
      setStatus({
        phase: navigator.onLine === false ? 'offline' : 'error',
        error: error instanceof Error ? error.message : '동기화하지 못했습니다.',
      });
    } finally {
      running = null;
    }
  })();
  return running;
}

function scheduleSync(): void {
  if (!status.user) return;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void syncNow();
  }, DEBOUNCE_MS);
}

/** 로그인한 계정으로 동기화를 시작한다. 다른 계정이면 이 기기 항목을 모두 보낸다. */
async function adoptUser(user: AccountUser): Promise<void> {
  const state = readState();
  if (state.userId !== user.id) {
    const items = await listItems();
    const next: StoredState = { userId: user.id, cursor: 0, dirty: {}, lastSyncedAt: null };
    for (const item of items) next.dirty[item.id] = null;
    writeState(next);
  }
  setStatus({ user, phase: 'idle', lastSyncedAt: readState().lastSyncedAt, error: null });
  await syncNow();
}

let started = false;

/** 앱 시작 시 한 번 호출한다. 로그인 상태를 확인하고 동기화 이벤트를 건다. */
export function startSync(): void {
  if (started || typeof window === 'undefined') return;
  started = true;

  onLocalChange(({ id, deletedAt }) => {
    if (!status.user) return;
    markDirty(id, deletedAt);
    scheduleSync();
  });

  window.addEventListener('online', () => void syncNow());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void syncNow();
  });
  window.setInterval(() => {
    if (document.visibilityState === 'visible') void syncNow();
  }, INTERVAL_MS);

  void refreshAccount();
}

export async function refreshAccount(): Promise<{
  user: AccountUser | null;
  signup: { open: boolean; inviteRequired: boolean };
} | null> {
  try {
    const response = await fetch('/api/auth/me', { credentials: 'same-origin' });
    if (!response.ok) throw new Error();
    const body = (await response.json()) as {
      user: AccountUser | null;
      signup: { open: boolean; inviteRequired: boolean };
    };
    if (body.user) {
      if (status.user?.id !== body.user.id) await adoptUser(body.user);
    } else {
      setStatus({ user: null, phase: 'signed-out' });
    }
    return body;
  } catch {
    // 서버에 닿지 못하면 지난 로그인 상태를 모르므로 이 기기 모드로 둔다.
    if (!status.user) setStatus({ phase: 'signed-out' });
    else setStatus({ phase: 'offline' });
    return null;
  }
}

async function postAuth(url: string, body: unknown): Promise<AccountUser> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  });
  const payload = (await response.json().catch(() => ({}))) as {
    user?: AccountUser;
    error?: string;
  };
  if (!response.ok || !payload.user) {
    throw new Error(payload.error ?? '요청을 처리하지 못했습니다.');
  }
  return payload.user;
}

export async function signIn(username: string, password: string): Promise<AccountUser> {
  const user = await postAuth('/api/auth/login', { username, password });
  await adoptUser(user);
  return user;
}

export async function signUp(
  username: string,
  password: string,
  inviteCode: string,
): Promise<AccountUser> {
  const user = await postAuth('/api/auth/signup', { username, password, inviteCode });
  await adoptUser(user);
  return user;
}

/** 남은 변경을 보내고 로그아웃한 뒤 이 기기의 보관함을 비운다. */
export async function signOut(): Promise<void> {
  await syncNow();
  if (Object.keys(readState().dirty).length > 0) {
    throw new Error('아직 보내지 못한 기록이 있습니다. 네트워크를 확인한 뒤 다시 시도해 주세요.');
  }

  await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  setStatus({ user: null, phase: 'signed-out', lastSyncedAt: null, error: null });

  for (const item of await listItems()) {
    await applyRemoteDelete(item.id);
  }
  writeState({ userId: null, cursor: 0, dirty: {}, lastSyncedAt: null });
  notifyRemoteChange();
}
