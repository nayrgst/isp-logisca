'use client';

import { useEffect, useRef, useState } from 'react';
import { HubsoftOrderRow } from '@/components/hubsoft/HubsoftOrderRow';
import { useNow } from '@/lib/useNow';
import { formatDateKeyBR } from '@/lib/schedule';
import type { LedgerEntryView } from '@/lib/hubsoft/dayLedger';
import type { HubsoftOrderView } from '@/lib/hubsoft/stages';

/** Técnico (sem confirmação, ausente ou sem OS) com Field/Delivery pendentes. */
export interface AbsentLoadTechnician {
  id: string;
  name: string;
  /** Onde o card dele está no quadro. */
  location: string;
  status: 'SEM_CONFIRMACAO' | 'AUSENTE' | 'SEM_OS';
  red: boolean;
  field: number;
  delivery: number;
  /** As OS Field/Delivery abertas: a do Hubsoft quando ainda está no card. */
  orders: { entry: LedgerEntryView; order: HubsoftOrderView | null }[];
}

interface Props {
  /** Com Field/Delivery do dia na carga (contam). */
  technicians: AbsentLoadTechnician[];
  /** Com Field/Delivery de dias anteriores ainda pendentes (não contam no dia). */
  late: AbsentLoadTechnician[];
  /** Dia do quadro (YYYY-MM-DD). */
  dayKey: string;
  /** Sem confirmação/ausentes só com retirada, lib. porta ou corretiva (não listados). */
  othersCount: number;
}

const STATUS_LABEL = { SEM_CONFIRMACAO: 'Sem confirmação', AUSENTE: 'Ausente', SEM_OS: 'Sem OS na carga' } as const;

const shortDate = (dayKey: string) => formatDateKeyBR(dayKey).slice(0, 5);

/* Dia agendado da OS (YYYY-MM-DD): o do Hubsoft guardado no registro ou o do card. */
function orderDay(entry: LedgerEntryView, order: HubsoftOrderView | null) {
  if (entry.scheduledDay) return entry.scheduledDay;
  if (order?.scheduledDay) return order.scheduledDay;
  if (!order?.scheduledAt) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(order.scheduledAt));
}

/* Rola até o card do técnico e o destaca por alguns segundos. */
function goToCard(id: string) {
  const card = document.querySelector<HTMLElement>(`[data-technician-ids~="${CSS.escape(id)}"]`);
  if (!card) return false;
  card.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
  card.classList.add('ring-4', 'ring-danger');
  window.setTimeout(() => card.classList.remove('ring-4', 'ring-danger'), 2500);
  return true;
}

/* Aviso do topo: técnicos sem confirmação ou ausentes com OS Field ou Delivery
   do dia na carga. Numa seção à parte, as OS de dias anteriores que ficaram
   pendentes com técnicos que não estão atuando (não contam no dia). Clicar
   abre a lista com as OS e o botão para ir ao card. */
