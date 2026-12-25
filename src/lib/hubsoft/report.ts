import { countsForTechnician, type LedgerEntryView, type TechnicianDayLedger } from '@/lib/hubsoft/dayLedger';

/* Relatório do dia (cidade ou regional) pelo registro da carga: só Field e
   Delivery, sem as corretivas (08.xx) e sem as de infra (06.xx). Cada OS conta uma vez; se passou de um
   técnico para outro dentro do relatório, vale o que aconteceu com quem
   ficou com ela. */

export interface ReportCounts {
  total: number;
  /** Estavam na carga às 7h. */
  atStart: number;
  done: number;
  rescheduled: number;
  /** Técnico colocou em aguardando agendamento (entra em "reagendadas"). */
  positioned: number;
  /** Finalizadas por outro usuário (regional/escritório). */
  closedByRegional: number;
  notDone: number;
  transferred: number;
  pending: number;
}

export interface ReportData extends ReportCounts {
  /** Técnicos atuando no dia (sem o usuário da regional). */
  acting: number;
  byType: Array<{ type: string; counts: ReportCounts }>;
}

const emptyCounts = (): ReportCounts => ({
  total: 0,
  atStart: 0,
  done: 0,
  rescheduled: 0,
  positioned: 0,
  closedByRegional: 0,
  notDone: 0,
  transferred: 0,
  pending: 0,
});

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

function addOutcome(counts: ReportCounts, entry: LedgerEntryView) {
  counts.total++;
  if (entry.atStart) counts.atStart++;
  if (entry.outcome === 'REALIZADA') counts.done++;
  else if (entry.outcome === 'REAGENDADA') counts.rescheduled++;
  else if (entry.outcome === 'POSICIONADA') counts.positioned++;
  else if (entry.outcome === 'FINALIZADA_OUTRO') counts.closedByRegional++;
  else if (entry.outcome === 'NAO_REALIZADA') counts.notDone++;
  else if (entry.outcome === 'TRANSFERIDA') counts.transferred++;
  else counts.pending++;
}

/** O usuário "AREA TÉCNICA REGIONAL ..." do Hubsoft é a própria regional. */
export function isRegionalDesk(name: string | null | undefined) {
  return normalize(name ?? '').includes('AREA TECNICA');
}

export interface ReportTechnician {
  name: string;
  hubsoft?: { ledger?: TechnicianDayLedger } | null;
}

export function buildReportData(technicians: ReportTechnician[]): ReportData {
  const byOrder = new Map<number, LedgerEntryView>();
  const acting = new Set<string>();
  for (const technician of technicians) {
    const ledger = technician.hubsoft?.ledger;
    if (!ledger) continue;
    const desk = isRegionalDesk(technician.name);
    if (ledger.status === 'ATUANDO' && !desk) acting.add(technician.name);
    for (const original of ledger.entries) {
      if (!isReportEntry(original) || !countsForTechnician(original, ledger.status)) continue;
      // Finalizada na carga da regional: foi a regional que encerrou.
      const entry: LedgerEntryView =
        desk && (original.outcome === 'REALIZADA' || original.outcome === 'NAO_REALIZADA')
          ? { ...original, outcome: 'FINALIZADA_OUTRO' }
          : original;
      const current = byOrder.get(entry.orderId);
      if (!current || (current.outcome === 'TRANSFERIDA' && entry.outcome !== 'TRANSFERIDA')) {
        byOrder.set(entry.orderId, entry);
      }
    }
  }

  const total = emptyCounts();
  const types = new Map<string, ReportCounts>();
  for (const entry of byOrder.values()) {
    addOutcome(total, entry);
    const label = reportTypeLabel(entry.type);
    const counts = types.get(label) ?? emptyCounts();
    addOutcome(counts, entry);
    types.set(label, counts);
  }
  return {
    ...total,
    acting: acting.size,
    byType: Array.from(types, ([type, counts]) => ({ type, counts })).sort(
      (a, b) => b.counts.total - a.counts.total || a.type.localeCompare(b.type, 'pt-BR')
    ),
  };
}

function plural(value: number, one: string, many: string) {
  return `${value} ${value === 1 ? one : many}`;
}

/** "6 feitas, 2 reagendadas, 1 pendente" (só o que tem). */
function typeSummary(counts: ReportCounts) {
  return [
    counts.done > 0 && plural(counts.done, 'feita', 'feitas'),
    counts.rescheduled + counts.positioned > 0 &&
      plural(counts.rescheduled + counts.positioned, 'reagendada', 'reagendadas'),
    counts.closedByRegional > 0 && plural(counts.closedByRegional, 'encerrada pela regional', 'encerradas pela regional'),
    counts.notDone > 0 && plural(counts.notDone, 'não realizada', 'não realizadas'),
    counts.transferred > 0 && plural(counts.transferred, 'transferida', 'transferidas'),
    counts.pending > 0 && plural(counts.pending, 'pendente', 'pendentes'),
  ]
    .filter(Boolean)
    .join(', ');
}

/* Relatório do dia da regional inteira ou de uma cidade: OS de Field e
   Delivery que passaram pelos técnicos atuando e o que aconteceu com elas. */
export function buildReportText(options: { regional: string; city?: string | null; date: string; data: ReportData }) {
  const { regional, city, date, data } = options;
  const rescheduled = data.rescheduled + data.positioned;
  const lines = [`📊 *RELATÓRIO ${regional} – ${date}*`];
  if (city) lines.push(`📍 ${city}`);
  lines.push(
    '',
    `👷 Técnicos atuando: ${data.acting}`,
    `📋 OS no dia: ${data.total}`,
    `🕖 Começaram o dia com: ${data.atStart}`,
    '',
    `✅ Feitas: ${data.done}`,
    `📅 Reagendadas: ${rescheduled}` + (data.positioned > 0 ? ` (${data.positioned} aguardando agendamento)` : ''),
    `🔒 Encerradas pela regional: ${data.closedByRegional}`
  );
  if (data.notDone > 0) lines.push(`❌ Não realizadas: ${data.notDone}`);
  if (data.transferred > 0) lines.push(`⇄ Transferidas para fora${city ? ' da cidade' : ' da regional'}: ${data.transferred}`);
  lines.push(`⏳ Pendentes: ${data.pending}`);
  lines.push('', '*Por tipo:*');
  if (data.byType.length === 0) lines.push('Nenhuma OS.');
  for (const { type, counts } of data.byType) lines.push(`• ${type}: ${counts.total} – ${typeSummary(counts)}`);
  return lines.join('\n');
}

/** Hoje em YYYY-MM-DD no horário de Brasília. */
export function todayDateKeyBR() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}
