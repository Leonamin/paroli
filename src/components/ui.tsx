'use client';

/**
 * 공용 UI 요소.
 * - 텍스트·아이콘 버튼과 링크, 라벨 있는 입력 묶음, 오류/진행 상태, 타임코드.
 * - 누를 수 있는 요소는 최소 44×44px 이고, 색만으로 상태를 전달하지 않는다.
 */

import Link from 'next/link';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost';

type DataAttributes = { [key: `data-${string}`]: string | number | boolean | undefined };

function buttonClass(variant: ButtonVariant, className?: string): string {
  return ['button', `button-${variant}`, className].filter(Boolean).join(' ');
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
    <Link href={href} className={buttonClass(variant, className)} {...rest}>
      {children}
    </Link>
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
      <Link className="app-brand" href="/">
        Paroli
      </Link>
      <nav className="app-nav" aria-label="주요 화면">
        <Link href="/saved">저장한 표현</Link>
        <Link href="/add">영상 추가</Link>
      </nav>
    </header>
  );
}
