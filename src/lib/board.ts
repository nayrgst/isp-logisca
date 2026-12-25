import type {
  AreaFilter,
  BondFilter,
  CityWithTechnicians,
  TechnicianCell,
  TechnicianWithCity,
} from '@/types';
import {
  countOrders,
  matchesStatusFilter,
  countDayLoad,
  mergeOrders,
  sortOrders,
  visibleOrders,
  type StatusFilter,
} from '@/lib/hubsoft/stages';

function sortTechnicians(a: TechnicianWithCity, b: TechnicianWithCity) {
  if (a.order !== b.order) return a.order - b.order;
  return a.name.localeCompare(b.name, 'pt-BR');
}

export function buildTechnicianCells(
  technicians: TechnicianWithCity[],
  city: Pick<CityWithTechnicians, 'id' | 'regional'>
): TechnicianCell[] {
  const sorted = [...technicians].sort(sortTechnicians);
  const cells: TechnicianCell[] = [];
  const visitedGroups = new Set<string>();

  for (const technician of sorted) {
    if (technician.sharedCellId) {
      if (visitedGroups.has(technician.sharedCellId)) continue;
      visitedGroups.add(technician.sharedCellId);

      const groupedTechnicians = sorted.filter(
        (candidate) => candidate.sharedCellId === technician.sharedCellId
      );

      cells.push({
        id: `group:${technician.sharedCellId}`,
        regional: city.regional,
        cityId: city.id.startsWith('__UNASSIGNED__') ? null : city.id,
        sharedCellId: technician.sharedCellId,
        technicians: groupedTechnicians,
      });
      continue;
    }

    cells.push({
      id: `tech:${technician.id}`,
      regional: city.regional,
      cityId: city.id.startsWith('__UNASSIGNED__') ? null : city.id,
      sharedCellId: null,
      technicians: [technician],
    });
  }

  return cells;
}

export function flattenCellsToTechnicians(
  cells: TechnicianCell[],
  city: Pick<CityWithTechnicians, 'id' | 'name' | 'regional' | 'isVirtual'>
) {
  let nextOrder = 0;

  return cells.flatMap((cell) =>
    [...cell.technicians].sort(sortTechnicians).map((technician) => ({
      ...technician,
      order: nextOrder++,
      cityId: city.isVirtual ? null : city.id,
      onLeave: Boolean(city.isVirtual),
      supportCityId: technician.supportCityId === city.id ? null : technician.supportCityId,
      city: city.isVirtual
        ? null
        : {
            id: city.id,
            name: city.name,
            regional: city.regional,
          },
    }))
  );
}

/* Perfil do técnico para os filtros. Vem do nome no Hubsoft (tokens INF/INFRA,
   IRR, ANQ, CLT, TER); técnico só manual usa o tipo do cadastro (CLT/TER). */
export function getTechnicianProfile(technician: TechnicianWithCity) {
  const name = technician.hubsoftName ?? technician.name;
  const hasInfra = Boolean(technician.hasInfra) || /\bINF(RA)?\b/i.test(name);
  const hasTer = technician.hubsoftId ? Boolean(technician.hasTer) : technician.type === 'TER';
  const hasClt = technician.hubsoftId ? Boolean(technician.hasClt) : technician.type === 'CLT';
  const hasIrr = Boolean(technician.hasIrr);
  // ANQ vem só do nome no Hubsoft ("DF01-ANQ-CLT - Fulano"); não tem coluna no banco.
  const hasAnq = /(^|[^A-Z])ANQ([^A-Z]|$)/i.test(technician.hubsoftName ?? '');
  return { hasInfra, hasIrr, hasAnq, hasClt, hasTer };
}

export interface BoardFilters {
  area: AreaFilter;
  bond: BondFilter;
  status: StatusFilter;
  search: string;
}

export function doesTechnicianMatchProfile(
  technician: TechnicianWithCity,
  area: AreaFilter,
  bond: BondFilter
) {
  const profile = getTechnicianProfile(technician);
  if (area === 'INFRA' && !profile.hasInfra) return false;
  if (area === 'IRR' && !profile.hasIrr) return false;
  if (area === 'ANQ' && !profile.hasAnq) return false;
  if (bond === 'CLT' && !profile.hasClt) return false;
  if (bond === 'TER' && !profile.hasTer) return false;
  return true;
}

