import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { regionalWhere, type RegionalScope } from '@/lib/access';
import { compareRegionals } from '@/lib/regional';
import { isRegionalDesk } from '@/lib/hubsoft/report';
import { KIND_LABELS, periodRange, shortDay, weekday, addDays, type Bucket, type ReportData, type ReportPeriod, type TechnicianRow } from '@/lib/reports';

/* Relatórios de produtividade. Tudo é somado no banco (só os totais voltam):
   ler as OS de um mês inteiro a cada visita gastaria a cota de rede do Neon.
   Uma OS feita em dupla conta para os dois técnicos no ranking e uma vez só
   nos totais. Tempo médio: do início ao fim da OS realizada, entre 5 min e 8 h
   (fora disso é OS iniciada e fechada de uma vez no fim ou esquecida aberta). */

/* Contas de equipe (área técnica da regional, recepção, infra) não são
   técnicos: as OS delas entram nos totais, mas não no ranking. */
const TEAM_ACCOUNT = /^\s*(INFRA|AREA|ÁREA|RECEP|LOJA)/i;
export function isTeamAccount(name: string) {
  return TEAM_ACCOUNT.test(name) || isRegionalDesk(name);
}

const TIME_FILTER = Prisma.sql`f."startedAt" IS NOT NULL AND f."finishedAt" - f."startedAt" BETWEEN interval '5 minutes' AND interval '8 hours'`;

