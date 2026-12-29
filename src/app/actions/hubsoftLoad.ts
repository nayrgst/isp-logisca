'use server';

import { revalidatePath } from 'next/cache';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { getRegionalScope, regionalWhere } from '@/lib/access';
import { requireSessionUser, requireSupervisor } from '@/lib/session';
import { isValidRegionalCode } from '@/lib/regional';
import { isHubsoftFileAvailable, resetToHubsoft } from '@/lib/hubsoftSync';
import { loadRegionalDeskOrders } from '@/lib/hubsoft/regionalDesk.server';
import { audit, technicianNamesByHubsoftId } from '@/lib/audit';

/* Tirar uma OS do Hubsoft da carga de um técnico (ou dos dois de uma dupla) e
   devolver. Só supervisor (na regional dele) e admin. A marca fica no banco:
   a sincronização do Hubsoft não desfaz, mesmo que a OS continue com o
   técnico lá. */

function cleanIds(ids: number[]) {
  const list = Array.from(new Set(ids.map(Number).filter((id) => Number.isInteger(id) && id > 0)));
  if (list.length === 0) throw new Error('Técnico inválido');
  return list;
}

async function checkAccess(orderId: number, technicianHubsoftIds: number[]) {
  const session = await getServerSession(authOptions);
  const user = requireSupervisor(session);
  if (!Number.isInteger(orderId) || orderId <= 0) throw new Error('OS inválida');
  const ids = cleanIds(technicianHubsoftIds);

  const technicians = await prisma.technician.findMany({
    where: { hubsoftId: { in: ids }, ...regionalWhere(getRegionalScope(user)) },
    select: { hubsoftId: true, regional: true },
  });
  if (technicians.length !== ids.length) {
    throw new Error('Técnico fora da sua regional');
  }
  const order = await prisma.hubsoftOrder.findUnique({
    where: { id: orderId },
    select: { id: true, number: true, typeDescription: true, clientName: true },
  });
  if (!order) throw new Error('OS não encontrada');

  return { user, ids, order, regional: Array.from(new Set(technicians.map((t) => t.regional))).join(', ') };
}

async function auditLoad(
  access: Awaited<ReturnType<typeof checkAccess>>,
  action: string,
  verb: string
) {
  const { user, ids, order, regional } = access;
  const names = await technicianNamesByHubsoftId(ids);
  await audit(user, {
    category: 'CARGA',
    action,
    summary: `${verb} a OS ${order.number}${order.typeDescription ? ` (${order.typeDescription})` : ''} ${action === 'OS_TIRADA_DA_CARGA' ? 'da carga de' : 'para a carga de'} ${names}`,
    regional,
    details: { orderId: order.id, number: order.number, clientName: order.clientName, technicianHubsoftIds: ids },
  });
}

export async function removeOrderFromLoad(orderId: number, technicianHubsoftIds: number[]) {
  const access = await checkAccess(orderId, technicianHubsoftIds);
  const { user, ids } = access;

  await prisma.$transaction(
    ids.map((technicianHubsoftId) =>
      prisma.hubsoftLoadRemoval.upsert({
        where: { orderId_technicianHubsoftId: { orderId, technicianHubsoftId } },
        create: { orderId, technicianHubsoftId, removedById: user.id, removedByName: user.name },
        update: {},
      })
    )
  );
  await auditLoad(access, 'OS_TIRADA_DA_CARGA', 'Tirou');

  revalidatePath('/dashboard');
}

export async function restoreOrderToLoad(orderId: number, technicianHubsoftIds: number[]) {
  const access = await checkAccess(orderId, technicianHubsoftIds);
  const { ids } = access;

  await prisma.hubsoftLoadRemoval.deleteMany({
    where: { orderId, technicianHubsoftId: { in: ids } },
  });
  await auditLoad(access, 'OS_DEVOLVIDA_A_CARGA', 'Devolveu');

  revalidatePath('/dashboard');
}

/* Botão do admin "Restaurar pelo Hubsoft": desfaz o que os supervisores
   mudaram nas regionais escolhidas ([] = todas) e deixa igual ao Hubsoft. */
export async function restoreBoardFromHubsoft(regionals: string[]) {
  const session = await getServerSession(authOptions);
  const user = requireSessionUser(session);
  if (user.role !== 'ADMIN') throw new Error('Só o admin pode restaurar pelo Hubsoft');

  const list = Array.from(new Set((regionals ?? []).filter(isValidRegionalCode)));
  if (!(await isHubsoftFileAvailable())) {
    throw new Error('Este servidor não tem acesso ao arquivo do coletor. Rode na máquina do coletor.');
  }

  const result = await resetToHubsoft(list.length > 0 ? list : 'ALL');
  await audit(user, {
    category: 'ADMIN',
    action: 'QUADRO_RESTAURADO_HUBSOFT',
    summary: `Restaurou o quadro pelo Hubsoft (${list.length > 0 ? list.join(', ') : 'todas as regionais'})`,
    regional: list.length > 0 ? list.join(', ') : 'Todas',
    details: { technicians: result.reset.technicians, removals: result.reset.removals, dayPlans: result.reset.dayPlans },
  });
  revalidatePath('/dashboard');
  revalidatePath('/admin');
  return {
    technicians: result.reset.technicians,
    removals: result.reset.removals,
    dayPlans: result.reset.dayPlans,
    relocated: result.technicians?.relocated ?? 0,
    totalOs: result.totalOs ?? 0,
  };
}

/* OS que estão agora com a área técnica da regional (coluna "Área técnica"). */
export async function getRegionalDeskOrders(regional: string, selectedDate: string) {
  const session = await getServerSession(authOptions);
  const user = requireSessionUser(session);
  if (!isValidRegionalCode(regional)) throw new Error('Regional inválida');
  const scope = getRegionalScope(user);
  if (scope !== 'ALL' && !scope.includes(regional)) throw new Error('Regional fora do seu acesso');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(selectedDate)) throw new Error('Data inválida');
  return loadRegionalDeskOrders(regional, selectedDate);
}
