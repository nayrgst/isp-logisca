/* Motor de sincronização Hubsoft → ISP.

   O coletor Python grava ordens_servico_hubsoft.json (lista de OS) e
   status_coleta.json (estado da coleta) a cada 10 minutos. Aqui:
   - lemos o JSON quando ele muda (hash) e gravamos técnicos, cidades e OS;
   - copiamos o status da coleta para o banco (HubsoftSyncState), de onde o
     cronômetro lê — assim ele funciona até numa instância que não enxerga o
     arquivo (Vercel), desde que use o mesmo banco.

   Só o servidor que tem o arquivo (o Linux Mint do coletor) sincroniza. */

import { createHash } from 'crypto';
import { runtimeFs as fs, runtimePath as path } from '@/lib/runtimeFs';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { createInternalTechnicianCode } from '@/lib/technician';
import { NO_REGIONAL, isValidRegionalCode } from '@/lib/regional';
import { INFRA_COLUMN, isInfraCityName } from '@/lib/infra';
import {
  columnKey,
  groupedColumnName,
  hashOrder,
  normalizeKey,
  parseOrder,
  parseTechnicians,
  type ParsedOrder,
  type ParsedTechnician,
} from '@/lib/hubsoft/parse';
import { ACTIVE_STAGES, classifyLoad, isNotDoneClosure } from '@/lib/hubsoft/stages';
import { getTodayDateKey } from '@/lib/schedule';
import { syncLoadLedger, type LedgerOrder } from '@/lib/hubsoft/loadLedger';
import { regionalWhere, type RegionalScope } from '@/lib/access';
import { regionalForColumnName, SERRA_DOURADA_COLUMN, splitCityLabel } from '@/lib/hubsoft/locations';

const STATE_ID = 'hubsoft';
const DEFAULT_INTERVAL_SECONDS = 600;
const UPDATE_CHUNK = 100;

export function getHubsoftPaths() {
  const jsonPath = path.resolve(
    process.env.HUBSOFT_JSON_PATH ||
      path.join(process.cwd(), 'raspagem_de_dados', 'ordens_servico_hubsoft.json')
  );
  const statusPath = path.resolve(
    process.env.HUBSOFT_STATUS_PATH || path.join(path.dirname(jsonPath), 'status_coleta.json')
  );
  return { jsonPath, statusPath };
}

export async function isHubsoftFileAvailable() {
  try {
    await fs.access(getHubsoftPaths().jsonPath);
    return true;
  } catch {
    return false;
  }
}

/* ---------- status_coleta.json → banco ---------- */

interface CollectorStatus {
  em_coleta?: boolean;
  inicio_coleta_atual_iso?: string | null;
  ultima_atualizacao_iso?: string | null;
  proxima_atualizacao_iso?: string | null;
  intervalo_segundos?: number;
  sucesso?: boolean;
  erro?: string | null;
  total_os?: number | null;
}

async function readCollectorStatus(): Promise<CollectorStatus | null> {
  try {
    const raw = await fs.readFile(getHubsoftPaths().statusPath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as CollectorStatus) : null;
  } catch {
    return null;
  }
}

