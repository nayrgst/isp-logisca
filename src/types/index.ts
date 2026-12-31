import type { Role, TechnicianType } from '@prisma/client';
import type { Regional } from '@/lib/regional';
import type { HubsoftCounts, HubsoftOrderView } from '@/lib/hubsoft/stages';
import type { TechnicianDayLedger } from '@/lib/hubsoft/dayLedger';

export type { Role, Regional, TechnicianType };

export interface TechnicianWithCity {
  id: string;
  code: string;
  name: string;
  type: TechnicianType;
  canField: boolean;
  canDelivery: boolean;
  canPickup: boolean;
  canDoorRelease: boolean;
  canInternal: boolean;
  osField: number;
  osDelivery: number;
  osPickup: number;
  osDoorRelease: number;
  osInternal: number;
  /** Corretivas do dia (automático, pelas OS do Hubsoft; não fica no banco). */
  osCorrective?: number;
  osLimit: number;
  onLeave: boolean;
  absenceReason: string | null;
  areas: string[];
  onPickup: boolean;
  regional: Regional;
  cityId: string | null;
  supportCityId: string | null;
  order: number;
  sharedCellId: string | null;
  hubsoftId?: number | null;
  hubsoftName?: string | null;
  /** Nome curto exibido no card (calculado no quadro). */
  displayName?: string;
  /** Colocado à mão neste dia: fica onde está mesmo sem OS na carga. */
  pinned?: boolean;
  hasInfra?: boolean;
  hasIrr?: boolean;
  hasClt?: boolean;
  hasTer?: boolean;
  /** Sem confirmação: OS abertas que ainda não fixaram na carga (prévia no card; não soma). */
  provisionalLoad?: { field: number; delivery: number; pickup: number; door: number; corrective: number } | null;
  /** OS do Hubsoft deste técnico no dia do quadro (null = técnico sem vínculo). */
  hubsoft?: TechnicianHubsoft | null;
  city: {
    id: string;
    name: string;
    regional: Regional;
  } | null;
  supportCity: {
    id: string;
    name: string;
    regional: Regional;
  } | null;
}

export interface CityWithTechnicians {
  id: string;
  name: string;
  regional: Regional;
  order: number;
  technicians: TechnicianWithCity[];
  isVirtual?: boolean;
  /** Tem OS do Hubsoft no dia do quadro (de qualquer técnico ou sem técnico). */
  hasOrders?: boolean;
}

export type FilterMode = 'ALL' | 'MEI' | 'CLT';

export interface TechnicianHubsoft {
  orders: HubsoftOrderView[];
  counts: HubsoftCounts;
  /** Todas as OS do dia, antes de esconder as opcionais (preenchido no quadro). */
  sourceOrders?: HubsoftOrderView[];
  /** Carga do dia pelo registro do ISP: situação do técnico e cada OS que passou por ele. */
  ledger?: TechnicianDayLedger;
  /** Chave "mostrar opcionais" com que o quadro montou a visão (preenchido no quadro). */
  showOptional?: boolean;
}

/** Área (INFRA/IRR/ANQ) e vínculo (CLT/TER) lidos do nome do técnico no Hubsoft. */
export type AreaFilter = 'ALL' | 'INFRA' | 'IRR' | 'ANQ';
export type BondFilter = 'ALL' | 'CLT' | 'TER';
export type RegionalView = 'ALL' | Regional;
export type UfView = 'ALL' | string;

export interface TechnicianCell {
  id: string;
  regional: Regional;
  cityId: string | null;
  sharedCellId: string | null;
  technicians: TechnicianWithCity[];
}

export interface DailyScheduleConfig {
  enabled: boolean;
  selectedDate: string;
  todayDate: string;
  isEditable: boolean;
}
