import { countsForTechnician, type LedgerEntryView, type TechnicianDayLedger } from '@/lib/hubsoft/dayLedger';

/* Relatório do dia (cidade ou regional) pelo registro da carga: só Field e
   Delivery, sem as corretivas (08.xx) e sem as de infra (06.xx). Cada OS conta uma vez; se passou de um
   técnico para outro dentro do relatório, vale o que aconteceu com quem
   ficou com ela. */

export interface ReportCounts {
  total: number;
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
  byType: Array<{ type: string; counts: ReportCounts }>;
}

const emptyCounts = (): ReportCounts => ({
  total: 0,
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
  for (const technician of technicians) {
    const ledger = technician.hubsoft?.ledger;
    if (!ledger) continue;
    const desk = isRegionalDesk(technician.name);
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
    byType: Array.from(types, ([type, counts]) => ({ type, counts })).sort(
      (a, b) => b.counts.total - a.counts.total || a.type.localeCompare(b.type, 'pt-BR')
    ),
  };
}

/** "✅15 📅4 🔒2 ⏳3" (só o que tem). */
function compact(counts: ReportCounts) {
  return [
    ['✅', counts.done],
    ['📅', counts.rescheduled + counts.positioned],
    ['🔒', counts.closedByRegional],
    ['❌', counts.notDone],
    ['⇄', counts.transferred],
    ['⏳', counts.pending],
  ]
    .filter(([, value]) => Number(value) > 0)
    .map(([icon, value]) => `${icon}${value}`)
    .join(' ');
}

function detailLines(data: ReportCounts) {
  const lines = [`Carga do dia: ${data.total} OS`, `✅ Realizadas: ${data.done}`];
  const rescheduled = data.rescheduled + data.positioned;
  lines.push(
    `📅 Reagendadas: ${rescheduled}` +
      (data.positioned > 0 ? ` (${data.positioned} aguardando agendamento)` : '')
  );
  lines.push(`🔒 Encerradas pela regional: ${data.closedByRegional}`);
  if (data.notDone > 0) lines.push(`❌ Não realizadas: ${data.notDone}`);
  if (data.transferred > 0) lines.push(`⇄ Transferidas para outra cidade: ${data.transferred}`);
  lines.push(`⏳ Pendentes: ${data.pending}`);
  return lines;
}

function typeLines(data: ReportData) {
  if (data.byType.length === 0) return ['Nenhuma OS.'];
  return data.byType.map(({ type, counts }) => `• ${type}: ${counts.total} (${compact(counts)})`);
}

const SCOPE_NOTE = '(somente Field e Delivery, sem corretivas e sem infra)';
const LEGEND = 'Legenda: ✅ realizadas · 📅 reagendadas · 🔒 encerradas pela regional · ❌ não realizadas · ⇄ transferidas · ⏳ pendentes';

/** Relatório de uma cidade (coluna). */
export function buildCityReportText(options: { regional: string; city: string; date: string; data: ReportData }) {
  const { regional, city, date, data } = options;
  return [
    `📊 *RELATÓRIO ${regional} – ${date}*`,
    `📍 ${city}`,
    SCOPE_NOTE,
    '',
    ...detailLines(data),
    '',
    '*Por tipo:*',
    ...typeLines(data),
    '',
    LEGEND,
  ].join('\n');
}

/** Relatório geral da regional: uma linha por cidade, o total e os tipos. */
export function buildRegionalReportText(options: {
  regional: string;
  date: string;
  cities: Array<{ name: string; data: ReportData }>;
  total: ReportData;
}) {
  const { regional, date, cities, total } = options;
  const cityLines = cities
    .filter(({ data }) => data.total > 0)
    .sort((a, b) => b.data.total - a.data.total || a.name.localeCompare(b.name, 'pt-BR'))
    .map(({ name, data }) => `📍 ${name}: ${data.total} | ${compact(data)}`);
  return [
    `📊 *RELATÓRIO GERAL ${regional} – ${date}*`,
    SCOPE_NOTE,
    '',
    ...(cityLines.length > 0 ? cityLines : ['Nenhuma OS.']),
    '',
    `*TOTAL ${regional}*`,
    ...detailLines(total),
    '',
    '*Por tipo:*',
    ...typeLines(total),
    '',
    LEGEND,
  ].join('\n');
}

/** Hoje em YYYY-MM-DD no horário de Brasília. */
export function todayDateKeyBR() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}
