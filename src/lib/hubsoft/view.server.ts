import type { HubsoftOrder, Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { getRegionalUf } from '@/lib/regional';
import type { RegionalScope } from '@/lib/access';
import {
  classifyOrderType,
  countOrders,
  sortOrders,
  type HubsoftOrderView,
} from '@/lib/hubsoft/stages';

export type OrderRow = Pick<
  HubsoftOrder,
  | 'id' | 'number' | 'stage' | 'typeDescription' | 'clientCode' | 'clientName' | 'address'
  | 'cityName' | 'uf' | 'reference' | 'shift' | 'scheduledAt' | 'startedAt' | 'finishedAt'
  | 'closureReason' | 'latitude' | 'longitude' | 'technicianHubsoftIds' | 'assignedHubsoftIds' | 'regional'
>;

const ORDER_SELECT = {
  id: true, number: true, stage: true, typeDescription: true, clientCode: true, clientName: true,
  address: true, cityName: true, uf: true, reference: true, shift: true, scheduledAt: true,
  startedAt: true, finishedAt: true, closureReason: true, latitude: true, longitude: true,
  technicianHubsoftIds: true, assignedHubsoftIds: true, regional: true,
} satisfies Prisma.HubsoftOrderSelect;

export function toOrderView(order: OrderRow): HubsoftOrderView {
  const iso = (date: Date | null) => (date ? date.toISOString() : null);
  const mapsQuery =
    order.latitude !== null && order.longitude !== null
      ? `${order.latitude},${order.longitude}`
      : order.address
        ? [order.address, order.uf === 'DF' ? 'Brasília/DF' : null].filter(Boolean).join(', ')
        : null;

  return {
    id: order.id,
    number: order.number,
    stage: order.stage,
    type: order.typeDescription,
    clientCode: order.clientCode,
    clientName: order.clientName,
    address: order.address,
    cityName: order.cityName,
    reference: order.reference,
    shift: order.shift,
    scheduledAt: iso(order.scheduledAt),
    startedAt: iso(order.startedAt),
    finishedAt: iso(order.finishedAt),
    closureReason: order.closureReason,
    mapsQuery,
    fromLastTechnician: order.technicianHubsoftIds.length === 0 && order.assignedHubsoftIds.length > 0,
    category: classifyOrderType(order.typeDescription),
  };
}

/* OS do dia do quadro (mesma regra de orderBelongsToDate, em SQL). */
export async function loadHubsoftOrdersForDate(selectedDate: string, todayDate: string, scope: RegionalScope) {
  const openWhere: Prisma.HubsoftOrderWhereInput =
    selectedDate === todayDate
      ? { OR: [{ scheduledDateKey: { lte: todayDate } }, { scheduledDateKey: null }] }
      : { scheduledDateKey: selectedDate };

  const scopeWhere: Prisma.HubsoftOrderWhereInput =
    scope === 'ALL'
      ? {}
      : {
          OR: [
            { regional: { in: scope } },
            // OS sem técnico não têm regional: entram pela UF da regional.
            {
              regional: null,
              uf: { in: scope.map(getRegionalUf).filter((uf): uf is string => Boolean(uf)) },
            },
          ],
        };

  return prisma.hubsoftOrder.findMany({
    where: {
      AND: [
        {
          OR: [
            { status: 'finalizado', finishedDateKey: selectedDate },
            { status: { in: ['pendente', 'aguardando_agendamento'] }, ...openWhere },
          ],
        },
        scopeWhere,
      ],
    },
    select: ORDER_SELECT,
  });
}

/** Agrupa por técnico (id do Hubsoft) e separa a fila de OS sem técnico. */
export function groupOrdersByTechnician(orders: OrderRow[]) {
  const byTechnician = new Map<number, HubsoftOrderView[]>();
  const unassigned: Array<HubsoftOrderView & { uf: string | null }> = [];

  for (const order of orders) {
    const view = toOrderView(order);
    if (order.assignedHubsoftIds.length === 0) {
      if (order.stage !== 'FINALIZADA') unassigned.push({ ...view, uf: order.uf });
      continue;
    }
    for (const hubsoftId of order.assignedHubsoftIds) {
      const list = byTechnician.get(hubsoftId) ?? [];
      list.push(view);
      byTechnician.set(hubsoftId, list);
    }
  }

  return { byTechnician, unassigned };
}

/* Aplica as OS tiradas da carga pelo supervisor: saem da lista do técnico e,
   se ainda não foram finalizadas, entram na fila "OS sem técnico" com a
   indicação de quem tirou e de quem. */
export function applyLoadRemovals(
  byTechnician: Map<number, HubsoftOrderView[]>,
  unassigned: Array<HubsoftOrderView & { uf: string | null }>,
  orders: OrderRow[],
  removals: Array<{ orderId: number; technicianHubsoftId: number; removedByName: string }>,
  nameByHubsoftId: Map<number, string>
) {
  if (removals.length === 0) return;
  const ufByOrder = new Map(orders.map((order) => [order.id, order.uf]));
  const removedFrom = new Map<number, { ids: number[]; by: string }>();

  for (const removal of removals) {
    const list = byTechnician.get(removal.technicianHubsoftId);
    if (!list) continue;
    const index = list.findIndex((order) => order.id === removal.orderId);
    if (index === -1) continue;
    list.splice(index, 1);
    const entry = removedFrom.get(removal.orderId) ?? { ids: [], by: removal.removedByName };
    entry.ids.push(removal.technicianHubsoftId);
    removedFrom.set(removal.orderId, entry);
  }

  for (const [orderId, entry] of removedFrom) {
    const row = orders.find((order) => order.id === orderId);
    if (!row || row.stage === 'FINALIZADA') continue;
    unassigned.push({
      ...toOrderView(row),
      uf: ufByOrder.get(orderId) ?? null,
      removedFrom: {
        technicianHubsoftIds: entry.ids,
        names: entry.ids.map((id) => nameByHubsoftId.get(id) ?? `técnico ${id}`),
        by: entry.by,
      },
    });
  }
}

/* OS que saíram do dia do quadro (o Hubsoft trocou a data): entram na lista
   de cada técnico que estava com elas como "Reagendada", com a nova data.
   Não contam na carga do dia. */
export async function addRescheduledFromDate(
  byTechnician: Map<number, HubsoftOrderView[]>,
  selectedDate: string,
  hubsoftIds: number[]
) {
  if (hubsoftIds.length === 0) return;
  const records = await prisma.hubsoftReschedule.findMany({
    where: { dateKey: selectedDate, technicianHubsoftIds: { hasSome: hubsoftIds } },
    select: { orderId: true, toDateKey: true, technicianHubsoftIds: true },
  });
  if (records.length === 0) return;
  const rows = await prisma.hubsoftOrder.findMany({
    where: { id: { in: records.map((record) => record.orderId) } },
    select: ORDER_SELECT,
  });
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const wanted = new Set(hubsoftIds);

  for (const record of records) {
    const row = rowById.get(record.orderId);
    if (!row) continue;
    const view: HubsoftOrderView = { ...toOrderView(row), stage: 'REAGENDADA', rescheduledTo: record.toDateKey };
    for (const hubsoftId of record.technicianHubsoftIds) {
      if (!wanted.has(hubsoftId)) continue;
      const list = byTechnician.get(hubsoftId) ?? [];
      if (list.some((order) => order.id === row.id)) continue;
      list.push(view);
      byTechnician.set(hubsoftId, list);
    }
  }
}

/* OS pendentes que passaram do técnico para outro no dia do quadro: ficam na
   lista de quem saiu, marcadas como transferidas (não contam na carga dele). */
export async function addTransfersForDate(
  byTechnician: Map<number, HubsoftOrderView[]>,
  selectedDate: string,
  hubsoftIds: number[],
  nameByHubsoftId: Map<number, string>
) {
  if (hubsoftIds.length === 0) return;
  const records = await prisma.hubsoftTransfer.findMany({
    where: { dateKey: selectedDate, fromHubsoftId: { in: hubsoftIds } },
    select: { orderId: true, fromHubsoftId: true, toHubsoftIds: true },
    orderBy: { createdAt: 'asc' },
  });
  if (records.length === 0) return;
  const rows = await prisma.hubsoftOrder.findMany({
    where: { id: { in: Array.from(new Set(records.map((record) => record.orderId))) } },
    select: ORDER_SELECT,
  });
  const rowById = new Map(rows.map((row) => [row.id, row]));

  for (const record of records) {
    const row = rowById.get(record.orderId);
    if (!row) continue;
    const list = byTechnician.get(record.fromHubsoftId) ?? [];
    // Voltou para ele (ou já está na lista): não marca como transferida.
    if (list.some((order) => order.id === row.id)) continue;
    const holders = row.assignedHubsoftIds.length > 0 ? row.assignedHubsoftIds : record.toHubsoftIds;
    list.push({
      ...toOrderView(row),
      transferredTo: holders.map((id) => nameByHubsoftId.get(id) ?? `técnico ${id}`),
    });
    byTechnician.set(record.fromHubsoftId, list);
  }
}

export function buildTechnicianHubsoft(orders: HubsoftOrderView[] | undefined) {
  const list = sortOrders(orders ?? []);
  return { orders: list, counts: countOrders(list) };
}
