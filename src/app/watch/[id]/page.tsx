'use client';

/**
 * 학습 `/watch/[id]` — 100dvh 몰입형 앱 셸.
 * 저장 목록에서 온 `?segment=` 링크는 한 번만 적용하고, 찾지 못하면 일반 이어보기로 돌아간다.
 */

import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';

import { StudyPlayer } from '@/components/study-player';
import { Alert, AppTabBar, LinkButton } from '@/components/ui';
import { getItem, onRemoteChange, type LibraryItem } from '@/lib/library';

export default function WatchPage() {
  const params = useParams<{ id: string }>();
  const id = typeof params?.id === 'string' ? params.id : '';
  const [item, setItem] = useState<LibraryItem | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing' | 'error'>('loading');
  const [initialSegmentId, setInitialSegmentId] = useState<string | null>(null);

  useEffect(() => {
    setInitialSegmentId(new URLSearchParams(window.location.search).get('segment'));
  }, []);

  useEffect(() => {
    let cancelled = false;

    if (!id) {
      setStatus('missing');
      return;
    }

    let found = false;
    const load = () =>
      getItem(id)
        .then((loaded) => {
          if (cancelled || found) return;
          if (!loaded) {
            setStatus('missing');
            return;
          }
          found = true;
          setItem(loaded);
          setStatus('ready');
        })
        .catch(() => {
          if (!cancelled) setStatus('error');
        });

    void load();
    // 새 기기에서 링크로 열었으면 첫 동기화가 끝난 뒤 항목이 생긴다. 학습 중에는 다시 읽지 않는다.
    const unsubscribe = onRemoteChange(() => {
      if (!found) void load();
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [id]);

  return (
    <div className="watch-app-shell">
      <main className="watch-shell" data-testid="watch">
        {status === 'loading' ? (
          <div className="watch-skeleton" aria-label="학습 화면을 준비하는 중">
            <div className="skeleton-video" />
            <div className="skeleton-lines">
              <div className="skeleton-line skeleton-line-lg" />
              <div className="skeleton-line skeleton-line-md" />
              <div className="skeleton-line skeleton-line-sm" />
            </div>
          </div>
        ) : null}

        {status === 'error' ? (
          <div className="page-body">
            <Alert>보관함을 읽지 못했습니다. 브라우저 저장소 설정을 확인해 주세요.</Alert>
            <AppTabBar section="watch" />
          </div>
        ) : null}

        {status === 'missing' ? (
          <div className="page-body">
            <section className="empty">
              <h1 className="page-title">영상을 찾지 못했습니다</h1>
              <p className="muted">
                기록이 지워졌거나 다른 기기에서 만든 항목입니다.
              </p>
              <div className="button-row">
                <LinkButton href="/" variant="primary">
                  라이브러리로
                </LinkButton>
                <LinkButton href="/add">영상 추가</LinkButton>
              </div>
            </section>
            <AppTabBar section="watch" />
          </div>
        ) : null}

        {status === 'ready' && item ? (
          <StudyPlayer item={item} initialSegmentId={initialSegmentId} />
        ) : null}
      </main>
    </div>
  );
}
