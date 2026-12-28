import { prisma } from '@/lib/prisma';
import { regionalWhere, type RegionalScope } from '@/lib/access';
import type {
  BlockLookupView,
  HubsoftAccountView,
  HubsoftOpenBlock,
  TimeBlockStatus,
  TimeBlockTechnician,
  TimeBlockView,
  UnblockStatus,
  UnblockView,
} from '@/lib/hubsoft/timeBlock';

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
    canUnblock: (row.status === 'CONCLUIDO' || row.status === 'ERRO_DESBLOQUEIO') && row.hubsoftBlockId != null,
    unblockedByName: row.unblockedByName,
    unblockedAt: row.unblockedAt?.toISOString() ?? null,
  }));
}

/** Conta do Hubsoft do usuário (sem a senha). */
export async function getHubsoftAccount(userId: string): Promise<HubsoftAccountView | null> {
  const row = await prisma.hubsoftCredential.findUnique({ where: { userId } });
  if (!row) return null;
  return {
    email: row.hubsoftEmail,
    status: row.status as HubsoftAccountView['status'],
    error: row.error,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
  };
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

/** Desbloqueios dos últimos 14 dias das regionais do usuário. */
export async function listUnblocks(scope: RegionalScope): Promise<UnblockView[]> {
  const since = new Date(Date.now() - HISTORY_DAYS * 86_400_000);
  const rows = await prisma.hubsoftUnblockRequest.findMany({
    where: { createdAt: { gte: since }, ...regionalWhere(scope) },
    orderBy: [{ createdAt: 'desc' }, { technicianName: 'asc' }],
    take: 400,
  });
  return rows.map((row) => ({
    id: row.id,
    hubsoftBlockId: row.hubsoftBlockId,
    technicianName: row.technicianName,
    regional: row.regional,
    description: row.description,
    startAt: row.startAt,
    endAt: row.endAt,
    status: row.status as UnblockStatus,
    error: row.error,
    requestedByName: row.requestedByName,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  }));
}

type LookupResultItem = { id: number; tecnicoId: number; descricao: string; inicio: string; fim: string };

/** Resultado da busca de bloqueios no Hubsoft, só do próprio usuário. */
export async function getBlockLookup(userId: string, id: string): Promise<BlockLookupView | null> {
  const row = await prisma.hubsoftBlockLookup.findFirst({ where: { id, userId } });
  if (!row) return null;
  const items = (Array.isArray(row.result) ? row.result : []) as unknown as LookupResultItem[];
  const [technicians, ispBlocks, pending] = await Promise.all([
    prisma.technician.findMany({
      where: { hubsoftId: { in: items.map((item) => item.tecnicoId) } },
      select: { hubsoftId: true, name: true },
    }),
    prisma.hubsoftTimeBlock.findMany({
      where: { hubsoftBlockId: { in: items.map((item) => item.id) } },
      select: { hubsoftBlockId: true },
    }),
    prisma.hubsoftUnblockRequest.findMany({
      where: { hubsoftBlockId: { in: items.map((item) => item.id) }, status: { in: ['PENDENTE', 'EXECUTANDO', 'CONCLUIDO'] } },
      select: { hubsoftBlockId: true },
    }),
  ]);
  const names = new Map(technicians.map((technician) => [technician.hubsoftId, technician.name]));
  const fromIsp = new Set(ispBlocks.map((block) => block.hubsoftBlockId));
  const already = new Set(pending.map((request) => request.hubsoftBlockId));
  const blocks: HubsoftOpenBlock[] = items
    .filter((item) => !already.has(item.id))
    .map((item) => ({
      id: item.id,
      technicianHubsoftId: item.tecnicoId,
      technicianName: names.get(item.tecnicoId) ?? String(item.tecnicoId),
      description: item.descricao,
      startAt: item.inicio,
      endAt: item.fim,
      fromIsp: fromIsp.has(item.id),
    }));
  return {
    id: row.id,
    status: row.status as BlockLookupView['status'],
    error: row.error,
    blocks,
  };
}
