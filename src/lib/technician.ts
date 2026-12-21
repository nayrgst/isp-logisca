const INTERNAL_CODE_PREFIX = 'AUTO-';

export function createInternalTechnicianCode() {
  return `${INTERNAL_CODE_PREFIX}${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
}

export function hasVisibleTechnicianCode(code: string | null | undefined) {
  return Boolean(code && !code.startsWith(INTERNAL_CODE_PREFIX));
}

export function formatTechnicianCode(code: string | null | undefined) {
  return hasVisibleTechnicianCode(code) ? `[${code}]` : 'Sem código';
}

/* Nome curto do card: só o primeiro nome ("LUIS CARLOS GUILHON" → "Luis").
   Primeiro nome repetido no quadro ganha o sobrenome ("Carlos Silva",
   "Carlos Mendes"), e mais palavras se ainda empatar.
   Contas de equipe (INFRA REGIONAL- DF01, RECEPÇÃO DF02…) ficam inteiras,
   porque o primeiro nome delas não diz nada. O nome completo vai no title. */
const TEAM_ACCOUNT = /\d|[-/]|^(INFRA|AREA|ÁREA|RECEP)/i;
const CONNECTORS = new Set(['DE', 'DA', 'DO', 'DOS', 'DAS', 'E', 'DI', 'DU']);

function tidyWord(word: string) {
  if (word !== word.toUpperCase()) return word;
  return word.charAt(0) + word.slice(1).toLocaleLowerCase('pt-BR');
}

/** Nome com as `count` primeiras palavras significativas (pula "de", "da", "dos"…). */
function nameWithWords(name: string, count: number) {
  const words = name.trim().split(/\s+/);
  const picked: string[] = [];
  for (const [index, word] of words.entries()) {
    if (index > 0 && CONNECTORS.has(word.toUpperCase())) continue;
    picked.push(tidyWord(word));
    if (picked.length >= count) break;
  }
  return picked.join(' ');
}

export function shortTechnicianName(name: string, words = 1) {
  const trimmed = name.trim().replace(/\s+/g, ' ');
  if (!trimmed || TEAM_ACCOUNT.test(trimmed)) return trimmed;
  return nameWithWords(trimmed, words);
}

/** Nomes curtos para um conjunto de técnicos, sem dois iguais quando der. */
export function buildShortNames(names: string[]) {
  const unique = Array.from(new Set(names.map((name) => name.trim().replace(/\s+/g, ' '))));
  const words = new Map(unique.map((name) => [name, 1]));
  for (let round = 0; round < 6; round++) {
    const byShort = new Map<string, string[]>();
    for (const name of unique) {
      const short = shortTechnicianName(name, words.get(name)).toLocaleUpperCase('pt-BR');
      byShort.set(short, [...(byShort.get(short) ?? []), name]);
    }
    let changed = false;
    for (const group of byShort.values()) {
      if (group.length < 2) continue;
      for (const name of group) {
        const current = words.get(name) ?? 1;
        if (shortTechnicianName(name, current + 1) !== shortTechnicianName(name, current)) {
          words.set(name, current + 1);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return new Map(unique.map((name) => [name, shortTechnicianName(name, words.get(name))]));
}
