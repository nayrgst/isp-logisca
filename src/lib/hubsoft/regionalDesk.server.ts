import { prisma } from '@/lib/prisma';
import { isRegionalDesk } from '@/lib/hubsoft/report';
import { summarizeDesk, type RegionalDeskSummary } from '@/lib/hubsoft/regionalDesk';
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

export async function loadRegionalDesks(technicians: DeskTechnician[]): Promise<RegionalDeskSummary[]> {
  const desks = technicians.filter(
    (technician): technician is DeskTechnician & { hubsoftId: number } =>
      technician.hubsoftId !== null && isRegionalDesk(technician.name)
  );
  if (desks.length === 0) return [];
  const orders = await openDeskOrders(
    desks.map((desk) => desk.hubsoftId),
    { typeDescription: true, status: true }
  );
  return desks.map((desk) =>
    summarizeDesk(
      desk.regional,
      desk.name,
      orders.filter((order) => order.technicianHubsoftIds.includes(desk.hubsoftId))
    )
  );
}

export type DeskOrderView = HubsoftOrderView & { waiting: boolean };

export async function loadRegionalDeskOrders(regional: string): Promise<DeskOrderView[]> {
  const desks = (
    await prisma.technician.findMany({
      where: { regional, hubsoftId: { not: null } },
      select: { name: true, regional: true, hubsoftId: true },
    })
  ).filter((technician) => isRegionalDesk(technician.name));
  const orders = await openDeskOrders(
    desks.map((desk) => desk.hubsoftId as number),
    { ...ORDER_SELECT, status: true }
  );
  const views = orders.map((order) => ({ ...toOrderView(order), waiting: order.status === 'aguardando_agendamento' }));
  return sortOrders(views);
}
