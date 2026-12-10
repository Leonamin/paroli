import type { MetadataRoute } from 'next';

/**
 * 설치형 PWA 매니페스트.
 * 앱 이름·아이콘·`start_url: /`·`display: standalone` 만 선언한다.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Paroli — 보다가 막히면, 그 자리에서 다시 듣기',
    short_name: 'Paroli',
    description:
      '영어 영상을 보다가 막힌 문장을 다시 듣고, 뜻을 확인하고, 보던 곳에서 이어 보는 학습 앱.',
    lang: 'ko',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#F7F8F1',
    theme_color: '#F7F8F1',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    ],
  };
}
