'use client';

import { useMemo, useState, useTransition } from 'react';
import { HubsoftOrderRow } from '@/components/hubsoft/HubsoftOrderRow';
import { useToast } from '@/components/ui/Toast';
import { restoreOrderToLoad } from '@/app/actions/hubsoftLoad';
import { useNow } from '@/lib/useNow';
import type { HubsoftOrderView } from '@/lib/hubsoft/stages';

export type UnassignedOrder = HubsoftOrderView & { uf: string | null };

interface Props {
  orders: UnassignedOrder[];
  /** Supervisor/admin: pode devolver a OS tirada da carga. */
  canManage?: boolean;
}

/* OS pendentes/reagendadas que vieram sem técnico e sem histórico de técnico
   anterior. Recolhível, separada por cidade. */
export function UnassignedOrdersPanel({ orders, canManage = false }: Props) {
  const [open, setOpen] = useState(false);
  const [isPending, startTransition] = useTransition();
  const { showToast } = useToast();

  function restore(order: UnassignedOrder) {
    if (!order.removedFrom) return;
    const ids = order.removedFrom.technicianHubsoftIds;
    startTransition(async () => {
      try {
        await restoreOrderToLoad(order.id, ids);
        showToast(`OS ${order.number} devolvida para ${order.removedFrom?.names.join(' e ')}.`, 'success');
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Não foi possível devolver a OS.', 'error');
      }
    });
  }
  const now = useNow();

  const groups = useMemo(() => {
    const byCity = new Map<string, UnassignedOrder[]>();
    for (const order of orders) {
      const key = order.cityName ?? (order.uf ? `Sem cidade/${order.uf}` : 'Sem cidade');
      byCity.set(key, [...(byCity.get(key) ?? []), order]);
    }
    return Array.from(byCity).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'pt-BR'));
  }, [orders]);

  if (orders.length === 0) return null;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        className="flex items-center gap-1.5 rounded-control border border-absent/40 bg-absent/10 px-2.5 py-1 text-xs font-medium text-absent transition-colors hover:bg-absent/15"
      >
        OS sem técnico <span className="tabular">{orders.length}</span>
        <svg
          className={`h-3 w-3 transition-transform ${open ? 'rotate-180' : ''}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          aria-hidden
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>
      {open && (
        <div className="absolute right-0 top-full z-40 mt-2 max-h-[70vh] w-[26rem] animate-pop overflow-y-auto rounded-panel border border-line-strong bg-overlay p-3 shadow-popover">
          <p className="mb-2 text-[11px] text-ink-subtle">
            Vieram do Hubsoft sem técnico (ou foram tiradas da carga pelo supervisor).
          </p>
          {groups.map(([city, list]) => (
            <div key={city} className="mb-3 last:mb-0">
              <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                {city} <span className="tabular text-ink-subtle">({list.length})</span>
              </p>
              <ul className="space-y-1">
                {list.map((order) => (
                  <HubsoftOrderRow
                    key={order.id}
                    order={order}
                    now={now}
                    action={
                      canManage && order.removedFrom
                        ? {
                            label: `Devolver para ${order.removedFrom.names.join(' e ')}`,
                            onClick: () => restore(order),
                            disabled: isPending,
                          }
                        : undefined
                    }
                  />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
