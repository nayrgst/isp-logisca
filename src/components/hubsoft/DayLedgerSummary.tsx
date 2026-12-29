'use client';

import { useState, type ComponentProps } from 'react';
import { HubsoftOrderRow } from '@/components/hubsoft/HubsoftOrderRow';
import { useNow } from '@/lib/useNow';
import type { HubsoftOrderView, HubsoftStageKey } from '@/lib/hubsoft/stages';
import {
  OPEN_LOAD_KINDS,
  OUTCOME_LABELS,
  openLoadByKind,
  type DayLedgerSummary as Summary,
  type DayStatus,
  type LedgerEntryView,
  type LoadListView,
} from '@/lib/hubsoft/dayLedger';

interface Props {
  status: DayStatus;
  alert: 'AMBER' | 'RED' | null;
  summary: Summary;
  entries: LedgerEntryView[];
  isToday: boolean;
  /** OS do card: o histórico mostra os detalhes delas. */
  orders?: HubsoftOrderView[];
  /** Lista aberta na janela do card e como abrir/fechar a de um chip. */
  openView?: LoadListView | null;
  onToggleView?: (view: LoadListView) => void;
}

const ACTIVE_STAGES = new Set(['NAO_EXECUTADA', 'RESERVADA', 'EM_EXECUCAO']);

/* A OS do histórico no formato da lista do card: a do card, se ainda estiver nele;
   senão, montada com o que o registro guardou (número, tipo, cliente, cidade). */
export function orderFromEntry(entry: LedgerEntryView, live: HubsoftOrderView | undefined): HubsoftOrderView {
  if (live) return live;
  const stage: HubsoftStageKey =
    entry.outcome === 'REAGENDADA' || entry.outcome === 'POSICIONADA'
      ? 'REAGENDADA'
      : entry.outcome === 'PENDENTE' || entry.outcome === 'TRANSFERIDA' || entry.outcome === 'REMOVIDA' || entry.outcome === 'TIRADA'
        ? ACTIVE_STAGES.has(entry.stage)
          ? (entry.stage as HubsoftStageKey)
          : 'NAO_EXECUTADA'
        : 'FINALIZADA';
  return {
    id: entry.orderId,
    number: entry.number,
    stage,
    type: entry.type,
    clientCode: null,
    clientName: entry.clientName,
    address: entry.cityName,
    cityName: entry.cityName,
    reference: null,
    shift: null,
    scheduledAt: null,
    startedAt: null,
    finishedAt: stage === 'FINALIZADA' ? entry.outcomeAt : null,
    closureReason: entry.closureReason,
    mapsQuery: null,
    fromLastTechnician: false,
    category: entry.category,
  };
}

const time = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' }).format(
        new Date(iso)
      )
    : '';

const OUTCOME_TONE: Record<string, string> = {
  REALIZADA: 'text-ok',
  NAO_REALIZADA: 'text-danger',
  POSICIONADA: 'text-absent',
  TRANSFERIDA: 'text-ink-muted',
  REAGENDADA: 'text-absent',
  FINALIZADA_OUTRO: 'text-ink-muted',
  REMOVIDA: 'text-ink-subtle',
  TIRADA: 'text-ink-muted',
  PENDENTE: 'text-warn',
};

const STAGE_LABELS: Record<string, string> = {
  NAO_EXECUTADA: 'pendente',
  RESERVADA: 'reservada',
  EM_EXECUCAO: 'em execução',
};

function Chip({
  label,
  value,
  tone,
  title,
  onClick,
  active = false,
}: {
  label: string;
  value: number;
  tone: string;
  title?: string;
  onClick?: () => void;
  active?: boolean;
}) {
  if (value === 0) return null;
  const className = `tabular rounded-control border px-1.5 font-medium ${tone}`;
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-expanded={active}
        title={active ? 'Ocultar a lista' : title}
        className={`${className} cursor-pointer transition-colors hover:bg-white/10 ${active ? 'border-current bg-white/10' : 'border-line'}`}
      >
        {label}: {value}
      </button>
    );
  }
  return (
    <span className={`${className} border-line`} title={title}>
      {label}: {value}
    </span>
  );
}

