/** GET /api/videos/<videoId> → 다운로드 상태. 요청한 적이 없으면 video: null. */

import { AuthError } from '@/server/auth';
import { getVideo, isVideoId } from '@/server/downloads';
import { handle, json, requireUser } from '@/server/http';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, ctx: { params: Promise<{ videoId: string }> }) {
  return handle(async () => {
    requireUser(request);
    const { videoId } = await ctx.params;
    if (!isVideoId(videoId)) throw new AuthError(400, '영상 ID 가 올바르지 않습니다.');
    return json({ video: getVideo(videoId) });
  });
}
