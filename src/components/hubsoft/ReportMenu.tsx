'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';

interface Props {
  /** Regionais da visão com as cidades de cada uma. */
  regionals: Array<{ regional: string; cities: string[] }>;
  /** city null = regional completa. */
  onPick: (regional: string, city: string | null) => void;
}

/* Botão "Copiar relatório": escolhe a regional completa ou uma cidade. */
export function ReportMenu({ regionals, onPick }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function close(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  function pick(regional: string, city: string | null) {
    setOpen(false);
    onPick(regional, city);
  }

  return (
    <div ref={ref} className="relative">
      <Button
        variant="outline"
        size="sm"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        className="gap-1.5"
        title="Relatório do dia da regional completa ou de uma cidade"
      >
        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden>
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
          />
        </svg>
        Copiar relatório
      </Button>
      {open && (
        <div className="absolute right-0 top-full z-40 mt-2 max-h-[70vh] w-64 animate-pop overflow-y-auto rounded-panel border border-line-strong bg-overlay p-1.5 shadow-popover">
          {regionals.map(({ regional, cities }) => (
            <div key={regional} className="mb-1.5 last:mb-0">
              <button
                type="button"
                onClick={() => pick(regional, null)}
                className="w-full rounded-control px-2 py-1.5 text-left text-xs font-semibold text-ink transition-colors hover:bg-ink/5"
              >
                {regional} · regional completa + cidades
              </button>
              {cities.map((city) => (
                <button
                  key={city}
                  type="button"
                  onClick={() => pick(regional, city)}
                  className="w-full rounded-control px-2 py-1 pl-4 text-left text-xs text-ink-muted transition-colors hover:bg-ink/5 hover:text-ink"
                >
                  {city}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
