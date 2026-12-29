/* Situações das OS do Hubsoft no ISP: rótulos, cores e regras de data.
   Sem Prisma: usado no servidor e no cliente. */

export type HubsoftStageKey =
  | 'EM_EXECUCAO'
  | 'RESERVADA'
  | 'NAO_EXECUTADA'
  | 'REAGENDADA'
  | 'FINALIZADA';

export const ACTIVE_STAGES: HubsoftStageKey[] = ['EM_EXECUCAO', 'RESERVADA', 'NAO_EXECUTADA'];

export const STAGE_LABELS: Record<HubsoftStageKey, string> = {
  EM_EXECUCAO: 'Em execução',
  RESERVADA: 'Reservada',
  NAO_EXECUTADA: 'Pendente',
  REAGENDADA: 'Reagendada (Aguard. Agendamento)',
  FINALIZADA: 'Finalizada',
};

export const STAGE_SHORT_LABELS: Record<HubsoftStageKey, string> = {
  EM_EXECUCAO: 'Execução',
  RESERVADA: 'Reservada',
  NAO_EXECUTADA: 'Pendente',
  REAGENDADA: 'Reagendada',
  FINALIZADA: 'Finalizada',
};

/* Classes Tailwind por situação (tokens de globals.css). */
export const STAGE_TONES: Record<HubsoftStageKey, { text: string; dot: string; badge: string }> = {
  EM_EXECUCAO: {
    text: 'text-os-field',
    dot: 'bg-os-field',
    badge: 'border-os-field/40 bg-os-field/10 text-os-field',
  },
  RESERVADA: {
    text: 'text-warn',
    dot: 'bg-warn',
    badge: 'border-warn/40 bg-warn/10 text-warn',
  },
  NAO_EXECUTADA: {
    text: 'text-ink-muted',
    dot: 'bg-ink-subtle',
    badge: 'border-line-strong bg-surface-raised text-ink-muted',
  },
  REAGENDADA: {
    text: 'text-absent',
    dot: 'bg-absent',
    badge: 'border-absent/40 bg-absent/10 text-absent',
  },
  FINALIZADA: {
    text: 'text-ok',
    dot: 'bg-ok',
    badge: 'border-ok/40 bg-ok/10 text-ok',
  },
};

/** OS em execução há mais que isso ganha alerta no card. */
export const LONG_EXECUTION_MS = 2.5 * 60 * 60 * 1000;

/** O que vai para o navegador de cada OS: só o necessário para card e detalhes. */
export interface HubsoftOrderView {
  id: number;
  number: string;
  stage: HubsoftStageKey;
  type: string | null;
  clientCode: string | null;
  clientName: string | null;
  address: string | null;
  cityName: string | null;
  reference: string | null;
  shift: string | null;
  scheduledAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  closureReason: string | null;
  mapsQuery: string | null;
  /** Sem técnico no Hubsoft agora: conta para o último que esteve com ela. */
  fromLastTechnician: boolean;
  /** FIELD, DELIVERY ou OPTIONAL (retiradas/entregas/rede neutra/lacre). */
  category: OrderCategory;
  /** Reagendada a partir do dia do quadro: nova data (YYYY-MM-DD) ou null (sem data). */
  rescheduledTo?: string | null;
  /** Passou deste técnico para outro (nomes de quem ficou com ela). */
  transferredTo?: string[] | null;
  /** Quando passou para o outro técnico (ISO). */
  transferredAt?: string | null;
  /** Acabou de chegar por transferência: ainda conta para quem estava com ela. */
  incomingTransfer?: boolean;
  /** Dia programado (YYYY-MM-DD). */
  scheduledDay?: string | null;
  /* Se a OS soma na carga do dia deste técnico (regras em view.server:
     applyDayLoadRules). Sem o campo, vale a regra antiga (reagendada não soma). */
  countsInLoad?: boolean;
  /** OS que o supervisor tirou da carga do técnico (vai para a fila sem técnico). */
  removedFrom?: { technicianHubsoftIds: number[]; names: string[]; by: string } | null;
}

/* ---------- Tipo de OS → FIELD / DELIVERY ----------
   DELIVERY: toda instalação e mudança de endereço (menos as de INFRA).
   OPTIONAL: retirada/entrega de equipamento, retirada compulsória/antecipada,
   retirada B2B, tudo de rede neutra, remoção de lacre e liberação de porta
   (CTO) — o quadro deixa mostrar ou esconder.
   FIELD: todo o resto (suporte, conexão, infra…). */