function toDate(value: unknown) {
  if (typeof value !== 'string' || !value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function collectorFields(status: CollectorStatus | null, fileMtime: Date | null) {
  const intervalSeconds =
    typeof status?.intervalo_segundos === 'number' && status.intervalo_segundos > 0
      ? status.intervalo_segundos
      : DEFAULT_INTERVAL_SECONDS;
  // Sem status_coleta.json (coletor antigo), a hora do arquivo é a referência.
  const lastUpdatedAt = toDate(status?.ultima_atualizacao_iso) ?? fileMtime;
  const nextUpdateAt =
    toDate(status?.proxima_atualizacao_iso) ??
    (lastUpdatedAt && !status?.em_coleta
      ? new Date(lastUpdatedAt.getTime() + intervalSeconds * 1000)
      : null);

  return {
    lastUpdatedAt,
    nextUpdateAt,
    collectStartedAt: status?.em_coleta ? toDate(status.inicio_coleta_atual_iso) : null,
    isCollecting: Boolean(status?.em_coleta),
    collectorSuccess: status?.sucesso !== false,
    collectorError: status?.erro ? String(status.erro).slice(0, 500) : null,
    intervalSeconds,
  };
}

async function statFile(filePath: string) {
  try {
    return await fs.stat(filePath);
  } catch {
    return null;
  }
}

let lastCollectorSnapshot = '';

/** Barato: só lê o status_coleta.json e grava no banco se algo mudou. */
export async function refreshCollectorStatus() {
  const { jsonPath } = getHubsoftPaths();
  const [status, stat] = await Promise.all([readCollectorStatus(), statFile(jsonPath)]);
  if (!stat && !status) return;

  const fields = collectorFields(status, stat?.mtime ?? null);
  const snapshot = JSON.stringify(fields);
  if (snapshot === lastCollectorSnapshot) return;

  await prisma.hubsoftSyncState.upsert({
    where: { id: STATE_ID },
    create: { id: STATE_ID, ...fields },
    update: fields,
  });
  lastCollectorSnapshot = snapshot;
}

/* ---------- Técnicos e cidades ---------- */

interface TechnicianStats {
  tech: ParsedTechnician;
  activeColumns: Map<string, { count: number; uf: string | null }>;
  anyColumns: Map<string, { count: number; uf: string | null }>;
}

function bump(map: Map<string, { count: number; uf: string | null }>, name: string | null, uf: string | null) {
  if (!name) return;
  const current = map.get(name);
  map.set(name, { count: (current?.count ?? 0) + 1, uf: current?.uf ?? uf });
}

function majority(map: Map<string, { count: number; uf: string | null }>) {
  let best: { name: string; uf: string | null } | null = null;
  let bestCount = 0;
  for (const [name, value] of map) {
    if (value.count > bestCount) {
      best = { name, uf: value.uf };
      bestCount = value.count;
    }
  }
  return best;
}

function techType(tech: ParsedTechnician): 'CLT' | 'TER' {
  return tech.hasTer ? 'TER' : 'CLT';
}

async function syncTechnicians(
  statsById: Map<number, TechnicianStats>,
  columns: Map<string, ColumnInfo>,
  now: Date,
  /** Restauração pelo admin: esses técnicos voltam para a cidade das OS deles. */
  resetIds: Set<string> = new Set()
) {
  const existing = await prisma.technician.findMany({
    select: { id: true, name: true, regional: true, hubsoftId: true, hubsoftName: true, type: true,
      hasInfra: true, hasIrr: true, hasClt: true, hasTer: true, source: true, cityId: true,
      placedManuallyAt: true },
  });
  await ensureSerraDouradaCity();
  // Técnico de infra vai sempre para o card INFRA da regional dele.
  const infraCityByRegional = await ensureInfraCities(
    Array.from(statsById.values())
      .filter(({ tech }) => tech.hasInfra && isValidRegionalCode(tech.regional))
      .map(({ tech }) => tech.regional)
  );
  const cityRows = (await prisma.city.findMany({ select: { id: true, name: true, regional: true } })).filter(
    (city) => !isInfraCityName(city.name)
  );
  const cityRegionalById = new Map(cityRows.map((city) => [city.id, city.regional] as const));
  const cityKeyById = new Map(cityRows.map((city) => [city.id, columnKey(city.name)] as const));
  const cityRegionalByKey = new Map(cityRows.map((city) => [columnKey(city.name), city.regional] as const));
  const regionalOfColumn = (name: string) => {
    const key = columnKey(name);
    return cityRegionalByKey.get(key) ?? columnRegional(columns.get(key));
  };
  /* A regional do técnico é a do cadastro do Hubsoft (prefixo do nome,
     "DF04-INF-CLT - Fulano"). Ele só é posto em colunas dessa regional: antes
     ia para onde estavam as OS e aparecia em regional alheia (ex.: INFRA da
     DF04 que atendeu em Santa Maria caía na DF03). Sem regional no nome, vale
     o local das OS como antes. */
  const ownColumns = (
    map: Map<string, { count: number; uf: string | null }>,
    regional: string
  ) =>
    isValidRegionalCode(regional)
      ? new Map(Array.from(map).filter(([name]) => regionalOfColumn(name) === regional))
      : map;
  const ownPlace = (stats: TechnicianStats, activeOnly = false) =>
    majority(ownColumns(stats.activeColumns, stats.tech.regional)) ??
    (activeOnly ? null : majority(ownColumns(stats.anyColumns, stats.tech.regional)));

  // Técnico fora da própria regional, ou numa coluna sem OS dele: vai para a
  // coluna da regional dele com mais OS. Sem nenhuma lá, fica sem cidade na
  // regional dele (aparece no card Ausente dela).
  const relocations: Array<{ id: string; place: { name: string; uf: string | null } }> = [];
  const unplaced: Array<{ id: string; regional: string }> = [];
  const infraMoves: Array<{ id: string; cityId: string; regional: string }> = [];
  const byHubsoftId = new Map(
    existing.filter((t) => t.hubsoftId !== null).map((t) => [t.hubsoftId as number, t])
  );
  const unlinked = existing.filter((t) => t.hubsoftId === null);
  const claimed = new Set<string>();

  const updates: Prisma.PrismaPromise<unknown>[] = [];
  const toCreate: TechnicianStats[] = [];
  let linked = 0;

  for (const stats of statsById.values()) {
    const { tech } = stats;
    const flags = { hasInfra: tech.hasInfra, hasIrr: tech.hasIrr, hasClt: tech.hasClt, hasTer: tech.hasTer };
    const current = byHubsoftId.get(tech.hubsoftId);

    if (current) {
      // Restauração pelo admin: volta para a cidade da maioria das OS (as
      // abertas; sem nenhuma aberta, qualquer uma se ele estava sem cidade).
      const own = tech.regional;
      const strict = isValidRegionalCode(own);
      const cityRegional = current.cityId ? cityRegionalById.get(current.cityId) ?? null : null;
      const outsideOwn = strict && (current.cityId !== null ? cityRegional !== own : current.regional !== own);
      const infraCityId = tech.hasInfra ? infraCityByRegional.get(own) : undefined;
      if (infraCityId) {
        if (current.cityId !== infraCityId) infraMoves.push({ id: current.id, cityId: infraCityId, regional: own });
      } else if (resetIds.has(current.id)) {
        const place = ownPlace(stats, Boolean(current.cityId) && !outsideOwn);
        if (place && (!current.cityId || cityKeyById.get(current.cityId) !== columnKey(place.name))) {
          relocations.push({ id: current.id, place });
        } else if (!place && outsideOwn) {
          unplaced.push({ id: current.id, regional: own });
        }
      // Lotação definida à mão (supervisor arrastou / moveu) fica onde está.
      } else if (!current.placedManuallyAt) {
        if (outsideOwn) {
          const place = ownPlace(stats);
          if (place) relocations.push({ id: current.id, place });
          else unplaced.push({ id: current.id, regional: own });
        } else if (current.cityId && stats.activeColumns.size > 0) {
          // Na regional certa, mas numa coluna sem nenhuma OS aberta dele.
          const activeRegionals = new Set(
            Array.from(ownColumns(stats.activeColumns, own).keys()).map(regionalOfColumn).filter(Boolean)
          );
          const place = ownPlace(stats, true);
          if (place && cityRegional && activeRegionals.size > 0 && !activeRegionals.has(cityRegional)) {
            relocations.push({ id: current.id, place });
          }
        }
      }
      const changed =
        current.hubsoftName !== tech.hubsoftName ||
        current.hasInfra !== flags.hasInfra ||
        current.hasIrr !== flags.hasIrr ||
        current.hasClt !== flags.hasClt ||
        current.hasTer !== flags.hasTer;
      if (changed) {
        updates.push(
          prisma.technician.update({
            where: { id: current.id },
            data: { hubsoftName: tech.hubsoftName, ...flags, hubsoftSeenAt: now },
          })
        );
      }
      continue;
    }

    // Técnico cadastrado à mão antes da integração: liga pelo nome, na mesma
    // regional, e mantém lotação, dupla, ausência e apoio como estão.
    const personKey = normalizeKey(tech.personName);
    const candidates = unlinked.filter((manual) => {
      if (claimed.has(manual.id) || manual.regional !== tech.regional) return false;
      const manualKey = normalizeKey(manual.name);
      return manualKey === personKey || personKey.startsWith(`${manualKey} `);
    });
    if (candidates.length === 1) {
      const manual = candidates[0];
      claimed.add(manual.id);
      linked++;
      updates.push(
        prisma.technician.update({
          where: { id: manual.id },
          data: { hubsoftId: tech.hubsoftId, hubsoftName: tech.hubsoftName, ...flags, hubsoftSeenAt: now },
        })
      );
      continue;
    }

    toCreate.push(stats);
  }

  for (let index = 0; index < updates.length; index += UPDATE_CHUNK) {
    await prisma.$transaction(updates.slice(index, index + UPDATE_CHUNK));
  }
  // Técnico sem mudança não é regravado (mesmo motivo das OS: cota do Neon).

  if (unplaced.length > 0) {
    const ops = unplaced.map(({ id, regional }) =>
      prisma.technician.update({
        where: { id },
        data: { cityId: null, supportCityId: null, regional, sharedCellId: null, order: 5000 },
      })
    );
    for (let index = 0; index < ops.length; index += UPDATE_CHUNK) {
      await prisma.$transaction(ops.slice(index, index + UPDATE_CHUNK));
    }
  }

  if (infraMoves.length > 0) {
    const ops = infraMoves.map(({ id, cityId, regional }) =>
      prisma.technician.update({ where: { id }, data: { cityId, regional, sharedCellId: null, order: 5000 } })
    );
    for (let index = 0; index < ops.length; index += UPDATE_CHUNK) {
      await prisma.$transaction(ops.slice(index, index + UPDATE_CHUNK));
    }
  }

  if (relocations.length > 0) {
    const cityByKey = await ensureCities(
      relocations
        .map(({ place }) => {
          const key = columnKey(place.name);
          return { key, name: place.name, uf: place.uf, regional: regionalOfColumn(place.name) };
        })
        .filter((item): item is { key: string; name: string; uf: string | null; regional: string } =>
          Boolean(item.regional)
        )
    );
    const moves = relocations.flatMap(({ id, place }) => {
      const city = cityByKey.get(columnKey(place.name));
      return city
        ? [
            prisma.technician.update({
              where: { id },
              data: { cityId: city.id, regional: city.regional, order: 5000, onLeave: false },
            }),
          ]
        : [];
    });
    for (let index = 0; index < moves.length; index += UPDATE_CHUNK) {
      await prisma.$transaction(moves.slice(index, index + UPDATE_CHUNK));
    }
  }

  let created = 0;
  if (toCreate.length > 0) {
    // Coluna inicial = cidade onde está a maioria das OS ativas (ou de
    // qualquer OS). Depois disso a lotação é do quadro: a sincronização não
    // move ninguém de novo.
    const placement = new Map(
      toCreate.map((stats) => [
        stats.tech.hubsoftId,
        stats.tech.hasInfra && infraCityByRegional.has(stats.tech.regional) ? null : ownPlace(stats),
      ])
    );
    const cityByKey = await ensureCities(
      toCreate
        .map((stats) => placement.get(stats.tech.hubsoftId))
        .filter((place): place is { name: string; uf: string | null } => Boolean(place))
        .map((place) => {
          const key = columnKey(place.name);
          return { key, name: place.name, uf: place.uf, regional: columnRegional(columns.get(key)) };
        })
        .filter((item): item is { key: string; name: string; uf: string | null; regional: string } =>
          Boolean(item.regional)
        )
    );

    const orderBase = new Map<string, number>();
    const data: Prisma.TechnicianCreateManyInput[] = toCreate.map((stats) => {
      const { tech } = stats;
      const place = placement.get(tech.hubsoftId);
      const infraCityId = tech.hasInfra ? infraCityByRegional.get(tech.regional) : undefined;
      const city = infraCityId
        ? { id: infraCityId, regional: tech.regional }
        : place
          ? cityByKey.get(columnKey(place.name)) ?? null
          : null;
      // Coluna sempre da regional do cadastro (ownPlace); sem coluna, a do nome.
      const regional = city?.regional ?? tech.regional;
      const cityId = city?.id ?? null;
      const orderKey = `${regional}|${cityId ?? 'ausente'}`;
      const order = (orderBase.get(orderKey) ?? 1000) + 1;
      orderBase.set(orderKey, order);

      return {
        code: createInternalTechnicianCode(),
        name: tech.personName,
        type: techType(tech),
        regional,
        hubsoftId: tech.hubsoftId,
        hubsoftName: tech.hubsoftName,
        hubsoftSeenAt: now,
        hasInfra: tech.hasInfra,
        hasIrr: tech.hasIrr,
        hasClt: tech.hasClt,
        hasTer: tech.hasTer,
        source: 'HUBSOFT',
        cityId,
        onLeave: cityId === null,
        order,
      };
    });
    const result = await prisma.technician.createMany({ data, skipDuplicates: true });
    created = result.count;
  }

  return { created, linked, updated: updates.length - linked, relocated: relocations.length + infraMoves.length };
}

/* ---------- Colunas (cidades) ---------- */

interface ColumnInfo {
  name: string;
  uf: string | null;
  /** Regional da tabela de cidades/bairros. */
  fixed: string | null;
  /** Votos pela regional do nome dos técnicos (lugar fora da tabela). */
  votes: Map<string, number>;
}

function columnRegional(info: ColumnInfo | undefined) {
  if (!info) return null;
  if (info.fixed) return info.fixed;
  let best: string | null = null;
  let bestCount = 0;
  for (const [regional, count] of info.votes) {
    if (count > bestCount) {
      best = regional;
      bestCount = count;
    }
  }
  return best;
}

/** Card INFRA de cada regional (cria o que faltar). Fica fora das chaves de
    coluna: tem um por regional, com o mesmo nome. */
/** Coluna da escala de Serra Dourada (DF03): a supervisão escala técnicos
    nela como apoio. Existe sempre, mesmo sem OS (some do quadro se vazia). */
async function ensureSerraDouradaCity() {
  await prisma.city.createMany({
    data: [{ name: SERRA_DOURADA_COLUMN, regional: 'DF03', source: 'MANUAL', order: 900 }],
    skipDuplicates: true,
  });
}

async function ensureInfraCities(regionals: string[]) {
  const wanted = Array.from(new Set(regionals));
  if (wanted.length === 0) return new Map<string, string>();
  const existing = await prisma.city.findMany({
    where: { regional: { in: wanted } },
    select: { id: true, name: true, regional: true },
  });
  const byRegional = new Map(
    existing.filter((city) => isInfraCityName(city.name)).map((city) => [city.regional, city.id] as const)
  );
  const missing = wanted.filter((regional) => !byRegional.has(regional));
  if (missing.length > 0) {
    const created = await prisma.city.createManyAndReturn({
      data: missing.map((regional) => ({ name: INFRA_COLUMN, regional, source: 'HUBSOFT', order: 999 })),
      skipDuplicates: true,
      select: { id: true, regional: true },
    });
    for (const city of created) byRegional.set(city.regional, city.id);
  }
  return byRegional;
}

/** Colunas criadas para técnicos novos. Uma coluna por lugar, em qualquer regional. */
async function ensureCities(wanted: Array<{ key: string; name: string; uf: string | null; regional: string }>) {
  const existing = await prisma.city.findMany({ select: { id: true, name: true, regional: true } });
  const byKey = new Map<string, { id: string; regional: string }>();
  for (const city of existing) {
    const key = columnKey(city.name);
    if (!byKey.has(key)) byKey.set(key, { id: city.id, regional: city.regional });
  }

  const missing = new Map<string, { key: string; name: string; uf: string | null; regional: string }>();
  for (const item of wanted) {
    if (!byKey.has(item.key) && !missing.has(item.key)) missing.set(item.key, item);
  }

  if (missing.size > 0) {
    const counts = await prisma.city.groupBy({ by: ['regional'], _count: { _all: true } });
    const nextOrder = new Map(counts.map((row) => [row.regional, row._count._all]));
    const created = await prisma.city.createManyAndReturn({
      data: Array.from(missing.values()).map((item) => {
        const order = nextOrder.get(item.regional) ?? 0;
        nextOrder.set(item.regional, order + 1);
        return { name: item.name, regional: item.regional, uf: item.uf, source: 'HUBSOFT', order };
      }),
      skipDuplicates: true,
      select: { id: true, name: true, regional: true },
    });
    for (const city of created) byKey.set(columnKey(city.name), { id: city.id, regional: city.regional });
  }

  return byKey;
}

/* Deixa as colunas de acordo com a tabela de regionais:
   - lugar da tabela: a coluna vai para a regional da tabela;
   - mesmo lugar repetido em várias regionais ("Goiânia" em GO01, GO02, MT01…):
     vira uma coluna só, e os técnicos (e escalas do dia) vão para ela;
   - técnicos lotados na coluna ficam com a regional dela.
   Lugar fora da tabela com uma coluna só não muda (vale o cadastro). */
async function reconcileCities(columns: Map<string, ColumnInfo>) {
  const cities = await prisma.city.findMany({
    select: { id: true, name: true, regional: true, source: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  const staffed = await prisma.technician.findMany({
    where: { cityId: { not: null } },
    select: { cityId: true, regional: true },
  });
  const regionalsByCity = new Map<string, Set<string>>();
  for (const technician of staffed) {
    const set = regionalsByCity.get(technician.cityId as string) ?? new Set<string>();
    set.add(technician.regional);
    regionalsByCity.set(technician.cityId as string, set);
  }
  const groups = new Map<string, typeof cities>();
  for (const city of cities) {
    if (isInfraCityName(city.name)) continue; // um por regional, de propósito
    const key = columnKey(city.name);
    groups.set(key, [...(groups.get(key) ?? []), city]);
  }

  let retagged = 0;
  let merged = 0;
  let movedTechnicians = 0;

  for (const [key, group] of groups) {
    const mapped = group.map((city) => regionalForColumnName(city.name)).find(Boolean) ?? null;
    if (!mapped && group.length === 1) continue;

    const manual = group.filter((city) => city.source !== 'HUBSOFT');
    const target =
      mapped ??
      (manual.length === 1 ? manual[0].regional : null) ??
      columnRegional(columns.get(key)) ??
      group[0].regional;

    // Bairros que viram uma coluna só ("Samambaia Sul" → "Samambaia").
    const groupName = groupedColumnName(group[0].name);
    const canonical =
      (groupName ? group.find((city) => city.regional === target && city.name === groupName) : undefined) ??
      group.find((city) => city.regional === target && city.source !== 'HUBSOFT') ??
      group.find((city) => city.regional === target) ??
      manual[0] ??
      group[0];
    const duplicates = group.filter((city) => city.id !== canonical.id);
    const staffRegionals = regionalsByCity.get(canonical.id);
    const staffOk = !staffRegionals || (staffRegionals.size === 1 && staffRegionals.has(target));
    const rename = groupName && canonical.name !== groupName ? groupName : null;
    if (duplicates.length === 0 && canonical.regional === target && staffOk && !rename) continue;

    const operations: Prisma.PrismaPromise<unknown>[] = [];
    for (const duplicate of duplicates) {
      operations.push(
        prisma.technician.updateMany({ where: { cityId: duplicate.id }, data: { cityId: canonical.id } }),
        prisma.technician.updateMany({ where: { supportCityId: duplicate.id }, data: { supportCityId: canonical.id } }),
        prisma.technicianDayPlan.updateMany({ where: { cityId: duplicate.id }, data: { cityId: canonical.id } }),
        prisma.technicianDayPlan.updateMany({
          where: { supportCityId: duplicate.id },
          data: { supportCityId: canonical.id },
        }),
        prisma.city.delete({ where: { id: duplicate.id } })
      );
    }
    if (canonical.regional !== target || rename) {
      operations.push(
        prisma.city.update({ where: { id: canonical.id }, data: { regional: target, ...(rename ? { name: rename } : {}) } })
      );
      if (canonical.regional !== target) retagged++;
    }
    operations.push(
      prisma.technician.updateMany({
        where: { cityId: canonical.id, regional: { not: target } },
        data: { regional: target },
      })
    );

    const results = await prisma.$transaction(operations);
    const last = results[results.length - 1] as { count: number };
    movedTechnicians += last.count;
    merged += duplicates.length;
  }

  return { retagged, merged, movedTechnicians };
}

/* ---------- OS ---------- */

async function syncOrders(
  orders: ParsedOrder[],
  regionalByHubsoftId: Map<number, string>,
  regionalByColumn: Map<string, string>,
  now: Date
) {
  const existing = await prisma.hubsoftOrder.findMany({
    select: { id: true, contentHash: true, lastTechnicianIds: true, assignedHubsoftIds: true, stage: true,
      status: true, scheduledDateKey: true, technicianHubsoftIds: true },
  });
  const todayKey = getTodayDateKey();
  const existingById = new Map(existing.map((order) => [order.id, order]));

  const toCreate: Prisma.HubsoftOrderCreateManyInput[] = [];
  const updates: Prisma.PrismaPromise<unknown>[] = [];
  const unchangedIds: number[] = [];
  const reschedules: Prisma.HubsoftRescheduleCreateManyInput[] = [];
  const transfers: Prisma.HubsoftTransferCreateManyInput[] = [];
  const ledgerOrders: LedgerOrder[] = [];
  const finished: Prisma.HubsoftFinishedOrderCreateManyInput[] = [];
  let rescheduledWithoutTech = 0;

  for (const order of orders) {
    const previous = existingById.get(order.id);
    const current = order.technicianHubsoftIds;
    // O Hubsoft limpa `tecnicos` ao reagendar: guarda quem estava com a OS.
    const lastTechnicianIds = current.length > 0 ? current : previous?.lastTechnicianIds ?? [];
    const assignedHubsoftIds = current.length > 0 ? current : lastTechnicianIds;
    if (current.length === 0 && assignedHubsoftIds.length > 0) rescheduledWithoutTech++;
    ledgerOrders.push({
      id: order.id,
      number: order.number,
      status: order.status,
      stage: order.stage,
      typeDescription: order.typeDescription,
      clientName: order.clientName,
      cityName: order.cityName,
      scheduledDateKey: order.scheduledDateKey,
      finishedAt: order.finishedAt,
      finishedDateKey: order.finishedDateKey,
      closureReason: order.closureReason,
      technicianHubsoftIds: current,
      assignedHubsoftIds,
      previousAssignedHubsoftIds: previous ? previous.assignedHubsoftIds : null,
    });

    // Regional pelo LOCAL da OS (tabela de cidades/bairros → coluna); sem
    // endereço, cai na regional do técnico.
    const regional =
      order.locationRegional ??
      (order.cityName ? regionalByColumn.get(columnKey(order.cityName)) : undefined) ??
      assignedHubsoftIds.map((id) => regionalByHubsoftId.get(id)).find((value) => value && value !== NO_REGIONAL) ??
      null;
    const contentHash = hashOrder(order, assignedHubsoftIds, lastTechnicianIds) + (regional ?? '');

    if (previous && previous.contentHash === contentHash) {
      unchangedIds.push(order.id);
      continue;
    }

    // Finalizada nova ou que mudou: vai para o arquivo dos Relatórios.
    if (order.status === 'finalizado' && order.finishedAt && order.finishedDateKey) {
      finished.push({
        id: order.id,
        number: order.number,
        typeDescription: order.typeDescription,
        kind: classifyLoad(order.typeDescription),
        done: !isNotDoneClosure(order.closureReason),
        closureReason: order.closureReason,
        regional,
        cityName: order.cityName,
        technicianHubsoftIds: assignedHubsoftIds,
        scheduledAt: order.scheduledAt,
        startedAt: order.startedAt,
        finishedAt: order.finishedAt,
        finishedDateKey: order.finishedDateKey,
      });
    }

    const data = {
      number: order.number,
      status: order.status,
      stage: order.stage,
      destination: order.destination,
      typeDescription: order.typeDescription,
      technicianHubsoftIds: current,
      lastTechnicianIds,
      assignedHubsoftIds,
      regional,
      uf: order.uf,
      cityName: order.cityName,
      district: order.district,
      address: order.address,
      reference: order.reference,
      // Localização do cliente não é guardada (segurança).
      latitude: null,
      longitude: null,
      clientCode: order.clientCode,
      clientName: order.clientName,
      shift: order.shift,
      scheduledAt: order.scheduledAt,
      scheduledDateKey: order.scheduledDateKey,
      startedAt: order.startedAt,
      finishedAt: order.finishedAt,
      finishedDateKey: order.finishedDateKey,
      closureReason: order.closureReason,
      closureDescription: order.closureDescription,
      contentHash,
      lastSeenAt: now,
    };

    // OS aberta que foi adiada: guarda o dia de onde saiu e quem estava com
    // ela (o Hubsoft troca a data e ela sumiria do quadro daquele dia).
    if (
      previous?.scheduledDateKey &&
      previous.status !== 'finalizado' &&
      order.status !== 'finalizado' &&
      // Adiada (data maior) ou sem data; antecipar não é reagendar.
      (!order.scheduledDateKey || order.scheduledDateKey > previous.scheduledDateKey) &&
      previous.assignedHubsoftIds.length > 0
    ) {
      reschedules.push({
        orderId: order.id,
        dateKey: previous.scheduledDateKey,
        toDateKey: order.scheduledDateKey,
        technicianHubsoftIds: previous.assignedHubsoftIds,
      });
    }

    // OS pendente que passou para outro técnico: quem saiu continua vendo a OS
    // no dia da carga (hoje, se ela já estava atrasada; senão, o dia dela).
    // Vale também quando, entre duas coletas, ela trocou de técnico e já foi
    // finalizada ou posicionada (aguardando agendamento) por quem recebeu.
    // Se estava aguardando agendamento, quem a tinha já a posicionou: é
    // reagendamento dele, não transferência.
    if (previous?.status === 'pendente' && current.length > 0) {
      const leavers = previous.technicianHubsoftIds.filter((id) => !current.includes(id));
      const scheduled = previous.scheduledDateKey ?? todayKey;
      const dateKey = scheduled > todayKey ? scheduled : todayKey;
      for (const fromHubsoftId of leavers) {
        transfers.push({ orderId: order.id, fromHubsoftId, toHubsoftIds: current, dateKey });
      }
    }

    if (!previous) {
      toCreate.push({ id: order.id, ...data, firstSeenAt: now, stageChangedAt: now });
    } else {
      updates.push(
        prisma.hubsoftOrder.update({
          where: { id: order.id },
          data: previous.stage !== order.stage ? { ...data, stageChangedAt: now } : data,
        })
      );
    }
  }

  if (toCreate.length > 0) {
    for (let index = 0; index < toCreate.length; index += 1000) {
      await prisma.hubsoftOrder.createMany({ data: toCreate.slice(index, index + 1000), skipDuplicates: true });
    }
  }
  for (let index = 0; index < updates.length; index += UPDATE_CHUNK) {
    await prisma.$transaction(updates.slice(index, index + UPDATE_CHUNK));
  }
  if (reschedules.length > 0) {
    await prisma.hubsoftReschedule.createMany({ data: reschedules, skipDuplicates: true });
  }
  if (transfers.length > 0) {
    await prisma.hubsoftTransfer.createMany({ data: transfers, skipDuplicates: true });
  }
  await archiveFinishedOrders(finished, now);
  const ledger = await syncLoadLedger(ledgerOrders, todayKey, now);
  // Histórico de reagendadas e transferidas: o mesmo período que o coletor consulta.
  const historyLimit = new Date(now.getTime() - RESCHEDULE_RETENTION_MS);
  await prisma.hubsoftReschedule.deleteMany({ where: { createdAt: { lt: historyLimit } } });
  await prisma.hubsoftTransfer.deleteMany({ where: { createdAt: { lt: historyLimit } } });
  // OS sem mudança não são regravadas: atualizar só o lastSeenAt reescrevia
  // ~15 mil linhas a cada ciclo e estourou a cota do Neon (plano gratuito).

  // O JSON já aplica a retenção (finalizadas 48h, sem verificação 48h): o que
  // saiu dele sai do ISP também.
  const presentIds = orders.map((order) => order.id);
  const removed = await prisma.hubsoftOrder.deleteMany({ where: { id: { notIn: presentIds } } });

  return {
    created: toCreate.length,
    updated: updates.length,
    unchanged: unchangedIds.length,
    removed: removed.count,
    rescheduledWithoutTech,
    rescheduledFromDay: reschedules.length,
    transferred: transfers.length,
    ledgerEntered: ledger.entered,
    ledgerChanged: ledger.changed,
  };
}

const RESCHEDULE_RETENTION_MS = 15 * 24 * 60 * 60 * 1000;

/** Quanto tempo as OS finalizadas ficam no arquivo dos Relatórios. */
const FINISHED_RETENTION_DAYS = 60;

async function archiveFinishedOrders(rows: Prisma.HubsoftFinishedOrderCreateManyInput[], now: Date) {
  for (let index = 0; index < rows.length; index += 1000) {
    const chunk = rows.slice(index, index + 1000);
    await prisma.$transaction([
      prisma.hubsoftFinishedOrder.deleteMany({ where: { id: { in: chunk.map((row) => row.id) } } }),
      prisma.hubsoftFinishedOrder.createMany({ data: chunk }),
    ]);
  }
  const limit = new Date(now.getTime() - FINISHED_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  await prisma.hubsoftFinishedOrder.deleteMany({ where: { finishedAt: { lt: limit } } });
}

/* ---------- Sincronização completa ---------- */

export interface HubsoftSyncResult {
  skipped: boolean;
  reason?: string;
  durationMs: number;
  totalOs?: number;
  technicians?: { created: number; linked: number; updated: number; relocated: number; total: number };
  orders?: Awaited<ReturnType<typeof syncOrders>>;
  cities?: Awaited<ReturnType<typeof reconcileCities>>;
  totalRegionais?: number;
}

const globalForSync = globalThis as unknown as { hubsoftSyncRunning?: Promise<HubsoftSyncResult> | null };

/** Lê o JSON e grava no banco. Uma por vez: chamadas simultâneas esperam a mesma. */
export type HubsoftResetResult = HubsoftSyncResult & {
  reset: { technicians: number; removals: number; dayPlans: number };
};

/* "Restaurar pelo Hubsoft" (só admin): desfaz os ajustes manuais nas regionais
   escolhidas e deixa o quadro igual ao Hubsoft. Para os técnicos ligados ao
   Hubsoft dessas regionais:
   - devolve as OS tiradas da carga;
   - apaga os planos do dia de hoje em diante (lugar, Ausente, dupla e apoio do dia);
   - tira a marca de "colocado à mão" e a ausência (com o motivo);
   - sincroniza e põe cada um na cidade da maioria das OS dele.
   Técnicos só manuais (sem Hubsoft) não mudam. */
export async function resetToHubsoft(scope: RegionalScope): Promise<HubsoftResetResult> {
  // Espera a sincronização em andamento (do coletor) terminar.
  while (globalForSync.hubsoftSyncRunning) {
    await globalForSync.hubsoftSyncRunning.catch(() => null);
  }

  const run = (async () => {
    const technicians = await prisma.technician.findMany({
      where: { hubsoftId: { not: null }, ...regionalWhere(scope) },
      select: { id: true, hubsoftId: true },
    });
    const ids = technicians.map((technician) => technician.id);
    const hubsoftIds = technicians.map((technician) => technician.hubsoftId as number);
    const today = getTodayDateKey();

    const [removals, dayPlans] = await prisma.$transaction([
      prisma.hubsoftLoadRemoval.deleteMany({ where: { technicianHubsoftId: { in: hubsoftIds } } }),
      prisma.technicianDayPlan.deleteMany({ where: { technicianId: { in: ids }, dateKey: { gte: today } } }),
      prisma.technician.updateMany({
        where: { id: { in: ids } },
        data: { placedManuallyAt: null, onLeave: false, absenceReason: null },
      }),
    ]);

    const result = await runSync({ force: true, resetIds: new Set(ids) });
    return {
      ...result,
      reset: { technicians: ids.length, removals: removals.count, dayPlans: dayPlans.count },
    };
  })();

  const shared = run.finally(() => {
    globalForSync.hubsoftSyncRunning = null;
  });
  globalForSync.hubsoftSyncRunning = shared;
  return shared;
}

export function syncHubsoftFromFile(options: { force?: boolean } = {}): Promise<HubsoftSyncResult> {
  if (globalForSync.hubsoftSyncRunning) return globalForSync.hubsoftSyncRunning;

  const run = runSync(options).finally(() => {
    globalForSync.hubsoftSyncRunning = null;
  });
  globalForSync.hubsoftSyncRunning = run;
  return run;
}

async function runSync({
  force = false,
  resetIds,
}: {
  force?: boolean;
  resetIds?: Set<string>;
}): Promise<HubsoftSyncResult> {
  const startedAt = Date.now();
  const now = new Date();
  const { jsonPath } = getHubsoftPaths();

  const stat = await statFile(jsonPath);
  const status = await readCollectorStatus();
  const collector = collectorFields(status, stat?.mtime ?? null);

  if (!stat) {
    await prisma.hubsoftSyncState.upsert({
      where: { id: STATE_ID },
      create: { id: STATE_ID, ...collector, lastError: `Arquivo não encontrado: ${jsonPath}` },
      update: { ...collector, lastError: `Arquivo não encontrado: ${jsonPath}` },
    });
    throw new Error(`Arquivo do coletor não encontrado: ${jsonPath}`);
  }

  try {
    const buffer = await fs.readFile(jsonPath);
    const fileHash = createHash('sha1').update(buffer).digest('hex');
    const state = await prisma.hubsoftSyncState.findUnique({ where: { id: STATE_ID } });

    if (!force && state?.fileHash === fileHash) {
      await prisma.hubsoftSyncState.update({
        where: { id: STATE_ID },
        data: { ...collector, fileMtime: stat.mtime, lastError: null },
      });
      return { skipped: true, reason: 'JSON sem mudanças', durationMs: Date.now() - startedAt };
    }

    const raw = JSON.parse(buffer.toString('utf8'));
    if (!Array.isArray(raw)) throw new Error('ordens_servico_hubsoft.json não é uma lista de OS');

    const orders: ParsedOrder[] = [];
    const statsById = new Map<number, TechnicianStats>();

    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const order = parseOrder(item);
      if (!order) continue;
      orders.push(order);

      const isActive = (ACTIVE_STAGES as string[]).includes(order.stage) || order.stage === 'REAGENDADA';
      for (const tech of parseTechnicians(item)) {
        const stats =
          statsById.get(tech.hubsoftId) ??
          { tech, activeColumns: new Map(), anyColumns: new Map() };
        bump(stats.anyColumns, order.cityName, order.uf);
        if (isActive) bump(stats.activeColumns, order.cityName, order.uf);
        statsById.set(tech.hubsoftId, stats);
      }
    }

    // JSON vazio com base cheia é quase sempre coleta quebrada: não zera o ISP.
    const currentCount = await prisma.hubsoftOrder.count();
    if (orders.length === 0 && currentCount > 50) {
      throw new Error('JSON do coletor veio sem nenhuma OS; sincronização ignorada para não apagar a base');
    }

    // Coluna de cada OS: regional da tabela ou, fora dela, votos dos técnicos.
    const columns = new Map<string, ColumnInfo>();
    for (const order of orders) {
      if (!order.cityName) continue;
      const key = columnKey(order.cityName);
      const info =
        columns.get(key) ??
        { name: order.cityName, uf: order.uf ?? splitCityLabel(order.cityName).uf, fixed: null, votes: new Map() };
      if (order.locationRegional) info.fixed = order.locationRegional;
      for (const id of order.technicianHubsoftIds) {
        const regional = statsById.get(id)?.tech.regional;
        if (regional && regional !== NO_REGIONAL) info.votes.set(regional, (info.votes.get(regional) ?? 0) + 1);
      }
      columns.set(key, info);
    }

    const cityResult = await reconcileCities(columns);
    const technicians = await syncTechnicians(statsById, columns, now, resetIds);
    // Colunas novas já nascem na regional certa; uma segunda passada só
    // acerta técnicos ligados por nome que estavam noutra regional.
    await reconcileCities(columns);
    const cityRows = await prisma.city.findMany({ select: { name: true, regional: true } });
    const regionalByColumn = new Map(cityRows.map((city) => [columnKey(city.name), city.regional] as const));
    for (const [key, info] of columns) {
      const regional = columnRegional(info);
      if (regional && !regionalByColumn.has(key)) regionalByColumn.set(key, regional);
    }

    const linkedTechs = await prisma.technician.findMany({
      where: { hubsoftId: { not: null } },
      select: { hubsoftId: true, regional: true },
    });
    const regionalByHubsoftId = new Map(linkedTechs.map((t) => [t.hubsoftId as number, t.regional]));
    for (const stats of statsById.values()) {
      if (!regionalByHubsoftId.has(stats.tech.hubsoftId)) {
        regionalByHubsoftId.set(stats.tech.hubsoftId, stats.tech.regional);
      }
    }

    const orderResult = await syncOrders(orders, regionalByHubsoftId, regionalByColumn, now);
    const regionals = new Set(
      Array.from(regionalByColumn.values()).filter((regional) => regional !== NO_REGIONAL)
    );
    const durationMs = Date.now() - startedAt;

    const stateData = {
      ...collector,
      fileMtime: stat.mtime,
      fileHash,
      lastSyncedDbAt: new Date(),
      lastSyncMs: durationMs,
      totalOs: orders.length,
      totalRegionais: regionals.size,
      totalTechnicians: statsById.size,
      lastError: null,
    };
    await prisma.hubsoftSyncState.upsert({
      where: { id: STATE_ID },
      create: { id: STATE_ID, ...stateData },
      update: stateData,
    });
    lastCollectorSnapshot = JSON.stringify(collector);

    return {
      skipped: false,
      durationMs,
      totalOs: orders.length,
      technicians: { ...technicians, total: statsById.size },
      cities: cityResult,
      orders: orderResult,
      totalRegionais: regionals.size,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await prisma.hubsoftSyncState
      .upsert({
        where: { id: STATE_ID },
        create: { id: STATE_ID, ...collector, lastError: message.slice(0, 500) },
        update: { ...collector, lastError: message.slice(0, 500) },
      })
      .catch(() => undefined);
    throw error;
  }
}

/* ---------- Estado para a API / cronômetro ---------- */

export interface HubsoftSyncStatus {
  lastUpdatedAt: string | null;
  nextUpdateAt: string | null;
  collectStartedAt: string | null;
  isCollecting: boolean;
  collectorSuccess: boolean;
  collectorError: string | null;
  intervalSeconds: number;
  lastSyncedDbAt: string | null;
  totalOs: number;
  totalRegionais: number;
  totalTechnicians: number;
  lastError: string | null;
  serverTime: string;
  canSyncNow: boolean;
}

export async function getHubsoftSyncStatus(): Promise<HubsoftSyncStatus> {
  const [state, canSyncNow] = await Promise.all([
    prisma.hubsoftSyncState.findUnique({ where: { id: STATE_ID } }),
    isHubsoftFileAvailable(),
  ]);
  const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);
  const intervalSeconds = state?.intervalSeconds ?? DEFAULT_INTERVAL_SECONDS;
  const nextUpdateAt =
    state?.nextUpdateAt ??
    (state?.lastUpdatedAt && !state.isCollecting
      ? new Date(state.lastUpdatedAt.getTime() + intervalSeconds * 1000)
      : null);

  return {
    lastUpdatedAt: iso(state?.lastUpdatedAt),
    nextUpdateAt: iso(nextUpdateAt),
    collectStartedAt: iso(state?.collectStartedAt),
    isCollecting: state?.isCollecting ?? false,
    collectorSuccess: state?.collectorSuccess ?? true,
    collectorError: state?.collectorError ?? null,
    intervalSeconds,
    lastSyncedDbAt: iso(state?.lastSyncedDbAt),
    totalOs: state?.totalOs ?? 0,
    totalRegionais: state?.totalRegionais ?? 0,
    totalTechnicians: state?.totalTechnicians ?? 0,
    lastError: state?.lastError ?? null,
    serverTime: new Date().toISOString(),
    canSyncNow,
  };
}
