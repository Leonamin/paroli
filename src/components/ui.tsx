'use client';

/**
 * 공용 UI 요소.
 * - 텍스트·아이콘 버튼과 링크, 라벨 있는 입력 묶음, 오류/진행 상태, 타임코드.
 * - 오프라인에서는 화면 사이 이동을 일반 문서 이동으로 바꿔 서비스 워커가 처리하게 한다.
 * - 누를 수 있는 요소는 최소 44×44px 이고, 색만으로 상태를 전달하지 않는다.
 */

import Link from 'next/link';
import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';

import { countDueReviews, listItems } from '@/lib/library';
import { subscribeSyncStatus, type SyncStatus } from '@/lib/sync-client';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost';

type DataAttributes = { [key: `data-${string}`]: string | number | boolean | undefined };

function buttonClass(variant: ButtonVariant, className?: string): string {
  return ['button', `button-${variant}`, className].filter(Boolean).join(' ');
}

/** 지금 오프라인인지 본다. 첫 렌더는 항상 온라인으로 두어 서버 렌더와 맞춘다. */
export function useIsOffline(): boolean {
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    const update = () => setOffline(typeof navigator !== 'undefined' && !navigator.onLine);

    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);

    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  return offline;
}

/**
 * 화면 사이 링크.
 * 온라인에서는 Next 클라이언트 이동을, 오프라인에서는 문서 이동을 쓴다.
 * 문서 이동이어야 서비스 워커가 캐시한 화면으로 응답할 수 있다.
 */
export function NavLink({
  href,
  className,
  children,
  ...rest
}: { href: string; className?: string; children: ReactNode } & DataAttributes) {
  const offline = useIsOffline();

  if (offline) {
    return (
      <a href={href} className={className} {...rest}>
        {children}
      </a>
    );
  }

  return (
    <Link href={href} className={className} {...rest}>
      {children}
    </Link>
  );
}

export function Button({
  variant = 'secondary',
  className,
  type = 'button',
  isLoading = false,
  disabled,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  isLoading?: boolean;
} & DataAttributes) {
  return (
    <button
      {...props}
      type={type}
      className={[buttonClass(variant, className), isLoading ? 'is-loading' : '']
        .filter(Boolean)
        .join(' ')}
      disabled={disabled || isLoading}
      aria-busy={isLoading || undefined}
    >
      <span className={`button-content${isLoading ? ' is-loading' : ''}`}>{children}</span>
      {isLoading ? (
        <span className="button-loading" aria-hidden="true">
          •••
        </span>
      ) : null}
    </button>
  );
}

export function LinkButton({
  href,
  variant = 'secondary',
  className,
  children,
  ...rest
}: {
  href: string;
  variant?: ButtonVariant;
  className?: string;
  children: ReactNode;
} & DataAttributes) {
  return (
    <NavLink href={href} className={buttonClass(variant, className)} {...rest}>
      {children}
    </NavLink>
  );
}

