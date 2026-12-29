'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

const WIDTH = 380;
const GAP = 8;
const MARGIN = 8;
const MAX_HEIGHT = 600;

interface Props {
  /** Card do técnico: a janela abre ao lado dele. */
  anchorRef: RefObject<HTMLElement | null>;
  title: ReactNode;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}

/* Janela flutuante com as OS do card, ao lado dele (à direita; se não couber,
   à esquerda). Acompanha a rolagem do quadro; fecha no Esc, no "Fechar" ou
   clicando fora (clicar no próprio card troca a lista sem fechar). */
export function OsListPopover({ anchorRef, title, subtitle, onClose, children }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ top: number; left: number; maxHeight: number } | null>(null);

  const place = useCallback(() => {
    const anchor = anchorRef.current;
    const box = boxRef.current;
    if (!anchor || !box) return;
    const rect = anchor.getBoundingClientRect();
    const width = Math.min(WIDTH, window.innerWidth - 2 * MARGIN);
    const fitsRight = rect.right + GAP + width <= window.innerWidth - MARGIN;
    const fitsLeft = rect.left - GAP - width >= MARGIN;
    const left = fitsRight
      ? rect.right + GAP
      : fitsLeft
        ? rect.left - GAP - width
        : Math.max(MARGIN, window.innerWidth - width - MARGIN);
    // No máximo 70% da tela (até 600 px): lista longa rola dentro da janela.
    const maxHeight = Math.min(MAX_HEIGHT, Math.round(window.innerHeight * 0.7), window.innerHeight - 2 * MARGIN);
    const height = Math.min(box.scrollHeight, maxHeight);
    const top = Math.min(Math.max(MARGIN, rect.top), window.innerHeight - height - MARGIN);
    setPosition((current) =>
      current && current.top === top && current.left === left && current.maxHeight === maxHeight
        ? current
        : { top, left, maxHeight }
    );
  }, [anchorRef]);

  useLayoutEffect(() => {
    place();
  });

  useEffect(() => {
    function handlePointer(event: MouseEvent) {
      const target = event.target as Node;
      if (boxRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      onClose();
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    let frame = 0;
    const follow = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    document.addEventListener('mousedown', handlePointer);
    document.addEventListener('keydown', handleKey);
    window.addEventListener('scroll', follow, true);
    window.addEventListener('resize', follow);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('mousedown', handlePointer);
      document.removeEventListener('keydown', handleKey);
      window.removeEventListener('scroll', follow, true);
      window.removeEventListener('resize', follow);
    };
  }, [anchorRef, onClose, place]);

  return createPortal(
    <div
      ref={boxRef}
      role="dialog"
      aria-label={typeof title === 'string' ? title : 'OS do técnico'}
      style={{
        top: position?.top ?? -9999,
        left: position?.left ?? -9999,
        width: Math.min(WIDTH, typeof window === 'undefined' ? WIDTH : window.innerWidth - 2 * MARGIN),
        maxHeight: position?.maxHeight,
      }}
      className={`fixed z-[1050] flex flex-col overflow-hidden rounded-card border border-line-strong bg-overlay shadow-popover ${
        position ? 'animate-pop' : 'invisible'
      }`}
    >
      <div className="flex items-start justify-between gap-2 border-b border-line px-3 py-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-ink">{title}</p>
          {subtitle && <p className="text-[11px] text-ink-subtle">{subtitle}</p>}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="shrink-0 rounded-control px-1.5 py-0.5 text-xs text-ink-subtle transition-colors hover:bg-white/10 hover:text-ink"
        >
          Fechar
        </button>
      </div>
      <div className="os-list-scroll min-h-0 flex-1 overflow-y-auto p-2">{children}</div>
    </div>,
    document.body
  );
}
