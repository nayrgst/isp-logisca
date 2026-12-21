'use client';

import { useEffect, useId, useRef, useState } from 'react';

interface Props {
  /** Regionais que dá para escolher (já filtradas pela UF). */
  options: string[];
  /** Regionais marcadas; vazio = todas. */
  selected: string[];
  onChange: (next: string[]) => void;
}

/* Seletor de regional que aceita várias ao mesmo tempo (ex.: DF02 + DF03).
   "Todas" limpa a seleção. Clicar no nome (fora da caixinha) escolhe só ela. */
export function RegionalPicker({ options, selected, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    function handlePointer(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener('mousedown', handlePointer);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handlePointer);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  const isAll = selected.length === 0;
  const label = isAll
    ? 'Todas as regionais'
    : selected.length <= 3
      ? selected.join(', ')
      : `${selected.slice(0, 2).join(', ')} +${selected.length - 2}`;

  function toggle(regional: string) {
    const next = selected.includes(regional)
      ? selected.filter((item) => item !== regional)
      : [...selected, regional];
    onChange(next.length === options.length && options.length > 1 ? [] : next);
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label="Regional"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={isAll ? 'Todas as regionais' : selected.join(', ')}
        className="flex min-w-36 items-center justify-between gap-2 rounded-control border border-line-strong bg-surface px-3 py-1.5 text-sm text-ink transition-colors duration-150 hover:border-brand/50 focus:border-brand focus:outline-none"
      >
        <span className="truncate">{label}</span>
        <svg className="h-3.5 w-3.5 shrink-0 text-ink-subtle" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden>
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {open && (
        <div
          id={panelId}
          role="group"
          aria-label="Escolher regionais"
          className="absolute left-0 top-full z-50 mt-1 w-56 animate-pop rounded-card border border-line-strong bg-surface-raised p-1.5 shadow-drag"
        >
          <label className="flex cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 text-sm text-ink hover:bg-surface">
            <input
              type="checkbox"
              checked={isAll}
              onChange={() => onChange(isAll && options[0] ? [options[0]] : [])}
              className="h-4 w-4 accent-brand"
            />
            Todas
          </label>
          <div className="my-1 h-px bg-line" />
          <div className="max-h-72 overflow-y-auto">
            {options.map((regional) => (
              <div key={regional} className="flex items-center rounded-control hover:bg-surface">
                <label className="flex flex-1 cursor-pointer items-center gap-2 px-2 py-1.5 text-sm text-ink">
                  <input
                    type="checkbox"
                    checked={!isAll && selected.includes(regional)}
                    onChange={() => toggle(regional)}
                    className="h-4 w-4 accent-brand"
                  />
                  {regional}
                </label>
                <button
                  type="button"
                  onClick={() => {
                    onChange([regional]);
                    setOpen(false);
                  }}
                  className="mr-1 rounded px-1.5 py-0.5 text-[11px] text-ink-subtle transition-colors hover:text-brand"
                  title={`Ver só a ${regional}`}
                >
                  só esta
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
