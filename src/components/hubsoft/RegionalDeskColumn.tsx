'use client';

import { useState, useTransition } from 'react';
import { getRegionalDeskOrders } from '@/app/actions/hubsoftLoad';
import { HubsoftOrderRow } from '@/components/hubsoft/HubsoftOrderRow';
import { Spinner } from '@/components/ui/Spinner';
import { useNow } from '@/lib/useNow';
import { formatDateKeyBR } from '@/lib/schedule';
import { classifyLoad, type LoadKind } from '@/lib/hubsoft/stages';
import { DESK_KINDS, NO_REASON, type DeskStatus, type RegionalDeskSummary } from '@/lib/hubsoft/regionalDesk';
import type { DeskOrderView } from '@/lib/hubsoft/regionalDesk.server';

interface Props {
  desk: RegionalDeskSummary;
  compact?: boolean;
}

/** MAIN = Field e Delivery juntas (botão "Ver OS Field/Delivery"). CLOSED = encerradas no dia. */
type PickKind = LoadKind | 'ALL' | 'MAIN' | 'CLOSED';
/** reason: só para CLOSED (null = todos os motivos). */
type Pick = { kind: PickKind; status: DeskStatus | 'ALL'; reason?: string | null };

const MAIN_KINDS: LoadKind[] = ['FIELD', 'DELIVERY'];
const matchesKind = (kind: PickKind, type: string | null) =>
  kind === 'ALL' || (kind === 'MAIN' ? MAIN_KINDS.includes(classifyLoad(type)) : classifyLoad(type) === kind);

const timeBR = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })
    : null;

/* Situação e data da OS na área técnica, embaixo dela na lista. */
function deskFooter(order: DeskOrderView) {
  if (order.closed) {
    const kind = DESK_KINDS.find((item) => item.kind === classifyLoad(order.type));
    const at = timeBR(order.finishedAt);
    return (
      <span>
        {kind && <span className={`font-semibold ${KIND_TONE[kind.kind]}`}>{kind.label}</span>}
        {' · '}
        <span className="text-ink-muted">Encerrada{at && ` às ${at}`}</span>
        {' · '}
        <span className="font-medium text-ink">{order.closureReason?.trim() || NO_REASON}</span>
      </span>
    );
  }
  const day = order.scheduledDay ? formatDateKeyBR(order.scheduledDay).slice(0, 5) : null;
  const kind = DESK_KINDS.find((item) => item.kind === classifyLoad(order.type));
  return (
    <span>
      {kind && <span className={`font-semibold ${KIND_TONE[kind.kind]}`}>{kind.label}</span>}
      {' · '}
      <span className={order.waiting ? 'text-absent' : 'text-warn'}>
        {order.waiting ? 'Aguardando agendamento' : 'Pendente'}
      </span>
      {day && ` · ${order.waiting ? 'última data' : 'agendada para'} ${day}`}
    </span>
  );
}

const KIND_TONE: Record<LoadKind, string> = {
  FIELD: 'text-os-field',
  DELIVERY: 'text-os-delivery',
  CORRECTIVE: 'text-os-corrective',
  PICKUP: 'text-os-pickup',
  DOOR: 'text-os-door',
};

const STATUS_LABEL: Record<DeskStatus | 'ALL', string> = {
  PENDING: 'pendentes',
  WAITING: 'aguardando agendamento',
  ALL: 'todas',
};

/* Coluna "Área técnica" da regional: o que está agora na carga da regional no
   Hubsoft, por tipo e por situação (pendente / aguardando agendamento).
   Dinâmica: OS transferida ou tirada da carga some daqui. Clicar num número
   abre essas OS. */