export type OrderCategory = 'FIELD' | 'DELIVERY' | 'OPTIONAL';

/* Toda instalação (residencial, B2B, PME…) e toda mudança de endereço. As de
   INFRA (ex.: "INFRA - INSTALAÇÃO B2B") e as corretivas ("CORRETIVA
   INSTALAÇÃO") continuam FIELD. */
const DELIVERY_TYPES = ['INSTALACAO', 'MUDANCA DE ENDERECO'];
const isDeliveryKey = (key: string) =>
  !/\bINFRA\b/.test(key) && !key.includes('CORRETIVA') && DELIVERY_TYPES.some((item) => key.includes(item));
const OPTIONAL_TYPES = [
  'RETIRADA DE EQUIPAMENTO',
  'ENTREGA DE EQUIPAMENTO',
  'RETIRADA COMPULSORIA',
  'RETIRADA ANTECIPADA',
  'B2B - RETIRADA',
  'REDE NEUTRA',
  'LACRE',
  'LIBERACAO DE PORTA',
];

function typeKey(type: string) {
  return type
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .toUpperCase();
}

export function classifyOrderType(type: string | null | undefined): OrderCategory {
  if (!type) return 'FIELD';
  const key = typeKey(type);
  if (OPTIONAL_TYPES.some((item) => key.includes(item))) return 'OPTIONAL';
  if (isDeliveryKey(key)) return 'DELIVERY';
  return 'FIELD';
}

/** Esconde as OS opcionais quando o quadro está com elas ocultas. */
export function visibleOrders<T extends Pick<HubsoftOrderView, 'category'>>(orders: T[], showOptional: boolean) {
  return showOptional ? orders : orders.filter((order) => order.category !== 'OPTIONAL');
}

/* Em qual campo do card a OS conta:
   - DELIVERY: toda instalação e mudança de endereço (menos as de INFRA);
   - PICKUP (Retirada): retirada de equipamento, compulsória, antecipada, B2B
     e entrega de equipamento;
   - DOOR (Lib. porta): liberação de porta (CTO), tudo de rede neutra e
     remoção de lacre;
   - CORRECTIVE (Corretiva): todas as corretivas (08.xx);
   - FIELD: o resto. */
export type LoadKind = 'FIELD' | 'DELIVERY' | 'PICKUP' | 'DOOR' | 'CORRECTIVE';

export function classifyLoad(type: string | null | undefined): LoadKind {
  if (!type) return 'FIELD';
  const key = typeKey(type);
  if (key.includes('REDE NEUTRA') || key.includes('LACRE') || key.includes('LIBERACAO DE PORTA')) return 'DOOR';
  if (key.includes('RETIRADA') || key.includes('ENTREGA DE EQUIPAMENTO')) return 'PICKUP';
  if (key.includes('CORRETIVA')) return 'CORRECTIVE';
  if (isDeliveryKey(key)) return 'DELIVERY';
  return 'FIELD';
}

/** Field ou Delivery (sem infra): as únicas que geram aviso de OS atrasada. */
export function isFieldOrDelivery(type: string | null | undefined) {
  if (/\bINFRA\b/i.test(type ?? '')) return false;
  const kind = classifyLoad(type);
  return kind === 'FIELD' || kind === 'DELIVERY';
}

/* Carga do dia nos campos do card: OS em execução, reservadas, pendentes e
   finalizadas no dia. Reagendada espera nova data e não conta.
   Retirada e Lib. porta contam sempre, mesmo com a lista das opcionais
   oculta: a chave do quadro só esconde essas OS da lista. */
export function countDayLoad(
  orders: Array<Pick<HubsoftOrderView, 'stage' | 'category' | 'type' | 'countsInLoad'>>,
  showOptional: boolean
) {
  const load = { field: 0, delivery: 0, pickup: 0, door: 0, corrective: 0 };
  for (const order of orders) {
    if (order.countsInLoad === false) continue;
    if (order.countsInLoad === undefined && order.stage === 'REAGENDADA') continue;
    const kind = classifyLoad(order.type);
    if (kind === 'PICKUP') load.pickup++;
    else if (kind === 'DOOR') load.door++;
    else if (kind === 'DELIVERY') load.delivery++;
    else if (kind === 'CORRECTIVE') load.corrective++;
    else if (order.category !== 'OPTIONAL' || showOptional) load.field++;
  }
  return load;
}

/** O que o card lista ao clicar: as OS de um quadro (FIELD, DELIVERY…), as
    pendentes, as finalizadas ou as transferidas. */
