/* Fila do "Bloqueio de carga": a cada 15 s pega os pedidos PENDENTE e roda
   raspagem_de_dados/bloqueio_hubsoft.py, que cria o bloqueio de horário na
   Agenda de Técnicos do Hubsoft. Só roda na instância do notebook (a que tem o
   coletor); na Vercel a página só grava o pedido no banco.

   HUBSOFT_TIME_BLOCK_WORKER=0 desliga; =1 liga mesmo sem o arquivo do coletor.
   HUBSOFT_TIME_BLOCK_SIMULATE=1 preenche o formulário e fecha sem salvar. */

import { prisma } from '@/lib/prisma';
import { runtimeFs as fs, runtimePath as path } from '@/lib/runtimeFs';
import { getHubsoftPaths } from '@/lib/hubsoftSync';
import { getTodayDateKey } from '@/lib/schedule';

type ChildProcessModule = typeof import('child_process');
const childProcess = (process as unknown as { getBuiltinModule(id: string): unknown }).getBuiltinModule(
  'child_process'
) as ChildProcessModule;

const POLL_MS = 15_000;
const BATCH = 20;
const RUN_TIMEOUT_MS = 15 * 60_000;
const STALE_MS = 20 * 60_000;

type ScriptResult = { id: string; ok: boolean; erro?: string; hubsoftBlockId?: number | null; simulado?: boolean };

const globalForWorker = globalThis as unknown as { timeBlockWorkerStarted?: boolean };

function collectorDir() {
  return process.env.HUBSOFT_COLLECTOR_DIR || path.dirname(getHubsoftPaths().jsonPath);
}

function runScript(payload: unknown): Promise<ScriptResult[]> {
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
        resolve((JSON.parse(last) as { resultados: ScriptResult[] }).resultados ?? []);
      } catch {
        reject(new Error(`Robô do Hubsoft terminou sem resposta (código ${code}). ${err.trim().split('\n').pop() ?? ''}`));
      }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

async function tick(simulate: boolean) {
  // Execução interrompida (ISP reiniciado no meio): não repete sozinho, pois
  // o bloqueio pode ter sido salvo. Fica como erro para conferir e tentar de novo.
  await prisma.hubsoftTimeBlock.updateMany({
    where: { status: 'EXECUTANDO', startedAt: { lt: new Date(Date.now() - STALE_MS) } },
    data: {
      status: 'ERRO',
      error: 'Execução interrompida. Confira na agenda do Hubsoft antes de tentar de novo.',
      finishedAt: new Date(),
    },
  });

  const pending = await prisma.hubsoftTimeBlock.findMany({
    where: { status: 'PENDENTE' },
    orderBy: { createdAt: 'asc' },
    take: BATCH,
    select: { id: true },
  });
  if (pending.length === 0) return;

  const ids = pending.map((row) => row.id);
  await prisma.hubsoftTimeBlock.updateMany({
    where: { id: { in: ids }, status: 'PENDENTE' },
    data: { status: 'EXECUTANDO', startedAt: new Date() },
  });
  const rows = await prisma.hubsoftTimeBlock.findMany({ where: { id: { in: ids }, status: 'EXECUTANDO' } });

  const today = getTodayDateKey();
  const late = rows.filter((row) => row.startDate < today);
  for (const row of late) {
    await prisma.hubsoftTimeBlock.update({
      where: { id: row.id },
      data: { status: 'ERRO', error: 'A data de início já passou.', finishedAt: new Date() },
    });
  }
  const toRun = rows.filter((row) => row.startDate >= today);
  if (toRun.length === 0) return;

  console.log(`[bloqueio] Criando ${toRun.length} bloqueio(s) de horário no Hubsoft${simulate ? ' (simulação)' : ''}.`);
  let results: ScriptResult[] = [];
  let failure: string | null = null;
  try {
    results = await runScript({
      simular: simulate,
      bloqueios: toRun.map((row) => ({
        id: row.id,
        tecnicoId: row.technicianHubsoftId,
        descricao: row.description,
        inicio: `${row.startDate} ${row.startTime}`,
        fim: `${row.endDate} ${row.endTime}`,
      })),
    });
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }

  const byId = new Map(results.map((result) => [result.id, result]));
  for (const row of toRun) {
    const result = byId.get(row.id);
    const ok = Boolean(result?.ok);
    await prisma.hubsoftTimeBlock.update({
      where: { id: row.id },
      data: {
        status: ok ? (result?.simulado ? 'SIMULADO' : 'CONCLUIDO') : 'ERRO',
        error: ok ? null : (result?.erro ?? failure ?? 'Sem resposta do robô do Hubsoft.').slice(0, 500),
        hubsoftBlockId: ok && typeof result?.hubsoftBlockId === 'number' ? result.hubsoftBlockId : null,
        finishedAt: new Date(),
      },
    });
  }
  const done = toRun.filter((row) => byId.get(row.id)?.ok).length;
  console.log(`[bloqueio] ${done} de ${toRun.length} bloqueio(s) feitos.`);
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
  } catch {
    console.log('[bloqueio] bloqueio_hubsoft.py não encontrado; fila do bloqueio de carga desligada.');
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
