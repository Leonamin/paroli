/**
 * 계정별 보관함 동기화 저장소.
 *
 * - 받은 문서는 저장된 문서와 mergeDocs 로 합치고, 결과가 바뀌었을 때만 순번을 올린다.
 * - pull 은 cursor 이후 순번의 문서를 돌려준다. 삭제는 deletedAt 만 남긴 문서로 준다.
 */

import type { LibraryItem } from '@/lib/library';
import { mergeDocs, type SyncDoc } from '@/lib/sync-merge';

import { getDb, nextSeq } from './db';

export const MAX_CHANGES_PER_REQUEST = 200;
export const MAX_DOC_BYTES = 2 * 1024 * 1024;
const PULL_LIMIT = 500;

interface Row {
  id: string;
  doc: string | null;
  deleted_at: number | null;
  seq: number;
}

function rowToDoc(row: Row): SyncDoc {
  return {
    id: row.id,
    item: row.doc ? (JSON.parse(row.doc) as LibraryItem) : null,
    deletedAt: row.deleted_at,
  };
}

/** 들어온 문서가 동기화 문서 모양인지 가볍게 확인한다. */
export function isSyncDoc(value: unknown): value is SyncDoc {
  if (!value || typeof value !== 'object') return false;
  const doc = value as Partial<SyncDoc>;
  if (typeof doc.id !== 'string' || doc.id.length === 0 || doc.id.length > 100) return false;
  if (doc.deletedAt !== null && typeof doc.deletedAt !== 'number') return false;
  if (doc.item === null) return typeof doc.deletedAt === 'number';
  const item = doc.item as Partial<LibraryItem> | undefined;
  return (
    !!item &&
    item.id === doc.id &&
    typeof item.title === 'string' &&
    typeof item.createdAt === 'number' &&
    Array.isArray(item.segments) &&
    Array.isArray(item.savedExpressions)
  );
}

export function pushChanges(userId: string, changes: readonly SyncDoc[]): void {
  const db = getDb();
  const select = db.prepare('SELECT id, doc, deleted_at, seq FROM items WHERE user_id = ? AND id = ?');
  const upsert = db.prepare(
    `INSERT INTO items (user_id, id, doc, deleted_at, seq) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id, id) DO UPDATE SET doc = excluded.doc, deleted_at = excluded.deleted_at, seq = excluded.seq`,
  );

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const change of changes) {
      const existing = select.get(userId, change.id) as Row | undefined;
      const merged = existing ? mergeDocs(rowToDoc(existing), change) : change;
      const docText = merged.item ? JSON.stringify(merged.item) : null;

      if (existing && existing.doc === docText && existing.deleted_at === merged.deletedAt) continue;
      upsert.run(userId, change.id, docText, merged.deletedAt, nextSeq(db));
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function pullChanges(
  userId: string,
  cursor: number,
): { docs: SyncDoc[]; cursor: number; more: boolean } {
  const rows = getDb()
    .prepare(
      'SELECT id, doc, deleted_at, seq FROM items WHERE user_id = ? AND seq > ? ORDER BY seq LIMIT ?',
    )
    .all(userId, cursor, PULL_LIMIT + 1) as unknown as Row[];

  const more = rows.length > PULL_LIMIT;
  const page = more ? rows.slice(0, PULL_LIMIT) : rows;
  return {
    docs: page.map(rowToDoc),
    cursor: page.length > 0 ? page[page.length - 1].seq : cursor,
    more,
  };
}
