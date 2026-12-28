'use server';

import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { getRegionalScope, regionalWhere } from '@/lib/access';
import { requireSessionUser } from '@/lib/session';
import { getTodayDateKey } from '@/lib/schedule';
import { validateTimeBlock, type TimeBlockInput, type TimeBlockView } from '@/lib/hubsoft/timeBlock';
import { listTimeBlocks } from '@/lib/hubsoft/timeBlock.server';

/* Página "Bloqueio de carga": supervisor (na regional dele), admin e operacional. O
   pedido fica na fila do banco; o ISP do notebook cria o bloqueio no Hubsoft. */

async function currentUser() {
  return requireSessionUser(await getServerSession(authOptions));
}

export async function getTimeBlocks(): Promise<TimeBlockView[]> {
  const user = await currentUser();
  return listTimeBlocks(getRegionalScope(user));
}

export async function createTimeBlocks(raw: TimeBlockInput): Promise<TimeBlockView[]> {
  const user = await currentUser();
  const input: TimeBlockInput = {
    technicianHubsoftIds: Array.from(
      new Set((raw.technicianHubsoftIds ?? []).map(Number).filter((id) => Number.isInteger(id) && id > 0))
    ),
    description: String(raw.description ?? '').trim(),
    startDate: String(raw.startDate ?? ''),
    startTime: String(raw.startTime ?? ''),
    endDate: String(raw.endDate ?? ''),
    endTime: String(raw.endTime ?? ''),
  };
  const problem = validateTimeBlock(input, getTodayDateKey());
  if (problem) throw new Error(problem);

  const scope = getRegionalScope(user);
  const technicians = await prisma.technician.findMany({
    where: { hubsoftId: { in: input.technicianHubsoftIds }, ...regionalWhere(scope) },
    select: { hubsoftId: true, name: true, regional: true },
  });
  if (technicians.length !== input.technicianHubsoftIds.length) {
    throw new Error('Algum técnico selecionado não é da sua regional ou não está no Hubsoft.');
  }

  const batchId = crypto.randomUUID();
  await prisma.hubsoftTimeBlock.createMany({
    data: technicians.map((technician) => ({
      batchId,
      technicianHubsoftId: technician.hubsoftId as number,
      technicianName: technician.name,
      regional: technician.regional,
      description: input.description,
      startDate: input.startDate,
      startTime: input.startTime,
      endDate: input.endDate,
      endTime: input.endTime,
      createdById: user.id,
      createdByName: user.name,
    })),
  });
  return listTimeBlocks(scope);
}

async function changeStatus(id: string, from: string, data: { status: string; error?: null }) {
  const user = await currentUser();
  const scope = getRegionalScope(user);
  const result = await prisma.hubsoftTimeBlock.updateMany({
    where: { id, status: from, ...regionalWhere(scope) },
    data,
  });
  if (result.count === 0) throw new Error('O pedido mudou de situação. Atualize a lista.');
  return listTimeBlocks(scope);
}

/** Tira da fila um pedido que ainda não foi executado. */
export async function cancelTimeBlock(id: string) {
  return changeStatus(id, 'PENDENTE', { status: 'CANCELADO' });
}

/** Põe de novo na fila um pedido que deu erro. */
export async function retryTimeBlock(id: string) {
  return changeStatus(id, 'ERRO', { status: 'PENDENTE', error: null });
}
