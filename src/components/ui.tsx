'use client';

/**
 * 공용 UI 요소.
 * - 텍스트·아이콘 버튼과 링크, 라벨 있는 입력 묶음, 오류/진행 상태, 타임코드.
 * - 오프라인에서는 화면 사이 이동을 일반 문서 이동으로 바꿔 서비스 워커가 처리하게 한다.
 * - 누를 수 있는 요소는 최소 44×44px 이고, 색만으로 상태를 전달하지 않는다.
 */

import Link from 'next/link';
import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';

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
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant } & DataAttributes) {
  return <button type={type} className={buttonClass(variant, className)} {...props} />;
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

export function Alert({
  tone = 'error',
  testId,
  children,
}: {
  tone?: 'error' | 'info';
  testId?: string;
  children: ReactNode;
}) {
  return (
    <p
      className={`alert alert-${tone}`}
      role={tone === 'error' ? 'alert' : 'status'}
      data-testid={testId}
    >
      {children}
    </p>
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

export function AppHeader() {
  return (
    <header className="app-header">
      <NavLink className="app-brand" href="/">
        Paroli
      </NavLink>
      <nav className="app-nav" aria-label="주요 화면">
        <NavLink href="/saved">저장한 표현</NavLink>
        <NavLink href="/add">영상 추가</NavLink>
      </nav>
    </header>
  );
}
