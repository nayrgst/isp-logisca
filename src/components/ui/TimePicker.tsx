'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';

interface Props {
  id?: string;
  value: string; // "HH:mm:ss" (aceita "HH:mm")
  onChange: (time: string) => void;
}

type Part = 'h' | 'm' | 's';

const RANGES: Record<Part, number> = { h: 24, m: 60, s: 60 };
const TITLES: Record<Part, string> = { h: 'Hora', m: 'Min', s: 'Seg' };

const pad = (n: number) => String(n).padStart(2, '0');

function parse(value: string) {
  const match = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (!match) return { h: 0, m: 0, s: 0 };
  return { h: Number(match[1]), m: Number(match[2]), s: Number(match[3] ?? 0) };
}

const format = (t: Record<Part, number>) => `${pad(t.h)}:${pad(t.m)}:${pad(t.s)}`;

/** Relógio em três colunas (hora, minuto, segundo), no estilo do DatePicker. */
export function TimePicker({ id, value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const columnRefs = useRef<Record<Part, HTMLDivElement | null>>({ h: null, m: null, s: null });
  const current = parse(value);

  useEffect(() => {
    if (!open) return;
    function handlePointer(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) setOpen(false);
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', handlePointer);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handlePointer);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  // Ao abrir, centraliza o valor escolhido em cada coluna.
  useLayoutEffect(() => {
    if (!open) return;
    for (const part of ['h', 'm', 's'] as Part[]) {
      const column = columnRefs.current[part];
      const item = column?.querySelector<HTMLElement>('[data-selected="true"]');
      if (column && item) column.scrollTop = item.offsetTop - column.clientHeight / 2 + item.clientHeight / 2;
    }
    // Só ao abrir: rolar a cada clique faria a lista pular debaixo do mouse.
  }, [open]);

  const pick = (part: Part, n: number) => onChange(format({ ...current, [part]: n }));

  return (
    <div ref={containerRef} className="relative">
      <button
        id={id}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-card border border-line-strong bg-canvas px-4 py-2.5 text-sm text-ink transition-[border-color,transform] duration-150 hover:border-brand/60 focus:outline-none focus:ring-2 focus:ring-brand active:scale-[0.99]"
      >
        <svg className="h-4 w-4 text-brand-strong" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <circle cx="12" cy="12" r="9" strokeWidth={2} />
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 7v5l3 2" />
        </svg>
        <span className="tabular">{format(current)}</span>
        <svg
          className={`ml-auto h-3.5 w-3.5 text-ink-subtle transition-transform duration-200 ease-out-quart ${open ? 'rotate-180' : ''}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Selecionar horário"
          className="absolute left-0 top-full z-50 mt-2 animate-pop rounded-card border border-line-strong bg-overlay p-2 shadow-popover"
        >
          <div className="flex gap-1">
            {(['h', 'm', 's'] as Part[]).map((part) => (
              <div key={part} className="w-14">
                <p className="pb-1 text-center text-[11px] font-medium uppercase tracking-wider text-ink-subtle">
                  {TITLES[part]}
                </p>
                <div
                  ref={(el) => {
                    columnRefs.current[part] = el;
                  }}
                  className="relative h-56 overflow-y-auto pr-0.5"
                >
                  {Array.from({ length: RANGES[part] }).map((_, n) => {
                    const selected = current[part] === n;
                    return (
                      <button
                        key={n}
                        type="button"
                        data-selected={selected}
                        onClick={() => pick(part, n)}
                        className={`tabular flex h-8 w-full items-center justify-center rounded-control text-sm transition-[background-color,color,transform] duration-150 active:scale-90 ${
                          selected ? 'bg-brand font-semibold text-white' : 'text-ink-muted hover:bg-surface-hover hover:text-ink'
                        }`}
                      >
                        {pad(n)}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
          <div className="mt-2 flex justify-end border-t border-line pt-2">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-control bg-brand px-3 py-1 text-xs font-semibold text-white transition-transform duration-150 active:scale-95"
            >
              OK
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
