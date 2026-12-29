'use client';

import { useMemo, useRef, useTransition } from 'react';
import { HubsoftOrderRow } from '@/components/hubsoft/HubsoftOrderRow';
import { useToast } from '@/components/ui/Toast';
import { removeOrderFromLoad } from '@/app/actions/hubsoftLoad';
import { useNow } from '@/lib/useNow';
import { isBottleneck, ordersForView, type HubsoftCounts, type HubsoftOrderView } from '@/lib/hubsoft/stages';
import { entriesForView, type LoadListView } from '@/lib/hubsoft/dayLedger';
import { DayLedgerSummary, LedgerEntryRow } from '@/components/hubsoft/DayLedgerSummary';
import { OsListPopover } from '@/components/hubsoft/OsListPopover';
import type { getCellLedger } from '@/lib/board';

export type { LoadListView };

const VIEW_LABELS: Record<LoadListView, string> = {
  FIELD: 'Field',
  DELIVERY: 'Delivery',
  PICKUP: 'Retirada',
  DOOR: 'Lib. porta',
  CORRECTIVE: 'Corretiva',
  PENDING: 'Pendentes',
  DONE: 'Finalizadas',
  TRANSFERRED: 'Transferidas',
};

interface Props {
  orders: HubsoftOrderView[];
  counts: HubsoftCounts;
  /** Supervisor/admin: ids do Hubsoft de quem perde a OS ao tirar da carga. */
  removableFrom?: (order: HubsoftOrderView) => number[];
  /** Carga do dia pelo registro do ISP (técnicos do Hubsoft). */
  ledger?: ReturnType<typeof getCellLedger>;
  /** Todas as OS do card, inclusive retiradas/RN ocultas (detalhes das listas). */
  liveOrders?: HubsoftOrderView[];
  /** Retiradas/RN à mostra no quadro (sem registro do dia). */
  showOptional?: boolean;
  /** Lista aberta na janela ao lado do card: um quadro, pendentes, finalizadas ou transferidas. */
  view: LoadListView | null;
  onViewChange: (view: LoadListView | null) => void;
  /** Nome do técnico (ou da dupla) no título da janela. */
  name?: string;
}

/* Bloco do Hubsoft no card do técnico (ou da dupla): carga pendente
   detalhada, reagendadas, finalizadas com progresso e a lista das OS do
   quadro clicado (FIELD, DELIVERY…) ou das pendentes. */