export function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: ReactNode;
  error?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      {children}
      {hint ? (
        <p className="field-hint" id={`${id}-hint`}>
          {hint}
        </p>
      ) : null}
      {error ? (
        <p className="field-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export type AlertTone = 'error' | 'danger' | 'info' | 'success' | 'warning';

export function Alert({
  title,
  tone = 'error',
  testId,
  children,
}: {
  title?: ReactNode;
  tone?: AlertTone;
  testId?: string;
  children?: ReactNode;
}) {
  const role = tone === 'error' || tone === 'danger' ? 'alert' : 'status';

  return (
    <div className={`alert alert-${tone}`} role={role} data-testid={testId}>
      {title ? <strong className="alert-title">{title}</strong> : null}
      {children}
    </div>
  );
}

export function formatTimecode(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function Timecode({ ms }: { ms: number }) {
  return <span className="timecode">{formatTimecode(ms)}</span>;
}

export type AppSection = 'library' | 'add' | 'saved' | 'watch' | 'account';

/** 머리 오른쪽의 계정 링크. 로그인하면 아이디, 동기화에 문제가 있으면 그 상태를 보여 준다. */
function AccountLink({ section }: { section?: AppSection }) {
  const [sync, setSync] = useState<SyncStatus | null>(null);

  useEffect(() => subscribeSyncStatus(setSync), []);

  const label = !sync?.user
    ? '로그인'
    : sync.phase === 'error'
      ? '동기화 안 됨'
      : sync.phase === 'offline'
        ? '오프라인'
        : sync.user.username;

  return (
    <NavLink
      className="app-account-link"
      href="/account"
      data-testid="account-link"
      data-sync-phase={sync?.phase ?? 'signed-out'}
      aria-current={section === 'account' ? 'page' : undefined}
    >
      {label}
    </NavLink>
  );
}

/**
 * 화면 상단 머리 & 하단 앱 탭바.
 * - 상단은 브랜드 타이틀만 단정하게 두고, 주요 화면 이동은 하단 탭바가 맡는다.
 * - 복습 탭의 접근성 이름에는 '저장한 표현'을 유지해 기존 내비게이션 계약을 지킨다.
 */
export function AppTabBar({
  section,
  dueCount,
}: {
  section?: AppSection;
  dueCount?: number;
}) {
  const [loadedDue, setLoadedDue] = useState(0);

  useEffect(() => {
    if (typeof dueCount === 'number') return;

    let cancelled = false;
    listItems()
      .then((items) => {
        if (!cancelled) setLoadedDue(countDueReviews(items));
      })
      .catch(() => {
        // 보관함 미초기화 환경에서는 배지 없이 조용히 넘긴다.
      });

    return () => {
      cancelled = true;
    };
  }, [dueCount, section]);

  const badgeCount = typeof dueCount === 'number' ? dueCount : loadedDue;

  return (
    <nav className="app-tabbar" aria-label="주요 화면">
      <div className="app-tabbar-inner">
        <NavLink
          href="/"
          className="tabbar-link"
          aria-current={section === 'library' ? 'page' : undefined}
        >
          <svg
            className="tabbar-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M3 10.5 12 3l9 7.5" />
            <path d="M5 9.5V20h14V9.5" />
          </svg>
          <span className="tabbar-label">홈</span>
        </NavLink>

        <NavLink
          href="/saved"
          className="tabbar-link"
          aria-current={section === 'saved' ? 'page' : undefined}
        >
          <span className="tabbar-icon-wrap">
            <svg
              className="tabbar-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="4" y="5" width="16" height="14" rx="3" />
              <path d="M8 10h8" />
              <path d="M8 14h5" />
            </svg>
            {badgeCount > 0 ? (
              <span className="tabbar-badge" aria-label={`오늘 복습 ${badgeCount}개`}>
                {badgeCount > 99 ? '99+' : badgeCount}
              </span>
            ) : null}
          </span>
          <span className="tabbar-label">
            복습<span className="sr-only"> 저장한 표현</span>
          </span>
        </NavLink>

        <NavLink
          href="/add"
          className="tabbar-link"
          aria-current={section === 'add' ? 'page' : undefined}
        >
          <svg
            className="tabbar-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8v8" />
            <path d="M8 12h8" />
          </svg>
          <span className="tabbar-label">영상 추가</span>
        </NavLink>
      </div>
    </nav>
  );
}

export function AppHeader({
  section,
  dueCount,
}: {
  section?: AppSection;
  dueCount?: number;
}) {
  return (
    <>
      <header className="app-header">
        <div className="app-header-inner">
          <NavLink
            className="app-brand"
            href="/"
            aria-current={section === 'library' ? 'page' : undefined}
          >
            <span className="brand-dot" aria-hidden="true" />
            <span>Paroli</span>
          </NavLink>
          <AccountLink section={section} />
        </div>
      </header>
      {section !== 'watch' ? <AppTabBar section={section} dueCount={dueCount} /> : null}
    </>
  );
}
