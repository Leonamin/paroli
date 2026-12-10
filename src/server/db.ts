/**
 * 서버 저장소. Node 내장 SQLite 를 쓰고, 위치는 PAROLI_DATA_DIR(기본 ./.data)이다.
 * 라우트 핸들러에서만 가져온다. 브라우저 번들에 들어가면 안 된다.
 */

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS items (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  doc TEXT,
  deleted_at INTEGER,
  seq INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS items_user_seq ON items(user_id, seq);

CREATE TABLE IF NOT EXISTS counters (
  name TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS videos (
  video_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  title TEXT,
  progress REAL NOT NULL DEFAULT 0,
  size_bytes INTEGER,
  error TEXT,
  requested_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

export function dataDir(): string {
  return path.resolve(/*turbopackIgnore: true*/ process.env.PAROLI_DATA_DIR || '.data');
}

export function videosDir(): string {
  return path.join(dataDir(), 'videos');
}

type Holder = { db: DatabaseSync | null; dir: string | null };
const holder: Holder = ((globalThis as { __paroliDb?: Holder }).__paroliDb ??= {
  db: null,
  dir: null,
});

/** 한 프로세스에서 연결 하나를 재사용한다. 데이터 위치가 바뀌면(테스트) 새로 연다. */
export function getDb(): DatabaseSync {
  const dir = dataDir();
  if (holder.db && holder.dir === dir) return holder.db;

  holder.db?.close();
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'paroli.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);

  holder.db = db;
  holder.dir = dir;
  return db;
}

/** 테스트용: 연결을 닫는다. */
export function closeDb(): void {
  holder.db?.close();
  holder.db = null;
  holder.dir = null;
}

/** 계정 전체에서 증가하는 변경 순번. */
export function nextSeq(db: DatabaseSync): number {
  db.prepare(
    `INSERT INTO counters (name, value) VALUES ('seq', 1)
     ON CONFLICT(name) DO UPDATE SET value = value + 1`,
  ).run();
  const row = db.prepare(`SELECT value FROM counters WHERE name = 'seq'`).get() as {
    value: number;
  };
  return row.value;
}
