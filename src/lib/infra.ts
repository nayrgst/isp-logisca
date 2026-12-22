/* Card "INFRA": uma coluna por regional com todos os técnicos de infra
   (INF / INFRA no nome do Hubsoft). Eles aparecem só nela, nunca nas
   colunas das cidades. */
export const INFRA_COLUMN = 'INFRA';

/** "INFRA" ou "INFRA · DF02" (nome com a regional, visão de várias regionais). */
export function isInfraCityName(name: string | null | undefined) {
  return Boolean(name) && name!.split(' · ')[0].trim().toUpperCase() === INFRA_COLUMN;
}
