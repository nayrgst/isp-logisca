import type { LedgerEntryView, TechnicianDayLedger } from '@/lib/hubsoft/dayLedger';

/* Relatório de atendimentos do dia (modelo do setor de OS), pelo registro da
   carga: só Field e Delivery, sem corretivas e sem infra.

   - Total agendadas: cada OS que esteve na carga de um técnico no dia
     (validada ou ainda com ele), uma vez só. Se passou de um técnico para
     outro dentro do relatório, vale quem ficou com ela; se foi para fora
     (outra regional/cidade), sai do relatório.
   - Executadas: finalizadas com o serviço feito (pelo técnico ou pela
     regional).
   - Não executadas, por motivo: cliente não localizado; reagendamento
     (reagendada, aguardando agendamento ou cliente cancelou a visita);
     inviabilidade técnica/CTO; erro operacional (ficou com técnico ausente
     ou sem confirmação); outros encerramentos sem serviço; e o que ainda está
     em aberto com técnico atuando.
   - Backlog: o que não foi concluído (em aberto + reagendadas/aguardando). */

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();

export function isReportEntry(entry: Pick<LedgerEntryView, 'category' | 'type'>) {
  const type = normalize(entry.type ?? '');
  return entry.category !== 'OPTIONAL' && !type.includes('CORRETIVA') && !/\bINFRA\b/.test(type);
}

/** "01.01 INSTALAÇÃO RESIDENCIAL" → "INSTALAÇÃO RESIDENCIAL". */
export function reportTypeLabel(type: string | null) {
  if (!type) return 'SEM TIPO';
  return type.replace(/^\s*[\d.]+\s*-?\s*/, '').trim().toUpperCase() || type.toUpperCase();
}

/** O usuário "AREA TÉCNICA REGIONAL ..." do Hubsoft é a própria regional. */
export function isRegionalDesk(name: string | null | undefined) {
  return normalize(name ?? '').includes('AREA TECNICA');
}

export type ReportResult =
  | 'EXECUTADA'
  | 'NAO_LOCALIZADO'
  | 'REAGENDAMENTO'
  | 'INVIABILIDADE'
  | 'ERRO_OPERACIONAL'
  | 'OUTROS'
  | 'EM_ABERTO';

const NOT_DONE_RESULTS: ReportResult[] = [
  'NAO_LOCALIZADO',
  'REAGENDAMENTO',
  'INVIABILIDADE',
  'ERRO_OPERACIONAL',
  'OUTROS',
  'EM_ABERTO',
];

const OTHER_NOT_DONE = [
  'ABERTA INDEVIDAMENTE',
  'DESISTENCIA',
  'VENDA INDEVIDA',
  'CONTRATO NAO ASSINADO',
  'SOLICITACAO CANCELADA',
  'NAO REALIZADA',
  'NAO EXECUTADA',
  'CANCELAMENTO',
  'DADOS INCORRETOS',
];

/** Encerramento sem serviço: em qual motivo do relatório entra (null = executada). */
function closureResult(reason: string | null): ReportResult | null {
  const key = normalize(reason ?? '');
  if (key.includes('NAO LOCALIZADO')) return 'NAO_LOCALIZADO';
  if (key.includes('CLIENTE CANCELOU')) return 'REAGENDAMENTO';
  if (key.includes('INVIABILIDADE') || key.includes('PON CHEIA')) return 'INVIABILIDADE';
  if (OTHER_NOT_DONE.some((fragment) => key.includes(fragment))) return 'OUTROS';
  return null;
}

function resultOf(entry: LedgerEntryView, technicianActing: boolean): ReportResult {
  if (entry.outcome === 'REAGENDADA' || entry.outcome === 'POSICIONADA') return 'REAGENDAMENTO';
  // Tirada da carga no ISP: continua sem execução, como se estivesse pendente.
  if (entry.outcome === 'PENDENTE' || entry.outcome === 'TIRADA')
    return technicianActing ? 'EM_ABERTO' : 'ERRO_OPERACIONAL';
  // Finalizada (por ele, pela regional ou por outro): vale o motivo do encerramento.
  return closureResult(entry.closureReason) ?? 'EXECUTADA';
}

export interface ReportTechnician {
  name: string;
  regional: string;
  hubsoft?: { ledger?: TechnicianDayLedger } | null;
}

interface ReportOrder {
  entry: LedgerEntryView;
  result: ReportResult;
  technician: string;
  regional: string;
  /** Saiu para outro técnico (pode ser de fora do relatório). */
  transferred: boolean;
}

export interface DayReport {
  total: number;
  executed: number;
  notExecuted: number;
  byResult: Record<ReportResult, number>;
  /** Técnicos com OS não executada (sem a regional), com quantas. */
  technicians: Array<{ name: string; count: number }>;
  backlogByRegional: Array<{ regional: string; count: number }>;
  byType: Array<{ type: string; total: number; executed: number; notExecuted: number }>;
}