/** Texto da busca sem acento e sem maiúscula ("Ceilândia" = "ceilandia"). */
export function normalizeSearchText(text: string) {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

/** A busca bate com o nome da cidade (sem a regional: "Gama · DF02" → "Gama")? */
export function doesCityMatchSearch(cityName: string, search: string) {
  const normalizedSearch = normalizeSearchText(search);
  return Boolean(normalizedSearch) && normalizeSearchText(cityName.split(' · ')[0]).includes(normalizedSearch);
}

export function doesTechnicianMatchFilters(technician: TechnicianWithCity, filters: BoardFilters) {
  if (!doesTechnicianMatchProfile(technician, filters.area, filters.bond)) return false;

  if (filters.status !== 'ALL') {
    if (!technician.hubsoft || !matchesStatusFilter(technician.hubsoft.counts, filters.status)) return false;
  }

  const normalizedSearch = normalizeSearchText(filters.search);
  if (!normalizedSearch) return true;

  return (
    normalizeSearchText(technician.name).includes(normalizedSearch) ||
    normalizeSearchText(technician.code).includes(normalizedSearch) ||
    normalizeSearchText(technician.hubsoftName ?? '').includes(normalizedSearch)
  );
}

export function doesCellMatchFilters(cell: TechnicianCell, filters: BoardFilters) {
  // Situação das OS: a dupla responde pelo conjunto das OS dos dois.
  if (filters.status !== 'ALL') {
    const counts = getCellHubsoft(cell).counts;
    if (!matchesStatusFilter(counts, filters.status)) return false;
    return cell.technicians.some((technician) =>
      doesTechnicianMatchFilters(technician, { ...filters, status: 'ALL' })
    );
  }
  return cell.technicians.some((technician) => doesTechnicianMatchFilters(technician, filters));
}

/* Aplica a visão do Hubsoft ao técnico: esconde (ou não) as OS opcionais e
   preenche FIELD/DELIVERY com a carga do dia. Idempotente: parte sempre de
   `sourceOrders`, então pode ser reaplicada depois de mover cards. */
export function withHubsoftView(technician: TechnicianWithCity, showOptional: boolean): TechnicianWithCity {
  const hubsoft = technician.hubsoft;
  if (!hubsoft) return technician;
  const source = hubsoft.sourceOrders ?? hubsoft.orders;
  const orders = visibleOrders(source, showOptional);
  const load = countDayLoad(source, showOptional);
  return {
    ...technician,
    canField: true,
    canDelivery: true,
    canPickup: true,
    canDoorRelease: true,
    osField: load.field,
    osDelivery: load.delivery,
    osPickup: load.pickup,
    osDoorRelease: load.door,
    hubsoft: { sourceOrders: source, orders, counts: countOrders(orders) },
  };
}

/** Dupla com técnico do Hubsoft: os campos do card somam as OS da dupla, sem repetir. */
export function withCellHubsoftLoad(cell: TechnicianCell, showOptional: boolean): TechnicianCell {
  if (cell.technicians.length < 2 || !cell.technicians.some((technician) => technician.hubsoft)) return cell;
  const load = countDayLoad(
    mergeOrders(
      cell.technicians.map((technician) => technician.hubsoft?.sourceOrders ?? technician.hubsoft?.orders)
    ),
    showOptional
  );
  return {
    ...cell,
    technicians: cell.technicians.map((technician) => ({
      ...technician,
      osField: load.field,
      osDelivery: load.delivery,
      osPickup: load.pickup,
      osDoorRelease: load.door,
    })),
  };
}

/* Técnico (ou dupla) do Hubsoft sem nenhuma OS na carga do dia: nada em
   execução, reservado, pendente, finalizado nem reagendado no dia (ver applyDayLoadRules).
   Vai para o card do fim da regional, junto com os ausentes. Técnico só
   manual (sem vínculo com o Hubsoft) não entra: a carga dele é digitada. */
export function isIdleHubsoftCell(cell: Pick<TechnicianCell, 'technicians'>) {
  if (cell.technicians.length === 0) return false;
  if (!cell.technicians.every((technician) => technician.hubsoft && !technician.onLeave)) return false;
  // Supervisor colocou aqui à mão: fica onde ele pôs.
  if (cell.technicians.some((technician) => technician.pinned)) return false;
  const load = countDayLoad(
    mergeOrders(cell.technicians.map((technician) => technician.hubsoft?.sourceOrders ?? technician.hubsoft?.orders)),
    true
  );
  return load.field + load.delivery + load.pickup + load.door === 0;
}

/** OS do Hubsoft de uma célula (técnico ou dupla), sem repetir OS em comum. */
export function getCellHubsoft(cell: Pick<TechnicianCell, 'technicians'>) {
  const orders = mergeOrders(cell.technicians.map((technician) => technician.hubsoft?.orders));
  return {
    linked: cell.technicians.some((technician) => technician.hubsoft),
    orders: sortOrders(orders),
    counts: countOrders(orders),
  };
}

type OperationFlags = Pick<
  TechnicianWithCity,
  'canField' | 'canDelivery' | 'canPickup' | 'canDoorRelease' | 'canInternal'
>;
type OSCounts = Pick<
  TechnicianWithCity,
  'osField' | 'osDelivery' | 'osPickup' | 'osDoorRelease' | 'osInternal'
>;

// Uma dupla atende uma operação se pelo menos um dos membros a possui
// (ex.: técnico Field + técnico só Delivery formam uma dupla Field/Delivery).
export function getCellOperations(technicians: OperationFlags[]): OperationFlags {
  return {
    canField: technicians.some((technician) => technician.canField),
    canDelivery: technicians.some((technician) => technician.canDelivery),
    canPickup: technicians.some((technician) => technician.canPickup),
    canDoorRelease: technicians.some((technician) => technician.canDoorRelease),
    canInternal: technicians.some((technician) => technician.canInternal),
  };
}

// Soma só as operações habilitadas, igual ao total exibido no card. Assim um
// valor "sobrando" de uma dupla desfeita não infla os totais do quadro.
export function getOSLoad(counts: OSCounts, operations: OperationFlags) {
  return (
    (operations.canField ? counts.osField : 0) +
    (operations.canDelivery ? counts.osDelivery : 0) +
    (operations.canPickup ? counts.osPickup : 0) +
    (operations.canDoorRelease ? counts.osDoorRelease : 0) +
    (operations.canInternal ? counts.osInternal : 0)
  );
}

export function getTechnicianLoad(technician: TechnicianWithCity) {
  return getOSLoad(technician, technician);
}

// Membros de uma dupla guardam os mesmos valores de OS, então o primeiro serve
// de referência; as operações, porém, são a união dos membros.
export function getCellLoad(cell: Pick<TechnicianCell, 'technicians'>) {
  const reference = cell.technicians[0];
  if (!reference) return 0;
  return getOSLoad(reference, getCellOperations(cell.technicians));
}
