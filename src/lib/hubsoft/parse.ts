/* Converte uma OS crua do Hubsoft (item de ordens_servico_hubsoft.json) no
   formato que o ISP guarda. Sem Prisma e sem I/O: testável isoladamente. */

import { createHash } from 'crypto';
import {
  extractPersonName,
  extractProfileFlags,
  extractRegionalFromName,
  type Regional,
} from '@/lib/regional';
import type { HubsoftStageKey } from '@/lib/hubsoft/stages';
import { resolveOrderLocation, splitCityLabel } from '@/lib/hubsoft/locations';

type Raw = Record<string, unknown>;

export interface ParsedTechnician {
  hubsoftId: number;
  hubsoftName: string;
  personName: string;
  regional: Regional;
  hasInfra: boolean;
  hasIrr: boolean;
  hasClt: boolean;
  hasTer: boolean;
}

export interface ParsedOrder {
  id: number;
  number: string;
  status: string;
  stage: HubsoftStageKey;
  destination: string | null;
  typeDescription: string | null;
  technicianHubsoftIds: number[];
  uf: string | null;
  cityName: string | null;
  /** Regional pela tabela de cidades/bairros (null: lugar fora da tabela). */
  locationRegional: string | null;
  district: string | null;
  address: string | null;
  reference: string | null;
  latitude: number | null;
  longitude: number | null;
  clientCode: string | null;
  clientName: string | null;
  shift: string | null;
  scheduledAt: Date | null;
  scheduledDateKey: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  finishedDateKey: string | null;
  closureReason: string | null;
  closureDescription: string | null;
}

export const HUBSOFT_STATUSES = ['pendente', 'aguardando_agendamento', 'finalizado'] as const;

function obj(value: unknown): Raw | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : null;
}

function arr(value: unknown): Raw[] {
  return Array.isArray(value) ? value.filter((item): item is Raw => Boolean(obj(item))) : [];
}

function str(value: unknown): string | null {
  if (typeof value === 'number') return String(value);
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  return trimmed || null;
}

function int(value: unknown): number | null {
  const numeric = typeof value === 'string' ? Number(value) : value;
  return typeof numeric === 'number' && Number.isInteger(numeric) ? numeric : null;
}

/* Datas do Hubsoft vêm no horário local da operação, sem fuso
   ("2026-12-11 15:10:00"). Guardamos o instante assumindo Brasília (-03:00) e,
   à parte, a data "YYYY-MM-DD" exatamente como veio — o dia não pode mudar
   por causa de fuso. */
function parseLocalDate(value: unknown): { at: Date | null; dateKey: string | null } {
  const text = str(value);
  const match = text && /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)/.exec(text);
  if (!match) return { at: null, dateKey: null };
  const time = match[2].length === 5 ? `${match[2]}:00` : match[2];
  const at = new Date(`${match[1]}T${time}-03:00`);
  return { at: Number.isNaN(at.getTime()) ? null : at, dateKey: match[1] };
}

/* Situação da OS. No Hubsoft uma OS em atendimento costuma vir com
   reservada=true E executando=true; a execução tem precedência. */
export function resolveStage(raw: Raw): HubsoftStageKey {
  const status = str(raw.status)?.toLowerCase();
  if (status === 'finalizado') return 'FINALIZADA';
  if (status === 'aguardando_agendamento') return 'REAGENDADA';

  const started = raw.data_inicio_executado != null && raw.data_termino_executado == null;
  if (raw.executando === true || started) return 'EM_EXECUCAO';
  if (raw.reservada === true) return 'RESERVADA';
  return 'NAO_EXECUTADA';
}

export function parseTechnicians(raw: Raw): ParsedTechnician[] {
  const byId = new Map<number, string>();

  for (const tech of arr(raw.tecnicos)) {
    const id = int(tech.id);
    const name = str(tech.name) ?? str(tech.display);
    if (id !== null && name) byId.set(id, name);
  }
  for (const link of arr(raw.ordem_servico_tecnico)) {
    const user = obj(link.usuario);
    const id = int(user?.id) ?? int(link.id_usuario);
    const name = str(user?.name) ?? str(user?.display);
    if (id !== null && name && !byId.has(id)) byId.set(id, name);
  }

  return Array.from(byId, ([hubsoftId, hubsoftName]) => ({
    hubsoftId,
    hubsoftName,
    personName: extractPersonName(hubsoftName),
    regional: extractRegionalFromName(hubsoftName),
    ...extractProfileFlags(hubsoftName),
  }));
}

