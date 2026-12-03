'use client';

/**
 * 학습 `/watch/[id]` — 항목을 읽어 StudyPlayer 에 넘긴다.
 * 저장 목록에서 온 `?segment=` 링크는 한 번만 적용하고, 찾지 못하면 일반 이어보기로 돌아간다.
 */

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';

import { StudyPlayer } from '@/components/study-player';
import { Alert, AppHeader, LinkButton } from '@/components/ui';
import { getItem, type LibraryItem } from '@/lib/library';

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

    getItem(id)
      .then((loaded) => {
        if (cancelled) return;
        if (!loaded) {
          setStatus('missing');
          return;
        }
        setItem(loaded);
        setStatus('ready');
      })
      .catch(() => {
        if (!cancelled) setStatus('error');
      });

    return () => {
      cancelled = true;
    };
  }, [id]);

  return (
    <div className="page">
      <AppHeader />

      <main className="page-body" data-testid="watch">
        {status === 'loading' ? <p className="muted">학습 화면을 준비하는 중…</p> : null}

        {status === 'error' ? (
          <Alert>보관함을 읽지 못했습니다. 브라우저 저장소 설정을 확인해 주세요.</Alert>
        ) : null}

        {status === 'missing' ? (
          <section className="empty">
            <h1 className="page-title">영상을 찾지 못했습니다</h1>
            <p className="muted">
              저장 기록이 지워졌거나 다른 기기에서 만든 항목입니다. 보관함에서 다시 골라 주세요.
            </p>
            <div className="button-row">
              <LinkButton href="/" variant="primary">
                라이브러리로
              </LinkButton>
              <LinkButton href="/add">영상 추가</LinkButton>
            </div>
          </section>
        ) : null}

        {status === 'ready' && item ? (
          <>
            <p className="watch-title-row">
              <Link className="muted" href="/">
                라이브러리
              </Link>
              <span className="watch-title">{item.title}</span>
            </p>
            <StudyPlayer item={item} initialSegmentId={initialSegmentId} />
          </>
        ) : null}
      </main>
    </div>
  );
}
