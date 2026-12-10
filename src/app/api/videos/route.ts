/** POST /api/videos { videoId } → 서버 다운로드를 요청하고 상태를 돌려준다. */

import { AuthError } from '@/server/auth';
import { isVideoId, requestDownload } from '@/server/downloads';
import { handle, json, readJson, requireUser } from '@/server/http';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  return handle(async () => {
    const user = requireUser(request);
    const body = (await readJson(request, 1024)) as { videoId?: unknown };
    if (!isVideoId(body?.videoId)) throw new AuthError(400, '영상 ID 가 올바르지 않습니다.');
    return json({ video: requestDownload(body.videoId, user.id) }, 202);
  });
}