export function HubsoftTechnicianPanel({
  orders,
  counts,
  removableFrom,
  ledger,
  liveOrders,
  showOptional = false,
  view,
  onViewChange,
  name,
}: Props) {
  const [isPending, startTransition] = useTransition();
  const toggle = (next: LoadListView) => onViewChange(view === next ? null : next);
  // A janela abre ao lado do card (o elemento que contém este painel).
  const rootRef = useRef<HTMLDivElement>(null);
  const anchorRef = useMemo(
    () => ({
      get current() {
        return rootRef.current?.parentElement ?? null;
      },
    }),
    []
  );
  const { showToast } = useToast();

  function removeOrder(order: HubsoftOrderView) {
    const ids = removableFrom?.(order) ?? [];
    if (ids.length === 0) return;
    startTransition(async () => {
      try {
        await removeOrderFromLoad(order.id, ids);
        showToast(`OS ${order.number} tirada da carga (está em "OS sem técnico").`, 'success');
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Não foi possível tirar a OS da carga.', 'error');
      }
    });
  }
  const now = useNow();
  // Com o registro, a barra é do total do dia (finalizadas pelo técnico / carga do dia).
  const finished = ledger ? ledger.summary.done + ledger.summary.notDone : counts.finished;
  const notDone = ledger ? ledger.summary.notDone : counts.notDone;
  const total = ledger ? ledger.summary.total : counts.pending + counts.finished;
  const finishedRatio = total > 0 ? Math.min(1, finished / total) : 0;
  const bottleneck = isBottleneck(counts);

  return (
    <div ref={rootRef} className="mt-2 rounded-control border border-line bg-surface/50 px-2 py-1.5">
      {ledger ? (
        <DayLedgerSummary
          status={ledger.status}
          alert={ledger.alert}
          summary={ledger.summary}
          entries={ledger.entries}
          isToday={ledger.alert !== null || ledger.status !== 'SEM_CONFIRMACAO'}
          orders={liveOrders ?? orders}
          openView={view}
          onToggleView={toggle}
        />
      ) : (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
        <span
          className="font-semibold text-ink"
          title={
            'Carga do dia: tudo que esteve com ele no dia (pendentes, finalizadas e reagendadas). ' +
            'Só diminui quando uma OS é transferida para outro técnico.'
          }
        >
          Carga <span className="tabular">{counts.dayTotal}</span>
        </span>
        {counts.pending > 0 && (
          <button
            type="button"
            onClick={() => toggle('PENDING')}
            aria-expanded={view === 'PENDING'}
            title={view === 'PENDING' ? 'Ocultar a lista' : 'Ver as OS pendentes'}
            className={`tabular rounded-control border px-1 text-ink-subtle transition-colors hover:bg-white/10 ${
              view === 'PENDING' ? 'border-current' : 'border-transparent'
            }`}
          >
            <span className="text-os-field">{counts.executing} exec</span> ·{' '}
            <span className="text-warn">{counts.reserved} res</span> · {counts.notStarted} pend.
          </button>
        )}
        {counts.rescheduled > 0 && (
          <span className="tabular rounded-control border border-absent/40 bg-absent/10 px-1.5 font-medium text-absent">
            Reagendadas: {counts.rescheduled}
          </span>
        )}
        {counts.transferred > 0 && (
          <button
            type="button"
            onClick={() => toggle('TRANSFERRED')}
            aria-expanded={view === 'TRANSFERRED'}
            className={`tabular rounded-control border bg-surface px-1.5 font-medium text-ink-muted transition-colors hover:bg-white/10 ${
              view === 'TRANSFERRED' ? 'border-current' : 'border-line-strong'
            }`}
            title="OS que passaram para outro técnico. Ficam aqui como registro; uns 20 minutos depois da transferência saem da carga dele e passam a contar para quem recebeu. Clique para ver."
          >
            ⇄ Transferidas: {counts.transferred}
          </button>
        )}
      </div>
      )}

      <div className="mt-1 flex items-center gap-2">
        <div
          className="h-1 flex-1 overflow-hidden rounded-full bg-line"
          role="progressbar"
          aria-valuenow={finished}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-label={`Finalizadas: ${finished} de ${total}`}
        >
          <div
            className="h-full rounded-full bg-ok transition-[width] duration-500 ease-out-quart"
            style={{ width: `${finishedRatio * 100}%` }}
          />
        </div>
        <button
          type="button"
          onClick={() => toggle('DONE')}
          disabled={finished === 0}
          aria-expanded={view === 'DONE'}
          title={finished > 0 ? 'Ver as OS finalizadas' : undefined}
          className={`tabular shrink-0 rounded-control border px-1 text-[10px] text-ok transition-colors enabled:hover:bg-white/10 disabled:cursor-default ${
            view === 'DONE' ? 'border-current' : 'border-transparent'
          }`}
        >
          Finalizadas: {finished}
          {notDone > 0 && (
            <span className="text-danger" title="Finalizadas sem o serviço feito (cliente cancelou, não localizado, desistência…)">
              {' '}
              ({notDone} não realizadas)
            </span>
          )}
        </button>
      </div>

      {bottleneck && (
        <p className="mt-1 text-[10px] text-warn">Carga pendente sem nenhuma OS em execução ou reservada.</p>
      )}

      {view && (
        <OrderList
          view={view}
          name={name}
          anchorRef={anchorRef}
          onClose={() => onViewChange(null)}
          ledger={ledger}
          live={liveOrders ?? orders}
          showOptional={showOptional}
          now={now}
          actionFor={(order) =>
            removableFrom && order && order.stage !== 'FINALIZADA'
              ? {
                  label: 'Tirar da carga',
                  title: 'A OS sai da carga deste técnico e vai para "OS sem técnico". A atualização do Hubsoft não traz de volta.',
                  onClick: () => removeOrder(order),
                  disabled: isPending,
                }
              : undefined
          }
        />
      )}
    </div>
  );
}

type RowAction = { label: string; title?: string; onClick: () => void; disabled?: boolean };

/* Lista da janela ao lado do card: com o registro do dia, as entradas que
   somam no quadro/chip clicado (bate com o número); sem ele, as OS de agora
   com a mesma regra. */
function OrderList({
  view,
  name,
  anchorRef,
  onClose,
  ledger,
  live,
  showOptional,
  now,
  actionFor,
}: {
  view: LoadListView;
  name?: string;
  anchorRef: { readonly current: HTMLElement | null };
  onClose: () => void;
  ledger?: ReturnType<typeof getCellLedger>;
  live: HubsoftOrderView[];
  showOptional: boolean;
  now: number;
  actionFor: (order: HubsoftOrderView | undefined) => RowAction | undefined;
}) {
  const liveById = new Map(live.map((order) => [order.id, order]));
  const entries = ledger ? entriesForView(ledger, ledger.showOptional, view) : null;
  const plain = entries ? [] : ordersForView(live, showOptional, view);
  const total = entries ? entries.length : plain.length;
  return (
    <OsListPopover
      anchorRef={anchorRef}
      onClose={onClose}
      title={`${VIEW_LABELS[view]}: ${total} OS`}
      subtitle={name}
    >
      {total === 0 ? (
        <p className="px-1 py-2 text-xs text-ink-subtle">Nenhuma OS.</p>
      ) : (
        <ul className="space-y-1">
          {entries
            ? entries.map((entry) => {
                const order = liveById.get(entry.orderId);
                return (
                  <LedgerEntryRow
                    key={entry.orderId}
                    entry={entry}
                    live={order}
                    now={now}
                    action={entry.outcome === 'PENDENTE' ? actionFor(order) : undefined}
                  />
                );
              })
            : plain.map((order) => (
                <HubsoftOrderRow key={order.id} order={order} now={now} action={actionFor(order)} />
              ))}
        </ul>
      )}
    </OsListPopover>
  );
}