export function buildDayReport(technicians: ReportTechnician[], regionals: string[]): DayReport {
  const byOrder = new Map<number, ReportOrder>();
  for (const technician of technicians) {
    const ledger = technician.hubsoft?.ledger;
    if (!ledger) continue;
    const acting = ledger.status === 'ATUANDO' || ledger.status === 'PLANEJAMENTO';
    for (const entry of ledger.entries) {
      // De dia anterior sem ele trabalhar: é do relatório daquele dia.
      if (!isReportEntry(entry) || entry.enteredWaiting || entry.overdue) continue;
      // Saiu antes de validar: nunca foi dele.
      if (!entry.validated && entry.outcome !== 'PENDENTE') continue;
      const order: ReportOrder = {
        entry,
        result: resultOf(entry, acting),
        technician: technician.name,
        regional: technician.regional,
        transferred: entry.outcome === 'TRANSFERIDA' || entry.outcome === 'TIRADA',
      };
      const current = byOrder.get(entry.orderId);
      if (!current || (current.transferred && !order.transferred)) byOrder.set(entry.orderId, order);
    }
  }

  const byResult = Object.fromEntries(
    (['EXECUTADA', ...NOT_DONE_RESULTS] as ReportResult[]).map((key) => [key, 0])
  ) as Record<ReportResult, number>;
  const technicianCounts = new Map<string, number>();
  const backlog = new Map<string, number>(regionals.map((regional) => [regional, 0]));
  const types = new Map<string, { type: string; total: number; executed: number; notExecuted: number }>();

  for (const order of byOrder.values()) {
    // Foi para outro técnico que não está no relatório: sai daqui.
    if (order.transferred) continue;
    byResult[order.result]++;
    const executed = order.result === 'EXECUTADA';
    if (!executed && !isRegionalDesk(order.technician)) {
      technicianCounts.set(order.technician, (technicianCounts.get(order.technician) ?? 0) + 1);
    }
    const unfinished =
      order.result === 'EM_ABERTO' ||
      order.result === 'ERRO_OPERACIONAL' ||
      order.entry.outcome === 'REAGENDADA' ||
      order.entry.outcome === 'POSICIONADA';
    if (unfinished) backlog.set(order.regional, (backlog.get(order.regional) ?? 0) + 1);
    const label = reportTypeLabel(order.entry.type);
    const type = types.get(label) ?? { type: label, total: 0, executed: 0, notExecuted: 0 };
    type.total++;
    if (executed) type.executed++;
    else type.notExecuted++;
    types.set(label, type);
  }

  const executed = byResult.EXECUTADA;
  const notExecuted = NOT_DONE_RESULTS.reduce((sum, key) => sum + byResult[key], 0);
  return {
    total: executed + notExecuted,
    executed,
    notExecuted,
    byResult,
    technicians: Array.from(technicianCounts, ([name, count]) => ({ name, count })).sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name, 'pt-BR')
    ),
    backlogByRegional: Array.from(backlog, ([regional, count]) => ({ regional, count })),
    byType: Array.from(types.values()).sort((a, b) => b.total - a.total || a.type.localeCompare(b.type, 'pt-BR')),
  };
}

const plural = (value: number, word: string) => `${value} ${word}${value === 1 ? '' : 's'}`;

export function buildDayReportText(options: {
  date: string;
  /** Regionais do relatório (ex.: ["DF02", "DF03"]). */
  regionals: string[];
  /** Relatório de uma cidade: o nome dela. */
  city?: string | null;
  report: DayReport;
}) {
  const { date, regionals, city, report } = options;
  const r = report.byResult;
  const lines = [`*RELATÓRIO – ATENDIMENTOS ${date}*`];
  lines.push(city ? `📍 ${city} (${regionals.join(' · ')})` : `Regionais: ${regionals.join(' · ')}`);
  lines.push(
    '',
    '*1. Ordens de Serviço (O.S.)*',
    '',
    `• Total agendadas: ${report.total}`,
    `• Executadas: ${report.executed}`,
    `• Não executadas: ${report.notExecuted}`,
    '',
    '*2. Motivos das não execuções:*',
    '',
    `• Cliente não localizado: ${r.NAO_LOCALIZADO}`,
    `• Reagendamento por recusa ou ausência: ${r.REAGENDAMENTO}`,
    `• Inviabilidades técnicas / CTO: ${r.INVIABILIDADE}`,
    `• Erro operacional (técnico não compareceu): ${r.ERRO_OPERACIONAL}`
  );
  if (r.OUTROS > 0) lines.push(`• Outros (aberta indevidamente, desistência, cancelamento): ${r.OUTROS}`);
  if (r.EM_ABERTO > 0) lines.push(`• Ainda em aberto com o técnico: ${r.EM_ABERTO}`);
  lines.push(
    `• Técnicos envolvidos: ${
      report.technicians.length > 0
        ? report.technicians.map(({ name, count }) => `${name} (${count})`).join(', ')
        : 'nenhum'
    }`
  );
  lines.push('', `*3. Backlog ${city ? 'da cidade' : 'por regional'} (tudo o que não foi concluído):*`, '');
  if (city) {
    lines.push(`• ${city}: ${report.backlogByRegional.reduce((sum, item) => sum + item.count, 0)} OS`);
  } else {
    for (const { regional, count } of report.backlogByRegional) lines.push(`• ${regional}: ${count} OS`);
  }
  if (report.byType.length > 0) {
    lines.push('', '*4. Por tipo:*', '');
    for (const type of report.byType) {
      lines.push(
        `• ${type.type}: ${type.total} – ${plural(type.executed, 'executada')}, ${type.notExecuted} não executada${
          type.notExecuted === 1 ? '' : 's'
        }`
      );
    }
  }
  return lines.join('\n');
}

/** Hoje em YYYY-MM-DD no horário de Brasília. */
export function todayDateKeyBR() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}
