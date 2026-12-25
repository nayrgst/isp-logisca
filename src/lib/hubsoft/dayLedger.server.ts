import { prisma } from '@/lib/prisma';
import { brtTime, type LedgerRow } from '@/lib/hubsoft/dayLedger';

const ROW_SELECT = {
  technicianHubsoftId: true,
  orderId: true,
  dateKey: true,
  orderNumber: true,
  typeDescription: true,
  clientName: true,
  cityName: true,
  enteredAt: true,
  enteredStage: true,
  lastStage: true,
  actedAt: true,
  positionedAt: true,
  finishedAt: true,
  closureReason: true,
  leftAt: true,
  exitKind: true,
  exitTo: true,
} as const;

/* Registro da carga do dia escolhido, por técnico, e quem mexeu em alguma OS
   nesse dia (é o que confirma que o técnico está atuando). Inclui OS de outro
   dia que ele finalizou neste (ex.: adiantou a de amanhã). */
export async function loadDayLedger(selectedDate: string, hubsoftIds: number[]) {
  const rowsByTechnician = new Map<number, LedgerRow[]>();
  const activeOnDay = new Set<number>();
  if (hubsoftIds.length === 0) return { rowsByTechnician, activeOnDay };

  const dayStart = brtTime(selectedDate, '00:00');
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
  const rows = await prisma.hubsoftLoadEntry.findMany({
    where: {
      technicianHubsoftId: { in: hubsoftIds },
      OR: [
        { dateKey: selectedDate },
        { finishedAt: { gte: dayStart, lt: dayEnd } },
        { actedAt: { gte: dayStart, lt: dayEnd } },
      ],
    },
    select: ROW_SELECT,
    orderBy: { enteredAt: 'asc' },
  });

  for (const row of rows) {
    // Mexeu em alguma OS hoje (a que entrou já aguardando não é ação dele).
    if (row.actedAt && row.actedAt >= dayStart && row.actedAt < dayEnd && row.enteredStage !== 'REAGENDADA') {
      activeOnDay.add(row.technicianHubsoftId);
    }
    const finishedToday = row.finishedAt && row.finishedAt >= dayStart && row.finishedAt < dayEnd;
    if (row.dateKey !== selectedDate && !finishedToday) continue;
    const list = rowsByTechnician.get(row.technicianHubsoftId) ?? [];
    // A mesma OS em dois dias (finalizada hoje, programada para amanhã): uma vez só.
    if (list.some((existing) => existing.orderId === row.orderId)) continue;
    list.push(row);
    rowsByTechnician.set(row.technicianHubsoftId, list);
  }

  return { rowsByTechnician, activeOnDay };
}