export async function loadReport(
  period: ReportPeriod,
  day: string,
  scope: RegionalScope,
  today: string
): Promise<ReportData> {
  const range = periodRange(period, day);
  // Dias do período que já passaram (semana/mês em andamento contam até hoje).
  let elapsedDays = 0;
  for (let key = range.from; key <= range.to && key <= today; key = addDays(key, 1)) elapsedDays++;
  const technicians = await prisma.technician.findMany({
    where: { ...regionalWhere(scope), hubsoftId: { not: null } },
    select: { hubsoftId: true, name: true, regional: true },
  });
  const ids = technicians.map((t) => t.hubsoftId as number);
  const info = new Map(technicians.map((t) => [t.hubsoftId as number, t]));
  const idArray = Prisma.sql`${ids}::int[]`;
  const inPeriod = Prisma.sql`f."finishedDateKey" BETWEEN ${range.from} AND ${range.to} AND f."technicianHubsoftIds" && ${idArray}`;

  const prevPeriod = Prisma.sql`f."finishedDateKey" BETWEEN ${range.previousFrom} AND ${range.previousTo} AND f."technicianHubsoftIds" && ${idArray}`;
  // Hora de Brasília: as colunas DateTime são timestamp sem fuso, em UTC.
  const startLocal = Prisma.sql`((f."startedAt" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo')`;

  const [perTech, totals, previous, timeline, byKind, byRegional, reasons, oldest, prevTech, firstStart] = await Promise.all([
    prisma.$queryRaw<Array<{ tid: number; done: number; notDone: number; days: number; avgSec: number | null }>>`
      SELECT t.tid AS tid,
        COUNT(*) FILTER (WHERE f.done)::int AS done,
        COUNT(*) FILTER (WHERE NOT f.done)::int AS "notDone",
        COUNT(DISTINCT f."finishedDateKey")::int AS days,
        AVG(EXTRACT(EPOCH FROM (f."finishedAt" - f."startedAt"))) FILTER (WHERE f.done AND ${TIME_FILTER})::float AS "avgSec"
      FROM hubsoft_finished_orders f CROSS JOIN LATERAL unnest(f."technicianHubsoftIds") AS t(tid)
      WHERE ${inPeriod} AND t.tid = ANY(${idArray})
      GROUP BY t.tid`,
    prisma.$queryRaw<Array<{ done: number; notDone: number; avgSec: number | null }>>`
      SELECT COUNT(*) FILTER (WHERE f.done)::int AS done,
        COUNT(*) FILTER (WHERE NOT f.done)::int AS "notDone",
        AVG(EXTRACT(EPOCH FROM (f."finishedAt" - f."startedAt"))) FILTER (WHERE f.done AND ${TIME_FILTER})::float AS "avgSec"
      FROM hubsoft_finished_orders f WHERE ${inPeriod}`,
    prisma.$queryRaw<Array<{ done: number; notDone: number }>>`
      SELECT COUNT(*) FILTER (WHERE f.done)::int AS done, COUNT(*) FILTER (WHERE NOT f.done)::int AS "notDone"
      FROM hubsoft_finished_orders f
      WHERE f."finishedDateKey" BETWEEN ${range.previousFrom} AND ${range.previousTo} AND f."technicianHubsoftIds" && ${idArray}`,
    period === 'dia'
      ? prisma.$queryRaw<Array<{ key: string; done: number; notDone: number }>>`
          SELECT LPAD(EXTRACT(HOUR FROM (f."finishedAt" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo')::int::text, 2, '0') AS key,
            COUNT(*) FILTER (WHERE f.done)::int AS done, COUNT(*) FILTER (WHERE NOT f.done)::int AS "notDone"
          FROM hubsoft_finished_orders f WHERE ${inPeriod} GROUP BY 1`
      : prisma.$queryRaw<Array<{ key: string; done: number; notDone: number }>>`
          SELECT f."finishedDateKey" AS key,
            COUNT(*) FILTER (WHERE f.done)::int AS done, COUNT(*) FILTER (WHERE NOT f.done)::int AS "notDone"
          FROM hubsoft_finished_orders f WHERE ${inPeriod} GROUP BY 1`,
    prisma.$queryRaw<Array<{ key: string; done: number; notDone: number }>>`
      SELECT f.kind AS key, COUNT(*) FILTER (WHERE f.done)::int AS done, COUNT(*) FILTER (WHERE NOT f.done)::int AS "notDone"
      FROM hubsoft_finished_orders f WHERE ${inPeriod} GROUP BY 1`,
    prisma.$queryRaw<Array<{ key: string | null; done: number; notDone: number }>>`
      SELECT f.regional AS key, COUNT(*) FILTER (WHERE f.done)::int AS done, COUNT(*) FILTER (WHERE NOT f.done)::int AS "notDone"
      FROM hubsoft_finished_orders f WHERE ${inPeriod} GROUP BY 1`,
    prisma.$queryRaw<Array<{ reason: string | null; count: number }>>`
      SELECT f."closureReason" AS reason, COUNT(*)::int AS count
      FROM hubsoft_finished_orders f WHERE ${inPeriod} AND NOT f.done
      GROUP BY 1 ORDER BY 2 DESC LIMIT 8`,
    // Primeiro dia com volume de verdade (OS soltas antigas não contam).
    prisma.$queryRaw<Array<{ key: string }>>`
      SELECT f."finishedDateKey" AS key FROM hubsoft_finished_orders f
      GROUP BY 1 HAVING COUNT(*) >= 50 ORDER BY 1 LIMIT 1`,
    prisma.$queryRaw<Array<{ tid: number; done: number; days: number }>>`
      SELECT t.tid AS tid, COUNT(*) FILTER (WHERE f.done)::int AS done, COUNT(DISTINCT f."finishedDateKey")::int AS days
      FROM hubsoft_finished_orders f CROSS JOIN LATERAL unnest(f."technicianHubsoftIds") AS t(tid)
      WHERE ${prevPeriod} AND t.tid = ANY(${idArray})
      GROUP BY t.tid`,
    // 1ª OS iniciada no Hubsoft em cada dia (iniciada e finalizada no mesmo
    // dia). Quem só registra tudo no fim do dia aparece começando tarde.
    // Só dias com 3+ OS: uma OS solta à tarde não diz a que horas ele começou.
    prisma.$queryRaw<Array<{ tid: number; avgMin: number | null; days: number }>>`
      SELECT x.tid AS tid, AVG(x.first_min)::float AS "avgMin", COUNT(*)::int AS days FROM (
        SELECT t.tid, f."finishedDateKey",
          MIN(EXTRACT(HOUR FROM ${startLocal}) * 60 + EXTRACT(MINUTE FROM ${startLocal})) AS first_min
        FROM hubsoft_finished_orders f CROSS JOIN LATERAL unnest(f."technicianHubsoftIds") AS t(tid)
        WHERE ${inPeriod} AND t.tid = ANY(${idArray}) AND f."startedAt" IS NOT NULL
          AND to_char(${startLocal}, 'YYYY-MM-DD') = f."finishedDateKey"
          AND EXTRACT(HOUR FROM ${startLocal}) >= 5
        GROUP BY t.tid, f."finishedDateKey"
        HAVING COUNT(*) >= 3
      ) x GROUP BY x.tid`,
  ]);
  const prevById = new Map(prevTech.map((row) => [Number(row.tid), row]));
  const startById = new Map(firstStart.map((row) => [Number(row.tid), row]));

  const rows: TechnicianRow[] = perTech
    .map((row) => {
      const tech = info.get(Number(row.tid));
      return {
        hubsoftId: Number(row.tid),
        name: tech?.name ?? `Técnico ${row.tid}`,
        regional: tech?.regional ?? '—',
        done: row.done,
        notDone: row.notDone,
        days: row.days,
        avgSeconds: row.avgSec,
        firstStartMin: startById.get(Number(row.tid))?.avgMin ?? null,
        startDays: startById.get(Number(row.tid))?.days ?? 0,
        prevDone: prevById.get(Number(row.tid))?.done ?? 0,
        prevDays: prevById.get(Number(row.tid))?.days ?? 0,
      };
    })
    .filter((row) => !isTeamAccount(row.name))
    .sort((a, b) => b.done - a.done || a.notDone - b.notDone || a.name.localeCompare(b.name));

  // Linha do tempo completa (horas ou dias sem OS aparecem zerados).
  const byKey = new Map(timeline.map((row) => [row.key, row]));
  const keys: Array<{ key: string; label: string }> = [];
  if (period === 'dia') {
    const hours = timeline.map((row) => Number(row.key));
    const first = Math.min(7, ...hours);
    const last = Math.max(19, ...hours);
    for (let hour = first; hour <= last; hour++) keys.push({ key: String(hour).padStart(2, '0'), label: `${hour}h` });
  } else {
    for (let key = range.from; key <= range.to; key = addDays(key, 1)) {
      keys.push({ key, label: period === 'semana' ? `${weekday(key)} ${shortDay(key)}` : shortDay(key) });
    }
  }
  const timelineBuckets: Bucket[] = keys.map(({ key, label }) => ({
    key,
    label,
    done: byKey.get(key)?.done ?? 0,
    notDone: byKey.get(key)?.notDone ?? 0,
  }));

  const kindBuckets: Bucket[] = Object.keys(KIND_LABELS)
    .map((key) => {
      const row = byKind.find((item) => item.key === key);
      return { key, label: KIND_LABELS[key], done: row?.done ?? 0, notDone: row?.notDone ?? 0 };
    })
    .sort((a, b) => b.done - a.done);

  // Por regional do LOCAL da OS (uma vez cada OS, mesmo em dupla).
  const regionalBuckets: Bucket[] = byRegional
    .map((row) => ({ key: row.key ?? '—', label: row.key ?? 'Sem regional', done: row.done, notDone: row.notDone }))
    .sort((a, b) => b.done - a.done || compareRegionals(a.key, b.key));

  return {
    period,
    elapsedDays: Math.max(1, elapsedDays),
    from: range.from,
    to: range.to,
    label: range.label,
    previousLabel: range.previousLabel,
    totals: { done: totals[0]?.done ?? 0, notDone: totals[0]?.notDone ?? 0, avgSeconds: totals[0]?.avgSec ?? null },
    previous: { done: previous[0]?.done ?? 0, notDone: previous[0]?.notDone ?? 0 },
    technicians: rows,
    timeline: timelineBuckets,
    timelineTitle: period === 'dia' ? 'OS realizadas por hora' : 'OS realizadas por dia',
    byKind: kindBuckets,
    byRegional: regionalBuckets,
    notDoneReasons: reasons.map((row) => ({ reason: row.reason ?? 'Sem motivo informado', count: row.count })),
    oldestDay: oldest[0]?.key ?? null,
  };
}
