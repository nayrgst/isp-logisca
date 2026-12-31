'use server';

import { constants, publicEncrypt } from 'crypto';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { getRegionalScope, regionalWhere } from '@/lib/access';
import { requireSessionUser, type AppSessionUser } from '@/lib/session';
import { getTodayDateKey } from '@/lib/schedule';
import {
  MAX_TECHNICIANS_PER_REQUEST,
  validateTimeBlock,
  type BlockLookupView,
  type HubsoftAccountView,
  type TimeBlockInput,
  type TimeBlockView,
  type UnblockView,
} from '@/lib/hubsoft/timeBlock';
import { getBlockLookup, listTimeBlocks, listUnblocks } from '@/lib/hubsoft/timeBlock.server';
import {
  clearCredentialCookie,
  currentCredentialId,
  getDeviceAccount,
  getDeviceCredential,
  newCredentialId,
} from '@/lib/hubsoft/hubsoftDevice.server';
import { HUBSOFT_CREDENTIAL_PUBLIC_KEY } from '@/lib/hubsoft/credentialKey';
import { audit, dayLabel } from '@/lib/audit';

/* Página "Bloqueio de carga": supervisor (na regional dele), admin e
   operacional. Cada computador (navegador) conecta a própria conta do Hubsoft,
   mesmo usando o mesmo usuário do ISP: o bloqueio e o desbloqueio ficam no
   nome de quem fez lá. O pedido fica na fila do banco; o ISP do
   notebook executa no Hubsoft. */

async function currentUser() {
  return requireSessionUser(await getServerSession(authOptions));
}

/** Conta do Hubsoft conectada neste navegador; devolve o id dela. */
async function requireConnectedAccount(user: AppSessionUser): Promise<string> {
  return (await requireConnectedAccountInfo(user)).id;
}

/** Igual, com o usuário do Hubsoft (vai para o histórico de auditoria). */
async function requireConnectedAccountInfo(user: AppSessionUser): Promise<{ id: string; hubsoftEmail: string }> {
  const account = await getDeviceCredential(user.id);
  if (account?.status !== 'OK') {
    throw new Error('Entre com sua conta do Hubsoft neste computador para continuar.');
  }
  return { id: account.id, hubsoftEmail: account.hubsoftEmail };
}

/** Conta do Hubsoft deste navegador, se houver (para o histórico). */
async function deviceHubsoftEmail(user: AppSessionUser): Promise<string | null> {
  return (await getDeviceCredential(user.id).catch(() => null))?.hubsoftEmail ?? null;
}

function blockPeriod(block: { startDate: string; startTime: string; endDate: string; endTime: string }) {
  const fmt = (date: string) => dayLabel(date).replace(/^ \(dia |\)$/g, '') || date;
  return `${fmt(block.startDate)} ${block.startTime} até ${fmt(block.endDate)} ${block.endTime}`;
}

export async function getTimeBlocks(): Promise<TimeBlockView[]> {
  const user = await currentUser();
  await requireConnectedAccount(user);
  return listTimeBlocks(getRegionalScope(user));
}

export async function getMyHubsoftAccount(): Promise<HubsoftAccountView | null> {
  const user = await currentUser();
  return getDeviceAccount(user.id);
}

