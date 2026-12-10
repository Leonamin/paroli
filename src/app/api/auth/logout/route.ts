/** POST /api/auth/logout → 세션을 지우고 쿠키를 비운다. */

import { clearedSessionCookie, deleteSession, readSessionToken } from '@/server/auth';
import { handle, json } from '@/server/http';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  return handle(() => {
    const token = readSessionToken(request);
    if (token) deleteSession(token);
    return json({ ok: true }, 200, { 'set-cookie': clearedSessionCookie() });
  });
}
