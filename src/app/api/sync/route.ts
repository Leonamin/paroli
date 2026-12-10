/**
 * POST /api/sync { cursor, changes } → { docs, cursor, more }
 * 받은 변경을 먼저 병합해 저장한 뒤 cursor 이후 바뀐 문서를 돌려준다.
 */

import { AuthError } from '@/server/auth';
import { handle, json, readJson, requireUser } from '@/server/http';
import {
  isSyncDoc,
  MAX_CHANGES_PER_REQUEST,
  MAX_DOC_BYTES,
  pullChanges,
  pushChanges,
} from '@/server/sync-store';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  return handle(async () => {
    const user = requireUser(request);
    const body = (await readJson(request, MAX_DOC_BYTES * 8)) as {
      cursor?: unknown;
      changes?: unknown;
    };

    const cursor = typeof body?.cursor === 'number' && body.cursor >= 0 ? body.cursor : 0;
    const changes = Array.isArray(body?.changes) ? body.changes : [];
    if (changes.length > MAX_CHANGES_PER_REQUEST) {
      throw new AuthError(413, '한 번에 보낼 수 있는 변경이 너무 많습니다.');
    }
    if (!changes.every(isSyncDoc)) throw new AuthError(400, '동기화 형식이 올바르지 않습니다.');

    pushChanges(user.id, changes);
    return json(pullChanges(user.id, cursor));
  });
}