/** Guarda a conta do Hubsoft (senha criptografada) e pede o teste de login. */
export async function saveMyHubsoftAccount(email: string, password: string): Promise<HubsoftAccountView | null> {
  const user = await currentUser();
  const hubsoftEmail = String(email ?? '').trim();
  const secret = String(password ?? '');
  if (!hubsoftEmail || hubsoftEmail.length > 200) throw new Error('Informe o e-mail (ou usuário) do Hubsoft.');
  if (!secret || secret.length > 200) throw new Error('Informe a senha do Hubsoft.');
  const passwordEnc = publicEncrypt(
    { key: HUBSOFT_CREDENTIAL_PUBLIC_KEY, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(secret, 'utf8')
  ).toString('base64');
  const existing = await getDeviceCredential(user.id);
  if (existing) {
    await prisma.hubsoftDeviceCredential.update({
      where: { id: existing.id },
      data: { hubsoftEmail, passwordEnc, status: 'VERIFICANDO', error: null, verifiedAt: null },
    });
  } else {
    // Conta antiga deste navegador (de outro usuário do ISP) deixa de valer.
    const previous = await currentCredentialId();
    if (previous) await prisma.hubsoftDeviceCredential.deleteMany({ where: { id: previous } });
    const id = await newCredentialId();
    await prisma.hubsoftDeviceCredential.create({
      data: { id, userId: user.id, hubsoftEmail, passwordEnc, status: 'VERIFICANDO' },
    });
  }
  await audit(user, {
    category: 'BLOQUEIO',
    action: 'CONTA_HUBSOFT_CONECTADA',
    summary: `Conectou a conta do Hubsoft "${hubsoftEmail}" neste computador`,
    hubsoftAccount: hubsoftEmail,
    regional: user.regional,
  });
  return getDeviceAccount(user.id);
}

/** Apaga a conta do Hubsoft guardada (o notebook apaga também a sessão salva). */
export async function removeMyHubsoftAccount(): Promise<null> {
  const user = await currentUser();
  const id = await currentCredentialId();
  const hubsoftAccount = await deviceHubsoftEmail(user);
  if (id) await prisma.hubsoftDeviceCredential.deleteMany({ where: { id, userId: user.id } });
  await clearCredentialCookie();
  if (hubsoftAccount) {
    await audit(user, {
      category: 'BLOQUEIO',
      action: 'CONTA_HUBSOFT_DESCONECTADA',
      summary: `Desconectou a conta do Hubsoft "${hubsoftAccount}" deste computador`,
      hubsoftAccount,
      regional: user.regional,
    });
  }
  return null;
}

export async function createTimeBlocks(raw: TimeBlockInput): Promise<TimeBlockView[]> {
  const user = await currentUser();
  const { id: credentialId, hubsoftEmail } = await requireConnectedAccountInfo(user);
  const input: TimeBlockInput = {
    technicianHubsoftIds: Array.from(
      new Set((raw.technicianHubsoftIds ?? []).map(Number).filter((id) => Number.isInteger(id) && id > 0))
    ),
    description: String(raw.description ?? '').trim(),
    startDate: String(raw.startDate ?? ''),
    startTime: String(raw.startTime ?? ''),
    endDate: String(raw.endDate ?? ''),
    endTime: String(raw.endTime ?? ''),
  };
  const problem = validateTimeBlock(input, getTodayDateKey());
  if (problem) throw new Error(problem);

  const scope = getRegionalScope(user);
  const technicians = await prisma.technician.findMany({
    where: { hubsoftId: { in: input.technicianHubsoftIds }, ...regionalWhere(scope) },
    select: { hubsoftId: true, name: true, regional: true },
  });
  if (technicians.length !== input.technicianHubsoftIds.length) {
    throw new Error('Algum técnico selecionado não é da sua regional ou não está no Hubsoft.');
  }

  const batchId = crypto.randomUUID();
  await prisma.hubsoftTimeBlock.createMany({
    data: technicians.map((technician) => ({
      batchId,
      technicianHubsoftId: technician.hubsoftId as number,
      technicianName: technician.name,
      regional: technician.regional,
      description: input.description,
      startDate: input.startDate,
      startTime: input.startTime,
      endDate: input.endDate,
      endTime: input.endTime,
      executorId: user.id,
      credentialId,
      createdById: user.id,
      createdByName: user.name,
    })),
  });
  const regionals = Array.from(new Set(technicians.map((technician) => technician.regional)));
  await audit(user, {
    category: 'BLOQUEIO',
    action: 'BLOQUEIO_PEDIDO',
    summary: `Pediu bloqueio de carga de ${technicians.map((t) => t.name).join(', ')}: ${blockPeriod(input)} — "${input.description}"`,
    regional: regionals.join(', '),
    hubsoftAccount: hubsoftEmail,
    details: { batchId, technicians: technicians.map((t) => t.name), ...input },
  });
  return listTimeBlocks(scope);
}

type Change = { from: string; data: Record<string, unknown>; needsAccount?: boolean; extra?: Record<string, unknown> };

async function changeStatus(id: string, change: Change) {
  const user = await currentUser();
  const credentialId = change.needsAccount ? await requireConnectedAccount(user) : undefined;
  const scope = getRegionalScope(user);
  const result = await prisma.hubsoftTimeBlock.updateMany({
    where: { id, status: change.from, ...(change.extra ?? {}), ...regionalWhere(scope) },
    data: credentialId ? { ...change.data, credentialId } : change.data,
  });
  if (result.count === 0) throw new Error('O pedido mudou de situação. Atualize a lista.');
  return { user, scope };
}

async function auditBlock(user: AppSessionUser, id: string, action: string, text: string, hubsoftAccount: string | null) {
  const block = await prisma.hubsoftTimeBlock.findUnique({ where: { id } }).catch(() => null);
  await audit(user, {
    category: 'BLOQUEIO',
    action,
    summary: block ? `${text} de ${block.technicianName}: ${blockPeriod(block)} — "${block.description}"` : text,
    regional: block?.regional,
    hubsoftAccount,
    details: block ? { timeBlockId: id, hubsoftBlockId: block.hubsoftBlockId } : { timeBlockId: id },
  });
}

/** Tira da fila um pedido que ainda não foi executado. */
export async function cancelTimeBlock(id: string) {
  const { user, scope } = await changeStatus(id, { from: 'PENDENTE', data: { status: 'CANCELADO' } });
  await auditBlock(user, id, 'BLOQUEIO_CANCELADO', 'Cancelou o pedido de bloqueio de carga', await deviceHubsoftEmail(user));
  return listTimeBlocks(scope);
}

/** Põe de novo na fila um pedido que deu erro; roda com a conta de quem clicou. */
export async function retryTimeBlock(id: string) {
  const user = await currentUser();
  const { scope } = await changeStatus(id, {
    from: 'ERRO',
    needsAccount: true,
    data: { status: 'PENDENTE', error: null, executorId: user.id },
  });
  await auditBlock(user, id, 'BLOQUEIO_REPETIDO', 'Pediu de novo o bloqueio de carga que deu erro', await deviceHubsoftEmail(user));
  return listTimeBlocks(scope);
}

/** Apaga da lista um pedido de bloqueio que deu erro (fica registrado no histórico). */
export async function deleteFailedTimeBlock(id: string) {
  const user = await currentUser();
  const scope = getRegionalScope(user);
  const block = await prisma.hubsoftTimeBlock.findFirst({ where: { id, status: 'ERRO', ...regionalWhere(scope) } });
  if (!block) throw new Error('O pedido mudou de situação. Atualize a lista.');
  await auditBlock(user, id, 'BLOQUEIO_APAGADO', 'Apagou o pedido de bloqueio de carga que deu erro', await deviceHubsoftEmail(user));
  await prisma.hubsoftTimeBlock.deleteMany({ where: { id, status: 'ERRO' } });
  return listTimeBlocks(scope);
}

export async function getUnblocks(): Promise<UnblockView[]> {
  const user = await currentUser();
  await requireConnectedAccount(user);
  return listUnblocks(getRegionalScope(user));
}

/** Busca na agenda do Hubsoft os bloqueios em aberto dos técnicos escolhidos. */
export async function requestBlockLookup(technicianHubsoftIds: number[]): Promise<BlockLookupView | null> {
  const user = await currentUser();
  const { id: credentialId, hubsoftEmail } = await requireConnectedAccountInfo(user);
  const ids = Array.from(new Set((technicianHubsoftIds ?? []).map(Number).filter((id) => Number.isInteger(id) && id > 0)));
  if (ids.length === 0) throw new Error('Selecione pelo menos um técnico.');
  if (ids.length > MAX_TECHNICIANS_PER_REQUEST) throw new Error(`Selecione no máximo ${MAX_TECHNICIANS_PER_REQUEST} técnicos.`);
  const allowed = await prisma.technician.count({
    where: { hubsoftId: { in: ids }, ...regionalWhere(getRegionalScope(user)) },
  });
  if (allowed !== ids.length) throw new Error('Algum técnico selecionado não é da sua regional.');
  const row = await prisma.hubsoftBlockLookup.create({ data: { userId: user.id, credentialId, technicianIds: ids } });
  const names = await prisma.technician.findMany({ where: { hubsoftId: { in: ids } }, select: { name: true, regional: true } });
  await audit(user, {
    category: 'BLOQUEIO',
    action: 'BLOQUEIOS_BUSCADOS',
    summary: `Buscou no Hubsoft os bloqueios de ${names.map((t) => t.name).join(', ')}`,
    regional: Array.from(new Set(names.map((t) => t.regional))).join(', '),
    hubsoftAccount: hubsoftEmail,
  });
  return getBlockLookup(user.id, row.id);
}

/* "Verificar bloqueio de carga" do Dashboard: a mesma busca do desbloqueio,
   para todos os técnicos da regional na tela (em lotes do tamanho máximo do
   filtro). Só lê a agenda do Hubsoft; quem compara ativo × ausente é a tela. */
export async function startBlockCheck(
  technicianHubsoftIds: number[],
  label: string
): Promise<{ lookupIds: string[]; error: null } | { lookupIds: null; error: string }> {
  // Em produção o React esconde a mensagem de erro lançado: devolve o motivo como texto.
  try {
    return { lookupIds: await queueBlockCheck(technicianHubsoftIds, label), error: null };
  } catch (error) {
    const prismaError = error instanceof Error && error.constructor.name.startsWith('PrismaClient');
    return {
      lookupIds: null,
      error:
        error instanceof Error && !prismaError
          ? error.message
          : 'Sem conexão com o banco agora. Tente de novo em alguns segundos.',
    };
  }
}

async function queueBlockCheck(technicianHubsoftIds: number[], label: string): Promise<string[]> {
  const user = await currentUser();
  const { id: credentialId, hubsoftEmail } = await requireConnectedAccountInfo(user);
  const ids = Array.from(
    new Set((technicianHubsoftIds ?? []).map(Number).filter((id) => Number.isInteger(id) && id > 0))
  );
  if (ids.length === 0) throw new Error('Nenhum técnico do Hubsoft nesta regional.');
  if (ids.length > MAX_TECHNICIANS_PER_REQUEST * 4) throw new Error('Escolha uma regional só no quadro.');
  const allowed = await prisma.technician.findMany({
    where: { hubsoftId: { in: ids }, ...regionalWhere(getRegionalScope(user)) },
    select: { hubsoftId: true, regional: true },
  });
  if (allowed.length !== ids.length) throw new Error('Algum técnico não é da sua regional.');
  const lookupIds: string[] = [];
  for (let index = 0; index < ids.length; index += MAX_TECHNICIANS_PER_REQUEST) {
    const row = await prisma.hubsoftBlockLookup.create({
      data: { userId: user.id, credentialId, technicianIds: ids.slice(index, index + MAX_TECHNICIANS_PER_REQUEST) },
    });
    lookupIds.push(row.id);
  }
  await audit(user, {
    category: 'BLOQUEIO',
    action: 'BLOQUEIOS_VERIFICADOS',
    summary: `Verificou no Hubsoft os bloqueios de carga de ${ids.length} técnicos (${String(label ?? '').slice(0, 80)})`,
    regional: Array.from(new Set(allowed.map((t) => t.regional))).join(', '),
    hubsoftAccount: hubsoftEmail,
  });
  return lookupIds;
}

export async function getBlockLookupResult(id: string): Promise<BlockLookupView | null> {
  const user = await currentUser();
  return getBlockLookup(user.id, String(id ?? ''));
}

/** Põe na fila o desbloqueio dos bloqueios escolhidos da busca. */
export async function requestUnblocks(lookupId: string, hubsoftBlockIds: number[]): Promise<UnblockView[]> {
  const user = await currentUser();
  const { id: credentialId, hubsoftEmail } = await requireConnectedAccountInfo(user);
  const lookup = await getBlockLookup(user.id, String(lookupId ?? ''));
  if (!lookup || lookup.status !== 'CONCLUIDO') throw new Error('Busque os bloqueios de novo.');
  const wanted = new Set((hubsoftBlockIds ?? []).map(Number));
  const chosen = lookup.blocks.filter((block) => wanted.has(block.id));
  if (chosen.length === 0) throw new Error('Selecione pelo menos um bloqueio.');
  const scope = getRegionalScope(user);
  const technicians = await prisma.technician.findMany({
    where: { hubsoftId: { in: chosen.map((block) => block.technicianHubsoftId) }, ...regionalWhere(scope) },
    select: { hubsoftId: true, regional: true },
  });
  const regionalOf = new Map(technicians.map((technician) => [technician.hubsoftId, technician.regional]));
  const timeBlocks = await prisma.hubsoftTimeBlock.findMany({
    where: { hubsoftBlockId: { in: chosen.map((block) => block.id) } },
    select: { id: true, hubsoftBlockId: true },
  });
  const timeBlockOf = new Map(timeBlocks.map((block) => [block.hubsoftBlockId, block.id]));
  const data = chosen
    .filter((block) => regionalOf.has(block.technicianHubsoftId))
    .map((block) => ({
      hubsoftBlockId: block.id,
      technicianHubsoftId: block.technicianHubsoftId,
      technicianName: block.technicianName,
      regional: regionalOf.get(block.technicianHubsoftId) as string,
      description: block.description,
      startAt: block.startAt,
      endAt: block.endAt,
      timeBlockId: timeBlockOf.get(block.id) ?? null,
      requestedById: user.id,
      requestedByName: user.name,
      credentialId,
    }));
  if (data.length === 0) throw new Error('Os bloqueios escolhidos não são da sua regional.');
  await prisma.hubsoftUnblockRequest.createMany({ data });
  await markTimeBlocks(data.map((item) => item.hubsoftBlockId), user, 'DESBLOQUEIO_PENDENTE');
  await audit(user, {
    category: 'BLOQUEIO',
    action: 'DESBLOQUEIO_PEDIDO',
    summary: `Pediu desbloqueio de carga: ${data.map((item) => `${item.technicianName} (${item.startAt} até ${item.endAt}${item.description ? ` — "${item.description}"` : ''})`).join('; ')}`,
    regional: Array.from(new Set(data.map((item) => item.regional))).join(', '),
    hubsoftAccount: hubsoftEmail,
    details: { hubsoftBlockIds: data.map((item) => item.hubsoftBlockId) },
  });
  return listUnblocks(scope);
}

async function markTimeBlocks(hubsoftBlockIds: number[], user: AppSessionUser, status: string) {
  await prisma.hubsoftTimeBlock.updateMany({
    where: { hubsoftBlockId: { in: hubsoftBlockIds }, status: { in: ['CONCLUIDO', 'ERRO_DESBLOQUEIO'] } },
    data: { status, error: null, unblockedById: user.id, unblockedByName: user.name, unblockRequestedAt: new Date() },
  });
}

/** "Desbloquear" num bloqueio feito pelo ISP (aba Bloqueio de carga). */
export async function unblockTimeBlock(id: string): Promise<TimeBlockView[]> {
  const user = await currentUser();
  const { id: credentialId, hubsoftEmail } = await requireConnectedAccountInfo(user);
  const scope = getRegionalScope(user);
  const block = await prisma.hubsoftTimeBlock.findFirst({
    where: { id, status: { in: ['CONCLUIDO', 'ERRO_DESBLOQUEIO'] }, hubsoftBlockId: { not: null }, ...regionalWhere(scope) },
  });
  if (!block?.hubsoftBlockId) throw new Error('O pedido mudou de situação. Atualize a lista.');
  await prisma.hubsoftUnblockRequest.create({
    data: {
      hubsoftBlockId: block.hubsoftBlockId,
      technicianHubsoftId: block.technicianHubsoftId,
      technicianName: block.technicianName,
      regional: block.regional,
      description: block.description,
      startAt: `${block.startDate} ${block.startTime}`,
      endAt: `${block.endDate} ${block.endTime}`,
      timeBlockId: block.id,
      requestedById: user.id,
      requestedByName: user.name,
      credentialId,
    },
  });
  await markTimeBlocks([block.hubsoftBlockId], user, 'DESBLOQUEIO_PENDENTE');
  await auditBlock(user, block.id, 'DESBLOQUEIO_PEDIDO', 'Pediu desbloqueio de carga', hubsoftEmail);
  return listTimeBlocks(scope);
}

async function auditUnblock(
  user: AppSessionUser,
  row: { id: string; hubsoftBlockId: number; technicianName: string; regional: string; startAt: string; endAt: string; description: string | null },
  action: string,
  text: string,
  hubsoftAccount: string | null
) {
  await audit(user, {
    category: 'BLOQUEIO',
    action,
    summary: `${text} de ${row.technicianName} (${row.startAt} até ${row.endAt}${row.description ? ` — "${row.description}"` : ''})`,
    regional: row.regional,
    hubsoftAccount,
    details: { unblockRequestId: row.id, hubsoftBlockId: row.hubsoftBlockId },
  });
}

/** Tira da fila um desbloqueio que ainda não foi feito. */
export async function cancelUnblockRequest(id: string): Promise<UnblockView[]> {
  const user = await currentUser();
  const scope = getRegionalScope(user);
  const row = await prisma.hubsoftUnblockRequest.findFirst({ where: { id, status: 'PENDENTE', ...regionalWhere(scope) } });
  if (!row) throw new Error('O pedido mudou de situação. Atualize a lista.');
  await prisma.hubsoftUnblockRequest.update({ where: { id }, data: { status: 'CANCELADO', finishedAt: new Date() } });
  await prisma.hubsoftTimeBlock.updateMany({
    where: { hubsoftBlockId: row.hubsoftBlockId, status: 'DESBLOQUEIO_PENDENTE' },
    data: { status: 'CONCLUIDO', unblockedById: null, unblockedByName: null, unblockRequestedAt: null },
  });
  await auditUnblock(user, row, 'DESBLOQUEIO_CANCELADO', 'Cancelou o pedido de desbloqueio', await deviceHubsoftEmail(user));
  return listUnblocks(scope);
}

/** Apaga da lista um desbloqueio que deu erro (fica registrado no histórico). */
export async function deleteFailedUnblockRequest(id: string): Promise<UnblockView[]> {
  const user = await currentUser();
  const scope = getRegionalScope(user);
  const row = await prisma.hubsoftUnblockRequest.findFirst({ where: { id, status: 'ERRO', ...regionalWhere(scope) } });
  if (!row) throw new Error('O pedido mudou de situação. Atualize a lista.');
  await auditUnblock(user, row, 'DESBLOQUEIO_APAGADO', 'Apagou o pedido de desbloqueio que deu erro', await deviceHubsoftEmail(user));
  await prisma.hubsoftUnblockRequest.deleteMany({ where: { id, status: 'ERRO' } });
  return listUnblocks(scope);
}

/** Tenta de novo um desbloqueio que deu erro, com a conta de quem clicou. */
export async function retryUnblockRequest(id: string): Promise<UnblockView[]> {
  const user = await currentUser();
  const { id: credentialId, hubsoftEmail } = await requireConnectedAccountInfo(user);
  const scope = getRegionalScope(user);
  const result = await prisma.hubsoftUnblockRequest.updateMany({
    where: { id, status: 'ERRO', ...regionalWhere(scope) },
    data: { status: 'PENDENTE', error: null, requestedById: user.id, requestedByName: user.name, credentialId },
  });
  if (result.count === 0) throw new Error('O pedido mudou de situação. Atualize a lista.');
  const row = await prisma.hubsoftUnblockRequest.findUnique({ where: { id } });
  if (row) {
    await markTimeBlocks([row.hubsoftBlockId], user, 'DESBLOQUEIO_PENDENTE');
    await auditUnblock(user, row, 'DESBLOQUEIO_REPETIDO', 'Pediu de novo o desbloqueio que deu erro', hubsoftEmail);
  }
  return listUnblocks(scope);
}
