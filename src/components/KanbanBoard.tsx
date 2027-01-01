'use client';

import { isInfraCityName } from '@/lib/infra';
import { Fragment, useCallback, useEffect, useMemo, useReducer, useRef, useState, useTransition } from 'react';
import {
  closestCenter,
  DndContext,
  DragEndEvent,
  DragOverlay,
  DragStartEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { CityColumn } from '@/components/CityColumn';
import { TechnicianCard } from '@/components/TechnicianCard';
import { TechnicianGroupCard } from '@/components/TechnicianGroupCard';
import { useToast } from '@/components/ui/Toast';
import { BoardActionsContext, type BoardActions, type TransferCity } from '@/components/BoardActions';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import { DatePicker } from '@/components/ui/DatePicker';
import { RegionalPicker } from '@/components/ui/RegionalPicker';
import { persistTechnicianLayout, resetDailyOS, transferTechnicians } from '@/app/actions/technician';
import { restoreBoardFromHubsoft } from '@/app/actions/hubsoftLoad';
import {
  buildTechnicianCells,
  doesCellMatchFilters,
  doesCityMatchSearch,
  doesTechnicianMatchFilters,
  doesTechnicianMatchProfile,
  flattenCellsToTechnicians,
  withCellHubsoftLoad,
  withHubsoftView,
  getTechnicianProfile,
  type BoardFilters,
  getCellLoad,
  getTechnicianLoad,
  isParkedHubsoftCell,
  getCellWaiting,
  getCellOpenLoad,
  isUnconfirmedHubsoftCell,
  getOverdueOrderIds,
  getPendingOverdueOrderIds,
  splitDayOrders,
} from '@/lib/board';
import { isSerraDouradaCityName } from '@/lib/support';
import { buildShortNames, hasVisibleTechnicianCode } from '@/lib/technician';
import { getAbsenceLabel, isAbsenceReason } from '@/lib/absence';
import { formatDateKeyBR, startsWithEveryoneAbsent } from '@/lib/schedule';
import { useStoredState } from '@/lib/useStoredState';
import { buildDayReport, buildDayReportText, todayDateKeyBR } from '@/lib/hubsoft/report';
import { ReportMenu } from '@/components/hubsoft/ReportMenu';
import { BlockCheck, type BlockCheckTechnician } from '@/components/hubsoft/BlockCheck';
import {
  DEFAULT_REGIONAL_VIEW,
  parseRegionalSelection,
  parseUfView,
  selectionToList,
  REGIONAL_VIEW_STORAGE_KEY,
  UF_VIEW_STORAGE_KEY,
} from '@/lib/regionalView';
import { compareRegionals, getRegionalUf } from '@/lib/regional';
import {
  classifyLoad,
  countOrders,
  mergeOrders,
  STATUS_FILTER_OPTIONS,
  visibleOrders,
  type StatusFilter,
} from '@/lib/hubsoft/stages';
import { ProfileFilterChips } from '@/components/hubsoft/ProfileFilterChips';
import { HubsoftSummaryBar, type SummaryOrder } from '@/components/hubsoft/HubsoftSummaryBar';
import { AbsentLoadAlert, type AbsentLoadTechnician } from '@/components/hubsoft/AbsentLoadAlert';
import { RegionalDeskColumn } from '@/components/hubsoft/RegionalDeskColumn';
import { isRegionalDesk } from '@/lib/hubsoft/report';
import type { RegionalDeskSummary } from '@/lib/hubsoft/regionalDesk';
import {
  UnassignedOrdersPanel,
  type UnassignedOrder,
} from '@/components/hubsoft/UnassignedOrdersPanel';
import type {
  AreaFilter,
  BondFilter,
  CityWithTechnicians,
  DailyScheduleConfig,
  TechnicianCell,
  TechnicianWithCity,
  UfView,
} from '@/types';

const STORAGE_KEYS = {
  area: 'isp-logistica:dashboard:area-filter',
  bond: 'isp-logistica:dashboard:bond-filter',
  status: 'isp-logistica:dashboard:status-filter',
  /** Filtro antigo (Todos/MEI/CLT): lido uma vez para não perder a escolha. */
  legacyFilterMode: 'isp-logistica:dashboard:filter-mode',
  search: 'isp-logistica:dashboard:search',
  /** Retiradas, entregas de equipamento, rede neutra e remoção de lacre. */
  showOptional: 'isp-logistica:dashboard:show-optional-os',
};

interface Props {
  cities: CityWithTechnicians[];
  isSupervisor: boolean;
  /** Supervisor ou admin: mexe em Ausente, tira OS da carga, limpa OS. */
  canManage?: boolean;
  /** Admin: botão "Restaurar pelo Hubsoft". */
  isAdmin?: boolean;
  dailySchedule?: DailyScheduleConfig;
  unassignedOrders?: UnassignedOrder[];
  /** Supervisor/admin: todas as cidades, para trocar o técnico de regional. */
  transferCities?: TransferCity[];
  /** Carga atual da área técnica de cada regional (coluna própria). */
  regionalDesks?: RegionalDeskSummary[];
}

const STATUS_VALUES = new Set(STATUS_FILTER_OPTIONS.map((option) => option.value));

/* Técnicos atuando no dia: nas cidades (fora de Ausente, INFRA e do card
   "sem OS na carga"), não ausentes e sem infra. */
function countActingTechnicians(
  entries: ReadonlyArray<{ city: { isVirtual?: boolean; name: string }; cells: TechnicianCell[] }>
) {
  return entries
    .filter(({ city }) => !city.isVirtual && !isInfraCityName(city.name))
    .flatMap(({ cells }) => cells.flatMap((cell) => cell.technicians))
    .filter((technician) => !technician.onLeave && !getTechnicianProfile(technician).hasInfra).length;
}

/** O card com os técnicos marcados como fixos (saem de "Sem OS na carga"). */
function pinCell(cell: TechnicianCell): TechnicianCell {
  return { ...cell, technicians: cell.technicians.map((technician) => ({ ...technician, pinned: true })) };
}

function readLegacyBond(): BondFilter {
  try {
    const legacy = window.localStorage.getItem(STORAGE_KEYS.legacyFilterMode);
    return legacy === 'MEI' ? 'TER' : legacy === 'CLT' ? 'CLT' : 'ALL';
  } catch {
    return 'ALL';
  }
}

export function KanbanBoard({
  cities: initialCities,
  isSupervisor,
  canManage = isSupervisor,
  isAdmin = false,
  dailySchedule,
  unassignedOrders = [],
  transferCities = [],
  regionalDesks = [],
}: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [cities, setCities] = useReducer(
    (_: CityWithTechnicians[], nextCities: CityWithTechnicians[]) => nextCities,
    initialCities
  );
  const [area, setArea] = useStoredState<AreaFilter>(STORAGE_KEYS.area, 'ALL', (raw) =>
    raw === 'INFRA' || raw === 'IRR' || raw === 'ANQ' ? raw : 'ALL'
  );
  const [bond, setBond] = useStoredState<BondFilter>(STORAGE_KEYS.bond, 'ALL', (raw) =>
    raw === 'CLT' || raw === 'TER' ? raw : raw === null ? readLegacyBond() : 'ALL'
  );
  const [statusFilter, setStatusFilter] = useStoredState<StatusFilter>(STORAGE_KEYS.status, 'ALL', (raw) =>
    raw && STATUS_VALUES.has(raw as StatusFilter) ? (raw as StatusFilter) : 'ALL'
  );
  // Uma ou várias regionais ("DF02,DF03"); "ALL" = todas.
  const [storedRegionalSelection, setRegionalSelection] = useStoredState<string>(
    REGIONAL_VIEW_STORAGE_KEY,
    DEFAULT_REGIONAL_VIEW,
    parseRegionalSelection
  );
  const [ufView, setUfView] = useStoredState<UfView>(UF_VIEW_STORAGE_KEY, 'ALL', parseUfView);
  const [activeCell, setActiveCell] = useState<TechnicianCell | null>(null);
  const [isPending, startTransition] = useTransition();
  // Troca de data: mostra "Carregando…" na hora, enquanto o servidor monta o dia.
  const [isChangingDate, startDateTransition] = useTransition();
  const [isRestoring, setIsRestoring] = useState(false);
  const { showToast } = useToast();
  const askConfirm = useConfirm();
  const [search, setSearch] = useStoredState<string>(STORAGE_KEYS.search, '', (raw) => raw ?? '');
  const [optionalMode, setOptionalMode] = useStoredState<'show' | 'hide'>(
    STORAGE_KEYS.showOptional,
    'hide',
    (raw) => (raw === 'show' ? 'show' : 'hide')
  );
  const showOptional = optionalMode === 'show';
  const filters: BoardFilters = useMemo(
    () => ({ area, bond, status: statusFilter, search }),
    [area, bond, statusFilter, search]
  );

  // Regionais e UFs existentes no quadro (vêm do banco: Hubsoft + cadastro).
  const availableRegionals = useMemo(
    () => Array.from(new Set(initialCities.map((city) => city.regional))).sort(compareRegionals),
    [initialCities]
  );
  const availableUfs = useMemo(
    () =>
      Array.from(
        new Set(availableRegionals.map((regional) => getRegionalUf(regional)).filter((uf): uf is string => Boolean(uf)))
      ).sort(),
    [availableRegionals]
  );
  // Regionais escolhidas ([] = todas). Salva que não existe mais (ou primeira
  // visita): cai na primeira regional do quadro.
  const selectedRegionals = useMemo(() => {
    if (storedRegionalSelection === 'ALL') return [] as string[];
    const kept = selectionToList(storedRegionalSelection).filter((regional) =>
      availableRegionals.includes(regional)
    );
    if (kept.length > 0) return kept.sort(compareRegionals);
    return availableRegionals[0] ? [availableRegionals[0]] : [];
  }, [availableRegionals, storedRegionalSelection]);
  const setSelectedRegionals = (list: string[]) =>
    setRegionalSelection(list.length === 0 ? 'ALL' : list.join(','));
  const isRegionalShown = useCallback(
    (regional: string) =>
      (selectedRegionals.length === 0 || selectedRegionals.includes(regional)) &&
      (ufView === 'ALL' || getRegionalUf(regional) === ufView),
    [selectedRegionals, ufView]
  );
  const regionalOptions =
    ufView === 'ALL'
      ? availableRegionals
      : availableRegionals.filter((regional) => getRegionalUf(regional) === ufView);
  // Modo seleção: marcar vários cards e mover todos de uma vez (ex.: domingo,
  // puxar o plantão inteiro de Ausente para uma cidade).
  const [isSelecting, setIsSelecting] = useState(false);
  const [selectedCellIds, setSelectedCellIds] = useState<Set<string>>(() => new Set());
  const [bulkTargetId, setBulkTargetId] = useState('');
  const isScheduleReadOnly = Boolean(dailySchedule?.enabled && !dailySchedule.isEditable);
  const shouldShowScheduleSelector = Boolean(dailySchedule?.enabled);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));

  const busyRef = useRef(false);
  useEffect(() => {
    busyRef.current = activeCell !== null || isPending;
  }, [activeCell, isPending]);

  useEffect(() => {
    setCities(initialCities);
  }, [initialCities]);

  // Atualização automática: a cada 15 s pergunta ao servidor se o quadro mudou
  // (resposta de poucos bytes) e só então recarrega tudo. Recarregar o quadro
  // inteiro a cada 15 s gastava ~600 MB/h de tráfego do banco por aba aberta.
  useEffect(() => {
    let lastVersion: string | null = null;
    let checking = false;
    const check = async () => {
      if (busyRef.current || checking || document.visibilityState !== 'visible') return;
      checking = true;
      try {
        const response = await fetch('/api/board/version', { cache: 'no-store' });
        if (!response.ok) return;
        const { version } = (await response.json()) as { version: string };
        if (lastVersion !== null && version !== lastVersion && !busyRef.current) router.refresh();
        lastVersion = version;
      } catch {
        // Sem rede: tenta de novo no próximo ciclo.
      } finally {
        checking = false;
      }
    };
    void check();
    const interval = window.setInterval(check, 15000);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [router]);

  // Nome curto no card; primeiro nome repetido na regional/UF da tela ganha o sobrenome.
  const shortNames = useMemo(
    () =>
      buildShortNames(
        cities
          .filter(
            (city) =>
              isSupervisor ||
              isRegionalShown(city.regional)
          )
          .flatMap((city) => city.technicians.map((technician) => technician.name))
      ),
    [cities, isRegionalShown, isSupervisor]
  );

  const cityEntries = useMemo(
    () =>
      cities.map((city) => ({
        city,
        // FIELD/DELIVERY dos técnicos do Hubsoft vêm das OS do dia (com ou sem
        // as opcionais, conforme a chave do quadro).
        cells: buildTechnicianCells(
          city.technicians.map((technician) =>
            withHubsoftView(
              { ...technician, displayName: shortNames.get(technician.name.trim().replace(/\s+/g, ' ')) },
              showOptional
            )
          ),
          city
        ).map((cell) => withCellHubsoftLoad(cell, showOptional)),
      })),
    [cities, shortNames, showOptional]
  );

  // "Verificar bloqueio de carga": técnicos CLT/TER do Hubsoft da regional na tela (sem infra, ANQ e contas de equipe).
  const blockCheck = useMemo(() => {
    const seen = new Map<string, BlockCheckTechnician>();
    const shown = cities.filter((city) => isSupervisor || isRegionalShown(city.regional));
    for (const city of shown) {
      for (const technician of city.technicians) {
        if (!technician.hubsoftId || seen.has(technician.id)) continue;
        if (/^\s*(INFRA|AREA|ÁREA|RECEP|LOJA)/i.test(technician.name) || isRegionalDesk(technician.name)) continue;
        // Só técnicos de campo CLT/TER: infra e analistas ANQ não entram na conferência.
        const profile = getTechnicianProfile(technician);
        if (profile.hasInfra || profile.hasAnq || !(profile.hasClt || profile.hasTer)) continue;
        seen.set(technician.id, {
          id: technician.id,
          hubsoftId: technician.hubsoftId,
          name: technician.name,
          onLeave: technician.onLeave,
          absenceLabel:
            technician.onLeave && isAbsenceReason(technician.absenceReason)
              ? getAbsenceLabel(technician.absenceReason)
              : null,
        });
      }
    }
    const regionals = new Set(shown.map((city) => city.regional));
    return { technicians: [...seen.values()], regional: regionals.size === 1 ? [...regionals][0] : null };
  }, [cities, isRegionalShown, isSupervisor]);

  const supportCityByRegional = useMemo(
    () =>
      new Map(
        cities
          .filter((city) => !city.isVirtual && isSerraDouradaCityName(city.name))
          .map((city) => [city.regional, { id: city.id, name: city.name }] as const)
      ),
    [cities]
  );

  const activeTechnicians = useMemo(
    () => cityEntries.flatMap(({ cells }) => cells.flatMap((cell) => cell.technicians)),
    [cityEntries]
  );

  // Carga de cada técnico resolvida pela célula: membro de dupla herda as
  // operações da dupla (usado nas listas de apoio, que mostram cada membro).
  const technicianLoads = useMemo(
    () =>
      new Map(
        cityEntries.flatMap(({ cells }) =>
          cells.flatMap((cell) => {
            const load = getCellLoad(cell);
            return cell.technicians.map((technician) => [technician.id, load] as const);
          })
        )
      ),
    [cityEntries]
  );

  const deskByRegional = useMemo(
    () => new Map(regionalDesks.map((desk) => [desk.regional, desk] as const)),
    [regionalDesks]
  );

  const visibleCityEntries = useMemo(() => {
    const entries = cityEntries
      .filter(({ city }) => isSupervisor || isRegionalShown(city.regional))
      .map(({ city, cells }) => {
        // Busca pelo nome da cidade: mostra a cidade inteira (os outros filtros valem).
        const cityFilters =
          !city.isVirtual && doesCityMatchSearch(city.name, filters.search) ? { ...filters, search: '' } : filters;
        // A área técnica da regional não é técnico: tem a coluna própria.
        const visibleCells = cells.filter(
          (cell) =>
            !cell.technicians.some((technician) => isRegionalDesk(technician.name)) &&
            doesCellMatchFilters(cell, cityFilters)
        );
        const supportTechnicians = activeTechnicians.filter(
          (technician) =>
            technician.supportCityId === city.id &&
            technician.cityId !== city.id &&
            doesTechnicianMatchFilters(technician, cityFilters)
        );
        // Sem OS na carga: sai da coluna da cidade e aparece no card do fim
        // da regional (o de Ausentes). Só na tela: a lotação não muda.
        // O card INFRA fica com todos os de infra, com ou sem OS.
        // Sem confirmação (tem OS, nenhuma atividade depois das 8h30) também
        // vai para lá, numa seção própria.
        const idleCells =
          city.isVirtual || isInfraCityName(city.name) ? [] : visibleCells.filter(isParkedHubsoftCell);

        return {
          city,
          cells: city.isVirtual ? visibleCells : visibleCells.filter((cell) => !idleCells.includes(cell)),
          idleCells: idleCells.map((cell) => ({
            cell,
            cityName: city.name.split(' · ')[0],
            unconfirmed: isUnconfirmedHubsoftCell(cell),
          })),
          supportTechnicians,
          supportCity: supportCityByRegional.get(city.regional) ?? null,
        };
      });

    // Junta os "sem OS" de cada regional no card de Ausentes dela (último da regional).
    const idleByRegional = new Map<string, Array<{ cell: TechnicianCell; cityName: string; unconfirmed: boolean }>>();
    for (const entry of entries) {
      if (entry.city.isVirtual || entry.idleCells.length === 0) continue;
      idleByRegional.set(entry.city.regional, [
        ...(idleByRegional.get(entry.city.regional) ?? []),
        ...entry.idleCells,
      ]);
    }
    const noFilters = !search.trim() && area === 'ALL' && bond === 'ALL' && statusFilter === 'ALL';

    return entries
      .map((entry) => ({
        ...entry,
        idleCells: entry.city.isVirtual ? idleByRegional.get(entry.city.regional) ?? [] : [],
      }))
      // Cidade sem técnico e sem OS no dia fica oculta; volta sozinha quando
      // aparecer OS ou técnico nela. O card Ausente da regional fica sempre.
      .filter(
        ({ city, cells, idleCells, supportTechnicians }) =>
          cells.length > 0 ||
          idleCells.length > 0 ||
          supportTechnicians.length > 0 ||
          (noFilters && (city.isVirtual || city.hasOrders))
      );
  },
    [
      activeTechnicians,
      area,
      bond,
      cityEntries,
      filters,
      isSupervisor,
      isRegionalShown,
      search,
      statusFilter,
      supportCityByRegional,
    ]
  );

  // Contagem de cada chip de perfil, na regional/UF atual (antes do próprio
  // filtro): só quem está atuando no dia (sem ausentes e sem os "sem OS na carga").
  const profileCounts = useMemo(() => {
    const scoped = cityEntries
      .filter(({ city }) => (isSupervisor || isRegionalShown(city.regional)) && !city.isVirtual)
      .flatMap(({ city, cells }) =>
        (isInfraCityName(city.name) ? cells : cells.filter((cell) => !isParkedHubsoftCell(cell))).flatMap(
          (cell) => cell.technicians
        )
      )
      .filter((technician) => !technician.onLeave && !isRegionalDesk(technician.name));
    const counts = { all: scoped.length, infra: 0, irr: 0, anq: 0, clt: 0, ter: 0 };
    for (const technician of scoped) {
      const profile = getTechnicianProfile(technician);
      if (doesTechnicianMatchProfile(technician, 'ALL', bond)) {
        if (profile.hasInfra) counts.infra++;
        if (profile.hasIrr) counts.irr++;
        if (profile.hasAnq) counts.anq++;
      }
      if (doesTechnicianMatchProfile(technician, area, 'ALL')) {
        if (profile.hasClt) counts.clt++;
        if (profile.hasTer) counts.ter++;
      }
    }
    return counts;
  }, [area, bond, cityEntries, isRegionalShown, isSupervisor]);

  // Mais de uma regional na tela: uma faixa por regional, uma embaixo da outra.
  const regionalGroups = useMemo(() => {
    const byRegional = new Map<string, typeof visibleCityEntries>();
    for (const entry of visibleCityEntries) {
      const list = byRegional.get(entry.city.regional) ?? [];
      list.push(entry);
      byRegional.set(entry.city.regional, list);
    }
    return Array.from(byRegional, ([regional, entries]) => ({ regional, entries })).sort((a, b) =>
      compareRegionals(a.regional, b.regional)
    );
  }, [visibleCityEntries]);
  const isGrouped = regionalGroups.length > 1;

  // Inclui os "sem OS na carga" (mostrados no card de Ausentes da regional).
  const visiblePrimaryCells = useMemo(
    () =>
      visibleCityEntries.flatMap(({ cells, idleCells }) => [...cells, ...idleCells.map(({ cell }) => cell)]),
    [visibleCityEntries]
  );
  const visibleTechnicians = useMemo(
    () => visiblePrimaryCells.flatMap((cell) => cell.technicians),
    [visiblePrimaryCells]
  );

  const stats = useMemo(() => {
    const totalOS = visiblePrimaryCells.reduce(
      (sum, cell) => sum + getCellLoad(cell),
      0
    );

    return {
      totalOS,
      totalTechs: countActingTechnicians(visibleCityEntries),
      // Ausentes do dia, sem infra (mesma regra dos "técnicos atuando").
      onLeave: new Set(
        visibleTechnicians
          .filter((technician) => technician.onLeave && !getTechnicianProfile(technician).hasInfra)
          .map((technician) => technician.id)
      ).size,
      // Resumo do dia: sem as OS que ficaram de dias anteriores (contadas à parte).
      hubsoft: countOrders(mergeOrders(visibleTechnicians.map((technician) => splitDayOrders(technician).day))),
      hasHubsoft: visibleTechnicians.some((technician) => technician.hubsoft),
    };
  }, [visibleCityEntries, visiblePrimaryCells, visibleTechnicians]);

  // OS do resumo do topo com o técnico e onde o card dele está (para achar a OS
  // ao clicar num número): cidade, Ausente ou as seções do card Ausente.
  const summaryOrders = useMemo(() => {
    const byId = new Map<number, SummaryOrder>();
    const add = (cell: TechnicianCell, location: string) => {
      for (const technician of cell.technicians) {
        const name = technician.displayName ?? technician.name;
        const overdueIds = getOverdueOrderIds(technician);
        const pendingOverdueIds = getPendingOverdueOrderIds(technician);
        for (const order of technician.hubsoft?.orders ?? []) {
          const overdue = overdueIds.has(order.id);
          // De dia anterior e já resolvida (saiu da carga dele, reagendada ou
          // finalizada): fora do resumo e do aviso.
          if (overdue && (!pendingOverdueIds.has(order.id) || order.stage === 'FINALIZADA' || order.stage === 'REAGENDADA')) continue;
          const current = byId.get(order.id);
          if (current) {
            if (!current.technicians.includes(name)) current.technicians.push(name);
          } else {
            byId.set(order.id, { order, technicians: [name], location, overdue });
          }
        }
      }
    };
    for (const { city, cells, idleCells } of visibleCityEntries) {
      const cityLabel = city.isVirtual ? `Ausente · ${city.regional}` : city.name;
      for (const cell of cells) add(cell, cityLabel);
      for (const idle of idleCells) {
        add(idle.cell, `Ausente · ${city.regional} → ${idle.unconfirmed ? 'Sem confirmação' : 'Sem OS na carga'} (${idle.cityName})`);
      }
    }
    return Array.from(byId.values());
  }, [visibleCityEntries]);

  const currentRegionalLabel = useMemo(() => {
    if (isSupervisor) {
      return visibleCityEntries[0]?.city.regional ?? '';
    }

    if (selectedRegionals.length === 0) {
      return ufView === 'ALL' ? 'TODAS AS REGIONAIS' : ufView;
    }

    return selectedRegionals.join(' · ');
  }, [isSupervisor, selectedRegionals, ufView, visibleCityEntries]);

  // Fila sem técnico na regional/UF da visão (OS sem técnico só têm UF).
  const visibleUnassigned = useMemo(() => {
    const shown = visibleOrders(unassignedOrders, showOptional);
    if (isSupervisor) return shown;
    const ufs =
      selectedRegionals.length > 0
        ? new Set(selectedRegionals.map((regional) => getRegionalUf(regional)))
        : ufView !== 'ALL'
          ? new Set([ufView])
          : null;
    return ufs ? shown.filter((order) => ufs.has(order.uf)) : shown;
  }, [isSupervisor, selectedRegionals, ufView, unassignedOrders, showOptional]);

  // Quantas OS opcionais existem na visão atual (para o rótulo da chave).
  const optionalCount = useMemo(
    () =>
      mergeOrders(visibleTechnicians.map((technician) => technician.hubsoft?.sourceOrders)).filter(
        (order) => order.category === 'OPTIONAL'
      ).length,
    [visibleTechnicians]
  );

  function findContainerId(id: string) {
    if (cities.some((city) => city.id === id)) return id;

    for (const entry of cityEntries) {
      if (entry.cells.some((cell) => cell.id === id)) {
        return entry.city.id;
      }
    }

    return null;
  }

  function findCellById(id: string) {
    for (const entry of cityEntries) {
      const match = entry.cells.find((cell) => cell.id === id);
      if (match) return match;
    }

    return null;
  }

  function buildLoadText() {
    // "dd/mm" direto da data escolhida: montar um Date e formatar com fuso
    // podia trocar o dia dependendo do fuso do computador.
    const date = dailySchedule?.enabled
      ? formatDateKeyBR(dailySchedule.selectedDate).slice(0, 5)
      : new Intl.DateTimeFormat('pt-BR', {
          timeZone: 'America/Sao_Paulo',
          day: '2-digit',
          month: '2-digit',
        }).format(new Date());
    const titleLabel =
      [area !== 'ALL' ? area : null, bond !== 'ALL' ? bond : null].filter(Boolean).join(' ') || 'GERAL';

    const exportCities = visibleCityEntries.filter(
      ({ cells, idleCells, supportTechnicians }) =>
        cells.length > 0 || idleCells.length > 0 || supportTechnicians.length > 0
    );
    const total = exportCities.reduce(
      (sum, { cells }) =>
        sum +
        cells.reduce(
          (citySum, cell) => citySum + getCellLoad(cell),
          0
        ),
      0
    );

    const memberText = (technician: TechnicianWithCity) => {
      const codeSuffix = hasVisibleTechnicianCode(technician.code) ? ` [${technician.code}]` : '';
      // Ausente com motivo escolhido: o motivo vai junto do código no texto.
      const absenceSuffix =
        technician.onLeave && isAbsenceReason(technician.absenceReason)
          ? ` (${getAbsenceLabel(technician.absenceReason)})`
          : '';
      return `${technician.name}${codeSuffix}${absenceSuffix}`;
    };

    const blocks = exportCities.map(({ city, cells, idleCells, supportTechnicians }) => {
      // Card Ausente da regional: ausentes e quem está sem OS na carga.
      if (city.isVirtual) {
        const lines: string[] = [`🚫 ${city.name.toUpperCase()}`, ''];
        const absentCells = cells.filter((cell) => cell.technicians.some((t) => t.onLeave));
        const homelessCells = cells.filter((cell) => !cell.technicians.some((t) => t.onLeave));
        const pushGroup = (title: string, group: typeof cells) => {
          if (group.length === 0) return;
          if (lines.length > 2) lines.push('');
          lines.push(`*[${title}]* (${group.reduce((n, cell) => n + cell.technicians.length, 0)})`);
          group.forEach((cell) => lines.push(`• ${cell.technicians.map(memberText).join(' + ')}`));
        };
        pushGroup('AUSENTES', absentCells);
        pushGroup('SEM CIDADE NA REGIONAL', homelessCells);
        for (const [label, unconfirmed] of [['SEM CONFIRMAÇÃO', true], ['SEM OS NA CARGA', false]] as const) {
          const section = idleCells.filter((item) => item.unconfirmed === unconfirmed);
          if (section.length === 0) continue;
          if (lines.length > 2) lines.push('');
          lines.push(`*[${label}]* (${section.reduce((n, { cell }) => n + cell.technicians.length, 0)})`);
          section.forEach(({ cell, cityName }) =>
            lines.push(
              `• ${cell.technicians.map(memberText).join(' + ')} (${cityName})` +
                (unconfirmed ? ` - ${getCellWaiting(cell)} OS na carga (${getCellOpenLoad(cell)})` : '')
            )
          );
        }
        return lines.join('\n').trimEnd();
      }

      const terLines: string[] = [];
      const cltLines: string[] = [];

      cells.forEach((cell) => {
        const reference = cell.technicians[0];
        if (!reference) return;

        const load = getCellLoad(cell);
        const memberLabel = cell.technicians.map(memberText).join(' + ');

        const line = `• ${memberLabel} - ${load}`;

        if (reference.type === 'TER') {
          terLines.push(line);
        } else {
          cltLines.push(line);
        }
      });

      const supportRows = supportTechnicians.filter(
        (technician) =>
          !cells.some((cell) => cell.technicians.some((member) => member.id === technician.id))
      );

      const lines: string[] = [`📍 ${city.name.toUpperCase()}`, ''];

      if (terLines.length > 0) {
        lines.push('*[TER]*');
        lines.push(...terLines);
        lines.push('');
      }

      if (cltLines.length > 0) {
        lines.push('*[CLT]*');
        lines.push(...cltLines);
        if (supportRows.length > 0) {
          lines.push('');
        }
      }

      if (supportRows.length > 0) {
        lines.push('*[APOIO]*');
        supportRows.forEach((technician) => {
          const codeSuffix = hasVisibleTechnicianCode(technician.code)
            ? ` [${technician.code}]`
            : '';
          const baseLabel = technician.city?.name ? ` (base ${technician.city.name})` : '';
          lines.push(
            `• ${technician.name}${codeSuffix}${baseLabel} - ${
              technicianLoads.get(technician.id) ?? getTechnicianLoad(technician)
            }`
          );
        });
      }

      return lines.join('\n').trimEnd();
    });

    return [
      `📦 ${titleLabel} ${currentRegionalLabel} - CARGA ${date} - TOTAL: ${total} OS`,
      '____________________________________________',
      '',
      blocks.join('\n____________________________________________\n\n'),
    ]
      .join('\n')
      .trim();
  }

  async function handleCopyLoad() {
    try {
      await navigator.clipboard.writeText(buildLoadText());
      showToast('Carga copiada!', 'success');
    } catch {
      showToast('Não foi possível copiar.', 'error');
    }
  }

  // Relatório do dia (só Field e Delivery, sem corretivas e sem infra) das
  // regionais da visão. Ignora os filtros da tela (vínculo, área, busca): vale
  // sempre a regional/cidade inteira.
  const reportRegionals = useMemo(() => {
    const shown = new Set(visibleCityEntries.map(({ city }) => city.regional));
    const byRegional = new Map<string, string[]>();
    for (const { city } of cityEntries) {
      if (!shown.has(city.regional)) continue;
      const cities = byRegional.get(city.regional) ?? [];
      if (!city.isVirtual && !isInfraCityName(city.name)) cities.push(city.name.split(' · ')[0]);
      byRegional.set(city.regional, cities);
    }
    return Array.from(byRegional, ([regional, cities]) => ({ regional, cities }));
  }, [cityEntries, visibleCityEntries]);

  async function handleCopyReport(selection: { regionals: string[]; cities: Array<{ regional: string; city: string }> }) {
    const date = formatDateKeyBR(dailySchedule?.enabled ? dailySchedule.selectedDate : todayDateKeyBR());
    const techniciansOf = (regional: string, cityName: string | null) =>
      cityEntries
        .filter(
          ({ city }) =>
            city.regional === regional &&
            !isInfraCityName(city.name) &&
            (cityName === null || (!city.isVirtual && city.name.split(' · ')[0] === cityName))
        )
        .flatMap(({ cells }) => cells.flatMap((cell) => cell.technicians))
        // Infra fica fora: nem as OS de infra nem o que estiver com técnico da INFRA.
        .filter((technician) => !technician.hasInfra);
    // Geral: as regionais selecionadas juntas (cada uma com seu backlog).
    const parts = [
      ...(selection.regionals.length > 0
        ? [
            buildDayReportText({
              date,
              regionals: selection.regionals,
              report: buildDayReport(
                selection.regionals.flatMap((regional) => techniciansOf(regional, null)),
                selection.regionals
              ),
            }),
          ]
        : []),
      ...selection.cities.map(({ regional, city }) =>
        buildDayReportText({
          date,
          regionals: [regional],
          city,
          report: buildDayReport(techniciansOf(regional, city), [regional]),
        })
      ),
    ];
    if (parts.length === 0) return;
    try {
      await navigator.clipboard.writeText(parts.join('\n\n____________________________________________\n\n'));
      showToast(
        selection.cities.length > 0
          ? `Relatório de ${selection.cities.length === 1 ? selection.cities[0].city : `${selection.cities.length} cidades`} copiado!`
          : 'Relatório geral copiado!',
        'success'
      );
    } catch {
      showToast('Não foi possível copiar.', 'error');
    }
  }

  async function handleResetOS() {
    const confirmed = await askConfirm({
      title: 'Limpar OS do dia',
      message:
        'Todas as OS visíveis no dashboard atual voltam a zero. Esta ação não pode ser desfeita.',
      confirmLabel: 'Limpar OS',
      tone: 'danger',
    });
    if (!confirmed) return;

    startTransition(async () => {
      try {
        await resetDailyOS(
          dailySchedule?.enabled ? dailySchedule.selectedDate : null,
          isSupervisor ? undefined : selectedRegionals.length > 0 ? selectedRegionals : 'ALL'
        );
        showToast('OS do dia limpas.', 'success');
      } catch {
        showToast('Não foi possível limpar as OS. Tente novamente.', 'error');
      }
    });
  }

  /* Admin: desfaz os ajustes dos supervisores nas regionais da tela e deixa o
     quadro igual ao Hubsoft. */
  async function handleRestoreFromHubsoft() {
    const scopeLabel = selectedRegionals.length > 0 ? selectedRegionals.join(', ') : 'TODAS as regionais';
    const confirmed = await askConfirm({
      title: 'Restaurar pelo Hubsoft',
      message:
        `Regionais: ${scopeLabel}.\n\n` +
        'Para os técnicos do Hubsoft, desfaz o que os supervisores mudaram de hoje em diante: ' +
        'cada um volta para a cidade onde estão as OS dele, sai de Ausente (o motivo é apagado), ' +
        'duplas e apoios do dia voltam ao cadastro e as OS tiradas da carga voltam para eles. ' +
        'Técnicos cadastrados só no ISP não mudam. Não dá para desfazer.',
      confirmLabel: 'Restaurar',
      tone: 'danger',
    });
    if (!confirmed) return;

    setIsRestoring(true);
    try {
      const result = await restoreBoardFromHubsoft(selectedRegionals);
      showToast(
        `Quadro igual ao Hubsoft: ${result.technicians} técnicos conferidos, ${result.relocated} voltaram para a cidade das OS, ${result.removals} OS devolvidas à carga.`,
        'success'
      );
      router.refresh();
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Não foi possível restaurar pelo Hubsoft.', 'error');
    } finally {
      setIsRestoring(false);
    }
  }

  // Técnicos das colunas visíveis sem confirmação (depois das 8h30) ou
  // ausentes com OS na carga: aviso no topo para a conferência. Só entram na
  // lista os que têm Field ou Delivery abertas; os demais só são contados.
  const ledgerAlerts = useMemo(() => {
    const technicians: AbsentLoadTechnician[] = [];
    // OS Field/Delivery de dias anteriores ainda pendentes com técnico que não
    // está atuando: não contam hoje, ficam numa seção própria para limpar.
    const late: AbsentLoadTechnician[] = [];
    let othersCount = 0;
    for (const { city } of visibleCityEntries) {
      const cityName = city.name.split(' · ')[0];
      for (const technician of city.technicians) {
        const ledger = technician.hubsoft?.ledger;
        // Infra não entra (nem técnico de infra, nem OS de infra).
        if (!ledger || technician.hasInfra || isInfraCityName(cityName) || isRegionalDesk(technician.name)) continue;
        if (ledger.status === 'ATUANDO' || ledger.status === 'PLANEJAMENTO') continue;

        const live = new Map(
          (technician.hubsoft?.sourceOrders ?? technician.hubsoft?.orders ?? []).map((order) => [order.id, order])
        );
        const pick = (overdue: boolean) => {
          const seen = new Set<number>();
          const orders: AbsentLoadTechnician['orders'] = [];
          let field = 0;
          let delivery = 0;
          let open = 0;
          for (const entry of ledger.entries) {
            if (entry.outcome !== 'PENDENTE' || entry.enteredWaiting || entry.overdue !== overdue) continue;
            if (seen.has(entry.orderId)) continue;
            seen.add(entry.orderId);
            open++;
            if (/\bINFRA\b/i.test(entry.type ?? '')) continue;
            const kind = classifyLoad(entry.type);
            if (kind === 'FIELD') field++;
            else if (kind === 'DELIVERY') delivery++;
            else continue;
            orders.push({ entry, order: live.get(entry.orderId) ?? null });
          }
          return { orders, field, delivery, open };
        };
        const status: AbsentLoadTechnician['status'] =
          ledger.status === 'SEM_CONFIRMACAO' ? 'SEM_CONFIRMACAO' : ledger.status === 'SEM_OS' ? 'SEM_OS' : 'AUSENTE';
        const base = {
          id: technician.id,
          name: technician.displayName ?? technician.name,
          location: city.isVirtual
            ? `Ausente · ${city.regional}`
            : status === 'AUSENTE'
              ? `${cityName} · ${city.regional}`
              : `Ausente · ${city.regional} → ${status === 'SEM_OS' ? 'Sem OS na carga' : 'Sem confirmação'} (${cityName})`,
          status,
          red: ledger.alert === 'RED',
        };

        const today = pick(false);
        if (ledger.alert && (status === 'SEM_CONFIRMACAO' || (status === 'AUSENTE' && today.open > 0))) {
          if (today.orders.length > 0) technicians.push({ ...base, ...today });
          else othersCount++;
        }
        const overdue = pick(true);
        if (overdue.orders.length > 0) late.push({ ...base, ...overdue });
      }
    }
    const byWeight = (a: AbsentLoadTechnician, b: AbsentLoadTechnician) =>
      Number(b.red) - Number(a.red) ||
      b.field + b.delivery - (a.field + a.delivery) ||
      a.name.localeCompare(b.name, 'pt-BR');
    technicians.sort(byWeight);
    late.sort(byWeight);
    return { technicians, late, othersCount };
  }, [visibleCityEntries]);

  function handleDragStart(event: DragStartEvent) {
    const cell = findCellById(String(event.active.id));
    if (cell && isScheduleReadOnly) return;
    setActiveCell(cell);
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveCell(null);

    const { active, over } = event;
    if (!over) return;

    const overId = String(over.id);
    const targetCityId = findContainerId(overId);
    if (!targetCityId) return;

    // Soltar sobre um card de "Sem OS na carga" é soltar no Ausente (é onde
    // ele aparece), não na cidade em que esse card está lotado.
    const overCell = findCellById(overId);
    const overCity = cities.find((city) => city.id === targetCityId);
    if (overCell && overCity && !overCity.isVirtual && !isInfraCityName(overCity.name) && isParkedHubsoftCell(overCell)) {
      const absentColumn = cities.find((city) => city.isVirtual && city.regional === overCity.regional);
      if (absentColumn) {
        moveCell(String(active.id), absentColumn.id);
        return;
      }
    }

    moveCell(String(active.id), targetCityId, overId);
  }

  /* Move um card (técnico ou dupla) de coluna. Usado pelo arrastar e pelo menu
     "Mover" dos cards — os dois salvam pelo mesmo persistTechnicianLayout.
     `overId`: o card sobre o qual soltou (entra antes dele) ou o id da coluna
     (entra no fim). Devolve se houve movimento. */
  function moveCell(activeId: string, targetCityId: string, overId: string = targetCityId) {
    const sourceCityId = findContainerId(activeId);
    if (!sourceCityId || isScheduleReadOnly) return false;

    const sourceEntry = cityEntries.find((entry) => entry.city.id === sourceCityId);
    const targetEntry = cityEntries.find((entry) => entry.city.id === targetCityId);
    if (!sourceEntry || !targetEntry) return false;

    const movedCell = sourceEntry.cells.find((cell) => cell.id === activeId);
    if (!movedCell) return false;

    // Com "Ambas" no select, as colunas das duas regionais ficam lado a lado e
    // dá para soltar um card na regional errada. O servidor recusaria e o card
    // voltaria com um aviso genérico; aqui o motivo fica claro.
    if (sourceEntry.city.regional !== targetEntry.city.regional) {
      showToast(
        `Não dá para mover entre regionais (${sourceEntry.city.regional} → ${targetEntry.city.regional}).`,
        'error'
      );
      return false;
    }

    if (sourceCityId === targetCityId && activeId === overId) return false;

    // Ausente é controle do supervisor/admin (o servidor também recusa).
    if (!canManage && sourceCityId !== targetCityId && (sourceEntry.city.isVirtual || targetEntry.city.isVirtual)) {
      showToast('Só o supervisor ou o admin pode colocar ou tirar técnico de Ausente.', 'error');
      return false;
    }

    const sourceCellsWithoutMoved = sourceEntry.cells.filter((cell) => cell.id !== activeId);
    const targetBaseCells =
      sourceCityId === targetCityId ? sourceCellsWithoutMoved : [...targetEntry.cells];

    let insertIndex = targetBaseCells.length;
    if (overId !== targetCityId) {
      const overIndex = targetBaseCells.findIndex((cell) => cell.id === overId);
      if (overIndex >= 0) {
        insertIndex = overIndex;
      }
    }

    // Quem aparece em "Sem OS na carga" continua sendo da cidade dele. Soltar
    // numa cidade (até na própria) fixa o técnico ali; sem isso nada mudava
    // e ele voltava para o Ausente.
    const pinIds = !targetEntry.city.isVirtual && isParkedHubsoftCell(movedCell)
      ? new Set(movedCell.technicians.map((technician) => technician.id))
      : undefined;

    const movedToTarget: TechnicianCell = {
      ...(pinIds ? pinCell(movedCell) : movedCell),
      regional: targetEntry.city.regional,
      cityId: targetEntry.city.isVirtual ? null : targetEntry.city.id,
    };

    const nextTargetCells = [
      ...targetBaseCells.slice(0, insertIndex),
      movedToTarget,
      ...targetBaseCells.slice(insertIndex),
    ];

    const nextCities = cities.map((city) => {
      if (city.id === sourceCityId && city.id === targetCityId) {
        return {
          ...city,
          technicians: flattenCellsToTechnicians(nextTargetCells, targetEntry.city),
        };
      }

      if (city.id === sourceCityId) {
        return {
          ...city,
          technicians: flattenCellsToTechnicians(sourceCellsWithoutMoved, sourceEntry.city),
        };
      }

      if (city.id === targetCityId) {
        return {
          ...city,
          technicians: flattenCellsToTechnicians(nextTargetCells, targetEntry.city),
        };
      }

      return city;
    });

    commitLayout(nextCities, new Set([sourceCityId, targetCityId]), pinIds);
    return true;
  }

  /* Move vários cards de uma vez para o fim de uma coluna (modo seleção).
     Uma gravação só para todas as colunas envolvidas. Cards que já estão no
     destino ou de outra regional ficam onde estão. Devolve quantos técnicos
     foram movidos. */
  function moveCells(cellIds: Set<string>, targetCityId: string) {
    if (isScheduleReadOnly) return 0;

    const targetEntry = cityEntries.find((entry) => entry.city.id === targetCityId);
    if (!targetEntry) return 0;
    if (!canManage && targetEntry.city.isVirtual) return 0;

    // Na própria coluna só entra quem está em "Sem OS na carga" (fica fixo ali).
    const moving = cityEntries
      .filter(
        (entry) =>
          entry.city.regional === targetEntry.city.regional &&
          (canManage || !entry.city.isVirtual)
      )
      .flatMap((entry) =>
        entry.cells
          .filter(
            (cell) =>
              cellIds.has(cell.id) &&
              (entry.city.id !== targetCityId || (!entry.city.isVirtual && isParkedHubsoftCell(cell)))
          )
          .map((cell) => ({ cell, entry }))
      );
    if (moving.length === 0) return 0;
    const pinIds = targetEntry.city.isVirtual
      ? undefined
      : new Set(
          moving
            .filter(({ cell }) => isParkedHubsoftCell(cell))
            .flatMap(({ cell }) => cell.technicians.map((technician) => technician.id))
        );

    const movingIds = new Set(moving.map(({ cell }) => cell.id));
    const affectedCityIds = new Set([targetCityId, ...moving.map(({ entry }) => entry.city.id)]);

    const nextCities = cities.map((city) => {
      if (!affectedCityIds.has(city.id)) return city;
      const entry = cityEntries.find((candidate) => candidate.city.id === city.id)!;

      if (city.id === targetCityId) {
        const arriving = moving.map(({ cell }) => ({
          ...(pinIds?.has(cell.technicians[0]?.id) ? pinCell(cell) : cell),
          regional: entry.city.regional,
          cityId: entry.city.isVirtual ? null : entry.city.id,
        }));
        return {
          ...city,
          technicians: flattenCellsToTechnicians(
            [...entry.cells.filter((cell) => !movingIds.has(cell.id)), ...arriving],
            entry.city
          ),
        };
      }

      return {
        ...city,
        technicians: flattenCellsToTechnicians(
          entry.cells.filter((cell) => !movingIds.has(cell.id)),
          entry.city
        ),
      };
    });

    commitLayout(nextCities, affectedCityIds, pinIds);
    return moving.reduce((total, { cell }) => total + cell.technicians.length, 0);
  }

  // Aplica o novo layout na tela na hora e grava a ordem das colunas mexidas;
  // se o servidor recusar, volta ao estado anterior.
  function commitLayout(
    nextCities: CityWithTechnicians[],
    affectedCityIds: Set<string>,
    pinIds?: Set<string>
  ) {
    // Mover técnico (arrastar, Mover, seleção) é só de supervisor e admin.
    if (!canManage) return;
    // Só vai para o servidor quem mudou de coluna ou de posição: cada técnico
    // é uma ida ao banco, e regravar a coluna inteira deixava cada movimento
    // com 7–8 s (no domingo, Ausente tem 40+ técnicos).
    const previousById = new Map(
      cities.flatMap((city) => city.technicians.map((technician) => [technician.id, technician]))
    );
    const changedColumn = (technician: CityWithTechnicians['technicians'][number]) => {
      const before = previousById.get(technician.id);
      return !before || before.cityId !== technician.cityId || before.onLeave !== technician.onLeave;
    };
    const someoneChangedColumn = nextCities.some(
      (city) => affectedCityIds.has(city.id) && city.technicians.some(changedColumn)
    );

    const updates = nextCities
      .filter((city) => affectedCityIds.has(city.id))
      .flatMap((city) =>
        city.technicians.filter((technician) => {
          if (changedColumn(technician) || pinIds?.has(technician.id)) return true;
          // Ausente é agrupado por motivo; a posição lá só importa quando se
          // reordena a própria coluna, não quando alguém entra ou sai dela.
          if (city.isVirtual && someoneChangedColumn) return false;
          return previousById.get(technician.id)?.order !== technician.order;
        })
      )
      .map((technician) => ({
        id: technician.id,
        cityId: technician.cityId,
        order: technician.order,
        ...(pinIds?.has(technician.id) ? { pin: true } : {}),
      }));

    const previousCities = cities;
    setCities(nextCities);
    if (updates.length === 0) return;

    startTransition(async () => {
      try {
        await persistTechnicianLayout(
          updates,
          dailySchedule?.enabled ? dailySchedule.selectedDate : null
        );
      } catch {
        setCities(previousCities);
        showToast('Não foi possível salvar a nova ordem. Revise a regional e tente novamente.', 'error');
      }
    });
  }

  function toggleSelecting() {
    setIsSelecting((current) => !current);
    setSelectedCellIds(new Set());
    setBulkTargetId('');
  }

  function toggleCellSelection(cellId: string) {
    setSelectedCellIds((current) => {
      const next = new Set(current);
      if (next.has(cellId)) next.delete(cellId);
      else next.add(cellId);
      return next;
    });
  }

  // Só o que ainda existe no quadro (um refresh pode ter desfeito uma dupla).
  const selectedCells = Array.from(selectedCellIds)
    .map((cellId) => findCellById(cellId))
    .filter((cell): cell is TechnicianCell => cell !== null);
  const selectedTechnicianCount = selectedCells.reduce(
    (total, cell) => total + cell.technicians.length,
    0
  );
  const selectedCellRegionals = new Set(selectedCells.map((cell) => cell.regional));
  const bulkRegional = selectedCellRegionals.size === 1 ? selectedCells[0].regional : null;
  const bulkTargets = bulkRegional
    ? cities.filter((city) => city.regional === bulkRegional && (canManage || !city.isVirtual))
    : [];

  function handleBulkMove() {
    const target = bulkTargets.find((city) => city.id === bulkTargetId);
    if (!target) {
      showToast('Escolha para onde mover os selecionados.', 'error');
      return;
    }

    const moved = moveCells(selectedCellIds, target.id);
    const destination = target.isVirtual ? 'Ausente' : target.name;
    if (moved === 0) {
      showToast(`Os selecionados já estão em ${destination}.`, 'info');
    } else {
      showToast(
        `${moved} ${moved === 1 ? 'técnico movido' : 'técnicos movidos'} para ${destination}`,
        'success'
      );
    }
    // Continua no modo seleção: no domingo é comum montar várias cidades seguidas.
    setSelectedCellIds(new Set());
  }

  useEffect(() => {
    if (!isSelecting) return;

    function handleKey(event: KeyboardEvent) {
      // Esc sai do modo, a não ser que esteja fechando um menu/diálogo aberto.
      if (event.key === 'Escape' && !document.querySelector('[role=menu],[role=dialog]')) {
        setIsSelecting(false);
        setSelectedCellIds(new Set());
        setBulkTargetId('');
      }
    }

    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [isSelecting]);

  // Destinos do menu "Mover": as colunas da mesma regional do card, com a
  // contagem atual, e Ausente (a coluna virtual, que já vem por último).
  const boardActions: BoardActions = {
    getMoveTargets(cellId) {
      const sourceCityId = findContainerId(cellId);
      const source = cities.find((city) => city.id === sourceCityId);
      if (!source) return [];
      // Operacional não mexe em Ausente: nem tira de lá, nem manda para lá.
      if (!canManage && source.isVirtual) return [];

      const cell = findCellById(cellId);
      const showsAsAbsent = Boolean(cell && !source.isVirtual && !isInfraCityName(source.name) && isParkedHubsoftCell(cell));

      return cities
        .filter((city) => city.regional === source.regional && (canManage || !city.isVirtual))
        .map((city) => ({
          id: city.id,
          name: city.name,
          count: city.technicians.length,
          isAbsent: Boolean(city.isVirtual),
          // Quem está em "Sem OS na carga" não está ausente de verdade: a
          // cidade e o Ausente ficam liberados (escolher fixa o técnico lá).
          isCurrent: showsAsAbsent ? false : city.id === source.id,
        }));
    },
    moveCell(cellId, targetCityId) {
      const cell = findCellById(cellId);
      const target = cities.find((city) => city.id === targetCityId);
      if (!cell || !target) return;

      // Sem o arrastar, o card some da coluna e pode ir para uma fora da tela:
      // o aviso confirma para onde foi.
      if (moveCell(cellId, targetCityId)) {
        const who = cell.technicians.map((technician) => technician.name).join(' + ');
        showToast(`${who} → ${target.isVirtual ? 'Ausente' : target.name}`, 'success');
      }
    },
    transfer:
      canManage && transferCities.length > 0
        ? {
            getRegional(cellId) {
              const sourceCityId = findContainerId(cellId);
              return cities.find((city) => city.id === sourceCityId)?.regional ?? null;
            },
            cities: transferCities,
            run(cellId, cityId) {
              const cell = findCellById(cellId);
              const target = transferCities.find((city) => city.id === cityId);
              if (!cell || !target) return;
              const who = cell.technicians.map((technician) => technician.name).join(' + ');
              startTransition(async () => {
                try {
                  await transferTechnicians(
                    cell.technicians.map((technician) => technician.id),
                    cityId
                  );
                  showToast(`${who} → ${target.regional} · ${target.name} (a partir de hoje)`, 'success');
                  router.refresh();
                } catch (error) {
                  showToast(error instanceof Error ? error.message : 'Não foi possível transferir', 'error');
                }
              });
            },
          }
        : undefined,
    selection: {
      active: isSelecting && !isScheduleReadOnly,
      isSelected: (cellId) => selectedCellIds.has(cellId),
      toggle: toggleCellSelection,
    },
  };

  function handleSelectScheduleDate(dateKey: string) {
    const nextParams = new URLSearchParams(searchParams.toString());
    nextParams.set('date', dateKey);
    startDateTransition(() => router.push(`${pathname}?${nextParams.toString()}`));
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-canvas px-6 py-3">
        {!isSupervisor && (
          <div className="flex items-center gap-2">
            <select
              value={ufView}
              onChange={(event) => {
                const nextUf = event.target.value as UfView;
                setUfView(nextUf);
                // Regional fora da UF escolhida: volta para "todas" daquela UF.
                if (nextUf !== 'ALL' && selectedRegionals.length > 0) {
                  setSelectedRegionals(selectedRegionals.filter((regional) => getRegionalUf(regional) === nextUf));
                }
              }}
              aria-label="UF"
              className="rounded-control border border-line-strong bg-surface px-3 py-1.5 text-sm text-ink transition-colors duration-150 hover:border-brand/50 focus:border-brand focus:outline-none"
            >
              <option value="ALL">Todas UFs</option>
              {availableUfs.map((uf) => (
                <option key={uf} value={uf}>
                  {uf}
                </option>
              ))}
            </select>
            <RegionalPicker
              options={regionalOptions}
              selected={selectedRegionals}
              onChange={setSelectedRegionals}
            />
          </div>
        )}
        <ProfileFilterChips
          area={area}
          bond={bond}
          onAreaChange={setArea}
          onBondChange={setBond}
          counts={profileCounts}
        />
        <button
          type="button"
          onClick={() => setOptionalMode(showOptional ? 'hide' : 'show')}
          aria-pressed={showOptional}
          title="Retirada de equipamento, entrega de equipamento, retirada compulsória, retirada antecipada, retirada B2B, rede neutra, remoção de lacre e liberação de porta (CTO)"
          className={`whitespace-nowrap rounded-control border px-2.5 py-1.5 text-xs transition-colors duration-150 ${
            showOptional
              ? 'border-brand/60 bg-brand/10 text-brand-strong'
              : 'border-line-strong text-ink-subtle hover:text-ink'
          }`}
        >
          {showOptional ? 'Mostrando' : 'Ocultando'} retiradas/RN
          <span className="tabular ml-1 opacity-75">{optionalCount}</span>
        </button>
        <select
          value={statusFilter}
          onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}
          aria-label="Situação das OS"
          className={`rounded-control border bg-surface px-3 py-1.5 text-sm transition-colors duration-150 hover:border-brand/50 focus:border-brand focus:outline-none ${
            statusFilter === 'ALL' ? 'border-line-strong text-ink' : 'border-brand/60 text-brand-strong'
          }`}
        >
          {STATUS_FILTER_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <div className="relative ml-2 w-full max-w-xs">
          <svg
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-subtle"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0z" />
          </svg>
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Buscar técnico, código ou cidade"
            aria-label="Buscar técnico, código ou cidade"
            className="w-full rounded-control border border-line-strong bg-surface py-2 pl-9 pr-8 text-sm text-ink placeholder-ink-subtle transition-[border-color] duration-150 focus:border-brand focus:outline-none"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Limpar busca"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-ink-subtle transition-colors hover:text-ink"
            >
              <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>
        {shouldShowScheduleSelector && dailySchedule?.enabled && (
          <div className="ml-2 flex items-center gap-3 rounded-control border border-line bg-surface/70 px-3 py-2">
            <div className="flex min-w-0 flex-col">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-subtle">
                Carga do dia
              </span>
              {startsWithEveryoneAbsent(dailySchedule.selectedDate) ? (
                <span
                  className="text-[11px] text-absent"
                  title="Domingo começa com todos em Ausente. Arraste para as cidades só quem está de plantão."
                >
                  Domingo: todos começam em Ausente
                </span>
              ) : (
                <span className="text-[11px] text-ink-subtle">Planejamento mensal DF02 e DF03</span>
              )}
            </div>
            <DatePicker
              value={dailySchedule.selectedDate}
              onChange={handleSelectScheduleDate}
              todayDateKey={dailySchedule.todayDate}
            />
          </div>
        )}
        <div className="ml-auto flex items-center gap-2">
          {!isScheduleReadOnly && canManage && (
            <Button
              variant={isSelecting ? 'primary' : 'outline'}
              size="sm"
              onClick={toggleSelecting}
              aria-pressed={isSelecting}
              title={
                isSelecting
                  ? 'Sair do modo seleção (Esc)'
                  : 'Marcar vários técnicos e mover todos de uma vez'
              }
              className="gap-1.5"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden>
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4"
                />
              </svg>
              {isSelecting ? 'Selecionando' : 'Selecionar'}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={handleCopyLoad} className="gap-1.5">
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
              />
            </svg>
            Copiar carga
          </Button>
          <ReportMenu regionals={reportRegionals} onPick={handleCopyReport} />
          <BlockCheck
            technicians={blockCheck.technicians}
            regional={blockCheck.regional}
            dayKey={dailySchedule?.enabled ? dailySchedule.selectedDate : todayDateKeyBR()}
            todayKey={todayDateKeyBR()}
          />
          {isAdmin && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleRestoreFromHubsoft}
              disabled={isRestoring}
              className="gap-1.5"
              title="Só admin: desfaz os ajustes dos supervisores e deixa o quadro igual ao Hubsoft"
            >
              {isRestoring ? (
                <Spinner />
              ) : (
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden>
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                  />
                </svg>
              )}
              {isRestoring ? 'Restaurando…' : 'Restaurar pelo Hubsoft'}
            </Button>
          )}
          {canManage && (
          <Button
            variant="danger"
            size="sm"
            onClick={handleResetOS}
            disabled={Boolean(isPending)}
            className="gap-1.5"
          >
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
              />
            </svg>
            Limpar OS
          </Button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line bg-canvas px-6 py-2 text-sm">
        <span className="text-ink-subtle">
          <span className="tabular font-semibold text-ink">{stats.totalTechs}</span> técnicos atuando
        </span>
        <span className="text-ink-subtle">
          <span className="tabular font-semibold text-ink">{stats.totalOS}</span> OS total
        </span>
        {stats.onLeave > 0 && (
          <span className="text-absent">
            <span className="tabular font-semibold">{stats.onLeave}</span> ausentes
          </span>
        )}
        {stats.hasHubsoft && (
          <>
            <span aria-hidden className="h-4 w-px bg-line-strong" />
            <HubsoftSummaryBar
              counts={stats.hubsoft}
              overdue={summaryOrders.filter((order) => order.overdue).length}
              orders={summaryOrders}
            />
          </>
        )}
        <UnassignedOrdersPanel orders={visibleUnassigned} canManage={canManage} />
        <AbsentLoadAlert
          technicians={ledgerAlerts.technicians}
          othersCount={ledgerAlerts.othersCount}
          late={ledgerAlerts.late}
          dayKey={dailySchedule?.enabled ? dailySchedule.selectedDate : todayDateKeyBR()}
        />
        <div className="ml-auto">
          {isChangingDate ? (
            <span className="flex animate-fade-in items-center gap-1.5 text-xs text-brand-strong">
              <Spinner className="h-3.5 w-3.5" />
              Carregando o dia…
            </span>
          ) : isPending ? (
            <span className="flex animate-fade-in items-center gap-1.5 text-xs text-brand-strong">
              <Spinner className="h-3.5 w-3.5" />
              Salvando…
            </span>
          ) : (
            <span className="flex animate-fade-in items-center gap-1.5 text-xs text-ink-subtle">
              <svg className="h-3.5 w-3.5 text-ok" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
              Salvo
            </span>
          )}
        </div>
      </div>

      <div
        aria-busy={isChangingDate}
        className={`min-h-0 flex-1 transition-opacity ${isChangingDate ? 'pointer-events-none opacity-50' : ''} ${isGrouped ? 'overflow-y-auto overflow-x-hidden' : 'overflow-x-auto'}`}
      >
        <BoardActionsContext.Provider value={boardActions}>
          {/* `id` fixo: sem ele o dnd-kit numera os ids de acessibilidade
              com um contador que difere entre servidor e navegador (aviso
              de hydration em todo carregamento). */}
          <DndContext
            id="kanban-board"
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
          >
            {isGrouped ? (
              <div className="p-6">
                {regionalGroups.map(({ regional, entries }, index) => (
                  <section
                    key={regional}
                    aria-label={`Regional ${regional}`}
                    className={index > 0 ? 'mt-8 border-t border-line-strong pt-6' : ''}
                  >
                    <h2 className="mb-3 flex items-baseline gap-3">
                      <span className="text-xl font-bold tracking-wide text-ink">{regional}</span>
                      <span className="text-xs text-ink-subtle">
                        {entries.filter(({ city }) => !city.isVirtual).length} cidades ·{' '}
                        {countActingTechnicians(entries)} técnicos atuando
                      </span>
                    </h2>
                    {/* Cidades na horizontal, como no quadro de uma regional; as
                        colunas têm a altura dos cards e a página rola para a
                        próxima regional. */}
                    <div className="flex items-start gap-4 overflow-x-auto pb-2">
                      {entries.map(({ city, cells, idleCells, supportTechnicians, supportCity }) => (
                        <Fragment key={city.id}>
                          {city.isVirtual && deskByRegional.has(city.regional) && (
                            <RegionalDeskColumn desk={deskByRegional.get(city.regional)!} compact />
                          )}
                        <CityColumn
                          city={city}
                          cells={cells}
                          idleCells={idleCells}
                          supportCity={supportCity}
                          supportTechnicians={supportTechnicians}
                          technicianLoads={technicianLoads}
                          isSupervisor={canManage}
                          scheduleDate={dailySchedule?.enabled ? dailySchedule.selectedDate : null}
                          readOnly={isScheduleReadOnly}
                          compact
                        />
                        </Fragment>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            ) : (
              <div className="flex h-full gap-4 p-6">
                {visibleCityEntries.map(({ city, cells, idleCells, supportTechnicians, supportCity }) => (
                  <Fragment key={city.id}>
                    {city.isVirtual && deskByRegional.has(city.regional) && (
                      <RegionalDeskColumn desk={deskByRegional.get(city.regional)!} />
                    )}
                  <CityColumn
                    city={city}
                    cells={cells}
                    idleCells={idleCells}
                    supportCity={supportCity}
                    supportTechnicians={supportTechnicians}
                    technicianLoads={technicianLoads}
                    isSupervisor={canManage}
                    scheduleDate={dailySchedule?.enabled ? dailySchedule.selectedDate : null}
                    readOnly={isScheduleReadOnly}
                  />
                  </Fragment>
                ))}
              </div>
            )}

            <DragOverlay>
              {activeCell &&
                (activeCell.technicians.length > 1 ? (
                  <div className="rotate-2 scale-105 rounded-card opacity-95 shadow-drag will-change-transform">
                    <TechnicianGroupCard cell={activeCell} isSupervisor={false} draggable={false} />
                  </div>
                ) : (
                  <div className="rotate-2 scale-105 rounded-card opacity-95 shadow-drag will-change-transform">
                    <TechnicianCard
                      technician={activeCell.technicians[0]}
                      dragId={activeCell.id}
                      isSupervisor={false}
                      draggable={false}
                      scheduleDate={dailySchedule?.enabled ? dailySchedule.selectedDate : null}
                    />
                  </div>
                ))}
            </DragOverlay>
          </DndContext>
        </BoardActionsContext.Provider>
      </div>

      {isSelecting && !isScheduleReadOnly && (
        <div
          role="region"
          aria-label="Ações dos técnicos selecionados"
          className="flex shrink-0 animate-rise flex-wrap items-center gap-3 border-t border-brand/40 bg-surface px-6 py-3"
        >
          <span className="text-sm text-ink">
            {selectedTechnicianCount === 0 ? (
              <span className="text-ink-subtle">Clique nos cards para selecionar</span>
            ) : (
              <>
                <span className="tabular font-semibold">{selectedTechnicianCount}</span>{' '}
                {selectedTechnicianCount === 1 ? 'selecionado' : 'selecionados'}
              </>
            )}
          </span>

          {selectedCellRegionals.size > 1 ? (
            <span className="text-xs text-warn">
              Selecione técnicos de uma regional só para mover juntos.
            </span>
          ) : (
            <>
              <select
                value={bulkTargetId}
                onChange={(event) => setBulkTargetId(event.target.value)}
                disabled={selectedTechnicianCount === 0}
                aria-label="Mover os selecionados para"
                className="rounded-control border border-line-strong bg-canvas px-3 py-1.5 text-sm text-ink transition-colors hover:border-brand/50 focus:border-brand focus:outline-none disabled:cursor-not-allowed disabled:opacity-45"
              >
                <option value="">Mover para…</option>
                {bulkTargets.map((city) => (
                  <option key={city.id} value={city.id}>
                    {city.isVirtual ? 'Ausente' : city.name} ({city.technicians.length})
                  </option>
                ))}
              </select>
              <Button
                size="sm"
                onClick={handleBulkMove}
                disabled={selectedTechnicianCount === 0 || !bulkTargetId}
              >
                Mover
              </Button>
            </>
          )}

          <div className="ml-auto flex items-center gap-2">
            {selectedTechnicianCount > 0 && (
              <Button variant="ghost" size="sm" onClick={() => setSelectedCellIds(new Set())}>
                Limpar seleção
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={toggleSelecting}>
              Concluir
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
