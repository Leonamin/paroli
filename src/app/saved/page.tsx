'use client';

/**
 * 저장한 표현 `/saved` — 항목·구간·표현을 모아 보여 주고 원문 구간으로 돌려보낸다.
 * 해제는 같은 행에서 하고, 원문 링크와는 별개의 조작으로 둔다(버튼 안 버튼 금지).
 */

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

import { AppHeader, Alert, LinkButton, Timecode } from '@/components/ui';
import { listItems, toggleSaved, type LibraryItem, type SavedExpression } from '@/lib/library';

interface SavedRow {
  item: LibraryItem;
  expression: SavedExpression;
}

export default function SavedPage() {
  const [rows, setRows] = useState<SavedRow[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  const load = useCallback(async () => {
    try {
      const items = await listItems();
      const next: SavedRow[] = [];

      for (const item of items) {
        for (const expression of item.savedExpressions) {
          next.push({ item, expression });
        }
      }

      next.sort((left, right) => right.expression.createdAt - left.expression.createdAt);
      setRows(next);
      setStatus('ready');
    } catch {
      setStatus('error');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function unsave(row: SavedRow) {
    try {
      await toggleSaved(row.item.id, row.expression.segmentId, row.expression.expression);
      await load();
    } catch {
      setStatus('error');
    }
  }

  return (
    <div className="page">
      <AppHeader />

      <main className="page-body">
        <h1 className="page-title">저장한 표현</h1>

        {status === 'error' ? (
          <Alert>저장한 표현을 읽지 못했습니다. 잠시 후 다시 시도해 주세요.</Alert>
        ) : null}

        {status === 'loading' ? <p className="muted">불러오는 중…</p> : null}

        {status === 'ready' && rows.length === 0 ? (
          <section className="empty">
            <p className="muted">
              아직 저장한 표현이 없습니다. 학습 화면에서 단어를 누르고 ‘표현 저장’을 눌러 보세요.
            </p>
            <div className="button-row">
              <LinkButton href="/" variant="primary">
                라이브러리로
              </LinkButton>
            </div>
          </section>
        ) : null}

        {rows.length > 0 ? (
          <ul className="saved-list" data-testid="saved-list">
            {rows.map((row) => {
              const segment = row.item.segments.find(
                (candidate) => candidate.id === row.expression.segmentId,
              );

              return (
                <li key={`${row.item.id}-${row.expression.segmentId}-${row.expression.key}`}>
                  <div className="saved-row">
                    <Link
                      className="saved-expression"
                      data-testid="saved-expression"
                      href={`/watch/${row.item.id}?segment=${encodeURIComponent(
                        row.expression.segmentId,
                      )}`}
                    >
                      <span className="saved-text">{row.expression.expression}</span>
                      <span className="saved-meta">
                        {row.item.title}
                        {segment ? (
                          <>
                            {' · '}
                            <Timecode ms={segment.startMs} />
                          </>
                        ) : null}
                      </span>
                    </Link>

                    <button
                      type="button"
                      className="button button-ghost"
                      data-testid="unsave-expression"
                      onClick={() => unsave(row)}
                    >
                      ‘{row.expression.expression}’ 저장 해제
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : null}
      </main>
    </div>
  );
}
