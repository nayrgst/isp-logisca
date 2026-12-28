/* Bloqueio de carga: pedidos de bloqueio de horário na Agenda de Técnicos do
   Hubsoft. Tipos, rótulos e validação usados pela página e pelas ações. */

export type TimeBlockStatus = 'PENDENTE' | 'EXECUTANDO' | 'CONCLUIDO' | 'ERRO' | 'CANCELADO' | 'SIMULADO';

export type TimeBlockView = {
  id: string;
  batchId: string;
  technicianHubsoftId: number;
  technicianName: string;
  regional: string;
  description: string;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  status: TimeBlockStatus;
  error: string | null;
  createdByName: string;
  createdAt: string;
  finishedAt: string | null;
};

export type TimeBlockTechnician = {
  hubsoftId: number;
  name: string;
  regional: string;
  city: string | null;
};

export type TimeBlockInput = {
  technicianHubsoftIds: number[];
  description: string;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
};

export const TIME_BLOCK_STATUS_LABELS: Record<TimeBlockStatus, string> = {
  PENDENTE: 'Na fila',
  EXECUTANDO: 'Bloqueando no Hubsoft…',
  CONCLUIDO: 'Bloqueado no Hubsoft',
  ERRO: 'Erro',
  CANCELADO: 'Cancelado',
  SIMULADO: 'Simulado (não salvo)',
};

export const MAX_TECHNICIANS_PER_REQUEST = 60;
export const MAX_BLOCK_DAYS = 31;
export const MAX_DESCRIPTION = 150;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function daysBetween(a: string, b: string) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** Mensagem do primeiro problema do pedido, ou null se estiver certo. */
export function validateTimeBlock(input: TimeBlockInput, todayDateKey: string): string | null {
  if (input.technicianHubsoftIds.length === 0) return 'Selecione pelo menos um técnico.';
  if (input.technicianHubsoftIds.length > MAX_TECHNICIANS_PER_REQUEST) {
    return `Selecione no máximo ${MAX_TECHNICIANS_PER_REQUEST} técnicos por pedido.`;
  }
  const description = input.description.trim();
  if (!description) return 'Escreva a descrição do bloqueio.';
  if (description.length > MAX_DESCRIPTION) return `A descrição pode ter até ${MAX_DESCRIPTION} letras.`;
  if (!DATE_RE.test(input.startDate) || !DATE_RE.test(input.endDate)) return 'Preencha as datas de início e de término.';
  if (!TIME_RE.test(input.startTime) || !TIME_RE.test(input.endTime)) return 'Preencha as horas de início e de término.';
  // O Hubsoft não aceita início antes de hoje.
  if (input.startDate < todayDateKey) return 'A data de início não pode ser antes de hoje.';
  if (`${input.endDate} ${input.endTime}` <= `${input.startDate} ${input.startTime}`) {
    return 'O término tem que ser depois do início.';
  }
  if (daysBetween(input.startDate, input.endDate) > MAX_BLOCK_DAYS) {
    return `O bloqueio pode durar até ${MAX_BLOCK_DAYS} dias.`;
  }
  return null;
}
