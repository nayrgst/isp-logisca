import { prisma } from '@/lib/prisma';
import { regionalWhere, type RegionalScope } from '@/lib/access';
import type { TimeBlockStatus, TimeBlockTechnician, TimeBlockView } from '@/lib/hubsoft/timeBlock';

const HISTORY_DAYS = 14;

/** Pedidos dos últimos 14 dias das regionais do usuário, mais novos primeiro. */
export async function listTimeBlocks(scope: RegionalScope): Promise<TimeBlockView[]> {
  const since = new Date(Date.now() - HISTORY_DAYS * 86_400_000);
  const rows = await prisma.hubsoftTimeBlock.findMany({
    where: { createdAt: { gte: since }, ...regionalWhere(scope) },
    orderBy: [{ createdAt: 'desc' }, { technicianName: 'asc' }],
    take: 400,
  });
  return rows.map((row) => ({
    id: row.id,
    batchId: row.batchId,
    technicianHubsoftId: row.technicianHubsoftId,
    technicianName: row.technicianName,
    regional: row.regional,
    description: row.description,
    startDate: row.startDate,
    startTime: row.startTime,
    endDate: row.endDate,
    endTime: row.endTime,
    status: row.status as TimeBlockStatus,
    error: row.error,
    createdByName: row.createdByName,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  }));
}

/** Técnicos do Hubsoft (com código) das regionais do usuário. */
export async function listTimeBlockTechnicians(scope: RegionalScope): Promise<TimeBlockTechnician[]> {
  const rows = await prisma.technician.findMany({
    where: { hubsoftId: { not: null }, ...regionalWhere(scope) },
    select: { hubsoftId: true, name: true, regional: true, city: { select: { name: true } } },
    orderBy: { name: 'asc' },
  });
  return rows.map((row) => ({
    hubsoftId: row.hubsoftId as number,
    name: row.name,
    regional: row.regional,
    city: row.city?.name ?? null,
  }));
}
