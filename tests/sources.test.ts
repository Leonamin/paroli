import { describe, expect, it } from 'vitest';

import { MediaSource, parseYouTubeUrl } from '@/lib/sources';

/**
 * 소스 계약
 * - parseYouTubeUrl(url) -> videoId(string) | null
 *   HTTPS + 호스트 정확 일치(youtube.com, www.youtube.com, m.youtube.com)와 youtu.be 만.
 *   /watch?v=, /shorts/ 경로만. 유사 호스트·http·잘못된 ID 길이는 null.
 * - MediaSource.youtube(videoId) -> { kind: 'youtube', videoId }
 *   MediaSource.local(fileIdentity) -> { kind: 'local', fileIdentity: { name, size, lastModified } }
 *   영상 종류와 자막 출처는 별도로 보관한다.
 */

const VIDEO_ID = 'dQw4w9WgXcQ';

describe('parseYouTubeUrl', () => {
  it.each([
    [`https://www.youtube.com/watch?v=${VIDEO_ID}`, VIDEO_ID],
    [`https://youtube.com/watch?v=${VIDEO_ID}&t=30s`, VIDEO_ID],
    [`https://m.youtube.com/watch?feature=share&v=${VIDEO_ID}`, VIDEO_ID],
    [`https://youtu.be/${VIDEO_ID}`, VIDEO_ID],
    [`https://youtu.be/${VIDEO_ID}?t=10`, VIDEO_ID],
    [`https://www.youtube.com/shorts/${VIDEO_ID}`, VIDEO_ID],
  ])('허용된 YouTube 주소 %s 에서 ID 만 돌려준다', (url, expected) => {
    expect(parseYouTubeUrl(url)).toBe(expected);
  });

  it.each([
    ['http://www.youtube.com/watch?v=dQw4w9WgXcQ'],
    ['https://notyoutube.com/watch?v=dQw4w9WgXcQ'],
    ['https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ'],
    ['https://evil.example.youtube.com/watch?v=dQw4w9WgXcQ'],
    ['https://www.youtube.com/playlist?list=PL1234567890'],
    ['https://www.youtube.com/watch'],
    ['https://www.youtube.com/watch?v=short'],
    ['https://youtu.be/'],
    ['not a url'],
    [''],
  ])('허용하지 않는 주소 %s 는 null 이다', (url) => {
    expect(parseYouTubeUrl(url)).toBeNull();
  });
});

describe('MediaSource', () => {
  it('YouTube 소스는 영상 ID 를 보관한다', () => {
    expect(MediaSource.youtube(VIDEO_ID)).toEqual({
      kind: 'youtube',
      videoId: VIDEO_ID,
    });
  });

  it('로컬 파일 소스는 재선택 일치용 파일 신원을 보관한다', () => {
    const fileIdentity = { name: 'intro.mp4', size: 2048, lastModified: 1_700_000_000_000 };

    const source = MediaSource.local(fileIdentity);

    expect(source.kind).toBe('local');
    expect(source.fileIdentity).toEqual(fileIdentity);
  });
});
