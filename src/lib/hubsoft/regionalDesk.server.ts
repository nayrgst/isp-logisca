import { prisma } from '@/lib/prisma';
import { isRegionalDesk } from '@/lib/hubsoft/report';
import { summarizeClosed, summarizeDesk, type RegionalDeskSummary } from '@/lib/hubsoft/regionalDesk';
import { ORDER_SELECT, toOrderView } from '@/lib/hubsoft/view.server';
import { sortOrders, type HubsoftOrderView } from '@/lib/hubsoft/stages';

type DeskTechnician = { name: string; regional: string; hubsoftId: number | null };

/* OS abertas que estão agora com a área técnica (sem as tiradas da carga). */
async function openDeskOrders<T extends object>(hubsoftIds: number[], select: T) {
  if (hubsoftIds.length === 0) return [];
  const [orders, removals] = await Promise.all([
    prisma.hubsoftOrder.findMany({
      where: { technicianHubsoftIds: { hasSome: hubsoftIds }, status: { not: 'finalizado' } },
      select: { ...select, id: true, technicianHubsoftIds: true },
    }),
    prisma.hubsoftLoadRemoval.findMany({
      where: { technicianHubsoftId: { in: hubsoftIds } },
      select: { orderId: true, technicianHubsoftId: true },
    }),
  ]);
  const removed = new Set(removals.map((removal) => `${removal.orderId}|${removal.technicianHubsoftId}`));
  return orders.filter((order) => {
    const row = order as unknown as { id: number; technicianHubsoftIds: number[] };
    const holders = row.technicianHubsoftIds.filter((id) => hubsoftIds.includes(id));
    return holders.some((id) => !removed.has(`${row.id}|${id}`));
  });
}

/* OS encerradas no dia que estavam com a área técnica (o Hubsoft guarda o
   técnico da OS finalizada; sem ele, o último que esteve com ela). */
async function closedDeskOrders<T extends object>(hubsoftIds: number[], date: string, select: T) {
  if (hubsoftIds.length === 0) return [];
  return prisma.hubsoftOrder.findMany({
    where: {
      status: 'finalizado',
      finishedDateKey: date,
      OR: [
        { technicianHubsoftIds: { hasSome: hubsoftIds } },
        { assignedHubsoftIds: { hasSome: hubsoftIds } },
        { lastTechnicianIds: { hasSome: hubsoftIds } },
      ],
    },
    select: { ...select, id: true, technicianHubsoftIds: true, assignedHubsoftIds: true, lastTechnicianIds: true },
    orderBy: { finishedAt: 'desc' },
  });
}

const holds = (
  order: { technicianHubsoftIds: number[]; assignedHubsoftIds: number[]; lastTechnicianIds: number[] },
  hubsoftId: number
) =>
  order.technicianHubsoftIds.includes(hubsoftId) ||
  order.assignedHubsoftIds.includes(hubsoftId) ||
  order.lastTechnicianIds.includes(hubsoftId);

export async function loadRegionalDesks(
  technicians: DeskTechnician[],
  selectedDate: string
): Promise<RegionalDeskSummary[]> {
  const desks = technicians.filter(
    (technician): technician is DeskTechnician & { hubsoftId: number } =>
      technician.hubsoftId !== null && isRegionalDesk(technician.name)
  );
  if (desks.length === 0) return [];
  const ids = desks.map((desk) => desk.hubsoftId);
  const [orders, closed] = await Promise.all([
    openDeskOrders(ids, { typeDescription: true, status: true }),
    closedDeskOrders(ids, selectedDate, { closureReason: true }),
  ]);
  return desks.map((desk) =>
    summarizeDesk(
      desk.regional,
      desk.name,
      orders.filter((order) => order.technicianHubsoftIds.includes(desk.hubsoftId)),
      summarizeClosed(
        selectedDate,
        closed.filter((order) => holds(order, desk.hubsoftId))
      )
    )
  );
}

export type DeskOrderView = HubsoftOrderView & { waiting: boolean; closed: boolean };

export async function loadRegionalDeskOrders(regional: string, selectedDate: string): Promise<DeskOrderView[]> {
  const desks = (
    await prisma.technician.findMany({
      where: { regional, hubsoftId: { not: null } },
      select: { name: true, regional: true, hubsoftId: true },
    })
  ).filter((technician) => isRegionalDesk(technician.name));
  const ids = desks.map((desk) => desk.hubsoftId as number);
  const [orders, closed] = await Promise.all([
    openDeskOrders(ids, { ...ORDER_SELECT, status: true }),
    closedDeskOrders(ids, selectedDate, ORDER_SELECT),
  ]);
  const views = orders.map((order) => ({
    ...toOrderView(order),
    waiting: order.status === 'aguardando_agendamento',
    closed: false,
  }));
  // Encerradas: mais recentes primeiro (já vêm assim do banco).
  return [
    ...sortOrders(views),
    ...closed.map((order) => ({ ...toOrderView(order), waiting: false, closed: true })),
  ];
}
