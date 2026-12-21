import { isValidRegionalCode } from '@/lib/regional';
import type { RegionalView, UfView } from '@/types';

// Regional escolhida no select do operacional. O quadro e a Central de Textos
// leem a mesma chave: quem está olhando a DF03 no quadro já abre os textos na
// DF03.
export const REGIONAL_VIEW_STORAGE_KEY = 'isp-logistica:dashboard:regional-view';
export const UF_VIEW_STORAGE_KEY = 'isp-logistica:dashboard:uf-view';

/** Padrão do select: DF02 (como antes), até a pessoa escolher outra. */
export const DEFAULT_REGIONAL_VIEW = 'DF02';

/* O quadro guarda uma ou várias regionais na mesma chave ("DF02,DF03").
   Quem só usa uma (Central de Textos) fica com a primeira. */
export function parseRegionalView(raw: string | null): RegionalView {
  if (raw === 'ALL') return 'ALL';
  const first = (raw ?? '').split(',').find((item) => isValidRegionalCode(item));
  return first ?? DEFAULT_REGIONAL_VIEW;
}

/** Seleção do quadro: "ALL" ou lista de regionais separadas por vírgula. */
export function parseRegionalSelection(raw: string | null): string {
  if (raw === 'ALL') return 'ALL';
  const list = Array.from(new Set((raw ?? '').split(',').filter((item) => isValidRegionalCode(item))));
  return list.length > 0 ? list.join(',') : DEFAULT_REGIONAL_VIEW;
}

export function selectionToList(selection: string): string[] {
  return selection === 'ALL' ? [] : selection.split(',').filter(Boolean);
}

export function parseUfView(raw: string | null): UfView {
  return raw && /^[A-Z]{2}$/.test(raw) ? raw : 'ALL';
}
