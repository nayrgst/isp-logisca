import { isInfraCityName } from '@/lib/infra';
import { columnKey } from '@/lib/hubsoft/parse';
import { prisma } from '@/lib/prisma';
import { DashboardHeader } from '@/components/DashboardHeader';
import { KanbanBoard } from '@/components/KanbanBoard';
import { Footer } from '@/components/Footer';
import { getPageUser } from '@/lib/pageSession';
import { getTodayDateKey, getUnplannedDayState, normalizeSelectedDate } from '@/lib/schedule';
import type { CityWithTechnicians, DailyScheduleConfig, TechnicianWithCity } from '@/types';
import { getRegionalScope, regionalWhere } from '@/lib/access';
import { compareRegionals } from '@/lib/regional';
import {
  applyLoadRemovals,
  buildTechnicianHubsoft,
  groupOrdersByTechnician,
  addRescheduledFromDate,
  addTransfersForDate,
  applyDayLoadRules,
  loadHubsoftOrdersForDate,
} from '@/lib/hubsoft/view.server';
import { loadDayLedger } from '@/lib/hubsoft/dayLedger.server';
import { resolveDayStatus, toEntryView } from '@/lib/hubsoft/dayLedger';
import { loadRegionalDesks } from '@/lib/hubsoft/regionalDesk.server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface DashboardPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export default async function DashboardPage({ searchParams }: DashboardPageProps) {
  const user = await getPageUser();
  // Supervisor: só a regional dele. Admin e operacional: todas.
  // Quem pode mexer em ausência e na carga: supervisor e admin.
  const isSupervisor = user.role === 'SUPERVISOR';
  const canManage = user.role === 'SUPERVISOR' || user.role === 'ADMIN';
  const scope = getRegionalScope(user);
  const headerRegional = isSupervisor ? user.regional : 'Todas as regionais';
  const resolvedSearchParams = (await searchParams) ?? {};
  const rawSelectedDate = Array.isArray(resolvedSearchParams.date)
    ? resolvedSearchParams.date[0]
    : resolvedSearchParams.date;

  const todayDate = getTodayDateKey();
  const selectedDate = normalizeSelectedDate(rawSelectedDate, todayDate);
  const dailySchedule: DailyScheduleConfig = {
    enabled: true,
    selectedDate,
    todayDate,
    isEditable: true,
  };

  const [cities, technicians, dayPlans, hubsoftOrders, loadRemovals] = await Promise.all([
    prisma.city.findMany({
      where: regionalWhere(scope),
      orderBy: [{ regional: 'asc' }, { order: 'asc' }],
    }),
    prisma.technician.findMany({
      where: regionalWhere(scope),
      orderBy: [{ regional: 'asc' }, { order: 'asc' }, { name: 'asc' }],
      include: { city: true, supportCity: true },
    }),
    dailySchedule.enabled
      ? prisma.technicianDayPlan.findMany({
          where: {
            dateKey: selectedDate,
            technician: regionalWhere(scope),
          },
        })
      : Promise.resolve([]),
    loadHubsoftOrdersForDate(selectedDate, todayDate, scope),
    prisma.hubsoftLoadRemoval.findMany({
      select: { orderId: true, technicianHubsoftId: true, removedByName: true, createdAt: true },
    }),
  ]);

  // Destinos da troca de regional (supervisor/admin): só id, nome e regional.
  const transferCities = canManage
    ? await prisma.city.findMany({
        select: { id: true, name: true, regional: true },
        orderBy: [{ regional: 'asc' }, { name: 'asc' }],
      })
    : [];

  const { byTechnician: hubsoftByTechnician, unassigned: unassignedOrders } =
    groupOrdersByTechnician(hubsoftOrders);
  const scopeHubsoftIds = technicians
    .map((technician) => technician.hubsoftId)
    .filter((id): id is number => id !== null);
  // Nome de quem ficou com a OS transferida (pode ser de outra regional).
  const transferNames = new Map(
    (
      await prisma.technician.findMany({
        where: { hubsoftId: { not: null } },
        select: { hubsoftId: true, name: true },
      })
    ).map((technician) => [technician.hubsoftId as number, technician.name])
  );
  const now = new Date();
  await Promise.all([
    addRescheduledFromDate(hubsoftByTechnician, selectedDate, scopeHubsoftIds),
    addTransfersForDate(hubsoftByTechnician, selectedDate, scopeHubsoftIds, transferNames, now),
  ]);
  applyDayLoadRules(hubsoftByTechnician, selectedDate, now);
  const dayLedger = await loadDayLedger(selectedDate, scopeHubsoftIds);
  applyLoadRemovals(
    hubsoftByTechnician,
    unassignedOrders,
    hubsoftOrders,
    loadRemovals,
    new Map(
      technicians
        .filter((technician) => technician.hubsoftId !== null)
        .map((technician) => [technician.hubsoftId as number, technician.name])
    )
  );
  // Regionais do escopo: as das cidades e as dos técnicos (uma regional nova do
  // Hubsoft pode ter só técnicos, todos em Ausente).
  const accessibleRegionals = Array.from(
    new Set([...cities.map((city) => city.regional), ...technicians.map((t) => t.regional)])
  ).sort(compareRegionals);

  const cityLookup = new Map(cities.map((city) => [city.id, city]));
  // Colunas com OS no dia: cidade sem OS e sem técnico fica oculta no quadro.
  const columnsWithOrders = new Set(
    hubsoftOrders.flatMap((order) => (order.cityName ? [columnKey(order.cityName)] : []))
  );
  const planLookup = new Map(dayPlans.map((plan) => [plan.technicianId, plan]));
  // Card INFRA de cada regional: técnico de infra aparece só nele.
  const infraCityByRegional = new Map(
    cities.filter((city) => isInfraCityName(city.name)).map((city) => [city.regional, city.id] as const)
  );

  // OS tiradas da carga no ISP: no registro do dia saem como "Tirada da carga"
  // (não ficam pendentes com ele nem mantêm o alerta de ausente).
  const removalByKey = new Map(
    loadRemovals.map((removal) => [`${removal.orderId}|${removal.technicianHubsoftId}`, removal] as const)
  );

  // Carga do dia de cada técnico pelo registro do ISP (ver lib/hubsoft/dayLedger).
  const buildLedger = (hubsoftId: number, onLeave: boolean, pinnedInCity: boolean) => {
    const rows = dayLedger.rowsByTechnician.get(hubsoftId) ?? [];
    const entries = rows.map((row) => {
      const entry = toEntryView(row, selectedDate, now, transferNames);
      const removal = entry.outcome === 'PENDENTE' ? removalByKey.get(`${entry.orderId}|${hubsoftId}`) : undefined;
      return removal
        ? {
            ...entry,
            outcome: 'TIRADA' as const,
            outcomeAt: removal.createdAt.toISOString(),
            exitLabel: `por ${removal.removedByName}`,
          }
        : entry;
    });
    const { status, alert } = resolveDayStatus({
      selectedDate,
      todayDate,
      now,
      onLeave,
      pinnedInCity,
      activeOnDay: dayLedger.activeOnDay.has(hubsoftId),
      entries,
      rows,
    });
    return { status, alert, entries };
  };

  const mergedTechnicians: TechnicianWithCity[] = technicians.map((technician) => {
    const shouldUsePlan = dailySchedule.enabled;
    const plan = shouldUsePlan ? planLookup.get(technician.id) : undefined;
    // Com plano, o plano manda — inclusive "sem dupla" (null). Sem plano, vale o
    // estado inicial do dia: o cadastro, ou todos em Ausente no domingo.
    const plannedState = plan ?? getUnplannedDayState(technician, selectedDate);
    // Marcado como ausente, mas o Hubsoft mostra que mexeu em OS no dia: volta
    // sozinho para a cidade do cadastro (ausência marcada por engano).
    const workedWhileAbsent =
      plannedState.onLeave &&
      selectedDate <= todayDate &&
      technician.hubsoftId !== null &&
      dayLedger.activeOnDay.has(technician.hubsoftId) &&
      Boolean(technician.cityId && cityLookup.has(technician.cityId));
    const dayState = workedWhileAbsent
      ? { ...plannedState, onLeave: false, cityId: technician.cityId, supportCityId: null, sharedCellId: null }
      : plannedState;
    // Cidade que não existe mais (apagada) deixaria o técnico fora de todas as
    // colunas; nesse caso ele aparece nos ausentes para poder ser realocado.
    const infraCityId = technician.hasInfra ? infraCityByRegional.get(technician.regional) : undefined;
    const resolvedCityId =
      infraCityId && !dayState.onLeave
        ? infraCityId
        : dayState.cityId && cityLookup.has(dayState.cityId)
          ? dayState.cityId
          : null;
    const resolvedSupportCityId = dayState.supportCityId;
    const resolvedOnLeave = dayState.onLeave || !resolvedCityId;

    return {
      ...technician,
      cityId: resolvedOnLeave ? null : resolvedCityId,
      supportCityId: resolvedSupportCityId ?? null,
      osField: dayState.osField,
      osDelivery: dayState.osDelivery,
      osPickup: dayState.osPickup,
      osDoorRelease: dayState.osDoorRelease,
      osInternal: dayState.osInternal,
      onLeave: resolvedOnLeave,
      absenceReason: technician.absenceReason,
      // Global igual ao motivo de ausência: o vínculo com a sub-área da Área
      // Verde persiste em todas as datas até trocarem ou ele sair da área.
      areas: technician.areas,
      onPickup: dayState.onPickup,
      hubsoft:
        technician.hubsoftId !== null
          ? {
              ...buildTechnicianHubsoft(hubsoftByTechnician.get(technician.hubsoftId)),
              ledger: buildLedger(technician.hubsoftId, resolvedOnLeave, Boolean(plan?.pinned) && !resolvedOnLeave && !workedWhileAbsent),
            }
          : null,
      order: plan?.order ?? technician.order,
      pinned: workedWhileAbsent ? false : (plan?.pinned ?? false),
      sharedCellId: dayState.sharedCellId,
      city:
        resolvedOnLeave || !resolvedCityId
          ? null
          : cityLookup.get(resolvedCityId)
            ? {
                id: resolvedCityId,
                name: cityLookup.get(resolvedCityId)!.name,
                regional: cityLookup.get(resolvedCityId)!.regional,
              }
            : null,
      supportCity: resolvedSupportCityId
        ? cityLookup.get(resolvedSupportCityId)
          ? {
              id: resolvedSupportCityId,
              name: cityLookup.get(resolvedSupportCityId)!.name,
              regional: cityLookup.get(resolvedSupportCityId)!.regional,
            }
          : null
        : null,
    };
  });

  const regionalDesks = await loadRegionalDesks(technicians, selectedDate);

  const boardCities: CityWithTechnicians[] = accessibleRegionals.flatMap((regional) => {
    const regionalCities = cities
      .filter((city) => city.regional === regional)
      .map((city) => ({
        ...city,
        name: isSupervisor ? city.name : `${city.name} · ${city.regional}`,
        hasOrders: columnsWithOrders.has(columnKey(city.name)),
        technicians: mergedTechnicians.filter(
          (technician) => technician.regional === regional && !technician.onLeave && technician.cityId === city.id
        ),
      }));

    return [
      ...regionalCities,
      {
        id: `__UNASSIGNED__-${regional}`,
        name: isSupervisor ? 'Ausente' : `Ausente · ${regional}`,
        regional,
        order: regionalCities.length,
        isVirtual: true,
        // Ausentes e quem ficou sem cidade da própria regional (ex.: técnico
        // sem OS na regional dele): sem isto ele sumia do quadro.
        technicians: mergedTechnicians.filter(
          (technician) =>
            technician.regional === regional &&
            (technician.onLeave || !regionalCities.some((city) => city.id === technician.cityId))
        ),
      },
    ];
  });

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-canvas">
      <DashboardHeader
        userName={user.name}
        role={user.role}
        regional={headerRegional}
        isSupervisor={isSupervisor}
        canManage={canManage}
      />
      <main className="flex-1 overflow-hidden">
        <KanbanBoard
          cities={boardCities}
          isSupervisor={isSupervisor}
          canManage={canManage}
          isAdmin={user.role === 'ADMIN'}
          dailySchedule={dailySchedule}
          unassignedOrders={unassignedOrders}
          transferCities={transferCities}
          regionalDesks={regionalDesks}
        />
      </main>
      <Footer compact />
    </div>
  );
}
