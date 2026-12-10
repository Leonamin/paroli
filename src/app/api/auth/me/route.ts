/** GET /api/auth/me → { user | null, signup: { open, inviteRequired } } */

import { requestUser, signupPolicy } from '@/server/auth';
import { handle, json } from '@/server/http';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return handle(() => json({ user: requestUser(request), signup: signupPolicy() }));
}