export type LoadListView = LoadKind | 'PENDING' | 'DONE' | 'TRANSFERRED';

/* Sem o registro do dia: as OS que somam no quadro clicado (mesma regra de
   countDayLoad), as pendentes (não executada, reservada, em execução), as
   finalizadas ou as transferidas para outro técnico. */
export function ordersForView<
  T extends Pick<HubsoftOrderView, 'stage' | 'category' | 'type' | 'countsInLoad' | 'transferredTo'>,
>(orders: T[], showOptional: boolean, view: LoadListView): T[] {
  return orders.filter((order) => {
    const shown = order.category !== 'OPTIONAL' || showOptional;
    if (view === 'DONE') return shown && order.stage === 'FINALIZADA';
    if (view === 'TRANSFERRED') return shown && Boolean(order.transferredTo);
    if (view === 'PENDING') {
      return (
        (order.category !== 'OPTIONAL' || showOptional) &&
        (order.stage === 'NAO_EXECUTADA' || order.stage === 'RESERVADA' || order.stage === 'EM_EXECUCAO')
      );
    }
    if (order.countsInLoad === false) return false;
    if (order.countsInLoad === undefined && order.stage === 'REAGENDADA') return false;
    const kind = classifyLoad(order.type);
    if (kind !== view) return false;
    return kind !== 'FIELD' || order.category !== 'OPTIONAL' || showOptional;
  });
}

export interface HubsoftCounts {
  pending: number;
  executing: number;
  reserved: number;
  notStarted: number;
  rescheduled: number;
  /** OS que passaram deste técnico para outro (⇄): registro, só somam nos primeiros minutos. */
  transferred: number;
  finished: number;
  /** Das finalizadas, as fechadas sem o serviço feito (cliente cancelou, não localizado…). */
  notDone: number;
  /** Carga do dia: tudo que soma no dia (pendentes, finalizadas e reagendadas daquele dia). */
  dayTotal: number;
}

export function emptyCounts(): HubsoftCounts {
  return {
    pending: 0,
    executing: 0,
    reserved: 0,
    notStarted: 0,
    rescheduled: 0,
    transferred: 0,
    finished: 0,
    notDone: 0,
    dayTotal: 0,
  };
}

/* Motivos de fechamento que contam como "não realizada": a OS foi finalizada
   sem o serviço ser feito. Inviabilidade e equipamento não retirado contam
   como feitas (o técnico foi ao local). */
const NOT_DONE_CLOSURES = [
  'CLIENTE CANCELOU',
  'CLIENTE NAO LOCALIZADO',
  'ABERTA INDEVIDAMENTE',
  'DESISTENCIA',
  'VENDA INDEVIDA',
  'CONTRATO NAO ASSINADO',
  'SOLICITACAO CANCELADA',
  'NAO REALIZADA',
  'NAO EXECUTADA',
  'CANCELAMENTO',
];

export function isNotDoneClosure(reason: string | null | undefined) {
  if (!reason) return false;
  const normalized = reason.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
  return NOT_DONE_CLOSURES.some((fragment) => normalized.includes(fragment));
}

export function countOrders(
  orders: Array<Pick<HubsoftOrderView, 'stage' | 'transferredTo' | 'incomingTransfer' | 'countsInLoad' | 'closureReason'>>
): HubsoftCounts {
  const counts = emptyCounts();
  for (const order of orders) {
    if (order.transferredTo) counts.transferred++;
    // Transferida há mais de uns minutos (saiu da carga) ou chegando agora (ainda
    // é de quem estava com ela): não entra nos números do técnico.
    if (order.countsInLoad === false && (order.transferredTo || order.incomingTransfer)) continue;
    if (order.countsInLoad ?? order.stage !== 'REAGENDADA') counts.dayTotal++;
    if (order.stage === 'EM_EXECUCAO') counts.executing++;
    else if (order.stage === 'RESERVADA') counts.reserved++;
    else if (order.stage === 'NAO_EXECUTADA') counts.notStarted++;
    else if (order.stage === 'REAGENDADA') counts.rescheduled++;
    else if (order.stage === 'FINALIZADA') {
      counts.finished++;
      if (isNotDoneClosure(order.closureReason)) counts.notDone++;
    }
  }
  counts.pending = counts.executing + counts.reserved + counts.notStarted;
  return counts;
}

