import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';

/**
 * T0 기반 레이아웃. 화면 스타일(globals.css)과 PWA 등록은 T4·T5에서 이 파일에 연결한다.
 */

export const metadata: Metadata = {
  title: 'Paroli — 보다가 막히면, 그 자리에서 다시 듣기',
  description:
    '영어 영상을 보다가 막힌 문장을 다시 듣고, 뜻을 확인하고, 보던 곳에서 이어 보는 학습 앱.',
  applicationName: 'Paroli',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#11140E',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  );
}
