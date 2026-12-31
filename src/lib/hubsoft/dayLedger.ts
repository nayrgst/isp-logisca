/* Carga do dia do técnico, montada a partir do registro (hubsoft_load_entries).
   Tipos e contas usados no servidor e no quadro.

   Regras combinadas com a operação:
   - Situação do técnico no dia:
     · ATUANDO: o supervisor o colocou numa cidade, ou o Hubsoft mostra que ele
       mexeu em alguma OS no dia (reservou, iniciou, posicionou, finalizou);
     · AUSENTE: o supervisor marcou;
     · SEM CONFIRMAÇÃO: tem OS na carga e nada disso aconteceu. Até 8h30
       continua na cidade ("aguardando confirmação"); depois vai para a seção
       "Sem confirmação" (amarelo até 10h, vermelho depois);
     · SEM OS: nada na carga.
   - Uma OS só conta para o técnico depois de validada: estava com ele às 7h
     (carga pré-montada), ou ele mexeu nela, ou ficou com ele 30 min depois
     das 7h. Transferida antes disso foi engano e não conta para ele.
   - Só conta para técnico ATUANDO (retroativo: confirmado às 8h10, as OS das
     7h contam). Ausente e sem confirmação não têm carga cobrada.
   - Depois de contar, a OS não sai do total do dia: termina como realizada,
     não realizada, posicionada, transferida, reagendada ou pendente.
   - OS que já entrou como aguardando agendamento nunca conta (alerta). */
import {
  classifyLoad,
  classifyOrderType,
  isFieldOrDelivery,
  isNotDoneClosure,
  type LoadKind,
  type LoadListView,
  type OrderCategory,
} from '@/lib/hubsoft/stages';

export const VALIDATION_MS = 30 * 60 * 1000;
export const DAY_START_TIME = '07:00';
export const PARK_AFTER_TIME = '08:30';
export const RED_ALERT_TIME = '10:00';
/** Técnico fixado numa cidade que ficou sem OS por transferência há esse tempo: vai para "Sem OS na carga". */
export const EMPTIED_RELEASE_MS = 2 * 60 * 60 * 1000;

export type LedgerOutcome =
  | 'REALIZADA'
  | 'NAO_REALIZADA'
  | 'POSICIONADA'
  | 'TRANSFERIDA'
  | 'REAGENDADA'
  | 'FINALIZADA_OUTRO'
  | 'REMOVIDA'
  | 'TIRADA' // tirada da carga no ISP pelo supervisor/admin
  | 'PENDENTE';

export type DayStatus =
  | 'ATUANDO'
  | 'PLANEJAMENTO' // dia futuro: vale a carga montada
  | 'AGUARDANDO_CONFIRMACAO' // tem OS, sem atividade, antes das 8h30
  | 'SEM_CONFIRMACAO' // idem, depois das 8h30: vai para a seção própria
  | 'AUSENTE'
  | 'SEM_OS';

export interface LedgerEntryView {
  orderId: number;
  number: string;
  type: string | null;
  category: OrderCategory;
  clientName: string | null;
  cityName: string | null;
  enteredAt: string;
  outcome: LedgerOutcome;
  /** Etapa atual, para as pendentes (reservada, em execução…). */
  stage: string;
  outcomeAt: string | null;
  /** Quem ficou com ela ou a nova data, já em texto. */
  exitLabel: string | null;
  /** Estava na carga dele às 7h. */
  atStart: boolean;
  /** Passou na validação (às 7h, mexeu ou 30 min com ele). */
  validated: boolean;
  /** Entrou já como aguardando agendamento (não conta). */
  enteredWaiting: boolean;
  /** Agendada para um dia anterior e passou para este sem ele trabalhar nela: não conta hoje. */
  overdue: boolean;
  /** Dia agendado no Hubsoft (YYYY-MM-DD). */
  scheduledDay: string | null;
  /** Agendada no Hubsoft para antes deste dia (ainda com ele). */
  fromPastDay?: boolean;
  closureReason: string | null;
}

