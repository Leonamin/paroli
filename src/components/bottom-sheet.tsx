'use client';

/**
 * 모바일 앱형 스프링 바텀시트.
 *
 * - 상단 핸들 영역을 아래로 끌어 닫을 수 있고, 임계값 미만이면 탄성으로 복귀한다.
 * - 닫힐 때는 퇴장 애니메이션이 끝난 뒤 DOM 에서 내리고, 모션 감소 설정이면 즉시 닫는다.
 */

import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';

import { Button } from '@/components/ui';

export interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: ReactNode;
  testId?: string;
  motionId?: string;
  sheetRef?: RefObject<HTMLElement | null>;
  headerExtra?: ReactNode;
  children: ReactNode;
}

const DISMISS_DISTANCE_PX = 88;
const DISMISS_VELOCITY_PX_MS = 0.55;
const EXIT_FALLBACK_MS = 220;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function BottomSheet({
  open,
  onClose,
  title,
  subtitle,
  testId,
  motionId,
  sheetRef,
  headerExtra,
  children,
}: BottomSheetProps) {
  const [rendered, setRendered] = useState(open);
  const [closing, setClosing] = useState(false);
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);

  const localPanelRef = useRef<HTMLElement | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startY: number;
    startTime: number;
    lastY: number;
  } | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  function setPanelNode(node: HTMLElement | null) {
    localPanelRef.current = node;
    if (sheetRef) {
      sheetRef.current = node;
    }
  }

  useEffect(() => {
    if (open) {
      setRendered(true);
      setClosing(false);
      setDragY(0);
      setDragging(false);
      return;
    }

    if (!rendered) return;

    if (prefersReducedMotion()) {
      setRendered(false);
      setClosing(false);
      setDragY(0);
      return;
    }

    setClosing(true);

    let cancelled = false;
    const panel = localPanelRef.current;
    const animations = panel && typeof panel.getAnimations === 'function' ? panel.getAnimations() : [];

    const finish = () => {
      if (cancelled) return;
      setRendered(false);
      setClosing(false);
      setDragY(0);
    };

    const timer = window.setTimeout(finish, EXIT_FALLBACK_MS);
    if (animations.length > 0) {
      void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
        // React 상태 반영 직후 새 exit 애니메이션이 붙을 수 있어 최소 대기 후 종료.
      });
    }

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, rendered]);

  useEffect(() => {
    if (!open) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onCloseRef.current();
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open]);

  function handleDragStart(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;

    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragStateRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startTime: performance.now(),
      lastY: event.clientY,
    };
    setDragging(true);
  }

  function handleDragMove(event: ReactPointerEvent<HTMLDivElement>) {
    const active = dragStateRef.current;
    if (!active || active.pointerId !== event.pointerId) return;

    active.lastY = event.clientY;
    const delta = Math.max(0, event.clientY - active.startY);
    setDragY(delta);
  }

  function handleDragEnd(event: ReactPointerEvent<HTMLDivElement>) {
    const active = dragStateRef.current;
    if (!active || active.pointerId !== event.pointerId) return;

    dragStateRef.current = null;
    setDragging(false);

    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    } catch {
      // 이미 해제된 포인터는 무시한다.
    }

    const delta = Math.max(0, active.lastY - active.startY);
    const elapsed = Math.max(1, performance.now() - active.startTime);
    const velocity = delta / elapsed;

    if (delta >= DISMISS_DISTANCE_PX || velocity >= DISMISS_VELOCITY_PX_MS) {
      onClose();
      return;
    }

    setDragY(0);
  }

  if (!rendered) return null;

  const sheetStyle = {
    '--sheet-drag-y': `${dragY}px`,
  } as CSSProperties;

  return (
    <div
      className="sheet-layer"
      data-closing={closing ? 'true' : 'false'}
      data-dragging={dragging ? 'true' : 'false'}
    >
      <div
        className="sheet-backdrop"
        aria-hidden="true"
        onClick={() => {
          if (!closing) onClose();
        }}
      />

      <section
        ref={setPanelNode}
        className="bottom-sheet explain-sheet"
        style={sheetStyle}
        data-motion={motionId}
        data-testid={testId}
        data-closing={closing ? 'true' : 'false'}
        role="dialog"
        aria-label={title}
      >
        <div
          className="sheet-drag-zone"
          onPointerDown={handleDragStart}
          onPointerMove={handleDragMove}
          onPointerUp={handleDragEnd}
          onPointerCancel={handleDragEnd}
        >
          <span className="sheet-grabber" aria-hidden="true" />
        </div>

        <div className="explain-head">
          <div className="sheet-title-group">
            <p className="explain-expression">{title}</p>
            {subtitle ? <div className="explain-level">{subtitle}</div> : null}
          </div>
          <div className="sheet-head-actions">
            {headerExtra}
            <Button variant="ghost" onClick={onClose}>
              닫기
            </Button>
          </div>
        </div>

        <div className="sheet-body">{children}</div>
      </section>
    </div>
  );
}
