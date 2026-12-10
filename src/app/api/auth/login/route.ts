/** POST /api/auth/login { username, password } */

import { AuthError, authenticate, createSession, sessionCookie } from '@/server/auth';
import { checkLoginRate, clientKey, handle, json, readJson, recordLoginFailure } from '@/server/http';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  return handle(async () => {
    const key = clientKey(request);
    checkLoginRate(key);
    const body = (await readJson(request, 4096)) as Record<string, unknown>;
    try {
      const user = authenticate(body?.username, body?.password);
      const session = createSession(user.id);
      return json({ user }, 200, {
        'set-cookie': sessionCookie(session.token, session.expiresAt, request),
      });
    } catch (error) {
      if (error instanceof AuthError && error.status === 401) recordLoginFailure(key);
      throw error;
    }
  });
}