/* Uma OS do registro do dia: detalhes da OS e, embaixo, como ela entrou e
   terminou. Usada no histórico e nas listas dos quadros do card. */
export function LedgerEntryRow({
  entry,
  live,
  now,
  action,
}: {
  entry: LedgerEntryView;
  live: HubsoftOrderView | undefined;
  now: number;
  action?: ComponentProps<typeof HubsoftOrderRow>['action'];
}) {
  const notCounted = entry.enteredWaiting
    ? 'entrou já aguardando agendamento'
    : entry.overdue
      ? `atrasada: agendada para ${entry.scheduledDay?.slice(8, 10)}/${entry.scheduledDay?.slice(5, 7)} (não conta hoje)`
      : !entry.validated
        ? entry.outcome === 'PENDENTE'
          ? 'em validação'
          : 'saiu antes de validar (não contou)'
        : null;
  return (
    <HubsoftOrderRow
      order={orderFromEntry(entry, live)}
      now={now}
      action={action}
      footer={
        <>
          <span className="text-ink-muted">{entry.type ?? 'sem tipo'}</span>
          {' · '}entrou {time(entry.enteredAt)}
          {entry.atStart && ' (estava às 7h)'} ·{' '}
          <span className={`font-medium ${OUTCOME_TONE[entry.outcome]}`}>
            {OUTCOME_LABELS[entry.outcome]}
            {entry.outcome === 'PENDENTE' && STAGE_LABELS[entry.stage] ? ` (${STAGE_LABELS[entry.stage]})` : ''}
          </span>
          {entry.outcomeAt && ` ${time(entry.outcomeAt)}`}
          {entry.exitLabel && ` ${entry.outcome === 'REAGENDADA' ? '' : '→ '}${entry.exitLabel}`}
          {entry.closureReason && entry.outcome !== 'PENDENTE' && ` · ${entry.closureReason}`}
          {notCounted && <span className="block text-warn">{notCounted}</span>}
        </>
      }
    />
  );
}

/* Quantas OS ainda estão na carga e de que tipo: Field e Delivery em destaque,
   Retirada e Lib. porta apagadas (não preocupam). */
function OpenLoadKinds({ entries }: { entries: LedgerEntryView[] }) {
  const counts = openLoadByKind(entries);
  const kinds = OPEN_LOAD_KINDS.filter(({ kind }) => counts[kind] > 0);
  if (kinds.length === 0) return null;
  return (
    <p className="mt-0.5 flex flex-wrap gap-1">
      {kinds.map(({ kind, label, main }) => (
        <span
          key={kind}
          className={`tabular rounded-control border px-1 ${
            main ? 'border-current font-semibold' : 'border-line font-normal text-ink-subtle'
          }`}
        >
          {counts[kind]} {label}
        </span>
      ))}
    </p>
  );
}

/* Carga do dia pelo registro do ISP: o total que esteve com o técnico (não
   diminui), como cada OS terminou, a situação dele e o histórico. */