export function AbsentLoadAlert({ technicians, late, othersCount, dayKey }: Props) {
  const [open, setOpen] = useState(false);
  const [missing, setMissing] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const now = useNow();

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

  if (technicians.length === 0 && late.length === 0) return null;

  const total = (list: AbsentLoadTechnician[]) => list.reduce((sum, item) => sum + item.field + item.delivery, 0);
  const red = technicians.some((technician) => technician.red);
  const unconfirmed = technicians.filter((technician) => technician.status === 'SEM_CONFIRMACAO').length;
  const absent = technicians.length - unconfirmed;
  const lateCount = total(late);

  const renderTechnician = (technician: AbsentLoadTechnician, isLate: boolean) => (
    <li key={technician.id} className="rounded-control border border-line p-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold text-ink">{technician.name}</p>
          <p className="truncate text-[10px] text-ink-subtle">{technician.location}</p>
        </div>
        <button
          type="button"
          onClick={() => {
            if (goToCard(technician.id)) {
              setMissing(null);
              setOpen(false);
            } else {
              setMissing(technician.id);
            }
          }}
          className="shrink-0 cursor-pointer rounded-control border border-line-strong px-1.5 py-0.5 text-[10px] font-medium text-ink-muted transition-colors hover:border-brand hover:text-ink"
        >
          Ir para o card
        </button>
      </div>
      <p className="mt-1 flex flex-wrap items-center gap-1 text-[10px]">
        <span
          className={`rounded-control border px-1 font-medium ${
            isLate ? 'border-line text-ink-muted' : technician.red ? 'border-danger/50 text-danger' : 'border-warn/50 text-warn'
          }`}
        >
          {STATUS_LABEL[technician.status]}
        </span>
        {technician.field > 0 && (
          <span className="tabular rounded-control border border-current px-1 font-semibold text-os-field">
            {technician.field} Field
          </span>
        )}
        {technician.delivery > 0 && (
          <span className="tabular rounded-control border border-current px-1 font-semibold text-os-delivery">
            {technician.delivery} Delivery
          </span>
        )}
      </p>
      {missing === technician.id && (
        <p className="mt-1 text-[10px] text-warn">Card fora da tela: confira a regional ou os filtros.</p>
      )}
      <ul className="mt-1.5 space-y-1">
        {technician.orders.map(({ entry, order }) => {
          const day = orderDay(entry, order);
          const footer = day ? (
            isLate ? (
              <span className="font-semibold text-danger">Atrasada · agendada para {shortDate(day)} (não conta hoje)</span>
            ) : (
              <span>Agendada para {day === dayKey ? `hoje (${shortDate(day)})` : shortDate(day)}</span>
            )
          ) : null;
          return order ? (
            <HubsoftOrderRow key={entry.orderId} order={order} now={now} footer={footer} />
          ) : (
            <li key={entry.orderId} className="rounded-control border border-line px-2 py-1 text-[10px] text-ink-muted">
              <span className="tabular font-medium text-ink">{entry.number}</span> · {entry.type ?? 'Sem tipo'}
              {entry.clientName && ` · ${entry.clientName}`}
              {entry.cityName && ` · ${entry.cityName}`}
              {footer && <div className="mt-0.5">{footer}</div>}
            </li>
          );
        })}
      </ul>
    </li>
  );

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        title="Ver os técnicos e as OS Field/Delivery que estão com eles"
        className={`cursor-pointer rounded-control border px-2 py-0.5 text-xs font-medium transition-colors hover:brightness-125 ${
          technicians.length === 0
            ? 'border-line-strong bg-surface text-ink-muted'
            : red
              ? 'border-danger/50 bg-danger/10 text-danger'
              : 'border-warn/50 bg-warn/10 text-warn'
        }`}
      >
        {technicians.length > 0 && (
          <>
            ⚠ {unconfirmed > 0 && `${unconfirmed} sem confirmação`}
            {unconfirmed > 0 && absent > 0 && ' · '}
            {absent > 0 && `${absent} ausentes`} com <span className="tabular font-semibold">{total(technicians)}</span> OS
            Field/Delivery
          </>
        )}
        {technicians.length > 0 && lateCount > 0 && ' · '}
        {lateCount > 0 && (
          <>
            <span className="tabular font-semibold">{lateCount}</span> atrasadas de dias anteriores
          </>
        )}{' '}
        ▾
      </button>
      {open && (
        <div className="absolute left-0 top-full z-40 mt-2 max-h-[75vh] w-[30rem] animate-pop overflow-y-auto rounded-panel border border-line-strong bg-overlay p-3 shadow-popover">
          {technicians.length > 0 && (
            <>
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                Com Field/Delivery de {shortDate(dayKey)} na carga{' '}
                <span className="tabular text-ink-subtle">({technicians.length})</span>
              </p>
              <ul className="space-y-3">{technicians.map((technician) => renderTechnician(technician, false))}</ul>
              {othersCount > 0 && (
                <p className="mt-2 text-[10px] text-ink-subtle">
                  + {othersCount} sem confirmação/ausentes só com retirada, lib. porta ou corretiva (não listados).
                </p>
              )}
            </>
          )}
          {late.length > 0 && (
            <div className={technicians.length > 0 ? 'mt-4 border-t border-line-strong pt-3' : ''}>
              <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-danger">
                De dias anteriores · não contam em {shortDate(dayKey)}{' '}
                <span className="tabular text-ink-subtle">({late.length})</span>
              </p>
              <p className="mb-2 text-[10px] text-ink-subtle">
                Agendadas para antes de {shortDate(dayKey)} e ainda pendentes com o técnico no Hubsoft. Não entram na
                carga de hoje: reagende, transfira ou tire da carga para não ficarem na data retroativa.
              </p>
              <ul className="space-y-3">{late.map((technician) => renderTechnician(technician, true))}</ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
