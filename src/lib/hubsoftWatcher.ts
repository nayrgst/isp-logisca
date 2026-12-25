/* Observa o arquivo do coletor e sincroniza o banco quando ele muda.
   Polling de mtime em vez de fs.watch: o Python troca o arquivo com
   os.replace (novo inode), que o fs.watch perde em vários sistemas. */

import { runtimeFs as fs } from '@/lib/runtimeFs';
import { getHubsoftPaths, refreshCollectorStatus, syncHubsoftFromFile } from '@/lib/hubsoftSync';

const POLL_MS = 5000;

const globalForWatcher = globalThis as unknown as { hubsoftWatcherStarted?: boolean };

export async function startHubsoftWatcher() {
  if (globalForWatcher.hubsoftWatcherStarted) return;
  if (process.env.HUBSOFT_SYNC_WATCH === '0') return;

  const { jsonPath } = getHubsoftPaths();
  try {
    await fs.access(jsonPath);
  } catch {
    // Instância sem o arquivo (ex.: Vercel): o cronômetro lê o estado do banco,
    // gravado pela instância que roda junto do coletor.
    console.log(`[hubsoft] ${jsonPath} não encontrado; sincronização automática desligada nesta instância.`);
    return;
  }

  globalForWatcher.hubsoftWatcherStarted = true;
  console.log(`[hubsoft] Observando ${jsonPath} (a cada ${POLL_MS / 1000}s).`);

  let lastMtimeMs = 0;
  let busy = false;

  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const stat = await fs.stat(jsonPath).catch(() => null);
      if (stat && stat.mtimeMs !== lastMtimeMs) {
        const result = await syncHubsoftFromFile();
        lastMtimeMs = stat.mtimeMs;
        if (!result.skipped) {
          console.log(
            `[hubsoft] Sincronizado em ${result.durationMs}ms: ${result.totalOs} OS, ` +
              `${result.technicians?.total} técnicos (${result.technicians?.created} novos), ` +
              `OS novas ${result.orders?.created}, alteradas ${result.orders?.updated}, removidas ${result.orders?.removed}; ` +
              `carga do dia: ${result.orders?.ledgerEntered} entradas, ${result.orders?.ledgerChanged} mudanças.`
          );
        }
      } else {
        await refreshCollectorStatus();
      }
    } catch (error) {
      console.error('[hubsoft] Falha na sincronização:', error instanceof Error ? error.message : error);
    } finally {
      busy = false;
    }
  };

  // Não segura o boot do servidor: a primeira leitura roda em segundo plano.
  void tick();
  setInterval(tick, POLL_MS).unref?.();
}
