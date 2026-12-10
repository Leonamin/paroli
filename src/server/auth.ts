/**
 * 아이디·비밀번호 계정과 쿠키 세션.
 *
 * - 비밀번호는 scrypt(솔트 16바이트) 해시로만 저장한다.
 * - 세션 토큰은 쿠키로만 주고 DB에는 SHA-256 해시를 둔다. 30일 뒤 만료.
 * - 가입: PAROLI_INVITE_CODE 가 있으면 초대 코드가 맞아야 한다. 없으면 첫 계정만 만들 수 있다.
 */

import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';

import { getDb } from './db';

export const SESSION_COOKIE = 'paroli_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const USERNAME = /^[a-z0-9][a-z0-9_-]{2,31}$/;

export interface User {
  id: string;
  username: string;
}

export class AuthError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, saltText, hashText] = stored.split('$');
  if (scheme !== 'scrypt' || !saltText || !hashText) return false;
  const expected = Buffer.from(hashText, 'base64');
  const actual = scryptSync(password, Buffer.from(saltText, 'base64'), expected.length);
  return timingSafeEqual(actual, expected);
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function normalizeUsername(input: unknown): string {
  return typeof input === 'string' ? input.trim().toLowerCase() : '';
}

/** 가입 가능 여부와 초대 코드 필요 여부. */
export function signupPolicy(): { open: boolean; inviteRequired: boolean } {
  const invite = process.env.PAROLI_INVITE_CODE?.trim();
  if (invite) return { open: true, inviteRequired: true };
  const row = getDb().prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
  return { open: row.count === 0, inviteRequired: false };
}

export function createUser(input: {
  username: unknown;
  password: unknown;
  inviteCode?: unknown;
}): User {
  const username = normalizeUsername(input.username);
  const password = typeof input.password === 'string' ? input.password : '';

  if (!USERNAME.test(username)) {
    throw new AuthError(400, '아이디는 영문 소문자, 숫자, -, _ 로 3~32자입니다.');
  }
  if (password.length < 8 || password.length > 200) {
    throw new AuthError(400, '비밀번호는 8자 이상이어야 합니다.');
  }

  const policy = signupPolicy();
  if (policy.inviteRequired) {
    const expected = process.env.PAROLI_INVITE_CODE?.trim() ?? '';
    const given = typeof input.inviteCode === 'string' ? input.inviteCode.trim() : '';
    const a = Buffer.from(given);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new AuthError(403, '초대 코드가 맞지 않습니다.');
    }
  } else if (!policy.open) {
    throw new AuthError(403, '지금은 가입을 받지 않습니다.');
  }

  const db = getDb();
  const exists = db.prepare('SELECT 1 FROM users WHERE username = ?').get(username);
  if (exists) throw new AuthError(409, '이미 쓰는 아이디입니다.');

  const user = { id: randomUUID(), username };
  db.prepare(
    'INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)',
  ).run(user.id, user.username, hashPassword(password), Date.now());
  return user;
}

export function authenticate(usernameInput: unknown, passwordInput: unknown): User {
  const username = normalizeUsername(usernameInput);
  const password = typeof passwordInput === 'string' ? passwordInput : '';
  const row = getDb()
    .prepare('SELECT id, username, password_hash FROM users WHERE username = ?')
    .get(username) as { id: string; username: string; password_hash: string } | undefined;

  if (!row || !verifyPassword(password, row.password_hash)) {
    throw new AuthError(401, '아이디 또는 비밀번호가 맞지 않습니다.');
  }
  return { id: row.id, username: row.username };
}

export function createSession(userId: string, now = Date.now()): { token: string; expiresAt: number } {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = now + SESSION_TTL_MS;
  getDb()
    .prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(hashToken(token), userId, now, expiresAt);
  return { token, expiresAt };
}

export function userForToken(token: string | undefined | null, now = Date.now()): User | null {
  if (!token) return null;
  const row = getDb()
    .prepare(
      `SELECT users.id AS id, users.username AS username, sessions.expires_at AS expires_at
       FROM sessions JOIN users ON users.id = sessions.user_id
       WHERE sessions.token_hash = ?`,
    )
    .get(hashToken(token)) as { id: string; username: string; expires_at: number } | undefined;

  if (!row) return null;
  if (row.expires_at <= now) {
    deleteSession(token);
    return null;
  }
  return { id: row.id, username: row.username };
}

export function deleteSession(token: string): void {
  getDb().prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
}

/** 요청 쿠키에서 세션 토큰을 읽는다. */
export function readSessionToken(request: Request): string | null {
  const header = request.headers.get('cookie') ?? '';
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === SESSION_COOKIE) return decodeURIComponent(rest.join('='));
  }
  return null;
}

export function requestUser(request: Request): User | null {
  return userForToken(readSessionToken(request));
}

export function sessionCookie(token: string, expiresAt: number, request: Request): string {
  // Tailscale serve 같은 프록시 뒤에서는 원래 주소가 x-forwarded-proto 로 온다.
  const forwarded = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const https = forwarded ? forwarded === 'https' : new URL(request.url).protocol === 'https:';
  const secure = https ? '; Secure' : '';
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Expires=${new Date(
    expiresAt,
  ).toUTCString()}${secure}`;
}

export function clearedSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
