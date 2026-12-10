import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';

import { PwaRegistration } from '@/components/pwa-registration';
import { SyncBoot } from '@/components/sync-boot';

import './globals.css';

/**
 * 루트 레이아웃. 공통 스타일(T4)과 PWA 매니페스트·서비스 워커 등록(T5)을 연결한다.
 */

export const metadata: Metadata = {
  title: 'Paroli',
  description:
    '영어 영상을 보다가 막힌 문장을 다시 듣는 학습 앱',
  applicationName: 'Paroli',
  manifest: '/manifest.webmanifest',
  icons: {
    icon: [
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  appleWebApp: {
    capable: true,
    title: 'Paroli',
    statusBarStyle: 'default',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#FFFFFF',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ko">
      <body>
        {children}
        <PwaRegistration />
        <SyncBoot />
      </body>
    </html>
  );
}
