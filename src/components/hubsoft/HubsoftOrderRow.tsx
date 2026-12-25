'use client';

import { useState, type ReactNode } from 'react';
import { useToast } from '@/components/ui/Toast';
import {
  formatDuration,
  formatStartBR,
  formatTimeBR,
  LONG_EXECUTION_MS,
  STAGE_LABELS,
  STAGE_SHORT_LABELS,
  STAGE_TONES,
  type HubsoftOrderView,
} from '@/lib/hubsoft/stages';

/* Turno a partir da disponibilidade do Hubsoft ("Manhã, Tarde") ou, sem
   ela, do horário programado. */
function getShift(order: HubsoftOrderView) {
  if (order.shift) return order.shift;
  if (!order.scheduledAt) return null;
  const hour = Number(
    new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', hour12: false }).format(
      new Date(order.scheduledAt)
    )
  );
  return hour < 12 ? 'Manhã' : hour < 18 ? 'Tarde' : 'Noite';
}

interface Props {
  order: HubsoftOrderView;
  now: number;
  /** Botão nos detalhes (ex.: "Tirar da carga", "Devolver"). Só para supervisor/admin. */
  action?: { label: string; title?: string; onClick: () => void; disabled?: boolean };
  /** Linha sempre visível embaixo da OS (ex.: o que aconteceu com ela no dia). */
  footer?: ReactNode;
}

/* Uma OS do Hubsoft no card: situação, endereço, horário. Clicar abre os
   detalhes (número com copiar, cliente, tipo, turno, Google Maps). */
