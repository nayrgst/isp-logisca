'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { HubsoftOrderRow } from '@/components/hubsoft/HubsoftOrderRow';
import { useNow } from '@/lib/useNow';
import type { HubsoftCounts, HubsoftOrderView, HubsoftStageKey } from '@/lib/hubsoft/stages';

/** Uma OS do resumo com quem está com ela e onde o card dele está no quadro. */
export interface SummaryOrder {
  order: HubsoftOrderView;
  technicians: string[];
  location: string;
  /** Ficou de dia anterior com o técnico: fora dos números do dia. */
  overdue?: boolean;
}

interface Props {
  counts: HubsoftCounts;
  /** OS de dias anteriores ainda pendentes com técnicos (não contam no dia). */
  overdue?: number;
  /** OS da visão atual, para abrir a lista ao clicar num número. */
  orders?: SummaryOrder[];
}

type ItemKey = 'pending' | 'executing' | 'reserved' | 'notStarted' | 'rescheduled' | 'finished' | 'overdue';

const ITEM_STAGES: Record<ItemKey, HubsoftStageKey[]> = {
  pending: ['EM_EXECUCAO', 'RESERVADA', 'NAO_EXECUTADA'],
  executing: ['EM_EXECUCAO'],
  reserved: ['RESERVADA'],
  notStarted: ['NAO_EXECUTADA'],
  rescheduled: ['REAGENDADA'],
  finished: ['FINALIZADA'],
  overdue: ['EM_EXECUCAO', 'RESERVADA', 'NAO_EXECUTADA'],
};

/* Mesma regra do countOrders: a transferida que já saiu (ou está chegando)
   não entra nos números deste técnico. */
const countsHere = (order: HubsoftOrderView) =>
  !(order.countsInLoad === false && (order.transferredTo || order.incomingTransfer));

/* Resumo das OS do Hubsoft na visão filtrada atual. Clicar num número abre a
   lista das OS com o técnico e onde ele está no quadro (cidade ou Ausente). */
export function HubsoftSummaryBar({ counts, overdue = 0, orders = [] }: Props) {
  const [openKey, setOpenKey] = useState<ItemKey | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const now = useNow();

  useEffect(() => {
    if (!openKey) return;
    function close(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpenKey(null);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpenKey(null);
    }
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [openKey]);

  const items: { key: ItemKey; label: string; value: number; tone: string }[] = [
    { key: 'pending', label: 'Carga pendente', value: counts.pending, tone: 'text-ink' },
    { key: 'executing', label: 'Em execução', value: counts.executing, tone: 'text-os-field' },
    { key: 'reserved', label: 'Reservadas', value: counts.reserved, tone: 'text-warn' },
    { key: 'notStarted', label: 'Pendentes', value: counts.notStarted, tone: 'text-ink-muted' },
    { key: 'rescheduled', label: 'Reagendadas', value: counts.rescheduled, tone: 'text-absent' },
    { key: 'finished', label: 'Finalizadas', value: counts.finished, tone: 'text-ok' },
    ...(overdue > 0
      ? [{ key: 'overdue' as const, label: 'Atrasadas de dias anteriores', value: overdue, tone: 'text-danger' }]
      : []),
  ];

  const groups = useMemo(() => {
    if (!openKey) return [];
    const stages = ITEM_STAGES[openKey];
    const byLocation = new Map<string, SummaryOrder[]>();
    for (const item of orders) {
      if (!stages.includes(item.order.stage) || !countsHere(item.order)) continue;
      // Atrasadas só no item delas; os outros números são do dia.
      if (Boolean(item.overdue) !== (openKey === 'overdue')) continue;
      byLocation.set(item.location, [...(byLocation.get(item.location) ?? []), item]);
    }
    return Array.from(byLocation).sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'));
  }, [openKey, orders]);

  const openItem = items.find((item) => item.key === openKey);

  return (
    <div ref={ref} className="relative flex flex-wrap items-center gap-x-4 gap-y-1" aria-label="Resumo das OS do Hubsoft">
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          disabled={item.value === 0}
          onClick={() => setOpenKey((current) => (current === item.key ? null : item.key))}
          aria-expanded={openKey === item.key}
          title={item.value > 0 ? 'Ver quais OS são e onde estão' : undefined}
          className={`rounded-control text-ink-subtle transition-colors enabled:cursor-pointer enabled:hover:text-ink enabled:hover:underline ${
            openKey === item.key ? 'text-ink underline' : ''
          }`}
        >
          <span className={`tabular font-semibold ${item.tone}`}>{item.value}</span> {item.label.toLowerCase()}
        </button>
      ))}
      {openItem && (
        <div className="absolute left-0 top-full z-40 mt-2 max-h-[70vh] w-[28rem] animate-pop overflow-y-auto rounded-panel border border-line-strong bg-overlay p-3 shadow-popover">
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
            {openItem.label} <span className="tabular text-ink-subtle">({openItem.value})</span>
          </p>
          {groups.length === 0 && <p className="text-[11px] text-ink-subtle">Nenhuma OS.</p>}
          {groups.map(([location, list]) => (
            <div key={location} className="mb-3 last:mb-0">
              <p className="mb-1 text-[11px] font-semibold text-ink">
                {location} <span className="tabular font-normal text-ink-subtle">({list.length})</span>
              </p>
              <ul className="space-y-1">
                {list.map(({ order, technicians }) => (
                  <li key={order.id} className="space-y-0.5">
                    <p className="truncate text-[10px] font-medium text-ink-muted">{technicians.join(' e ')}</p>
                    <ul>
                      <HubsoftOrderRow order={order} now={now} />
                    </ul>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
