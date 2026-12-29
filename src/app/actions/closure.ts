'use server';

import { revalidatePath } from 'next/cache';
import { getServerSession } from 'next-auth';
import { ClosureAgent } from '@prisma/client';
import { isValidRegionalCode, type Regional } from '@/lib/regional';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { requireSessionUser } from '@/lib/session';
import { audit } from '@/lib/audit';
import { getCurrentMonthRange, isValidDateKey } from '@/lib/schedule';
import { AGENT_VALUES, type ClosureCounts, type MonthlyClosureSummary } from '@/lib/closure';

function emptyCounts(): ClosureCounts {
  return AGENT_VALUES.reduce((acc, agent) => {
    acc[agent] = 0;
    return acc;
  }, {} as ClosureCounts);
}

export async function getMonthlyClosureCounts(): Promise<MonthlyClosureSummary> {
  // Arquivo 'use server': tudo que é exportado vira endpoint, então checa a sessão.
  const session = await getServerSession(authOptions);
  requireSessionUser(session);

  const { start, endExclusive, label } = getCurrentMonthRange();

  const grouped = await prisma.closureRecord.groupBy({
    by: ['agent'],
    where: { closureDate: { gte: start, lt: endExclusive } },
    _count: { _all: true },
  });

  const counts = emptyCounts();
  for (const row of grouped) {
    counts[row.agent] = row._count._all;
  }

  return { monthLabel: label, counts };
}

export async function registerClosure(input: {
  agent: ClosureAgent;
  regional: Regional;
  closureDate: string;
  clientCode?: string;
  clientName?: string;
  osNumber?: string;
}): Promise<MonthlyClosureSummary> {
  const session = await getServerSession(authOptions);
  const user = requireSessionUser(session);

  if (!AGENT_VALUES.includes(input.agent)) {
    throw new Error('Agente inválido');
  }

  if (!isValidRegionalCode(input.regional)) {
    throw new Error('Regional inválida');
  }

  if (!isValidDateKey(input.closureDate)) {
    throw new Error('Data de encerramento inválida');
  }

  const clientCode = input.clientCode?.trim() || null;
  const clientName = input.clientName?.trim() || null;
  const osNumber = input.osNumber?.trim() || null;

  // Sem nada identificável, o registro só infla a contagem do mês.
  if (!clientCode && !clientName && !osNumber) {
    throw new Error('Cole os dados da OS/cliente antes de registrar');
  }

  await prisma.closureRecord.create({
    data: {
      agent: input.agent,
      regional: input.regional,
      closureDate: input.closureDate,
      clientCode,
      clientName,
      osNumber,
    },
  });
  await audit(user, {
    category: 'ENCERRAMENTO',
    action: 'ENCERRAMENTO_REGISTRADO',
    summary: `Registrou encerramento (${input.agent})${osNumber ? ` da OS ${osNumber}` : ''}${clientName ? ` — cliente ${clientName}` : ''}`,
    regional: input.regional,
    details: { agent: input.agent, closureDate: input.closureDate, clientCode, osNumber },
  });

  revalidatePath('/encerramento-os');

  return getMonthlyClosureCounts();
}