export function HubsoftOrderRow({ order, now, action, footer }: Props) {
  const [open, setOpen] = useState(false);
  const { showToast } = useToast();
  const tone = STAGE_TONES[order.stage];
  const executingMs =
    order.stage === 'EM_EXECUCAO' && order.startedAt ? now - new Date(order.startedAt).getTime() : null;
  const isLongExecution = executingMs !== null && executingMs > LONG_EXECUTION_MS;
  const shift = getShift(order);

  let timeLabel: string | null = null;
  if (order.stage === 'EM_EXECUCAO' && order.startedAt) {
    timeLabel = `desde ${formatStartBR(order.startedAt, now)} · ${formatDuration(executingMs ?? 0)}`;
  } else if (order.stage === 'FINALIZADA' && order.finishedAt) {
    timeLabel = `às ${formatTimeBR(order.finishedAt)}`;
  } else if (shift) {
    timeLabel = shift;
  }

  async function copyText(text: string, message: string) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(message, 'success');
    } catch {
      showToast('Não foi possível copiar.', 'error');
    }
  }
  const copyNumber = () => copyText(order.number, `OS ${order.number} copiada`);

  const hover = [
    `OS ${order.number}`,
    order.clientName,
    order.type,
    order.address,
    STAGE_LABELS[order.stage],
  ]
    .filter(Boolean)
    .join('\n');

  return (
    <li
      className={`rounded-control border bg-canvas/40 transition-colors duration-150 ${
        isLongExecution ? 'border-danger/60' : 'border-line hover:border-line-strong'
      }`}
    >
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        title={hover}
        className="flex w-full items-start gap-2 px-2 py-1.5 text-left"
      >
        <span className="relative mt-1 flex h-2 w-2 shrink-0">
          {order.stage === 'EM_EXECUCAO' && (
            <span className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-60 ${tone.dot}`} />
          )}
          <span className={`relative inline-flex h-2 w-2 rounded-full ${tone.dot}`} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[11px] text-ink">
            {order.transferredTo && (
              <span className="mr-1 font-semibold text-ink-muted" title="Transferida para outro técnico" aria-label="Transferida">
                ⇄
              </span>
            )}
            {order.address ?? 'Sem endereço'}
          </span>
          <span className="flex flex-wrap items-center gap-x-1.5 text-[10px] text-ink-subtle">
            <span className={`font-medium ${tone.text}`}>{STAGE_SHORT_LABELS[order.stage]}</span>
            {order.transferredTo && <span className="text-ink-muted">· transferida</span>}
            {order.incomingTransfer && (
              <span className="text-ink-muted" title="Chegou por transferência há poucos minutos; passa a contar na carga dele em seguida">
                · chegando
              </span>
            )}
            {timeLabel && <span className="tabular">· {timeLabel}</span>}
            {isLongExecution && <span className="font-semibold text-danger">· +2h30 em execução</span>}
          </span>
        </span>
      </button>

      {open && (
        // O card do técnico é arrastável (sem seleção de texto): os detalhes
        // da OS liberam a seleção e não começam o arraste.
        <div
          className="animate-fade-in cursor-text select-text space-y-1 border-t border-line px-2 py-1.5 text-[11px] text-ink-muted"
          onPointerDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="tabular break-all font-semibold text-ink">OS {order.number}</span>
            <button
              type="button"
              onClick={copyNumber}
              className="rounded border border-line-strong px-1.5 text-[10px] text-ink-subtle transition-colors hover:text-ink"
            >
              Copiar
            </button>
            <span className={`ml-auto whitespace-nowrap rounded-control border px-1.5 text-[10px] ${tone.badge}`}>
              {STAGE_LABELS[order.stage]}
            </span>
          </div>
          {order.clientName && (
            <p>
              <span className="text-ink-subtle">Cliente:</span> {order.clientCode ? `(${order.clientCode}) ` : ''}
              {order.clientName}
              {order.clientCode && (
                <button
                  type="button"
                  onClick={() => copyText(order.clientCode!, `Código do cliente ${order.clientCode} copiado`)}
                  title="Copiar o código do cliente"
                  className="ml-1.5 rounded border border-line-strong px-1.5 align-middle text-[10px] text-ink-subtle transition-colors hover:text-ink"
                >
                  Copiar código
                </button>
              )}
            </p>
          )}
          {order.type && (
            <p>
              <span className="text-ink-subtle">Tipo:</span> {order.type}
            </p>
          )}
          {shift && (
            <p>
              <span className="text-ink-subtle">Turno:</span> {shift}
            </p>
          )}
          {order.reference && order.reference !== order.address && (
            <p className="line-clamp-2">
              <span className="text-ink-subtle">Ref.:</span> {order.reference}
            </p>
          )}
          {order.transferredTo && order.transferredTo.length > 0 && (
            <p className="text-ink-muted">
              Transferida para {order.transferredTo.join(' e ')}
              {order.transferredAt &&
                ` às ${new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' }).format(new Date(order.transferredAt))}`}
              {order.countsInLoad === false ? ' (já não conta na carga dele).' : ' (ainda conta na carga dele por alguns minutos).'}
            </p>
          )}
          {order.rescheduledTo !== undefined && (
            <p className="text-absent">
              {order.rescheduledTo
                ? `Reagendada para ${order.rescheduledTo.split('-').reverse().slice(0, 2).join('/')}.`
                : 'Reagendada, aguardando nova data.'}
            </p>
          )}
          {order.stage === 'FINALIZADA' && order.closureReason && (
            <p>
              <span className="text-ink-subtle">Fechamento:</span> {order.closureReason}
            </p>
          )}
          {order.removedFrom && (
            <p className="text-warn">
              Tirada da carga de {order.removedFrom.names.join(' e ')} por {order.removedFrom.by}.
            </p>
          )}
          {order.fromLastTechnician && (
            <p className="text-absent">
              O Hubsoft tirou o técnico ao reagendar; conta para o último que estava com a OS.
            </p>
          )}
          {order.mapsQuery && (
            <a
              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(order.mapsQuery)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-brand-strong hover:underline"
            >
              Abrir no Google Maps ↗
            </a>
          )}
          {action && (
            <div className="pt-1">
              <button
                type="button"
                onClick={action.onClick}
                disabled={action.disabled}
                title={action.title}
                className="rounded-control border border-warn/50 bg-warn/10 px-2 py-0.5 text-[11px] font-medium text-warn transition-colors hover:bg-warn/20 disabled:cursor-wait disabled:opacity-50"
              >
                {action.label}
              </button>
            </div>
          )}
        </div>
      )}
      {footer && <div className="border-t border-line px-2 py-1 text-[10px] text-ink-subtle">{footer}</div>}
    </li>
  );
}
