'use client';

/**
 * 홈 `/` — 오늘의 복습 CTA + 이어보기(진행률·학습 달성률) + 내 영상 보관함.
 * 빈 화면은 '샘플로 시작'과 '영상 추가'를 제공하며, 하단 탭바로 복습과 추가 화면을 오간다.
 */

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { AppHeader, Alert, Button, LinkButton, NavLink, Timecode } from '@/components/ui';
import { countDueReviews, deleteItem, listItems, type LibraryItem } from '@/lib/library';
import { ensureSampleItem } from '@/lib/sample';

function practicedCount(item: LibraryItem): number {
  return item.practicedSegmentIds?.length ?? 0;
}

function progressPercent(item: LibraryItem): number {
  if (item.segments.length === 0) return 0;
  return Math.min(100, Math.round((practicedCount(item) / item.segments.length) * 100));
}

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

  const dueCount = useMemo(() => countDueReviews(items), [items]);
  const totalSaved = useMemo(
    () => items.reduce((sum, item) => sum + item.savedExpressions.length, 0),
    [items],
  );

  const continueItem =
    items.find((item) => item.progressMs > 0) ?? (items.length > 0 ? items[0] : null);

  return (
    <div className="page">
      <AppHeader section="library" dueCount={dueCount} />

      <main className="page-body library-page" data-testid="library">
        {error ? <Alert>{error}</Alert> : null}

        {status === 'loading' ? (
          <div className="library-skeleton" aria-label="보관함을 여는 중">
            <div className="skeleton-line skeleton-line-lg" />
            <div className="skeleton-card" />
          </div>
        ) : null}

        {status === 'ready' && items.length === 0 ? (
          <section className="library-hero" aria-label="시작하기">
            <div className="library-hero-lede">
              <h1 className="page-title library-hero-title">오늘 볼 영상</h1>
              <p className="lead">
                막히는 문장에서 멈추고, 연습하고, 복습 카드까지 한 번에 이어가세요.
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
                <LinkButton data-testid="add-link" href="/add" variant="secondary">
                  영상 추가
                </LinkButton>
              </div>
              <p className="muted small">
                12초짜리 샘플로 듣기·단어 맞추기·복습 루프를 바로 체험할 수 있습니다.
              </p>
            </div>

            <figure className="library-sample-preview" aria-label="샘플 미리보기">
              <p className="library-sample-title">도시의 아침 · 3문장</p>
              <blockquote className="library-sample-line">
                The city wakes slowly in the morning light.
              </blockquote>
              <figcaption className="library-sample-meta">자체 제작 샘플 · 12초</figcaption>
            </figure>
          </section>
        ) : (
          <h1 className="page-title">오늘 볼 영상</h1>
        )}

        {status === 'ready' && totalSaved > 0 ? (
          <section className="home-review-card" data-testid="home-review-cta" aria-label="오늘의 복습">
            <div className="home-review-copy">
              <span className="home-review-kicker">
                {dueCount > 0 ? '오늘의 복습' : '복습 완료'}
              </span>
              <p className="home-review-title">
                {dueCount > 0
                  ? `오늘 복습할 표현 ${dueCount}개가 기다리고 있어요`
                  : `보관한 ${totalSaved}개 표현을 언제든 다시 볼 수 있어요`}
              </p>
            </div>
            <LinkButton href="/saved" variant={dueCount > 0 ? 'primary' : 'secondary'}>
              {dueCount > 0 ? '복습 시작' : '복습 카드 열기'}
            </LinkButton>
          </section>
        ) : null}

        {continueItem ? (
          <section className="continue" aria-label="이어보기">
            <h2 className="section-title">이어보기</h2>
            <NavLink className="continue-card" href={`/watch/${continueItem.id}`}>
              <div className="continue-card-top">
                <span className="continue-title">{continueItem.title}</span>
                <span className="continue-pill">이어보기</span>
              </div>
              <div className="continue-meta">
                {continueItem.progressMs > 0 ? (
                  <>
                    <Timecode ms={continueItem.progressMs} /> 까지 봤어요
                  </>
                ) : (
                  '아직 재생하지 않았어요'
                )}
                <span> · </span>
                <span>
                  {practicedCount(continueItem)}/{continueItem.segments.length}문장 연습
                </span>
                {continueItem.savedExpressions.length > 0 ? (
                  <span> · 표현 {continueItem.savedExpressions.length}개</span>
                ) : null}
              </div>
              <div className="progress-track" aria-hidden="true">
                <div
                  className="progress-fill"
                  style={{ width: `${progressPercent(continueItem)}%` }}
                />
              </div>
            </NavLink>
          </section>
        ) : null}

        {items.length > 0 ? (
          <section aria-label="콘텐츠 목록">
            <h2 className="section-title">내 영상 ({items.length})</h2>
            <ul className="library-list">
              {items.map((item) => {
                const done = practicedCount(item);
                const percent = progressPercent(item);
                return (
                  <li key={item.id} className="library-row">
                    <NavLink
                      className="library-item"
                      data-testid="library-item"
                      href={`/watch/${item.id}`}
                    >
                      <span className="library-title">{item.title}</span>
                      <span className="library-meta">
                        {item.captionSource.kind === 'user-file'
                          ? `내 자막 · ${item.captionSource.label}`
                          : item.captionSource.label}{' '}
                        · {done}/{item.segments.length}문장
                        {item.progressMs > 0 ? (
                          <>
                            {' · '}
                            <Timecode ms={item.progressMs} />
                          </>
                        ) : null}
                      </span>
                      {percent > 0 ? (
                        <span className="progress-track progress-track-sm" aria-hidden="true">
                          <span className="progress-fill" style={{ width: `${percent}%` }} />
                        </span>
                      ) : null}
                    </NavLink>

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
                );
              })}
            </ul>
          </section>
        ) : null}

        {items.length > 0 ? (
          <div className="library-actions">
            <LinkButton data-testid="add-link" href="/add" variant="primary">
              영상 추가
            </LinkButton>
            <Button variant="ghost" onClick={startSample} disabled={sampleBusy}>
              {sampleBusy ? '샘플 준비 중…' : '샘플로 시작'}
            </Button>
          </div>
        ) : null}

        <p className="muted small storage-note">
          진행 기록과 복습 카드는 이 브라우저에만 남습니다. 영상 원본은 저장하지 않습니다.
        </p>
      </main>
    </div>
  );
}
