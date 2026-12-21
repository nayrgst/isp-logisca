/* Regionais vêm do Hubsoft (DF01, DF02, GO03, MT01...): não há mais lista
   fixa. Este módulo não importa o Prisma — é usado no cliente também. */

export type Regional = string;

/** Técnicos cujo nome não traz regional (ex.: "RECEPÇÃO", "AREA TÉCNICA"). */
export const NO_REGIONAL = 'SEM-REGIONAL';

const REGIONAL_CODE = /^[A-Z]{2}\d{2,3}$/;

export function isValidRegionalCode(value: unknown): value is Regional {
  return typeof value === 'string' && (REGIONAL_CODE.test(value) || value === NO_REGIONAL);
}

/** UF da regional: "GO02" → "GO". */
export function getRegionalUf(regional: string | null | undefined) {
  if (!regional || !REGIONAL_CODE.test(regional)) return null;
  return regional.slice(0, 2);
}

/* Extrai a regional do nome do técnico no Hubsoft:
   "DF03-IRR-CLT - Edinaldo"       → DF03
   "DF03 -IRR-TER-WST - Michael"   → DF03
   "INFRA REGIONAL- MT03 - Fulano" → MT03   (código fora do início)
   "RECEPÇÃO DF04"                 → DF04
   "AREA TÉCNICA REGIONAL"         → SEM-REGIONAL */
export function extractRegionalFromName(name: string | null | undefined): Regional {
  const upper = (name ?? '').toUpperCase();
  const leading = /^\s*([A-Z]{2}\d{2,3})\b/.exec(upper);
  if (leading) return leading[1];

  const anywhere = /(?:^|[^A-Z0-9])([A-Z]{2}\d{2})(?![0-9])/.exec(upper);
  if (anywhere) return anywhere[1];

  return NO_REGIONAL;
}

/* Tokens de perfil no cabeçalho do nome (antes do " - "). No Hubsoft a área de
   infraestrutura aparece como INF ("DF01-INF-CLT") e às vezes INFRA. */
export function extractProfileFlags(name: string | null | undefined) {
  const upper = (name ?? '').toUpperCase();
  const dash = upper.indexOf(' - ');
  const head = dash >= 0 ? upper.slice(0, dash) : upper;
  const tokens = new Set(head.split(/[^A-Z0-9]+/).filter(Boolean));

  return {
    hasInfra: tokens.has('INF') || tokens.has('INFRA'),
    hasIrr: tokens.has('IRR'),
    hasClt: tokens.has('CLT'),
    hasTer: tokens.has('TER'),
  };
}

/** Nome da pessoa, sem o prefixo de regional/perfil: "DF03-IRR-CLT - Edinaldo Souza" → "Edinaldo Souza". */
export function extractPersonName(name: string | null | undefined) {
  const raw = (name ?? '').trim();
  const dash = raw.lastIndexOf(' - ');
  const person = dash >= 0 ? raw.slice(dash + 3) : raw;
  return person.replace(/\s+/g, ' ').trim() || raw;
}

export function compareRegionals(a: string, b: string) {
  if (a === NO_REGIONAL) return 1;
  if (b === NO_REGIONAL) return -1;
  return a.localeCompare(b, 'pt-BR');
}