/** Não entra na carga do dia: entrou já aguardando agendamento, ou ficou de dia anterior. */
export function isUncounted(entry: Pick<LedgerEntryView, 'enteredWaiting' | 'overdue'>) {
  return entry.enteredWaiting || entry.overdue;
}

export interface TechnicianDayLedger {
  status: DayStatus;
  /** Alerta de sem confirmação/ausente com OS: amarelo ou vermelho. */
  alert: 'AMBER' | 'RED' | null;
  entries: LedgerEntryView[];
}

export interface DayLedgerSummary {
  total: number;
  atStart: number;
  done: number;
  notDone: number;
  positioned: number;
  transferred: number;
  rescheduled: number;
  finishedByOther: number;
  pending: number;
  /** Na carga, ainda em validação (não conta ainda). */
  validating: number;
  /** Na carga mas sem contar (técnico sem confirmação ou ausente). */
  waiting: number;
  enteredWaiting: number;
  /** OS de dias anteriores que passaram para este dia sem ele trabalhar nelas. */
  overdue: number;
  load: { field: number; delivery: number; pickup: number; door: number; corrective: number };
  /** Sem confirmação: as OS abertas que ainda não fixaram (só para mostrar no card). */
  provisional: { field: number; delivery: number; pickup: number; door: number; corrective: number };
}

/** Tem OS na carga, mas ainda não confirmou que está atuando. */
export function isAwaitingConfirmation(status: DayStatus) {
  return status === 'AGUARDANDO_CONFIRMACAO' || status === 'SEM_CONFIRMACAO';
}

/* OS aberta de técnico sem confirmação: não fixa na carga (não soma), mas
   aparece no card como prévia, para ver a carga diminuir ao tirar OS dele.
   As que vieram de dias anteriores (ex.: liberação de porta agendada para 28/12
   ainda com ele) ficam fora: não são a carga deste dia. */
export function isProvisionalEntry(entry: LedgerEntryView, status: DayStatus) {
  return (
    isAwaitingConfirmation(status) && entry.outcome === 'PENDENTE' && !isUncounted(entry) && !entry.fromPastDay
  );
}

/** A entrada soma na carga do dia do técnico. */
export function countsForTechnician(entry: LedgerEntryView, status: DayStatus) {
  if (isUncounted(entry)) return false;
  if (status === 'PLANEJAMENTO') return entry.outcome === 'PENDENTE' || entry.validated;
  return status === 'ATUANDO' && entry.validated;
}

export function summarizeLedger(ledger: TechnicianDayLedger, showOptional: boolean): DayLedgerSummary {
  const summary: DayLedgerSummary = {
    total: 0,
    atStart: 0,
    done: 0,
    notDone: 0,
    positioned: 0,
    transferred: 0,
    rescheduled: 0,
    finishedByOther: 0,
    pending: 0,
    validating: 0,
    waiting: 0,
    enteredWaiting: 0,
    overdue: 0,
    load: { field: 0, delivery: 0, pickup: 0, door: 0, corrective: 0 },
    provisional: { field: 0, delivery: 0, pickup: 0, door: 0, corrective: 0 },
  };
  for (const entry of ledger.entries) {
    // Retirada/liberação de porta seguem nos quadros RETIRADA e LIB. PORTA
    // mesmo com as opcionais ocultas (igual ao resto do quadro); o resto das
    // opcionais some de tudo.
    const kind = classifyLoad(entry.type);
    const hidden = !showOptional && entry.category === 'OPTIONAL';
    if (hidden && kind !== 'PICKUP' && kind !== 'DOOR') continue;
    if (entry.enteredWaiting) {
      summary.enteredWaiting++;
      continue;
    }
    if (entry.overdue) {
      if (entry.outcome === 'PENDENTE') summary.overdue++;
      continue;
    }
    const open = entry.outcome === 'PENDENTE';
    if (!countsForTechnician(entry, ledger.status)) {
      if (open && ledger.status === 'ATUANDO') summary.validating++;
      else if (open) summary.waiting++;
      if (isProvisionalEntry(entry, ledger.status)) {
        const target = summary.provisional;
        if (kind === 'PICKUP') target.pickup++;
        else if (kind === 'DOOR') target.door++;
        else if (kind === 'DELIVERY') target.delivery++;
        else if (kind === 'CORRECTIVE') target.corrective++;
        else target.field++;
      }
      continue;
    }
    if (kind === 'PICKUP') summary.load.pickup++;
    else if (kind === 'DOOR') summary.load.door++;
    else if (kind === 'DELIVERY') summary.load.delivery++;
    else if (kind === 'CORRECTIVE') summary.load.corrective++;
    else summary.load.field++;
    if (hidden) continue;
    summary.total++;
    if (entry.atStart) summary.atStart++;
    if (entry.outcome === 'REALIZADA') summary.done++;
    else if (entry.outcome === 'NAO_REALIZADA') summary.notDone++;
    else if (entry.outcome === 'POSICIONADA') summary.positioned++;
    else if (entry.outcome === 'TRANSFERIDA') summary.transferred++;
    else if (entry.outcome === 'REAGENDADA') summary.rescheduled++;
    else if (entry.outcome === 'FINALIZADA_OUTRO') summary.finishedByOther++;
    else if (open) summary.pending++;
  }
  return summary;
}

