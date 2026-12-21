import type { HubsoftCounts } from '@/lib/hubsoft/stages';

interface Props {
  counts: HubsoftCounts;
}

/* Resumo das OS do Hubsoft na visão filtrada atual. */
export function HubsoftSummaryBar({ counts }: Props) {
  const items = [
    { label: 'Carga pendente', value: counts.pending, tone: 'text-ink' },
    { label: 'Em execução', value: counts.executing, tone: 'text-os-field' },
    { label: 'Reservadas', value: counts.reserved, tone: 'text-warn' },
    { label: 'Pendentes', value: counts.notStarted, tone: 'text-ink-muted' },
    { label: 'Reagendadas', value: counts.rescheduled, tone: 'text-absent' },
    { label: 'Finalizadas', value: counts.finished, tone: 'text-ok' },
  ];

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1" aria-label="Resumo das OS do Hubsoft">
      {items.map((item) => (
        <span key={item.label} className="text-ink-subtle">
          <span className={`tabular font-semibold ${item.tone}`}>{item.value}</span> {item.label.toLowerCase()}
        </span>
      ))}
    </div>
  );
}
