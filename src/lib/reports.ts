/* Tipos e datas da página Relatórios (usados no servidor e no navegador). */

export type ReportPeriod = 'dia' | 'semana' | 'mes';

/* Grupos não se misturam no relatório: quem só faz retirada/porta ou é da
   infra não é comparado com quem faz instalação e manutenção. */
export type ReportGroup = 'campo' | 'retirada' | 'infra';
export const GROUP_LABELS: Record<ReportGroup, string> = {
  campo: 'Field e Delivery',
  retirada: 'Retirada e porta',
  infra: 'Infra',
};

export type ReportBond = 'todos' | 'clt' | 'ter';
export const BOND_LABELS: Record<ReportBond, string> = { todos: 'Todos', clt: 'CLT', ter: 'Terceirizados' };

export const PERIOD_LABELS: Record<ReportPeriod, string> = { dia: 'Dia', semana: 'Semana', mes: 'Mês' };

export const KIND_LABELS: Record<string, string> = {
  FIELD: 'Field',
  DELIVERY: 'Delivery',
  PICKUP: 'Retirada',
  DOOR: 'Liberação de porta',
  CORRECTIVE: 'Corretiva',
};

export type TechnicianRow = {
  hubsoftId: number;
  name: string;
  regional: string;
  /** CLT ou TER. */
  bond: string;
  done: number;
  notDone: number;
  days: number;
  /** Tempo médio do início ao fim das realizadas, em segundos (null: sem dado). */
  avgSeconds: number | null;
  /** Horário médio (minutos desde 0h, Brasília) da 1ª OS iniciada no dia. */
  firstStartMin: number | null;
  /** Dias que entraram na média do 1º início. */
  startDays: number;
  /** Período anterior do mesmo tamanho (mês passado, semana passada…). */
  prevDone: number;
  prevDays: number;
};

/** Começar depois disto (média do 1º início) é marcado como tarde. */
export const LATE_START_MIN = 9 * 60;

export function formatClock(minutes: number | null) {
  if (minutes === null || !Number.isFinite(minutes)) return '—';
  const total = Math.round(minutes);
  return `${Math.floor(total / 60)}h${String(total % 60).padStart(2, '0')}`;
}

export const perDay = (done: number, days: number) => (days > 0 ? done / days : 0);

export type Bucket = { key: string; label: string; done: number; notDone: number };

export type ReportData = {
  period: ReportPeriod;
  group: ReportGroup;
  bond: ReportBond;
  /** Técnicos com OS no período em cada grupo (no vínculo escolhido). */
  groupCounts: Record<ReportGroup, number>;
  /** Dias do período até hoje (semana e mês em andamento). */
  elapsedDays: number;
  from: string;
  to: string;
  label: string;
  previousLabel: string;
  totals: { done: number; notDone: number; avgSeconds: number | null };
  previous: { done: number; notDone: number };
  technicians: TechnicianRow[];
  /** Por dia (semana/mês) ou por hora (dia). */
  timeline: Bucket[];
  timelineTitle: string;
  byKind: Bucket[];
  byRegional: Bucket[];
  notDoneReasons: Array<{ reason: string; count: number }>;
  /** Primeiro dia que o arquivo tem (o histórico começou a ser guardado). */
  oldestDay: string | null;
};

const DAY_MS = 24 * 60 * 60 * 1000;

function toKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

function fromKey(key: string) {
  return new Date(`${key}T12:00:00Z`);
}

export function addDays(key: string, days: number) {
  return toKey(new Date(fromKey(key).getTime() + days * DAY_MS));
}

export function shortDay(key: string) {
  const [, m, d] = key.split('-');
  return `${d}/${m}`;
}

const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

export function weekday(key: string) {
  return WEEKDAYS[fromKey(key).getUTCDay()];
}

/** Intervalo [from, to] do período que contém o dia; a semana começa na segunda. */
export function periodRange(period: ReportPeriod, day: string) {
  if (period === 'dia') {
    return { from: day, to: day, label: `${weekday(day)}, ${shortDay(day)}`, previousFrom: addDays(day, -1), previousTo: addDays(day, -1), previousLabel: 'dia anterior' };
  }
  if (period === 'semana') {
    const offset = (fromKey(day).getUTCDay() + 6) % 7;
    const from = addDays(day, -offset);
    const to = addDays(from, 6);
    return { from, to, label: `semana de ${shortDay(from)} a ${shortDay(to)}`, previousFrom: addDays(from, -7), previousTo: addDays(from, -1), previousLabel: 'semana anterior' };
  }
  const [y, m] = day.split('-').map(Number);
  const from = `${y}-${String(m).padStart(2, '0')}-01`;
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  const to = addDays(next, -1);
  const prevFrom = m === 1 ? `${y - 1}-12-01` : `${y}-${String(m - 1).padStart(2, '0')}-01`;
  return { from, to, label: `${MONTHS[m - 1]} de ${y}`, previousFrom: prevFrom, previousTo: addDays(from, -1), previousLabel: 'mês anterior' };
}

export function formatMinutes(seconds: number | null) {
  if (seconds === null || !Number.isFinite(seconds)) return '—';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}`;
}

export function successRate(done: number, notDone: number) {
  const total = done + notDone;
  return total === 0 ? null : done / total;
}