export function DayLedgerSummary({
  status,
  alert,
  summary,
  entries,
  isToday,
  orders = [],
  openView = null,
  onToggleView,
}: Props) {
  const chipToggle = (view: LoadListView) => (onToggleView ? () => onToggleView(view) : undefined);
  const [showHistory, setShowHistory] = useState(false);
  const now = useNow();
  const liveById = new Map(orders.map((order) => [order.id, order]));
  const alertTone = alert === 'RED' ? 'border-danger/50 bg-danger/10 text-danger' : 'border-warn/50 bg-warn/10 text-warn';

  let statusLine: string | null = null;
  if (status === 'AGUARDANDO_CONFIRMACAO') {
    statusLine = `Aguardando confirmação: ${summary.waiting} OS na carga, nenhuma atividade ainda.`;
  } else if (status === 'SEM_CONFIRMACAO') {
    statusLine = isToday
      ? `Sem confirmação: ${summary.waiting} OS na carga e nenhuma atividade hoje. Confirme se está atuando.`
      : `Não atuou neste dia: ${summary.waiting} OS ficaram na carga dele.`;
  } else if (status === 'AUSENTE' && summary.waiting > 0) {
    statusLine = `${summary.waiting} OS na carga de técnico ausente: transferir.`;
  }

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
        <span
          className="font-semibold text-ink"
          title="Carga do dia: OS que estiveram com ele e foram validadas (às 7h, ele mexeu ou ficou 30 min com ele). Não diminui durante o dia."
        >
          Carga <span className="tabular">{summary.total}</span>
        </span>
        {summary.atStart > 0 && (
          <span className="tabular text-ink-subtle" title="O que ele tinha na carga às 7h">
            às 7h: {summary.atStart}
          </span>
        )}
        <Chip
          label="Realizadas"
          value={summary.done}
          tone="text-ok"
          title="Clique para ver as finalizadas"
          onClick={chipToggle('DONE')}
          active={openView === 'DONE'}
        />
        <Chip
          label="Não realizadas"
          value={summary.notDone}
          tone="text-danger"
          title="Finalizadas sem o serviço feito (cliente cancelou, não localizado, desistência…)"
        />
        <Chip
          label="Posicionadas"
          value={summary.positioned}
          tone="text-absent"
          title="Ele colocou em aguardando agendamento"
        />
        <Chip
          label="⇄ Transferidas"
          value={summary.transferred}
          tone="text-ink-muted"
          title="Saíram dele para outro técnico depois de contar. Clique para ver."
          onClick={chipToggle('TRANSFERRED')}
          active={openView === 'TRANSFERRED'}
        />
        <Chip label="Reagendadas" value={summary.rescheduled} tone="text-absent" title="O escritório mudou a data" />
        <Chip label="Finalizadas por outro" value={summary.finishedByOther} tone="text-ink-muted" />
        <Chip
          label="Pendentes"
          value={summary.pending}
          tone="text-warn"
          title="Ainda com ele, sem finalizar. Clique para ver as OS."
          onClick={chipToggle('PENDING')}
          active={openView === 'PENDING'}
        />
        <Chip
          label="Em validação"
          value={summary.validating}
          tone="text-ink-subtle"
          title="Chegaram há menos de 30 min e ele ainda não mexeu: passam a contar em seguida, se continuarem com ele"
        />
      </div>

      {statusLine && (
        <div className={`rounded-control border px-1.5 py-0.5 text-[10px] font-medium ${alert ? alertTone : 'border-line text-ink-muted'}`}>
          <p>{statusLine}</p>
          <OpenLoadKinds entries={entries} />
        </div>
      )}
      {summary.enteredWaiting > 0 && (
        <p className="rounded-control border border-warn/50 bg-warn/10 px-1.5 py-0.5 text-[10px] font-medium text-warn">
          {summary.enteredWaiting} OS entraram na carga já como aguardando agendamento (não contam).
        </p>
      )}
      {summary.overdue > 0 && (
        <p className="rounded-control border border-danger/40 bg-danger/10 px-1.5 py-0.5 text-[10px] font-medium text-danger">
          {summary.overdue} OS de dias anteriores ainda pendentes com ele no Hubsoft (não contam hoje): reagende,
          transfira ou tire da carga.
        </p>
      )}

      {entries.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setShowHistory((current) => !current)}
            aria-expanded={showHistory}
            className="text-[10px] font-medium text-ink-subtle transition-colors hover:text-ink"
          >
            {showHistory ? 'Ocultar histórico do dia' : `Histórico do dia (${entries.length})`}
          </button>
          {showHistory && (
            <ul className="max-h-72 space-y-1 overflow-y-auto pr-0.5 text-[10px]">
              {entries.map((entry) => (
                <LedgerEntryRow key={entry.orderId} entry={entry} live={liveById.get(entry.orderId)} now={now} />
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