/* ---------- Endereço e cidade/coluna operacional ---------- */

const LOWER_WORDS = new Set(['de', 'da', 'das', 'do', 'dos', 'e', 'del', 'di']);

function titleCase(text: string) {
  return text
    .toLowerCase()
    .split(' ')
    .map((word, index) => {
      if (index > 0 && LOWER_WORDS.has(word)) return word;
      if (/^(i|ii|iii|iv|v|vi)$/.test(word)) return word.toUpperCase();
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

export function normalizeKey(text: string) {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

/* Regiões administrativas do DF com a grafia usada nas colunas do ISP. O
   Hubsoft grava o bairro de várias formas ("SANTA  MARIA", "CEILÂNDIA/SOL
   NASCENTE", "SETOR MEIRELES (SANTA MARIA)", "AGUAS CLARAS - BRASILIA DF"). */
const DF_AREAS = [
  'Águas Claras', 'Brazlândia', 'Brasília', 'Candangolândia', 'Ceilândia',
  'Cruzeiro', 'Estrutural', 'Fercal', 'Gama', 'Guará', 'Itapoã', 'Jardim Botânico',
  'Lago Norte', 'Lago Sul', 'Núcleo Bandeirante', 'Paranoá', 'Park Way', 'Planaltina',
  'Ponte Alta', 'Recanto das Emas', 'Riacho Fundo I', 'Riacho Fundo II', 'Samambaia',
  'Samambaia Norte', 'Samambaia Sul', 'Santa Maria', 'São Sebastião', 'SCIA',
  'Sobradinho', 'Sobradinho II', 'Sol Nascente', 'Sudoeste', 'Taguatinga',
  'Taguatinga Norte', 'Taguatinga Sul', 'Varjão', 'Vicente Pires', 'Octogonal',
];
const DF_AREA_BY_KEY = new Map(DF_AREAS.map((area) => [normalizeKey(area), area]));
const DF_ALIASES = new Map<string, string>([
  ['BRAZILANDIA', 'Brazlândia'],
  ['BRASILANDIA', 'Brazlândia'],
  ['RIACHO FUNDO', 'Riacho Fundo I'],
  ['RIACHO FUNDO 1', 'Riacho Fundo I'],
  ['RIACHO FUNDO 2', 'Riacho Fundo II'],
  ['SOBRADINHO 2', 'Sobradinho II'],
  ['BRASILIA DF', 'Brasília'],
  ['PLANO PILOTO', 'Brasília'],
  ['SETOR HABITACIONAL SOL NASCENTE', 'Sol Nascente'],
  ['SOL NASCENTE/POR DO SOL', 'Sol Nascente'],
]);

function lookupDfArea(text: string) {
  const key = normalizeKey(text);
  return DF_AREA_BY_KEY.get(key) ?? DF_ALIASES.get(key) ?? null;
}

/* Águas Claras, ADE e Arniqueiras (com o Areal) são uma coluna só. */
const AGUAS_CLARAS = /\b(AGUAS CLARAS?|ARNIQUEIRAS?|AREAL|ADE)\b/;

export function standardizeDfDistrict(rawDistrict: string | null) {
  if (!rawDistrict) return null;
  let text = rawDistrict.replace(/\s+/g, ' ').trim();
  if (AGUAS_CLARAS.test(normalizeKey(text).replace(/[^A-Z0-9 ]+/g, ' '))) return 'Águas Claras';

  // "SETOR MEIRELES (SANTA MARIA)" → a RA entre parênteses manda.
  const paren = /\(([^)]+)\)/.exec(text);
  if (paren) {
    const area = lookupDfArea(paren[1]);
    if (area) return area;
    text = text.replace(paren[0], '').trim();
  }

  // "CEILÂNDIA/SOL NASCENTE", "BRAZLÂNDIA/DF" → a RA vem antes da barra.
  const beforeSlash = text.split('/')[0].trim();
  // "AGUAS CLARAS - BRASILIA DF" → antes do traço.
  const beforeDash = beforeSlash.split(/\s+-\s+/)[0].trim();
  const cleaned = beforeDash.replace(/\s+DF$/i, '').trim();

  return lookupDfArea(cleaned) ?? (cleaned ? titleCase(cleaned) : null);
}

function formatStreet(endereco: Raw | null) {
  if (!endereco) return null;
  const street = str(endereco.endereco);
  const number = str(endereco.numero);
  const complement = str(endereco.complemento);
  const parts = [street && number ? `${street}, ${number}` : street ?? number, complement].filter(Boolean);
  return parts.length ? titleCase(parts.join(' - ')) : null;
}

interface AddressInfo {
  uf: string | null;
  cityName: string | null;
  district: string | null;
  address: string | null;
  reference: string | null;
}

/* Regra da coluna: no DF (cidade "Brasília") a coluna é a região
   administrativa (bairro padronizado); nos outros estados é "Cidade/UF". */
export function buildAddress(endereco: Raw | null, fallbackFull: string | null): AddressInfo {
  const cidade = obj(endereco?.cidade);
  const uf = str(obj(cidade?.estado)?.sigla)?.toUpperCase() ?? null;
  const city = str(cidade?.nome);
  const rawDistrict = str(endereco?.bairro);
  const street = formatStreet(endereco);
  const reference = str(endereco?.referencia);

  if (!endereco) {
    return { uf: null, cityName: null, district: null, address: fallbackFull ? titleCase(fallbackFull) : null, reference: null };
  }

  const isDfCapital = uf === 'DF' && (!city || normalizeKey(city) === 'BRASILIA');
  if (isDfCapital) {
    const district = standardizeDfDistrict(rawDistrict) ?? 'Brasília';
    return {
      uf: 'DF',
      cityName: district,
      district,
      address: [street, district].filter(Boolean).join(' - ') || null,
      reference,
    };
  }

  const district = rawDistrict ? titleCase(rawDistrict) : null;
  const cityLabel = city ? `${city}${uf ? `/${uf}` : ''}` : null;
  return {
    uf,
    cityName: cityLabel,
    district,
    address: [street, district, cityLabel].filter(Boolean).join(' - ') || null,
    reference,
  };
}

function pickInstallationAddress(clienteServico: Raw | null) {
  if (!clienteServico) return null;
  const installation = obj(obj(clienteServico.endereco_instalacao)?.endereco_numero);
  if (installation) return installation;
  const byType = arr(clienteServico.cliente_servico_endereco).find(
    (item) => str(item.tipo)?.toLowerCase() === 'instalacao'
  );
  return obj(byType?.endereco_numero);
}

const COORDINATES = /(-?\d{1,2}[.,]\d{4,})\s*[,;/ ]\s*(-?\d{1,3}[.,]\d{4,})/;

export function extractCoordinates(text: string | null) {
  const match = text ? COORDINATES.exec(text) : null;
  if (!match) return { latitude: null, longitude: null };
  const latitude = Number(match[1].replace(',', '.'));
  const longitude = Number(match[2].replace(',', '.'));
  // Faixa do Brasil: evita confundir números de lacre/porta com coordenadas.
  if (latitude < -34 || latitude > 6 || longitude < -74 || longitude > -28) {
    return { latitude: null, longitude: null };
  }
  return { latitude, longitude };
}

function firstLine(text: string | null) {
  const line = text?.split('\n').map((value) => value.trim()).find(Boolean);
  return line ? line.slice(0, 140) : null;
}

export function parseOrder(raw: Raw): ParsedOrder | null {
  const id = int(raw.id_ordem_servico);
  const status = str(raw.status)?.toLowerCase() ?? null;
  if (id === null || !status || !(HUBSOFT_STATUSES as readonly string[]).includes(status)) return null;

  const clienteServico = obj(raw.cliente_servico);
  const pop = obj(raw.pop);
  const prospecto = obj(raw.prospecto);
  const description = typeof raw.descricao_servico === 'string' ? raw.descricao_servico : null;

  let addressInfo: AddressInfo;
  let clientCode: string | null = null;
  let clientName: string | null = null;

  if (clienteServico) {
    addressInfo = buildAddress(
      pickInstallationAddress(clienteServico),
      str(clienteServico.endereco_numero_completo)
    );
    const cliente = obj(clienteServico.cliente);
    clientCode = str(cliente?.codigo_cliente);
    clientName = str(cliente?.nome_razaosocial);
  } else {
    // OS de INFRA (destino "pop") ou de prospecto: sem cliente_servico.
    const source = pop ?? prospecto;
    addressInfo = buildAddress(
      obj(source?.endereco_numero),
      str(source?.endereco_numero_completo)
    );
    clientName = pop ? `POP ${str(pop.nome) ?? ''}`.trim() : str(prospecto?.nome ?? prospecto?.nome_razaosocial);
    if (!addressInfo.address) addressInfo.address = firstLine(description);
    if (!addressInfo.reference) addressInfo.reference = firstLine(description);
  }

  const location = resolveOrderLocation(addressInfo);

  const scheduled = parseLocalDate(raw.data_inicio_programado);
  const started = parseLocalDate(raw.data_inicio_executado);
  const finished = parseLocalDate(raw.data_termino_executado);
  const coords = extractCoordinates(description);
  const type = obj(raw.tipo_ordem_servico);
  const shift = str(raw.disponibilidade_str);

  return {
    id,
    number: str(raw.numero_ordem_servico) ?? String(id),
    status,
    stage: resolveStage(raw),
    destination: str(raw.destino),
    typeDescription: str(type?.descricao) ?? str(type?.display),
    technicianHubsoftIds: parseTechnicians(raw).map((tech) => tech.hubsoftId),
    ...addressInfo,
    cityName: location.cityName,
    locationRegional: location.regional,
    ...coords,
    clientCode,
    clientName,
    shift: shift && shift !== 'Não Informada' ? shift : null,
    scheduledAt: scheduled.at,
    scheduledDateKey: scheduled.dateKey,
    startedAt: started.at,
    finishedAt: status === 'finalizado' ? finished.at : null,
    finishedDateKey: status === 'finalizado' ? finished.dateKey : null,
    closureReason: str(obj(raw.motivo_fechamento)?.descricao),
    closureDescription: str(raw.descricao_fechamento),
  };
}

/** Chave de coluna: "Goiânia" e "Goiânia/GO" são a mesma; "Riacho Fundo" e
    "Riacho Fundo I" também (grafias do DF padronizadas). */
/* Colunas cadastradas à mão (antes da integração) que juntam lugares que o
   Hubsoft separa. Sem isto a sincronização criava uma coluna nova ao lado da
   antiga (ex.: "VALPARAÍSO" e "Valparaíso de Goiás/GO"). */
const COLUMN_KEY_ALIASES = new Map<string, string>([
  ['VALPARAISO DE GOIAS', 'VALPARAISO'],
  ['CIDADE OCIDENTAL', 'OCIDENTAL'],
  ['RECANTO DAS EMAS', 'RECANTO'],
  ['SAMAMBAIA NORTE', 'SAMAMBAIA'],
  ['SAMAMBAIA SUL', 'SAMAMBAIA'],
  ['GAMA', 'PONTE ALTA'],
]);

export function columnKey(columnName: string) {
  const { name, uf } = splitCityLabel(columnName);
  const base = !uf || uf === 'DF' ? standardizeDfDistrict(name) ?? name : name;
  const key = normalizeKey(base).replace(/[^A-Z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  return COLUMN_KEY_ALIASES.get(key) ?? key;
}

/** Hash do que o ISP mostra: OS sem mudança não é regravada a cada 10 min. */
export function hashOrder(order: ParsedOrder, assignedHubsoftIds: number[], lastTechnicianIds: number[]) {
  return createHash('sha1')
    .update(
      JSON.stringify([
        order,
        [...assignedHubsoftIds].sort((a, b) => a - b),
        [...lastTechnicianIds].sort((a, b) => a - b),
      ])
    )
    .digest('hex');
}
