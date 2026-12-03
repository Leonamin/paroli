'use client';

/**
 * 라이브러리 `/` — 이어보기 → 콘텐츠 목록 → 추가.
 * 빈 화면은 '샘플로 시작'과 '영상 추가'를 제공하고, 저장한 표현은 별도 `/saved` 로 안내한다.
 */

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';

import { AppHeader, Alert, Button, LinkButton, Timecode } from '@/components/ui';
import { deleteItem, listItems, type LibraryItem } from '@/lib/library';
import { ensureSampleItem } from '@/lib/sample';

export default function LibraryPage() {
  const router = useRouter();
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [sampleBusy, setSampleBusy] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const loaded = await listItems();
      setItems(loaded);
      setStatus('ready');
    } catch {
      setStatus('error');
      setError('보관함을 열지 못했습니다. 브라우저 저장소 설정을 확인해 주세요.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function startSample() {
    setSampleBusy(true);
    setError(null);

    try {
      const item = await ensureSampleItem();
      router.push(`/watch/${item.id}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '샘플을 열지 못했습니다.');
      setSampleBusy(false);
    }
  }

  async function removeItem(id: string) {
    try {
      await deleteItem(id);
      setPendingDeleteId(null);
      await load();
    } catch {
      setError('항목을 삭제하지 못했습니다. 잠시 후 다시 시도해 주세요.');
    }
  }

  const continueItem =
    items.find((item) => item.progressMs > 0) ?? (items.length > 0 ? items[0] : null);

  return (
    <div className="page">
      <AppHeader />

      <main className="page-body" data-testid="library">
        <h1 className="page-title">오늘 볼 영상</h1>

        {error ? <Alert>{error}</Alert> : null}

        {status === 'loading' ? <p className="muted">보관함을 여는 중…</p> : null}

        {status === 'ready' && items.length === 0 ? (
          <section className="empty" aria-label="시작하기">
            <p className="lead">
              막히는 문장에서 멈추고, 다시 듣고, 뜻을 확인한 뒤 보던 곳에서 이어 보세요.
            </p>
            <p className="muted">
              샘플 영상과 자막은 이 앱에서 직접 만들었습니다. 영상과 자막 파일을 더하면 바로 학습
              화면으로 들어갑니다.
            </p>
            <div className="button-row">
              <Button
                data-testid="start-sample"
                variant="primary"
                onClick={startSample}
                disabled={sampleBusy}
              >
                {sampleBusy ? '샘플 준비 중…' : '샘플로 시작'}
              </Button>
              <LinkButton data-testid="add-link" href="/add">
                영상 추가
              </LinkButton>
            </div>
          </section>
        ) : null}

        {continueItem ? (
          <section className="continue" aria-label="이어보기">
            <h2 className="section-title">이어보기</h2>
            <Link className="continue-link" href={`/watch/${continueItem.id}`}>
              <span className="continue-title">{continueItem.title}</span>
              <span className="continue-meta">
                {continueItem.progressMs > 0 ? (
                  <>
                    <Timecode ms={continueItem.progressMs} /> 까지 봤어요
                  </>
                ) : (
                  '아직 재생하지 않았어요'
                )}
              </span>
            </Link>
          </section>
        ) : null}

        {items.length > 0 ? (
          <section aria-label="콘텐츠 목록">
            <h2 className="section-title">내 영상</h2>
            <ul className="library-list">
              {items.map((item) => (
                <li key={item.id} className="library-row">
                  <Link
                    className="library-item"
                    data-testid="library-item"
                    href={`/watch/${item.id}`}
                  >
                    <span className="library-title">{item.title}</span>
                    <span className="library-meta">
                      {item.captionSource.kind === 'sample' ? '샘플' : '내 자막'} ·{' '}
                      {item.segments.length}문장
                      {item.progressMs > 0 ? (
                        <>
                          {' · '}
                          <Timecode ms={item.progressMs} />
                        </>
                      ) : null}
                    </span>
                  </Link>

                  {pendingDeleteId === item.id ? (
                    <span className="library-delete-confirm">
                      <span className="muted small">삭제할까요?</span>
                      <Button onClick={() => removeItem(item.id)}>삭제</Button>
                      <Button variant="ghost" onClick={() => setPendingDeleteId(null)}>
                        취소
                      </Button>
                    </span>
                  ) : (
                    <Button
                      variant="ghost"
                      aria-label={`${item.title} 삭제`}
                      onClick={() => setPendingDeleteId(item.id)}
                    >
                      삭제
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {items.length > 0 ? (
          <div className="button-row">
            <Button variant="primary" onClick={startSample} disabled={sampleBusy}>
              {sampleBusy ? '샘플 준비 중…' : '샘플로 시작'}
            </Button>
            <LinkButton data-testid="add-link" href="/add">
              영상 추가
            </LinkButton>
            <LinkButton href="/saved">저장한 표현</LinkButton>
          </div>
        ) : null}

        <p className="muted small storage-note">
          진행 기록과 저장한 표현은 이 브라우저에만 남습니다. 브라우저 저장소를 지우면 사라지고,
          다른 기기와 공유되지 않습니다. 영상 원본은 저장하지 않습니다.
        </p>
      </main>
    </div>
  );
}
