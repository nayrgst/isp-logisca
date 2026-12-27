/* Registro da carga do dia (tabela hubsoft_load_entries).

   A cada sincronização compara quem está com cada OS agora com o que já foi
   registrado e grava só o que mudou:
   - OS que apareceu na carga de um técnico para um dia → nova entrada;
   - mudou de etapa com ele → marca quando ele mexeu, posicionou ou finalizou;
   - saiu da carga dele → quando e como (transferida, reagendada, finalizada
     por outro, sumiu do Hubsoft).

   Dia da carga: o dia programado da OS; atrasada (programada antes e ainda
   aberta) conta no dia de hoje. Finalizada conta no dia em que terminou.
   Só entradas de hoje em diante são acompanhadas: os dias que passaram ficam
   como terminaram (o que estava aberto ficou pendente no fim do dia). */
import type { HubsoftStage, Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';

export interface LedgerOrder {
  id: number;
  number: string;
  status: string;
  stage: HubsoftStage;
  typeDescription: string | null;
  clientName: string | null;
  cityName: string | null;
  scheduledDateKey: string | null;
  finishedAt: Date | null;
  finishedDateKey: string | null;
  closureReason: string | null;
  /** Técnicos no Hubsoft agora. */
  technicianHubsoftIds: number[];
  /** Os atuais, ou os últimos se a OS ficou sem técnico (aguardando agendamento). */
  assignedHubsoftIds: number[];
  /** Com quem estava na sincronização anterior (null: OS nova no Hubsoft). */
  previousAssignedHubsoftIds: number[] | null;
}

type OpenEntry = {
  id: string;
  technicianHubsoftId: number;
  orderId: number;
  dateKey: string;
  lastStage: HubsoftStage;
  actedAt: Date | null;
  positionedAt: Date | null;
  finishedAt: Date | null;
};

const ACTED_STAGES: HubsoftStage[] = ['RESERVADA', 'EM_EXECUCAO', 'REAGENDADA', 'FINALIZADA'];
const LEDGER_RETENTION_DAYS = 60;
const WRITE_CHUNK = 200;

/** Dia da carga em que a OS está agora (null: não está em carga de ninguém hoje em diante). */
export function ledgerDateKey(order: LedgerOrder, todayKey: string) {
  if (order.status === 'finalizado') return order.finishedDateKey === todayKey ? todayKey : null;
  const scheduled = order.scheduledDateKey ?? todayKey;
  return scheduled > todayKey ? scheduled : todayKey;
}

const keyOf = (technicianHubsoftId: number, orderId: number, dateKey: string) =>
  `${technicianHubsoftId}:${orderId}:${dateKey}`;

export async function syncLoadLedger(orders: LedgerOrder[], todayKey: string, now: Date) {
  const orderById = new Map(orders.map((order) => [order.id, order]));

  const open: OpenEntry[] = await prisma.hubsoftLoadEntry.findMany({
    where: { dateKey: { gte: todayKey }, leftAt: null },
    select: {
      id: true,
      technicianHubsoftId: true,
      orderId: true,
      dateKey: true,
      lastStage: true,
      actedAt: true,
      positionedAt: true,
      finishedAt: true,
    },
  });
  const openByKey = new Map(open.map((entry) => [keyOf(entry.technicianHubsoftId, entry.orderId, entry.dateKey), entry]));
  // Finalizada antes do dia programado (ex.: OS de amanhã feita hoje): fecha a
  // entrada que ele já tinha, seja de que dia for.
  const openByOrder = new Map<string, OpenEntry[]>();
  for (const entry of open) {
    const key = `${entry.technicianHubsoftId}:${entry.orderId}`;
    openByOrder.set(key, [...(openByOrder.get(key) ?? []), entry]);
  }

  // Primeira vez (registro vazio): o que já está na carga de hoje é tratado
  // como estando lá desde o começo do dia, senão ninguém teria carga das 7h.
  const firstRun = open.length === 0 && (await prisma.hubsoftLoadEntry.count()) === 0;
  const todayStart = new Date(`${todayKey}T00:00:00-03:00`);

  const toCreate: Prisma.HubsoftLoadEntryCreateManyInput[] = [];
  const updates: Prisma.PrismaPromise<unknown>[] = [];
  const kept = new Set<string>();

  for (const order of orders) {
    const dateKey = ledgerDateKey(order, todayKey);
    if (!dateKey) continue;
    // Continua com quem estava (inclusive aguardando agendamento, quando o
    // Hubsoft limpa os técnicos); entrada nova só para quem está com ela agora.
    for (const hubsoftId of order.assignedHubsoftIds) {
      const key = keyOf(hubsoftId, order.id, dateKey);
      const entry =
        openByKey.get(key) ??
        (order.status === 'finalizado' ? openByOrder.get(`${hubsoftId}:${order.id}`)?.[0] : undefined);
      if (entry && entry.dateKey !== dateKey) {
        kept.add(keyOf(hubsoftId, order.id, entry.dateKey));
        const data = stageChange(entry, order, now);
        if (data) updates.push(prisma.hubsoftLoadEntry.update({ where: { id: entry.id }, data }));
        continue;
      }
      if (entry) {
        kept.add(key);
        const data = stageChange(entry, order, now);
        if (data) updates.push(prisma.hubsoftLoadEntry.update({ where: { id: entry.id }, data }));
        continue;
      }
      // Finalizada hoje conta para quem estava com ela, mesmo que o Hubsoft
      // tenha limpado os técnicos.
      if (!order.technicianHubsoftIds.includes(hubsoftId) && order.status !== 'finalizado') continue;
      // Aguardando agendamento que já estava com ele (posicionada antes, ou
      // de outro dia) não é carga nova. Só entra se chegou agora para ele já
      // aguardando — é o caso de alerta (posta assim na carga dele).
      if (order.stage === 'REAGENDADA' && order.previousAssignedHubsoftIds?.includes(hubsoftId)) continue;
      // Finalizada de outro dia que ainda está no JSON não entra.
      if (order.status === 'finalizado' && order.finishedDateKey !== todayKey) continue;
      kept.add(key);
      const acted = ACTED_STAGES.includes(order.stage);
      toCreate.push({
        technicianHubsoftId: hubsoftId,
        orderId: order.id,
        dateKey,
        orderNumber: order.number,
        typeDescription: order.typeDescription,
        clientName: order.clientName,
        cityName: order.cityName,
        enteredAt: firstRun && dateKey === todayKey ? todayStart : now,
        enteredStage: order.stage,
        lastStage: order.stage,
        actedAt: acted ? now : null,
        positionedAt: order.stage === 'REAGENDADA' ? now : null,
        finishedAt: order.stage === 'FINALIZADA' ? order.finishedAt ?? now : null,
        closureReason: order.stage === 'FINALIZADA' ? order.closureReason : null,
      });
    }
  }

  // Saíram da carga do técnico para aquele dia.
  for (const entry of open) {
    const key = keyOf(entry.technicianHubsoftId, entry.orderId, entry.dateKey);
    if (kept.has(key)) continue;
    const order = orderById.get(entry.orderId);
    updates.push(
      prisma.hubsoftLoadEntry.update({
        where: { id: entry.id },
        data: { leftAt: now, ...exitOf(entry, order, todayKey) },
      })
    );
  }

  // Voltou para ele no mesmo dia (ex.: passada para outro e devolvida): a
  // entrada já existe, marcada como saída; reabre em vez de criar (criar seria
  // ignorado pela chave única e ela ficaria como saída, ou como atrasada de
  // outro dia).
  if (toCreate.length > 0) {
    const leftRows = await prisma.hubsoftLoadEntry.findMany({
      where: {
        dateKey: { gte: todayKey },
        leftAt: { not: null },
        orderId: { in: [...new Set(toCreate.map((row) => row.orderId))] },
      },
      select: { id: true, technicianHubsoftId: true, orderId: true, dateKey: true, actedAt: true, positionedAt: true, finishedAt: true },
    });
    const leftByKey = new Map(leftRows.map((row) => [keyOf(row.technicianHubsoftId, row.orderId, row.dateKey), row]));
    for (let index = toCreate.length - 1; index >= 0; index -= 1) {
      const row = toCreate[index];
      const left = leftByKey.get(keyOf(row.technicianHubsoftId, row.orderId, row.dateKey));
      if (!left) continue;
      toCreate.splice(index, 1);
      updates.push(
        prisma.hubsoftLoadEntry.update({
          where: { id: left.id },
          data: {
            leftAt: null,
            exitKind: null,
            exitTo: null,
            lastStage: row.lastStage,
            actedAt: left.actedAt ?? row.actedAt,
            positionedAt: left.positionedAt ?? row.positionedAt,
            finishedAt: left.finishedAt ?? row.finishedAt,
            ...(row.closureReason ? { closureReason: row.closureReason } : {}),
          },
        })
      );
    }
  }

  for (let index = 0; index < toCreate.length; index += 1000) {
    await prisma.hubsoftLoadEntry.createMany({ data: toCreate.slice(index, index + 1000), skipDuplicates: true });
  }
  for (let index = 0; index < updates.length; index += WRITE_CHUNK) {
    await prisma.$transaction(updates.slice(index, index + WRITE_CHUNK));
  }

  const limit = new Date(now.getTime() - LEDGER_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const limitKey = limit.toISOString().slice(0, 10);
  await prisma.hubsoftLoadEntry.deleteMany({ where: { dateKey: { lt: limitKey } } });

  return { entered: toCreate.length, changed: updates.length };
}

function stageChange(entry: OpenEntry, order: LedgerOrder, now: Date): Prisma.HubsoftLoadEntryUpdateInput | null {
  if (entry.lastStage === order.stage) return null;
  const data: Prisma.HubsoftLoadEntryUpdateInput = { lastStage: order.stage };
  if (ACTED_STAGES.includes(order.stage) && !entry.actedAt) data.actedAt = now;
  if (order.stage === 'REAGENDADA' && !entry.positionedAt) data.positionedAt = now;
  if (order.stage === 'FINALIZADA' && !entry.finishedAt) {
    data.finishedAt = order.finishedAt ?? now;
    data.closureReason = order.closureReason;
  }
  return data;
}

function exitOf(entry: OpenEntry, order: LedgerOrder | undefined, todayKey: string) {
  if (!order) return { exitKind: 'REMOVIDA', exitTo: null };
  if (order.assignedHubsoftIds.includes(entry.technicianHubsoftId)) {
    // Continua com ele, mas em outro dia: a data mudou.
    return { exitKind: 'REAGENDADA', exitTo: ledgerDateKey(order, todayKey) ?? order.scheduledDateKey };
  }
  const holders = order.assignedHubsoftIds.join(',') || null;
  if (order.status === 'finalizado') return { exitKind: 'FINALIZADA_OUTRO', exitTo: holders };
  return { exitKind: 'TRANSFERIDA', exitTo: holders };
}
