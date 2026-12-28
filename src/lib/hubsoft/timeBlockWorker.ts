/* Fila do "Bloqueio de carga": a cada 15 s
   1. testa o login das contas do Hubsoft recém-conectadas;
   2. cria os bloqueios pedidos, busca os bloqueios em aberto dos técnicos e
      apaga os bloqueios pedidos no "Desbloqueio de carga",
   rodando raspagem_de_dados/bloqueio_hubsoft.py com a conta do Hubsoft
   conectada no navegador (computador) de quem pediu (a senha é aberta aqui
   com a chave privada do notebook).
   Só roda na instância do notebook (a que tem o coletor); na Vercel a página
   só grava o pedido no banco.

   HUBSOFT_TIME_BLOCK_WORKER=0 desliga; =1 liga mesmo sem o arquivo do coletor.
   HUBSOFT_TIME_BLOCK_SIMULATE=1 preenche o formulário e fecha sem salvar.
   HUBSOFT_CREDENTIAL_KEY_PATH: chave privada (padrão ~/.local/isp-logistica/hubsoft-credenciais.pem). */

import { prisma } from '@/lib/prisma';
import { runtimeFs as fs, runtimePath as path } from '@/lib/runtimeFs';
import { getHubsoftPaths } from '@/lib/hubsoftSync';
import { getTodayDateKey } from '@/lib/schedule';

type ChildProcessModule = typeof import('child_process');
type CryptoModule = typeof import('crypto');
type OsModule = typeof import('os');
const builtin = (id: string) => (process as unknown as { getBuiltinModule(id: string): unknown }).getBuiltinModule(id);
const childProcess = builtin('child_process') as ChildProcessModule;
const nodeCrypto = builtin('crypto') as CryptoModule;
const nodeOs = builtin('os') as OsModule;

const POLL_MS = 15_000;
const BATCH = 30;
const RUN_TIMEOUT_MS = 15 * 60_000;
const STALE_MS = 20 * 60_000;

type Account = { email: string; senha: string; perfil: string };
type ItemResult = { id: string; ok: boolean; erro?: string; hubsoftBlockId?: number | null; simulado?: boolean };
type LookupResult = { id: string; ok: boolean; erro?: string; bloqueios?: unknown[] };
type ScriptOutput = {
  login?: { ok: boolean; erro?: string };
  resultados?: ItemResult[];
  desbloqueios?: ItemResult[];
  consultas?: LookupResult[];
};

const globalForWorker = globalThis as unknown as { timeBlockWorkerStarted?: boolean };

function collectorDir() {
  return process.env.HUBSOFT_COLLECTOR_DIR || path.dirname(getHubsoftPaths().jsonPath);
}

function keyPath() {
  return (
    process.env.HUBSOFT_CREDENTIAL_KEY_PATH ||
    path.join(nodeOs.homedir(), '.local', 'isp-logistica', 'hubsoft-credenciais.pem')
  );
}