export type { LoadListView };

/* As OS que somam no quadro clicado (mesma regra de summarizeLedger, então a
   lista bate com o número do quadro), ou as dos chips Pendentes, Finalizadas
   (realizadas + não realizadas) e Transferidas. */
export function entriesForView(
  ledger: TechnicianDayLedger,
  showOptional: boolean,
  view: LoadListView
): LedgerEntryView[] {
  return ledger.entries.filter((entry) => {
    const kind = classifyLoad(entry.type);
    const hidden = !showOptional && entry.category === 'OPTIONAL';
    if (hidden && kind !== 'PICKUP' && kind !== 'DOOR') return false;
    if (isUncounted(entry)) return false;
    if (!countsForTechnician(entry, ledger.status)) {
      // Sem confirmação: os quadros do card mostram a prévia; a lista acompanha.
      const kindView = view !== 'PENDING' && view !== 'DONE' && view !== 'TRANSFERRED';
      return kindView && kind === view && isProvisionalEntry(entry, ledger.status);
    }
    if (view === 'PENDING') return !hidden && entry.outcome === 'PENDENTE';
    if (view === 'DONE') return !hidden && (entry.outcome === 'REALIZADA' || entry.outcome === 'NAO_REALIZADA');
    if (view === 'TRANSFERRED') return !hidden && entry.outcome === 'TRANSFERIDA';
    return kind === view;
  });
}

export const OUTCOME_LABELS: Record<LedgerOutcome, string> = {
  REALIZADA: 'Realizada',
  NAO_REALIZADA: 'Não realizada',
  POSICIONADA: 'Posicionada',
  TRANSFERIDA: 'Transferida',
  REAGENDADA: 'Reagendada',
  FINALIZADA_OUTRO: 'Finalizada por outro',
  REMOVIDA: 'Saiu do Hubsoft',
  TIRADA: 'Tirada da carga',
  PENDENTE: 'Pendente',
};

/* ---------- Montagem (sem banco: recebe as linhas) ---------- */

export interface LedgerRow {
  technicianHubsoftId: number;
  orderId: number;
  dateKey: string;
  orderNumber: string;
  typeDescription: string | null;
  clientName: string | null;
  cityName: string | null;
  enteredAt: Date;
  enteredStage: string;
  lastStage: string;
  actedAt: Date | null;
  positionedAt: Date | null;
  finishedAt: Date | null;
  closureReason: string | null;
  leftAt: Date | null;
  exitKind: string | null;
  exitTo: string | null;
  /** Dia agendado da OS no Hubsoft agora (vem de hubsoft_orders). */
  scheduledDateKey?: string | null;
  /** Já estava na carga dele num dia anterior e não saiu: a sincronização só a passou para este dia. */
  carried?: boolean;
}

