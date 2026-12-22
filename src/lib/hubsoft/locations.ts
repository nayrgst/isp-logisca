/* Regional de cada cidade / bairro, definida pela operação.

   A regional de uma coluna (e das OS dela) vem DAQUI, pelo local da OS — não
   do nome do técnico. Lugar que não está na tabela segue a regional dos
   técnicos que atendem lá.

   Para mudar: edite as listas abaixo (grafia livre: acento e maiúscula não
   importam). DF_AREAS vale para bairros/regiões do DF; CITIES para cidades
   fora do DF (GO, MT, MG). */

export const DF_AREAS: Record<string, string[]> = {
  DF01: ['Ceilândia', 'Sol Nascente', 'Brazlândia', 'Brasilândia', 'Brazilândia', 'Padre Lúcio', 'Incra', 'Vendinha', 'Radiobrás'],
  DF02: [
    'Samambaia', 'Recanto das Emas', 'Riacho Fundo I', 'Riacho Fundo II', 'Riacho Fundo', 'Guará', 'Gama',
    'Vicente Pires', 'Taguatinga', 'Ponte Alta', 'Candangolândia', 'Núcleo Bandeirante',
    // Águas Claras junto com ADE e Arniqueiras (uma coluna só).
    'Águas Claras', 'Arniqueiras', 'ADE',
    // Colunas que juntam bairros (ver DF_COLUMN_GROUPS).
    'Área Verde', 'Asa Sul', 'Asa Norte',
  ],
  // "Valparaiso-go" aparece às vezes como bairro do DF.
  DF03: ['Santa Maria', 'Serra Dourada', 'Valparaíso'],
  DF04: ['Sobradinho'],
};

/* Bairros do DF que viram uma coluna só no quadro (pedido da operação):
   "Samambaia Norte" e "Samambaia Sul" ficam em "Samambaia"; a Área Verde
   junta os bairros abaixo. O bairro de cada OS continua no endereço dela. */
export const DF_COLUMN_GROUPS: Record<string, string[]> = {
  Samambaia: ['Samambaia', 'Samambaia Norte', 'Samambaia Sul'],
  'Área Verde': [
    'Área Verde', 'Brasília', 'Plano Piloto', 'Taguatinga', 'Taguatinga Norte', 'Taguatinga Sul', 'Águas Claras', 'ADE', 'Arniqueiras',
    'Asa Sul', 'Asa Norte', 'Núcleo Bandeirante', 'Candangolândia', 'Vicente Pires',
    'Guará', 'Guará I', 'Guará II', 'Guará 1', 'Guará 2', 'Riacho Fundo I', 'Riacho Fundo 1',
  ],
};

export const CITIES: Record<string, string[]> = {
  GO01: ['Bela Vista de Goiás', 'Bela Vista', 'Goiânia', 'Senador Canedo', 'Aparecida de Goiânia', 'São Miguel do Passa Quatro'],
  GO02: ['Caiapônia', 'Aragarças', 'Barra do Garças', 'Pontal do Araguaia', 'Primavera do Leste'],
  GO03: ['Rio Verde', 'Montividiu', 'Quirinópolis', 'Paranaiguara', 'Jataí', 'Caçu', 'Serranópolis', 'São Simão'],
  GO04: [
    'Itumbiara', 'Cachoeira Dourada', 'Bom Jesus de Goiás', 'Bom Jesus', 'Castelândia', 'Maurilândia',
    'Inaciolândia', 'Panamá', 'Gouvelândia', 'Porteirão', 'Capinópolis',
  ],
  DF01: ['Santo Antônio do Descoberto', 'Águas Lindas de Goiás', 'Águas Lindas', 'Padre Bernardo', 'Girassol'],
  DF03: ['Luziânia', 'Valparaíso de Goiás', 'Valparaíso', 'Novo Gama', 'Cidade Ocidental', 'Ocidental'],
  DF04: ['Cristalina', 'Unaí'],
  MT01: [
    'Lucas do Rio Verde', 'Diamantino', 'Santo Afonso', 'Nortelândia', 'Arenápolis', 'Nova Mutum', 'Tapurah',
    'São José do Rio Claro', 'Nova Maringá', 'Alto Paraguai', 'Nova Marilândia',
  ],
  MT02: [
    'Sorriso', 'Sinop', 'Campo Novo do Parecis', 'Barra do Bugres', 'Porto Estrela', 'Brasnorte', 'Juína',
    'Castanheira', 'Juara',
  ],
};

/** Nome da coluna de Serra Dourada (apoio da DF03 em Santo Antônio do Descoberto). */
export const SERRA_DOURADA_COLUMN = 'Serra Dourada';