let privateKey: string | null = null;
async function decrypt(passwordEnc: string) {
  privateKey ??= await fs.readFile(keyPath(), 'utf8');
  return nodeCrypto
    .privateDecrypt(
      { key: privateKey, padding: nodeCrypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      Buffer.from(passwordEnc, 'base64')
    )
    .toString('utf8');
}

async function loadAccount(credentialId: string): Promise<Account | null> {
  const row = await prisma.hubsoftDeviceCredential.findUnique({ where: { id: credentialId } });
  if (!row || row.status !== 'OK') return null;
  return { email: row.hubsoftEmail, senha: await decrypt(row.passwordEnc), perfil: row.id };
}

function runScript(payload: unknown): Promise<ScriptOutput> {
  const dir = collectorDir();
  const python = path.join(dir, '.venv', 'bin', 'python');
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(python, ['-u', 'bloqueio_hubsoft.py'], { cwd: dir });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), RUN_TIMEOUT_MS);
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => {
      err += chunk;
      process.stdout.write(String(chunk));
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const last = out.trim().split('\n').pop() ?? '';
      try {
        resolve(JSON.parse(last) as ScriptOutput);
      } catch {
        reject(new Error(`Robô do Hubsoft terminou sem resposta (código ${code}). ${err.trim().split('\n').pop() ?? ''}`));
      }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

/** Testa o login das contas recém-conectadas (começa com o navegador do zero). */
async function verifyAccounts() {
  const rows = await prisma.hubsoftDeviceCredential.findMany({ where: { status: 'VERIFICANDO' }, take: 3 });
  for (const row of rows) {
    let status = 'ERRO';
    let error: string | null = null;
    try {
      const output = await runScript({
        verificar: true,
        conta: { email: row.hubsoftEmail, senha: await decrypt(row.passwordEnc), perfil: row.id },
      });
      if (output.login?.ok) status = 'OK';
      else error = output.login?.erro ?? 'Não foi possível entrar no Hubsoft.';
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    // Só grava se ninguém trocou a senha enquanto testava.
    await prisma.hubsoftDeviceCredential.updateMany({
      where: { id: row.id, passwordEnc: row.passwordEnc, status: 'VERIFICANDO' },
      data: { status, error: error?.slice(0, 300) ?? null, verifiedAt: status === 'OK' ? new Date() : null },
    });
    console.log(`[bloqueio] Conta do Hubsoft de ${row.userId}: ${status === 'OK' ? 'login ok' : 'login falhou'}.`);
  }
}

/** Apaga as sessões salvas de quem removeu a conta do Hubsoft. */
async function cleanProfiles() {
  const base = path.join(collectorDir(), 'sessao_bloqueio');
  const dirs = await fs.readdir(base).catch(() => [] as string[]);
  if (dirs.length === 0) return;
  const kept = new Set(
    (await prisma.hubsoftDeviceCredential.findMany({ where: { id: { in: dirs } }, select: { id: true } })).map(
      (row) => row.id
    )
  );
  for (const dir of dirs) {
    if (!kept.has(dir)) await fs.rm(path.join(base, dir), { recursive: true, force: true });
  }
}

type Job = {
  blocks: Awaited<ReturnType<typeof prisma.hubsoftTimeBlock.findMany>>;
  unblocks: Awaited<ReturnType<typeof prisma.hubsoftUnblockRequest.findMany>>;
  lookups: Awaited<ReturnType<typeof prisma.hubsoftBlockLookup.findMany>>;
};

async function claim() {
  const now = new Date();
  const [blocks, unblocks, lookups] = await Promise.all([
    prisma.hubsoftTimeBlock.findMany({ where: { status: 'PENDENTE' }, orderBy: { createdAt: 'asc' }, take: BATCH }),
    prisma.hubsoftUnblockRequest.findMany({ where: { status: 'PENDENTE' }, orderBy: { createdAt: 'asc' }, take: BATCH }),
    prisma.hubsoftBlockLookup.findMany({ where: { status: 'PENDENTE' }, orderBy: { createdAt: 'asc' }, take: 10 }),
  ]);
  await Promise.all([
    prisma.hubsoftTimeBlock.updateMany({
      where: { id: { in: blocks.map((row) => row.id) }, status: 'PENDENTE' },
      data: { status: 'EXECUTANDO', startedAt: now },
    }),
    prisma.hubsoftUnblockRequest.updateMany({
      where: { id: { in: unblocks.map((row) => row.id) }, status: 'PENDENTE' },
      data: { status: 'EXECUTANDO', startedAt: now },
    }),
    prisma.hubsoftBlockLookup.updateMany({
      where: { id: { in: lookups.map((row) => row.id) }, status: 'PENDENTE' },
      data: { status: 'EXECUTANDO' },
    }),
  ]);
  // Só os que esta rodada marcou (outra instância pode ter pego antes).
  const [b, u, l] = await Promise.all([
    prisma.hubsoftTimeBlock.findMany({ where: { id: { in: blocks.map((row) => row.id) }, status: 'EXECUTANDO', startedAt: now } }),
    prisma.hubsoftUnblockRequest.findMany({
      where: { id: { in: unblocks.map((row) => row.id) }, status: 'EXECUTANDO', startedAt: now },
    }),
    prisma.hubsoftBlockLookup.findMany({ where: { id: { in: lookups.map((row) => row.id) }, status: 'EXECUTANDO' } }),
  ]);
  return { blocks: b, unblocks: u, lookups: l };
}

async function failStale() {
  // Execução interrompida (ISP reiniciado no meio): não repete sozinho, pois
  // pode ter sido feita no Hubsoft. Fica como erro para conferir e tentar de novo.
  const stale = new Date(Date.now() - STALE_MS);
  const interrupted = 'Execução interrompida. Confira na agenda do Hubsoft antes de tentar de novo.';
  await prisma.hubsoftTimeBlock.updateMany({
    where: { status: 'EXECUTANDO', startedAt: { lt: stale } },
    data: { status: 'ERRO', error: interrupted, finishedAt: new Date() },
  });
  const staleUnblocks = await prisma.hubsoftUnblockRequest.findMany({
    where: { status: 'EXECUTANDO', startedAt: { lt: stale } },
    select: { id: true, hubsoftBlockId: true },
  });
  for (const row of staleUnblocks) await finishUnblock(row.id, row.hubsoftBlockId, 'ERRO', interrupted);
  await prisma.hubsoftBlockLookup.updateMany({
    where: { status: { in: ['PENDENTE', 'EXECUTANDO'] }, createdAt: { lt: stale } },
    data: { status: 'ERRO', error: 'A busca demorou demais. Busque de novo.', finishedAt: new Date() },
  });
}

/** Fecha o desbloqueio e acerta o pedido de bloqueio do ISP com o mesmo bloqueio. */
async function finishUnblock(id: string, hubsoftBlockId: number, status: string, error: string | null) {
  await prisma.hubsoftUnblockRequest.update({
    where: { id },
    data: { status, error: error?.slice(0, 500) ?? null, finishedAt: new Date() },
  });
  const blockStatus = status === 'CONCLUIDO' ? 'DESBLOQUEADO' : status === 'ERRO' ? 'ERRO_DESBLOQUEIO' : 'CONCLUIDO';
  await prisma.hubsoftTimeBlock.updateMany({
    where: { hubsoftBlockId, status: { in: ['CONCLUIDO', 'DESBLOQUEIO_PENDENTE', 'ERRO_DESBLOQUEIO'] } },
    data: {
      status: blockStatus,
      error: status === 'ERRO' ? error?.slice(0, 500) : null,
      unblockedAt: status === 'CONCLUIDO' ? new Date() : null,
    },
  });
}

async function runJobs(simulate: boolean) {
  await failStale();
  const claimed = await claim();
  if (claimed.blocks.length + claimed.unblocks.length + claimed.lookups.length === 0) return;

  const failBlock = (id: string, error: string) =>
    prisma.hubsoftTimeBlock.update({
      where: { id },
      data: { status: 'ERRO', error: error.slice(0, 500), finishedAt: new Date() },
    });
  const failLookup = (id: string, error: string) =>
    prisma.hubsoftBlockLookup.update({
      where: { id },
      data: { status: 'ERRO', error: error.slice(0, 500), finishedAt: new Date() },
    });

  // Um lote por conta do Hubsoft (a do navegador de quem pediu).
  const noAccount = 'Pedido sem conta do Hubsoft. Entre com a sua conta neste computador e clique em Tentar de novo.';
  const today = getTodayDateKey();
  const groups = new Map<string, Job>();
  const group = (owner: string) => {
    if (!groups.has(owner)) groups.set(owner, { blocks: [], unblocks: [], lookups: [] });
    return groups.get(owner) as Job;
  };
  for (const row of claimed.blocks) {
    if (row.startDate < today) await failBlock(row.id, 'A data de início já passou.');
    else if (!row.credentialId) await failBlock(row.id, noAccount);
    else group(row.credentialId).blocks.push(row);
  }
  for (const row of claimed.unblocks) {
    if (!row.credentialId) await finishUnblock(row.id, row.hubsoftBlockId, 'ERRO', noAccount);
    else group(row.credentialId).unblocks.push(row);
  }
  for (const row of claimed.lookups) {
    if (!row.credentialId) await failLookup(row.id, 'Busque de novo.');
    else group(row.credentialId).lookups.push(row);
  }

  for (const [owner, job] of groups) {
    let account: Account | null = null;
    let failure: string | null = null;
    try {
      account = await loadAccount(owner);
      if (!account) failure = 'A conta do Hubsoft de quem pediu saiu ou está com erro. Entre de novo na página e clique em Tentar de novo.';
    } catch (e) {
      failure = `Não foi possível abrir a senha guardada: ${e instanceof Error ? e.message : String(e)}`;
    }

    let output: ScriptOutput = {};
    if (!failure) {
      console.log(
        `[bloqueio] ${job.blocks.length} bloqueio(s), ${job.unblocks.length} desbloqueio(s) e ${job.lookups.length} busca(s) no Hubsoft${simulate ? ' (simulação)' : ''}.`
      );
      try {
        output = await runScript({
          conta: account,
          simular: simulate,
          bloqueios: job.blocks.map((row) => ({
            id: row.id,
            tecnicoId: row.technicianHubsoftId,
            descricao: row.description,
            inicio: `${row.startDate} ${row.startTime}`,
            fim: `${row.endDate} ${row.endTime}`,
          })),
          consultas: job.lookups.map((row) => ({ id: row.id, tecnicoIds: row.technicianIds })),
          desbloqueios: job.unblocks.map((row) => ({
            id: row.id,
            hubsoftBlockId: row.hubsoftBlockId,
            tecnicoId: row.technicianHubsoftId,
            inicio: row.startAt,
          })),
        });
        if (output.login && !output.login.ok) {
          failure = output.login.erro ?? 'Não foi possível entrar no Hubsoft.';
          // Senha trocada no Hubsoft: pede para conectar de novo.
          await prisma.hubsoftDeviceCredential.updateMany({
            where: { id: owner, status: 'OK' },
            data: { status: 'ERRO', error: failure.slice(0, 300) },
          });
        }
      } catch (e) {
        failure = e instanceof Error ? e.message : String(e);
      }
    }
    const fallback = failure ?? 'Sem resposta do robô do Hubsoft.';

    const blockResults = new Map((output.resultados ?? []).map((result) => [result.id, result]));
    for (const row of job.blocks) {
      const result = blockResults.get(row.id);
      if (!result?.ok) {
        await failBlock(row.id, result?.erro ?? fallback);
        continue;
      }
      await prisma.hubsoftTimeBlock.update({
        where: { id: row.id },
        data: {
          status: result.simulado ? 'SIMULADO' : 'CONCLUIDO',
          error: null,
          hubsoftBlockId: typeof result.hubsoftBlockId === 'number' ? result.hubsoftBlockId : null,
          finishedAt: new Date(),
        },
      });
    }

    const unblockResults = new Map((output.desbloqueios ?? []).map((result) => [result.id, result]));
    for (const row of job.unblocks) {
      const result = unblockResults.get(row.id);
      if (!result?.ok) await finishUnblock(row.id, row.hubsoftBlockId, 'ERRO', result?.erro ?? fallback);
      else await finishUnblock(row.id, row.hubsoftBlockId, result.simulado ? 'SIMULADO' : 'CONCLUIDO', null);
    }

    const lookupResults = new Map((output.consultas ?? []).map((result) => [result.id, result]));
    for (const row of job.lookups) {
      const result = lookupResults.get(row.id);
      if (!result?.ok) {
        await failLookup(row.id, result?.erro ?? fallback);
        continue;
      }
      await prisma.hubsoftBlockLookup.update({
        where: { id: row.id },
        data: { status: 'CONCLUIDO', result: (result.bloqueios ?? []) as object[], finishedAt: new Date() },
      });
    }
  }
}

async function tick(simulate: boolean) {
  await verifyAccounts();
  await runJobs(simulate);
  await cleanProfiles();
}

export async function startTimeBlockWorker() {
  if (globalForWorker.timeBlockWorkerStarted) return;
  const flag = process.env.HUBSOFT_TIME_BLOCK_WORKER;
  if (flag === '0') return;
  if (flag !== '1') {
    try {
      await fs.access(getHubsoftPaths().jsonPath);
    } catch {
      return; // Vercel: sem coletor, sem robô
    }
  }
  try {
    await fs.access(path.join(collectorDir(), 'bloqueio_hubsoft.py'));
    await fs.access(keyPath());
  } catch {
    console.log('[bloqueio] Falta bloqueio_hubsoft.py ou a chave das contas do Hubsoft; fila do bloqueio de carga desligada.');
    return;
  }

  globalForWorker.timeBlockWorkerStarted = true;
  const simulate = process.env.HUBSOFT_TIME_BLOCK_SIMULATE === '1';
  console.log(`[bloqueio] Fila do bloqueio de carga ligada (a cada ${POLL_MS / 1000}s)${simulate ? ' em SIMULAÇÃO' : ''}.`);

  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try {
      await tick(simulate);
    } catch (error) {
      console.error('[bloqueio] Falha na fila:', error instanceof Error ? error.message : error);
    } finally {
      busy = false;
    }
  };
  void run();
  setInterval(run, POLL_MS).unref?.();
}
