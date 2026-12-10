/** GET /api/videos/<videoId>/file → 받은 mp4. Range 요청으로 탐색할 수 있다. */

import { createReadStream, statSync } from 'node:fs';
import { Readable } from 'node:stream';

import { AuthError } from '@/server/auth';
import { getVideo, isVideoId, videoFilePath } from '@/server/downloads';
import { errorJson, handle, parseRange, requireUser } from '@/server/http';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, ctx: { params: Promise<{ videoId: string }> }) {
  return handle(async () => {
    requireUser(request);
    const { videoId } = await ctx.params;
    if (!isVideoId(videoId)) throw new AuthError(400, '영상 ID 가 올바르지 않습니다.');

    const video = getVideo(videoId);
    if (!video || video.status !== 'ready') return errorJson(404, '아직 받은 영상이 없습니다.');

    const filePath = videoFilePath(videoId);
    const size = statSync(filePath).size;
    const range = parseRange(request.headers.get('range'), size);
    const headers: Record<string, string> = {
      'content-type': 'video/mp4',
      'accept-ranges': 'bytes',
      'cache-control': 'private, max-age=86400',
    };

    if (range === 'invalid') {
      return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${size}` } });
    }

    const { start, end } = range ?? { start: 0, end: size - 1 };
    const stream = Readable.toWeb(createReadStream(filePath, { start, end })) as ReadableStream;
    headers['content-length'] = String(end - start + 1);
    if (range) headers['content-range'] = `bytes ${start}-${end}/${size}`;

    return new Response(stream, { status: range ? 206 : 200, headers });
  });
}
