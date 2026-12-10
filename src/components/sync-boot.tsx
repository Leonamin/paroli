'use client';

import { useEffect } from 'react';

import { startSync } from '@/lib/sync-client';

/** 앱이 열리면 로그인 상태를 확인하고 기기 간 동기화를 시작한다. */
export function SyncBoot() {
  useEffect(() => {
    startSync();
  }, []);
  return null;
}
