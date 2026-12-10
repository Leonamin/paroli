/** POST /api/auth/signup { username, password, inviteCode? } → 계정을 만들고 바로 로그인한다. */

import { createSession, createUser, sessionCookie } from '@/server/auth';
import { handle, json, readJson } from '@/server/http';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  return handle(async () => {
    const body = (await readJson(request, 4096)) as Record<string, unknown>;
    const user = createUser({
      username: body?.username,
      password: body?.password,
      inviteCode: body?.inviteCode,
    });
    const session = createSession(user.id);
    return json({ user }, 201, { 'set-cookie': sessionCookie(session.token, session.expiresAt, request) });
  });
}
