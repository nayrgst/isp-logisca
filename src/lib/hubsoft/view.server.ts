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
  | 'scheduledDateKey'
>;

export const ORDER_SELECT = {
  id: true, number: true, stage: true, typeDescription: true, clientCode: true, clientName: true,
  address: true, cityName: true, uf: true, reference: true, shift: true, scheduledAt: true,
  startedAt: true, finishedAt: true, closureReason: true, latitude: true, longitude: true,
  technicianHubsoftIds: true, assignedHubsoftIds: true, regional: true, scheduledDateKey: true,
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
    scheduledDay: order.scheduledDateKey,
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

/** Minutos depois da transferência em que a OS passa de vez para quem recebeu. */
export const TRANSFER_SETTLE_MS = 20 * 60 * 1000;
/** Técnico fixado numa cidade que ficou sem OS por transferência: depois disso vai para "Sem OS na carga". */
export const EMPTIED_RELEASE_MS = 2 * 60 * 60 * 1000;

/* OS que passaram do técnico para outro no dia do quadro. Quem saiu continua
   vendo a OS com ⇄ (registro de que ela esteve com ele); ela só sai da carga
   dele depois de TRANSFER_SETTLE_MS. Quem recebeu só passa a contá-la depois
   disso (incomingTransfer até lá). */
export async function addTransfersForDate(
  byTechnician: Map<number, HubsoftOrderView[]>,
  selectedDate: string,
  hubsoftIds: number[],
  nameByHubsoftId: Map<number, string>,
  now: Date = new Date()
) {
  if (hubsoftIds.length === 0) return;
  const records = await prisma.hubsoftTransfer.findMany({
    where: {
      dateKey: selectedDate,
      OR: [
        { fromHubsoftId: { in: hubsoftIds } },
        { toHubsoftIds: { hasSome: hubsoftIds }, createdAt: { gte: new Date(now.getTime() - TRANSFER_SETTLE_MS) } },
      ],
    },
    select: { orderId: true, fromHubsoftId: true, toHubsoftIds: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  if (records.length === 0) return;
  const rows = await prisma.hubsoftOrder.findMany({
    where: { id: { in: Array.from(new Set(records.map((record) => record.orderId))) } },
    select: ORDER_SELECT,
  });
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const wanted = new Set(hubsoftIds);

  // A última transferência de cada OS por quem saiu (a OS pode ter passado
  // por vários técnicos).
  const lastOut = new Map<string, (typeof records)[number]>();
  for (const record of records) lastOut.set(`${record.orderId}:${record.fromHubsoftId}`, record);

  for (const record of lastOut.values()) {
    if (!wanted.has(record.fromHubsoftId)) continue;
    const row = rowById.get(record.orderId);
    if (!row) continue;
    const list = byTechnician.get(record.fromHubsoftId) ?? [];
    // Voltou para ele (ou já está na lista): não marca como transferida.
    if (list.some((order) => order.id === row.id)) continue;
    const holders = row.assignedHubsoftIds.length > 0 ? row.assignedHubsoftIds : record.toHubsoftIds;
    list.push({
      ...toOrderView(row),
      transferredTo: holders.map((id) => nameByHubsoftId.get(id) ?? `técnico ${id}`),
      transferredAt: record.createdAt.toISOString(),
    });
    byTechnician.set(record.fromHubsoftId, list);
  }

  // Chegou há poucos minutos: ainda não soma para quem recebeu.
  for (const record of records) {
    if (now.getTime() - record.createdAt.getTime() >= TRANSFER_SETTLE_MS) continue;
    for (const receiver of record.toHubsoftIds) {
      const list = byTechnician.get(receiver);
      if (!list) continue;
      const index = list.findIndex((order) => order.id === record.orderId && !order.transferredTo);
      if (index >= 0) list[index] = { ...list[index], incomingTransfer: true };
    }
  }
}

/* Carga do dia de cada técnico: o que soma em FIELD/DELIVERY/… e nos números
   do card. O que o técnico fez com a OS no dia continua contando (finalizada,
   não realizada, reagendada por ele); só a transferência tira a OS da carga,
   e só depois de TRANSFER_SETTLE_MS. Reagendada de outro dia que ainda aparece
   no quadro de hoje (atrasada) não soma. Cada técnico recebe cópias, porque a
   mesma OS pode estar em várias listas com regras diferentes. */
export function applyDayLoadRules(
  byTechnician: Map<number, HubsoftOrderView[]>,
  selectedDate: string,
  now: Date = new Date()
) {
  for (const [hubsoftId, list] of byTechnician) {
    byTechnician.set(
      hubsoftId,
      list.map((order) => {
        let countsInLoad = true;
        if (order.transferredTo) {
          const at = order.transferredAt ? new Date(order.transferredAt).getTime() : 0;
          countsInLoad = now.getTime() - at < TRANSFER_SETTLE_MS;
        } else if (order.incomingTransfer) {
          countsInLoad = false;
        } else if (order.stage === 'REAGENDADA') {
          countsInLoad = order.rescheduledTo !== undefined || order.scheduledDay === selectedDate;
        }
        return { ...order, countsInLoad };
      })
    );
  }
}

/* Técnico que ficou sem nada na carga porque as OS foram transferidas, há
   pelo menos EMPTIED_RELEASE_MS: mesmo fixado numa cidade pelo supervisor,
   vai para "Sem OS na carga". */
export function wasEmptiedByTransfers(orders: HubsoftOrderView[] | undefined, now: Date = new Date()) {
  if (!orders || orders.length === 0) return false;
  if (orders.some((order) => order.countsInLoad !== false)) return false;
  const times = orders
    .filter((order) => order.transferredTo && order.transferredAt)
    .map((order) => new Date(order.transferredAt as string).getTime());
  if (times.length === 0) return false;
  return now.getTime() - Math.max(...times) >= EMPTIED_RELEASE_MS;
}

export function buildTechnicianHubsoft(orders: HubsoftOrderView[] | undefined) {
  const list = sortOrders(orders ?? []);
  return { orders: list, counts: countOrders(list) };
}
