'use client';

import { useState, useTransition } from 'react';
import { HubsoftOrderRow } from '@/components/hubsoft/HubsoftOrderRow';
import { useToast } from '@/components/ui/Toast';
import { removeOrderFromLoad } from '@/app/actions/hubsoftLoad';
import { useNow } from '@/lib/useNow';
import { isBottleneck, type HubsoftCounts, type HubsoftOrderView } from '@/lib/hubsoft/stages';
import { DayLedgerSummary } from '@/components/hubsoft/DayLedgerSummary';
import type { getCellLedger } from '@/lib/board';

interface Props {
  orders: HubsoftOrderView[];
  counts: HubsoftCounts;
  /** Supervisor/admin: ids do Hubsoft de quem perde a OS ao tirar da carga. */
  removableFrom?: (order: HubsoftOrderView) => number[];
  /** Carga do dia pelo registro do ISP (técnicos do Hubsoft). */
  ledger?: ReturnType<typeof getCellLedger>;
}

/* Bloco do Hubsoft no card do técnico (ou da dupla): carga pendente
   detalhada, reagendadas, finalizadas com progresso e a lista de OS. */
export function HubsoftTechnicianPanel({ orders, counts, removableFrom, ledger }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [isPending, startTransition] = useTransition();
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
    <div className="mt-2 rounded-control border border-line bg-surface/50 px-2 py-1.5">
      {ledger ? (
        <DayLedgerSummary
          status={ledger.status}
          alert={ledger.alert}
          summary={ledger.summary}
          entries={ledger.entries}
          isToday={ledger.alert !== null || ledger.status !== 'SEM_CONFIRMACAO'}
          orders={orders}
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
          <span className="tabular text-ink-subtle">
            <span className="text-os-field">{counts.executing} exec</span> ·{' '}
            <span className="text-warn">{counts.reserved} res</span> · {counts.notStarted} pend.
          </span>
        )}
        {counts.rescheduled > 0 && (
          <span className="tabular rounded-control border border-absent/40 bg-absent/10 px-1.5 font-medium text-absent">
            Reagendadas: {counts.rescheduled}
          </span>
        )}
        {counts.transferred > 0 && (
          <span
            className="tabular rounded-control border border-line-strong bg-surface px-1.5 font-medium text-ink-muted"
            title="OS que passaram para outro técnico. Ficam aqui como registro; uns 20 minutos depois da transferência saem da carga dele e passam a contar para quem recebeu."
          >
            ⇄ Transferidas: {counts.transferred}
          </span>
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
        <span className="tabular shrink-0 text-[10px] text-ok">
          Finalizadas: {finished}
          {notDone > 0 && (
            <span className="text-danger" title="Finalizadas sem o serviço feito (cliente cancelou, não localizado, desistência…)">
              {' '}
              ({notDone} não realizadas)
            </span>
          )}
        </span>
      </div>

      {bottleneck && (
        <p className="mt-1 text-[10px] text-warn">Carga pendente sem nenhuma OS em execução ou reservada.</p>
      )}

      {orders.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setExpanded((current) => !current)}
            aria-expanded={expanded}
            className="mt-1 text-[10px] font-medium text-ink-subtle transition-colors hover:text-ink"
          >
            {expanded ? 'Ocultar OS' : `Ver OS (${orders.length})`}
          </button>
          {expanded && (
            <ul className="mt-1 max-h-72 space-y-1 overflow-y-auto pr-0.5">
              {orders.map((order) => (
                <HubsoftOrderRow
                  key={order.id}
                  order={order}
                  now={now}
                  action={
                    removableFrom && order.stage !== 'FINALIZADA'
                      ? {
                          label: 'Tirar da carga',
                          title: 'A OS sai da carga deste técnico e vai para "OS sem técnico". A atualização do Hubsoft não traz de volta.',
                          onClick: () => removeOrder(order),
                          disabled: isPending,
                        }
                      : undefined
                  }
                />
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
