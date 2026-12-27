import { classifyLoad, type LoadKind } from '@/lib/hubsoft/stages';

/* Área técnica da regional ("AREA TÉCNICA REGIONAL DF02" no Hubsoft): não é
   técnico, é a carga da regional. A coluna dela mostra o que está com ela
   agora (dinâmico, sem registro do dia): transferiu ou tirou, o número cai. */

export const DESK_KINDS: { kind: LoadKind; label: string }[] = [
  { kind: 'FIELD', label: 'Field' },
  { kind: 'DELIVERY', label: 'Delivery' },
  { kind: 'CORRECTIVE', label: 'Corretiva' },
  { kind: 'PICKUP', label: 'Retirada' },
  { kind: 'DOOR', label: 'Lib. porta' },
];

export type DeskStatus = 'PENDING' | 'WAITING';

/** OS encerradas (finalizadas) com a área técnica no dia do quadro: inviabilidade, cliente cancelou… */
export interface DeskClosed {
  date: string;
  total: number;
  byReason: { reason: string; count: number }[];
}

export interface RegionalDeskSummary {
  regional: string;
  name: string;
  total: number;
  byKind: Record<LoadKind, Record<DeskStatus, number>>;
  closed: DeskClosed;
}

export const NO_REASON = 'Sem motivo informado';

export function summarizeClosed(date: string, orders: Array<{ closureReason: string | null }>): DeskClosed {
  const counts = new Map<string, number>();
  for (const order of orders) {
    const reason = order.closureReason?.trim() || NO_REASON;
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  const byReason = Array.from(counts, ([reason, count]) => ({ reason, count })).sort(
    (a, b) => b.count - a.count || a.reason.localeCompare(b.reason)
  );
  return { date, total: orders.length, byReason };
}

export function deskStatusOf(status: string): DeskStatus {
  return status === 'aguardando_agendamento' ? 'WAITING' : 'PENDING';
}

export function emptyDeskCounts(): RegionalDeskSummary['byKind'] {
  const counts = {} as RegionalDeskSummary['byKind'];
  for (const { kind } of DESK_KINDS) counts[kind] = { PENDING: 0, WAITING: 0 };
  return counts;
}

export function summarizeDesk(
  regional: string,
  name: string,
  orders: Array<{ typeDescription: string | null; status: string }>,
  closed: DeskClosed
): RegionalDeskSummary {
  const byKind = emptyDeskCounts();
  for (const order of orders) byKind[classifyLoad(order.typeDescription)][deskStatusOf(order.status)]++;
  return { regional, name, total: orders.length, byKind, closed };
}
