'use client';

/**
 * 계정 `/account` — 로그인·가입·로그아웃과 동기화 상태.
 * 로그인하지 않아도 앱은 이 기기에서만 동작한다.
 */

import { useEffect, useState, type FormEvent } from 'react';

import { Alert, AppHeader, Button, Field } from '@/components/ui';
import {
  refreshAccount,
  signIn,
  signOut,
  signUp,
  subscribeSyncStatus,
  syncNow,
  type SyncStatus,
} from '@/lib/sync-client';

type Mode = 'login' | 'signup';

function formatSyncedAt(at: number | null): string {
  if (!at) return '아직 동기화하지 않았습니다.';
  const time = new Date(at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  return `${time}에 동기화했습니다.`;
}

export default function AccountPage() {
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [signup, setSignup] = useState<{ open: boolean; inviteRequired: boolean } | null>(null);
  const [mode, setMode] = useState<Mode>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => subscribeSyncStatus(setSync), []);

  useEffect(() => {
    void refreshAccount().then((body) => {
      if (body) setSignup(body.signup);
    });
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'login') await signIn(username, password);
      else await signUp(username, password, inviteCode);
      setPassword('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '요청을 처리하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    setBusy(true);
    setError(null);
    try {
      await signOut();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '로그아웃하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }

  const user = sync?.user ?? null;
  const canSignup = signup?.open ?? false;

  return (
    <div className="page">
      <AppHeader section="account" />

      <main className="page-body account-page" data-testid="account-page">
        <h1 className="page-title">계정</h1>

        {user ? (
          <section className="account-card" aria-label="로그인한 계정">
            <p className="account-name" data-testid="account-name">
              {user.username}
            </p>
            <p className="account-sync-line" data-testid="sync-status">
              {sync?.phase === 'syncing'
                ? '동기화하는 중…'
                : sync?.phase === 'offline'
                  ? '오프라인입니다. 연결되면 이어서 보냅니다.'
                  : sync?.phase === 'error'
                    ? (sync.error ?? '동기화하지 못했습니다.')
                    : formatSyncedAt(sync?.lastSyncedAt ?? null)}
            </p>
            <div className="button-row">
              <Button onClick={() => void syncNow()} disabled={busy || sync?.phase === 'syncing'}>
                지금 동기화
              </Button>
              <Button data-testid="logout" variant="ghost" onClick={() => void logout()} disabled={busy}>
                로그아웃
              </Button>
            </div>
          </section>
        ) : (
          <form className="account-card" onSubmit={(event) => void submit(event)} aria-label="로그인">
            <p className="muted">로그인하면 다른 기기에서도 같은 기록으로 이어서 볼 수 있어요.</p>

            {canSignup ? (
              <div className="segmented-control" role="group" aria-label="로그인 또는 가입">
                <button
                  type="button"
                  className={`segmented-option${mode === 'login' ? ' is-active' : ''}`}
                  aria-pressed={mode === 'login'}
                  onClick={() => setMode('login')}
                >
                  로그인
                </button>
                <button
                  type="button"
                  data-testid="mode-signup"
                  className={`segmented-option${mode === 'signup' ? ' is-active' : ''}`}
                  aria-pressed={mode === 'signup'}
                  onClick={() => setMode('signup')}
                >
                  가입
                </button>
              </div>
            ) : null}

            <Field id="account-username" label="아이디">
              <input
                id="account-username"
                data-testid="account-username"
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                required
              />
            </Field>
            <Field
              id="account-password"
              label="비밀번호"
              hint={mode === 'signup' ? '8자 이상' : undefined}
            >
              <input
                id="account-password"
                data-testid="account-password"
                type="password"
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </Field>
            {mode === 'signup' && signup?.inviteRequired ? (
              <Field id="account-invite" label="초대 코드">
                <input
                  id="account-invite"
                  data-testid="account-invite"
                  type="text"
                  autoCapitalize="none"
                  value={inviteCode}
                  onChange={(event) => setInviteCode(event.target.value)}
                  required
                />
              </Field>
            ) : null}

            {error ? <Alert testId="account-error">{error}</Alert> : null}

            <Button type="submit" variant="primary" data-testid="account-submit" disabled={busy}>
              {busy ? '확인하는 중…' : mode === 'login' ? '로그인' : '가입하고 시작'}
            </Button>
          </form>
        )}

        {user && error ? <Alert testId="account-error">{error}</Alert> : null}
      </main>
    </div>
  );
}