/* OS que ficou pendente de um dia anterior e a sincronização passou para a
   carga dele neste dia. Só conta se ele trabalhar nela no dia (em execução ou
   realizada). Senão é "atrasada": aparece, mas não é carga dele no dia, nem
   quando a regional reagenda ou transfere depois.
   Só Field/Delivery: retirada, liberação de porta e corretiva que estão com
   ele contam sempre nos campos do card, venham de que dia vierem. */
export function isCarriedOverdue(
  row: Pick<
    LedgerRow,
    'dateKey' | 'carried' | 'lastStage' | 'finishedAt' | 'closureReason' | 'leftAt' | 'scheduledDateKey' | 'typeDescription'
  >,
  selectedDate: string
) {
  if (row.dateKey !== selectedDate || !row.carried) return false;
  if (!isFieldOrDelivery(row.typeDescription)) return false;
  // Ainda com ele e a regional pôs para este dia: agora é carga do dia.
  if (!row.leftAt && !row.finishedAt && row.scheduledDateKey && row.scheduledDateKey >= selectedDate) return false;
  const worked =
    row.lastStage === 'EM_EXECUCAO' ||
    (row.finishedAt !== null && row.finishedAt >= brtTime(selectedDate, '00:00') && !isNotDoneClosure(row.closureReason));
  return !worked;
}

/** Horário de Brasília (UTC-3, sem horário de verão) de um dia. */
export function brtTime(dateKey: string, time: string) {
  return new Date(`${dateKey}T${time}:00-03:00`);
}

function formatShortDate(dateKey: string) {
  const [, month, day] = dateKey.split('-');
  return `${day}/${month}`;
}

export function toEntryView(
  row: LedgerRow,
  selectedDate: string,
  now: Date,
  nameByHubsoftId: Map<number, string>
): LedgerEntryView {
  const dayStart = brtTime(selectedDate, DAY_START_TIME);
  const enteredWaiting = row.enteredStage === 'REAGENDADA';
  const atStart = row.enteredAt <= dayStart && (!row.leftAt || row.leftAt > dayStart);
  const end = row.leftAt ?? now;
  const from = row.enteredAt > dayStart ? row.enteredAt : dayStart;
  const validated = atStart || Boolean(row.actedAt) || end.getTime() - from.getTime() >= VALIDATION_MS;

  let outcome: LedgerOutcome = 'PENDENTE';
  let outcomeAt: Date | null = null;
  let exitLabel: string | null = null;
  if (row.finishedAt) {
    outcome = isNotDoneClosure(row.closureReason) ? 'NAO_REALIZADA' : 'REALIZADA';
    outcomeAt = row.finishedAt;
  } else if (row.positionedAt && !enteredWaiting) {
    outcome = 'POSICIONADA';
    outcomeAt = row.positionedAt;
  } else if (row.leftAt) {
    outcome = (row.exitKind as LedgerOutcome | null) ?? 'REMOVIDA';
    outcomeAt = row.leftAt;
  }
  if (row.leftAt && row.exitTo) {
    exitLabel =
      row.exitKind === 'REAGENDADA'
        ? `para ${formatShortDate(row.exitTo)}`
        : row.exitTo
            .split(',')
            .map((id) => nameByHubsoftId.get(Number(id)) ?? `técnico ${id}`)
            .join(' e ');
  }

  return {
    orderId: row.orderId,
    number: row.orderNumber,
    type: row.typeDescription,
    category: classifyOrderType(row.typeDescription),
    clientName: row.clientName,
    cityName: row.cityName,
    enteredAt: row.enteredAt.toISOString(),
    outcome,
    stage: row.lastStage,
    outcomeAt: outcomeAt ? outcomeAt.toISOString() : null,
    exitLabel,
    atStart,
    validated,
    enteredWaiting,
    overdue: isCarriedOverdue(row, selectedDate),
    scheduledDay: row.scheduledDateKey ?? null,
    fromPastDay: Boolean(row.scheduledDateKey && row.scheduledDateKey < selectedDate),
    closureReason: row.closureReason,
  };
}