export function RegionalDeskColumn({ desk, compact = false }: Props) {
  const [pick, setPick] = useState<Pick | null>(null);
  const [loaded, setLoaded] = useState<{ version: string; orders: DeskOrderView[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, startLoading] = useTransition();
  const now = useNow();

  // Os números mudaram (sincronização): a lista carregada ficou velha.
  const version = JSON.stringify([desk.byKind, desk.closed]);
  const orders = loaded?.version === version ? loaded.orders : null;

  function open(next: Pick) {
    if (pick && pick.kind === next.kind && pick.status === next.status && (pick.reason ?? null) === (next.reason ?? null)) {
      setPick(null);
      return;
    }
    setPick(next);
    if (orders) return;
    setError(null);
    startLoading(async () => {
      try {
        setLoaded({ version, orders: await getRegionalDeskOrders(desk.regional, desk.closed.date) });
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Não foi possível carregar as OS.');
      }
    });
  }

  const sum = (status: DeskStatus | 'ALL', kind: PickKind = 'ALL') =>
    DESK_KINDS.filter(
      (item) => kind === 'ALL' || (kind === 'MAIN' ? MAIN_KINDS.includes(item.kind) : item.kind === kind)
    ).reduce(
      (total, item) =>
        total +
        (status === 'ALL'
          ? desk.byKind[item.kind].PENDING + desk.byKind[item.kind].WAITING
          : desk.byKind[item.kind][status]),
      0
    );

  const shown = (orders ?? []).filter((order) => {
    if (!pick) return false;
    if (pick.kind === 'CLOSED') {
      return order.closed && (!pick.reason || (order.closureReason?.trim() || NO_REASON) === pick.reason);
    }
    return (
      !order.closed &&
      matchesKind(pick.kind, order.type) &&
      (pick.status === 'ALL' || (pick.status === 'WAITING') === order.waiting)
    );
  });
  const closedDay = formatDateKeyBR(desk.closed.date).slice(0, 5);

  const cell = (kind: PickKind, status: DeskStatus | 'ALL', tone = 'text-ink') => {
    const value = sum(status, kind);
    const active = pick?.kind === kind && pick?.status === status;
    return (
      <td className="px-1 py-0.5 text-right">
        <button
          type="button"
          disabled={value === 0}
          onClick={() => open({ kind, status })}
          className={`tabular rounded-control px-1 font-semibold transition-colors enabled:cursor-pointer enabled:hover:bg-surface-hover disabled:font-normal disabled:text-ink-subtle ${
            active ? 'bg-brand/20 ring-1 ring-brand' : ''
          } ${value > 0 ? tone : ''}`}
        >
          {value}
        </button>
      </td>
    );
  };

  const pickLabel = pick?.kind === 'CLOSED'
    ? `Encerradas em ${closedDay}${pick.reason ? ` · ${pick.reason}` : ''}`
    : pick
    ? `${
        pick.kind === 'ALL'
          ? 'Todos os tipos'
          : pick.kind === 'MAIN'
            ? 'Field e Delivery'
            : DESK_KINDS.find((item) => item.kind === pick.kind)?.label
      } · ${STATUS_LABEL[pick.status]}`
    : '';

  return (
    <section
      aria-label={`Área técnica ${desk.regional}`}
      className={`flex ${compact ? 'max-h-[75vh]' : 'h-full'} min-w-[280px] max-w-[300px] shrink-0 flex-col rounded-panel border border-brand/40 bg-surface`}
    >
      <div className="shrink-0 border-b border-line px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="truncate text-sm font-semibold text-ink" title={desk.name}>
            Área técnica · {desk.regional}
          </h3>
          <button
            type="button"
            disabled={desk.total === 0}
            onClick={() => open({ kind: 'ALL', status: 'ALL' })}
            className="tabular rounded-control border border-line px-1.5 text-[11px] font-semibold text-ink enabled:cursor-pointer enabled:hover:border-brand"
            title="Ver todas as OS com a área técnica"
          >
            {desk.total} OS
          </button>
        </div>
        <p className="mt-1 text-[10px] text-ink-subtle">Carga da regional no Hubsoft agora (cai ao transferir ou tirar).</p>
      </div>

      <div className="shrink-0 px-3 py-2">
        <table className="w-full text-[11px]">
          <thead>
            <tr className="text-[10px] uppercase tracking-wider text-ink-subtle">
              <th className="py-0.5 text-left font-semibold">Tipo</th>
              <th className="px-1 py-0.5 text-right font-semibold">Pend.</th>
              <th className="px-1 py-0.5 text-right font-semibold" title="Aguardando agendamento">
                Aguard.
              </th>
              <th className="px-1 py-0.5 text-right font-semibold">Total</th>
            </tr>
          </thead>
          <tbody>
            {DESK_KINDS.map(({ kind, label }) => (
              <tr key={kind} className="border-t border-line">
                <td className={`py-0.5 font-medium ${KIND_TONE[kind]}`}>{label}</td>
                {cell(kind, 'PENDING', 'text-warn')}
                {cell(kind, 'WAITING', 'text-absent')}
                {cell(kind, 'ALL')}
              </tr>
            ))}
            <tr className="border-t border-line-strong">
              <td className="py-0.5 font-semibold text-ink">Total</td>
              {cell('ALL', 'PENDING', 'text-warn')}
              {cell('ALL', 'WAITING', 'text-absent')}
              {cell('ALL', 'ALL')}
            </tr>
          </tbody>
        </table>
        <button
          type="button"
          disabled={sum('ALL', 'MAIN') === 0}
          onClick={() => open({ kind: 'MAIN', status: 'ALL' })}
          aria-expanded={pick?.kind === 'MAIN'}
          className={`mt-2 w-full rounded-control border px-2 py-1 text-[11px] font-medium transition-colors enabled:cursor-pointer disabled:text-ink-subtle ${
            pick?.kind === 'MAIN' && pick.status === 'ALL'
              ? 'border-brand bg-brand/15 text-ink'
              : 'border-line-strong text-ink-muted enabled:hover:border-brand enabled:hover:text-ink'
          }`}
        >
          {pick?.kind === 'MAIN' && pick.status === 'ALL' ? 'Ocultar' : 'Ver'} OS Field/Delivery (
          <span className="tabular">{sum('ALL', 'MAIN')}</span>)
        </button>

        <div className="mt-3 border-t border-line pt-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-subtle">
              Encerradas em {closedDay}
            </p>
            <button
              type="button"
              disabled={desk.closed.total === 0}
              onClick={() => open({ kind: 'CLOSED', status: 'ALL', reason: null })}
              className={`tabular rounded-control px-1 text-[11px] font-semibold transition-colors enabled:cursor-pointer enabled:hover:bg-surface-hover disabled:font-normal disabled:text-ink-subtle ${
                pick?.kind === 'CLOSED' && !pick.reason ? 'bg-brand/20 ring-1 ring-brand' : ''
              }`}
              title="Ver todas as OS encerradas na carga da área técnica"
            >
              {desk.closed.total}
            </button>
          </div>
          {desk.closed.total === 0 ? (
            <p className="mt-0.5 text-[10px] text-ink-subtle">Nenhuma OS encerrada na carga da regional.</p>
          ) : (
            <ul className="mt-1 space-y-0.5">
              {desk.closed.byReason.map(({ reason, count }) => {
                const active = pick?.kind === 'CLOSED' && pick.reason === reason;
                return (
                  <li key={reason}>
                    <button
                      type="button"
                      onClick={() => open({ kind: 'CLOSED', status: 'ALL', reason })}
                      className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-control px-1 text-left text-[11px] transition-colors hover:bg-surface-hover ${
                        active ? 'bg-brand/20 ring-1 ring-brand' : ''
                      }`}
                    >
                      <span className="truncate text-ink-muted" title={reason}>
                        {reason}
                      </span>
                      <span className="tabular shrink-0 font-semibold text-ink">{count}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {pick && (
        <div className="min-h-0 flex-1 overflow-y-auto border-t border-line px-3 py-2">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <p className="truncate text-[11px] font-semibold text-ink">
              {pickLabel} {orders && <span className="tabular font-normal text-ink-subtle">({shown.length})</span>}
            </p>
            <button
              type="button"
              onClick={() => setPick(null)}
              className="cursor-pointer text-[10px] text-ink-subtle hover:text-ink"
            >
              fechar
            </button>
          </div>
          {isLoading && !orders && (
            <p className="flex items-center gap-1.5 text-[11px] text-ink-subtle">
              <Spinner className="h-3 w-3" /> Carregando…
            </p>
          )}
          {error && <p className="text-[11px] text-danger">{error}</p>}
          {orders && shown.length === 0 && <p className="text-[11px] text-ink-subtle">Nenhuma OS.</p>}
          <ul className="space-y-1">
            {shown.map((order) => (
              <HubsoftOrderRow key={order.id} order={order} now={now} footer={deskFooter(order)} />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