/* Bairros que valem onde aparecerem no nome ("INCRA 8", "Núcleo Rural
   Hortigranjeiro de Santa Maria", "Setor de Mansões Sobradinho"). */
const CONTAINS_ANYWHERE = ['INCRA', 'SOBRADINHO', 'SANTA MARIA', 'SERRA DOURADA', 'VENDINHA', 'RADIOBRAS', 'PADRE LUCIO'];

export function locationKey(text: string) {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

function buildIndex(table: Record<string, string[]>) {
  const entries: Array<{ key: string; regional: string }> = [];
  for (const [regional, names] of Object.entries(table)) {
    for (const name of names) entries.push({ key: locationKey(name), regional });
  }
  // Mais longo primeiro: "RIACHO FUNDO II" antes de "RIACHO FUNDO".
  return entries.sort((a, b) => b.key.length - a.key.length);
}

const DF_INDEX = buildIndex(DF_AREAS);
const CITY_INDEX = buildIndex(CITIES);

const DF_GROUP_BY_KEY = new Map(
  Object.entries(DF_COLUMN_GROUPS).flatMap(([column, areas]) =>
    areas.map((area) => [locationKey(area), column] as const)
  )
);

/** Coluna que junta o bairro ("Samambaia Sul" → "Samambaia"); null se ele é coluna própria. */
export function dfColumnGroup(area: string | null | undefined): string | null {
  return area ? DF_GROUP_BY_KEY.get(locationKey(area)) ?? null : null;
}

/** Regional de um bairro/região do DF ("Samambaia Norte" → DF02). */
export function regionalForDfArea(area: string | null | undefined): string | null {
  if (!area) return null;
  const key = locationKey(area);
  for (const entry of DF_INDEX) {
    if (key === entry.key || key.startsWith(`${entry.key} `)) return entry.regional;
    if (CONTAINS_ANYWHERE.includes(entry.key) && ` ${key} `.includes(` ${entry.key} `)) return entry.regional;
  }
  return null;
}

/** Regional de uma cidade fora do DF ("Valparaíso de Goiás" → DF03). */
export function regionalForCity(city: string | null | undefined): string | null {
  if (!city) return null;
  const key = locationKey(city);
  return CITY_INDEX.find((entry) => entry.key === key)?.regional ?? null;
}

/** "Goiânia/GO" → { name: "Goiânia", uf: "GO" }. */
export function splitCityLabel(label: string) {
  const match = /^(.*?)\s*\/\s*([A-Za-z]{2})$/.exec(label.trim());
  return match ? { name: match[1].trim(), uf: match[2].toUpperCase() } : { name: label.trim(), uf: null };
}

/** Regional pelo nome de uma coluna (cidade cadastrada à mão ou criada pelo Hubsoft). */
export function regionalForColumnName(columnName: string): string | null {
  const { name, uf } = splitCityLabel(columnName);
  if (uf && uf !== 'DF') return regionalForCity(name);
  return regionalForDfArea(name) ?? (uf ? null : regionalForCity(name));
}

/* Coluna + regional de uma OS a partir do endereço já padronizado.
   - DF: a coluna é o bairro/região (cityName = district);
   - fora do DF: a coluna é "Cidade/UF";
   - Serra Dourada (Santo Antônio do Descoberto) vira a coluna de apoio da DF03;
   - Girassol (Cocalzinho) é DF01. */
export function resolveOrderLocation(info: { uf: string | null; cityName: string | null; district: string | null }) {
  const districtKey = info.district ? locationKey(info.district) : '';
  const cityKey = info.cityName ? locationKey(info.cityName) : '';

  const isSerraDourada =
    (districtKey.includes('SERRA DOURADA') || cityKey.includes('SERRA DOURADA')) &&
    (info.uf === 'DF' || cityKey.startsWith('SANTO ANTONIO DO DESCOBERTO'));
  if (isSerraDourada) return { cityName: SERRA_DOURADA_COLUMN, regional: 'DF03' };

  if (!info.cityName) return { cityName: null, regional: null };
  if (info.uf === 'DF') {
    const column = dfColumnGroup(info.cityName) ?? info.cityName;
    return { cityName: column, regional: regionalForDfArea(info.cityName) ?? regionalForDfArea(column) };
  }

  const { name } = splitCityLabel(info.cityName);
  if (districtKey.includes('GIRASSOL')) return { cityName: info.cityName, regional: 'DF01' };
  return { cityName: info.cityName, regional: regionalForCity(name) };
}