/* Situação do técnico no dia. `activeOnDay`: mexeu em alguma OS no dia. */
export function resolveDayStatus(input: {
  selectedDate: string;
  todayDate: string;
  now: Date;
  onLeave: boolean;
  pinnedInCity: boolean;
  activeOnDay: boolean;
  entries: LedgerEntryView[];
  rows: LedgerRow[];
}): { status: DayStatus; alert: 'AMBER' | 'RED' | null } {
  const { selectedDate, todayDate, now, entries } = input;
  const openEntries = entries.filter((entry) => entry.outcome === 'PENDENTE' && !isUncounted(entry));
  const hasOpen = openEntries.length > 0;
  const isToday = selectedDate === todayDate;
  const alertNow = !isToday
    ? null
    : now >= brtTime(selectedDate, RED_ALERT_TIME)
      ? ('RED' as const)
      : now >= brtTime(selectedDate, PARK_AFTER_TIME)
        ? ('AMBER' as const)
        : null;

  if (input.onLeave) return { status: 'AUSENTE', alert: hasOpen ? alertNow ?? 'AMBER' : null };
  if (selectedDate > todayDate) {
    // Dia futuro: vale a carga montada; sem OS e sem o supervisor ter posto
    // numa cidade, fica em "Sem OS na carga".
    return { status: input.pinnedInCity || hasOpen ? 'PLANEJAMENTO' : 'SEM_OS', alert: null };
  }

  if (input.pinnedInCity) {
    // Fixado, mas tudo o que tinha foi transferido há um tempo: sem OS.
    const left = input.rows.filter((row) => row.leftAt && row.exitKind === 'TRANSFERIDA');
    const emptied =
      !hasOpen &&
      !input.activeOnDay &&
      left.length > 0 &&
      now.getTime() - Math.max(...left.map((row) => (row.leftAt as Date).getTime())) >= EMPTIED_RELEASE_MS;
    return { status: emptied ? 'SEM_OS' : 'ATUANDO', alert: null };
  }
  if (input.activeOnDay) return { status: 'ATUANDO', alert: null };
  if (!hasOpen) return { status: 'SEM_OS', alert: null };
  if (isToday && now < brtTime(selectedDate, PARK_AFTER_TIME)) return { status: 'AGUARDANDO_CONFIRMACAO', alert: null };
  return { status: 'SEM_CONFIRMACAO', alert: alertNow };
}

/* OS ainda na carga (pendentes, sem contar as que entraram aguardando), por
   tipo. Some sozinha quando a OS sai da carga ou é finalizada: serve para ver
   de relance se é Field/Delivery (preocupa) ou só Retirada/Lib. porta. */
export const OPEN_LOAD_KINDS: { kind: LoadKind; label: string; main: boolean }[] = [
  { kind: 'FIELD', label: 'Field', main: true },
  { kind: 'DELIVERY', label: 'Delivery', main: true },
  { kind: 'CORRECTIVE', label: 'Corretiva', main: true },
  { kind: 'PICKUP', label: 'Retirada', main: false },
  { kind: 'DOOR', label: 'Lib. porta', main: false },
];

export function openLoadByKind(entries: LedgerEntryView[]): Record<LoadKind, number> {
  const counts: Record<LoadKind, number> = { FIELD: 0, DELIVERY: 0, PICKUP: 0, DOOR: 0, CORRECTIVE: 0 };
  const seen = new Set<number>();
  for (const entry of entries) {
    if (entry.outcome !== 'PENDENTE' || isUncounted(entry) || seen.has(entry.orderId)) continue;
    seen.add(entry.orderId);
    counts[classifyLoad(entry.type)]++;
  }
  return counts;
}

export function describeOpenLoad(counts: Record<LoadKind, number>) {
  return OPEN_LOAD_KINDS.filter(({ kind }) => counts[kind] > 0)
    .map(({ kind, label }) => `${counts[kind]} ${label}`)
    .join(' · ');
}