/** Junta as OS de vários técnicos (dupla) sem contar a mesma OS duas vezes. */
export function mergeOrders(lists: Array<HubsoftOrderView[] | undefined>) {
  const byId = new Map<number, HubsoftOrderView>();
  for (const list of lists) {
    for (const order of list ?? []) {
      // A mesma OS em quem saiu (⇄) e em quem ficou: vale a cópia que soma na
      // carga agora (nos primeiros minutos, a de quem saiu; depois, a de quem ficou).
      const current = byId.get(order.id);
      if (current) {
        const currentCounts = current.countsInLoad ?? !current.transferredTo;
        const orderCounts = order.countsInLoad ?? !order.transferredTo;
        if (currentCounts && !orderCounts) continue;
        if (currentCounts === orderCounts && !current.transferredTo && order.transferredTo) continue;
      }
      byId.set(order.id, order);
    }
  }
  return Array.from(byId.values());
}

/* Em que dia do quadro uma OS aparece:
   - finalizada: no dia em que terminou;
   - pendente / reagendada: no dia programado; no quadro de HOJE também entram
     as atrasadas (programadas antes e ainda abertas), que seguem sendo carga. */
export function orderBelongsToDate(
  order: { status: string; scheduledDateKey: string | null; finishedDateKey: string | null },
  selectedDate: string,
  todayDate: string
) {
  if (order.status === 'finalizado') return order.finishedDateKey === selectedDate;
  if (!order.scheduledDateKey) return selectedDate === todayDate;
  if (selectedDate === todayDate) return order.scheduledDateKey <= todayDate;
  return order.scheduledDateKey === selectedDate;
}

const STAGE_ORDER: Record<HubsoftStageKey, number> = {
  EM_EXECUCAO: 0,
  RESERVADA: 1,
  NAO_EXECUTADA: 2,
  REAGENDADA: 3,
  FINALIZADA: 4,
};

export function sortOrders<T extends HubsoftOrderView>(orders: T[]): T[] {
  return [...orders].sort(
    (a, b) =>
      STAGE_ORDER[a.stage] - STAGE_ORDER[b.stage] ||
      (a.scheduledAt ?? '').localeCompare(b.scheduledAt ?? '') ||
      a.number.localeCompare(b.number)
  );
}

export type StatusFilter =
  | 'ALL'
  | 'EXECUTING'
  | 'RESERVED'
  | 'NOT_STARTED'
  | 'RESCHEDULED'
  | 'NO_ACTIVE_EXECUTION';

export const STATUS_FILTER_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'ALL', label: 'Todas as situações' },
  { value: 'EXECUTING', label: 'Em Execução' },
  { value: 'RESERVED', label: 'Reservadas' },
  { value: 'NOT_STARTED', label: 'Pendentes (não executadas)' },
  { value: 'RESCHEDULED', label: 'Com Reagendamento (Aguard. Agendamento)' },
  { value: 'NO_ACTIVE_EXECUTION', label: 'Técnicos Sem Execução Ativa' },
];

export function matchesStatusFilter(counts: HubsoftCounts, filter: StatusFilter) {
  switch (filter) {
    case 'EXECUTING':
      return counts.executing > 0;
    case 'RESERVED':
      return counts.reserved > 0;
    case 'NOT_STARTED':
      return counts.notStarted > 0;
    case 'RESCHEDULED':
      return counts.rescheduled > 0;
    case 'NO_ACTIVE_EXECUTION':
      // Tem carga, mas ninguém executando nem reservado: gargalo.
      return counts.pending > 0 && counts.executing === 0 && counts.reserved === 0;
    default:
      return true;
  }
}

/** Gargalo: tem carga pendente, mas nada em execução nem reservado. */
export function isBottleneck(counts: HubsoftCounts) {
  return counts.pending > 0 && counts.executing === 0 && counts.reserved === 0;
}

export function formatDuration(ms: number) {
  const totalMinutes = Math.max(0, Math.floor(ms / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `${hours}h${String(minutes).padStart(2, '0')}` : `${minutes}min`;
}

/* Hora de início: "17:52" se foi hoje, "11/12 17:52" se foi em outro dia
   (uma OS esquecida aberta no Hubsoft não pode parecer iniciada hoje). */
export function formatStartBR(iso: string | null, now = Date.now()) {
  if (!iso) return null;
  const dateKey = (value: Date) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(value);
  const started = new Date(iso);
  const time = formatTimeBR(iso);
  if (dateKey(started) === dateKey(new Date(now))) return time;
  const day = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
  }).format(started);
  return `${day} ${time}`;
}

export function formatTimeBR(iso: string | null) {
  if (!iso) return null;
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}
