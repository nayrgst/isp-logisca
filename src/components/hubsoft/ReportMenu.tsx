'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';

type CityPick = { regional: string; city: string };

interface Props {
  /** Regionais da visão com as cidades de cada uma. */
  regionals: Array<{ regional: string; cities: string[] }>;
  onPick: (selection: { regionals: string[]; cities: CityPick[] }) => void;
}

/* Botão "Copiar relatório" com dois tipos separados:
   - Geral: as regionais selecionadas no quadro, juntas;
   - Cidades: marca uma ou várias cidades e copia o relatório de cada uma. */
export function ReportMenu({ regionals, onPick }: Props) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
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

  const keyOf = (regional: string, city: string) => `${regional}|${city}`;
  const toggle = (key: string) =>
    setSelected((current) => (current.includes(key) ? current.filter((item) => item !== key) : [...current, key]));

  function copyGeneral() {
    setOpen(false);
    onPick({ regionals: regionals.map(({ regional }) => regional), cities: [] });
  }

  function copyCities() {
    const cities = regionals.flatMap(({ regional, cities: names }) =>
      names.filter((city) => selected.includes(keyOf(regional, city))).map((city) => ({ regional, city }))
    );
    if (cities.length === 0) return;
    setOpen(false);
    onPick({ regionals: [], cities });
  }

  const selectedCount = regionals.reduce(
    (sum, { regional, cities }) => sum + cities.filter((city) => selected.includes(keyOf(regional, city))).length,
    0
  );

  return (
    <div ref={ref} className="relative">
      <Button
        variant="outline"
        size="sm"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        className="gap-1.5"
        title="Relatório do dia: da regional ou de cidades específicas"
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
        <div className="absolute right-0 top-full z-40 mt-2 flex max-h-[75vh] w-72 animate-pop flex-col rounded-panel border border-line-strong bg-overlay shadow-popover">
          <div className="border-b border-line p-2">
            <p className="mb-1 px-1 text-[10px] font-semibold uppercase tracking-wider text-ink-subtle">Geral</p>
            <button
              type="button"
              onClick={copyGeneral}
              className="w-full rounded-control px-2 py-1.5 text-left text-xs font-semibold text-ink transition-colors hover:bg-ink/5"
              title="As regionais selecionadas no quadro, juntas"
            >
              Copiar relatório geral ({regionals.map(({ regional }) => regional).join(' · ')})
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            <p className="mb-1 px-1 text-[10px] font-semibold uppercase tracking-wider text-ink-subtle">Cidades</p>
            {regionals.map(({ regional, cities }) => (
              <div key={regional} className="mb-1.5 last:mb-0">
                {regionals.length > 1 && <p className="px-1 text-[10px] font-medium text-ink-muted">{regional}</p>}
                {cities.map((city) => {
                  const key = keyOf(regional, city);
                  return (
                    <label
                      key={key}
                      className="flex cursor-pointer items-center gap-2 rounded-control px-2 py-1 text-xs text-ink-muted transition-colors hover:bg-ink/5 hover:text-ink"
                    >
                      <input
                        type="checkbox"
                        checked={selected.includes(key)}
                        onChange={() => toggle(key)}
                        className="accent-brand"
                      />
                      {city}
                    </label>
                  );
                })}
              </div>
            ))}
          </div>

          <div className="flex items-center gap-2 border-t border-line p-2">
            <Button size="sm" onClick={copyCities} disabled={selectedCount === 0} className="flex-1">
              {selectedCount === 0
                ? 'Marque as cidades'
                : `Copiar ${selectedCount === 1 ? '1 cidade' : `${selectedCount} cidades`}`}
            </Button>
            {selectedCount > 0 && (
              <button
                type="button"
                onClick={() => setSelected([])}
                className="text-[11px] text-ink-subtle transition-colors hover:text-ink"
              >
                Limpar
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
