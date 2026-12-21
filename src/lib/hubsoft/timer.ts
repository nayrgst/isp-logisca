/* Estado do cronômetro da coleta, calculado a partir dos horários reais do
   servidor (não de um contador local): F5 ou aba em segundo plano não perdem
   a referência. Função pura — o componente só chama a cada segundo. */

export interface SyncTimerInput {
  lastUpdatedAt: string | null;
  nextUpdateAt: string | null;
  collectStartedAt: string | null;
  isCollecting: boolean;
  collectorSuccess: boolean;
  collectorError: string | null;
  intervalSeconds: number;
  lastError: string | null;
}

export type SyncTimerMode = 'waiting-first' | 'normal' | 'collecting' | 'late' | 'failed';

export interface SyncTimerState {
  mode: SyncTimerMode;
  elapsedMs: number | null;
  remainingMs: number | null;
  /** 0–1: quanto do intervalo de 10 min já passou. */
  progress: number;
  lateMs: number;
  message: string | null;
}

/** Tolerância depois do horário previsto antes de considerar atraso. */
export const LATE_GRACE_MS = 2 * 60 * 1000;
/** Sem atualização há mais que isso: atrasado, mesmo sem previsão. */
export const STALE_AFTER_MS = 15 * 60 * 1000;

function ms(iso: string | null) {
  if (!iso) return null;
  const value = new Date(iso).getTime();
  return Number.isNaN(value) ? null : value;
}

export function computeSyncTimer(input: SyncTimerInput, now: number): SyncTimerState {
  const last = ms(input.lastUpdatedAt);
  const intervalMs = Math.max(60, input.intervalSeconds || 600) * 1000;
  const next = ms(input.nextUpdateAt) ?? (last !== null ? last + intervalMs : null);

  const elapsedMs = last !== null ? Math.max(0, now - last) : null;
  const remainingMs = next !== null ? next - now : null;
  const progress = remainingMs !== null ? Math.min(1, Math.max(0, 1 - remainingMs / intervalMs)) : 0;
  const pastDueMs = remainingMs !== null ? -remainingMs : null; // >0: passou do horário previsto
  const collectingSince = ms(input.collectStartedAt);
  const stuckCollecting =
    input.isCollecting && collectingSince !== null && now - collectingSince > STALE_AFTER_MS;

  // Atraso = quanto já passou do horário em que a coleta era esperada.
  const lateMs =
    pastDueMs !== null
      ? Math.max(0, pastDueMs)
      : elapsedMs !== null
        ? Math.max(0, elapsedMs - intervalMs)
        : 0;

  if (!input.collectorSuccess) {
    return {
      mode: 'failed',
      elapsedMs,
      remainingMs,
      progress,
      lateMs,
      message: input.collectorError ?? 'A última coleta falhou',
    };
  }

  if (input.isCollecting && !stuckCollecting) {
    return { mode: 'collecting', elapsedMs, remainingMs, progress: 1, lateMs: 0, message: null };
  }

  if (last === null && !stuckCollecting) {
    return { mode: 'waiting-first', elapsedMs, remainingMs, progress: 0, lateMs: 0, message: null };
  }

  const isLate =
    stuckCollecting ||
    (pastDueMs !== null && pastDueMs > LATE_GRACE_MS) ||
    (pastDueMs === null && elapsedMs !== null && elapsedMs > STALE_AFTER_MS);
  if (isLate) {
    return { mode: 'late', elapsedMs, remainingMs, progress: 1, lateMs, message: input.lastError };
  }

  // Contagem zerou: aguardando o JSON novo (ainda dentro da tolerância).
  if (pastDueMs !== null && pastDueMs >= 0) {
    return { mode: 'collecting', elapsedMs, remainingMs, progress: 1, lateMs: 0, message: null };
  }

  return { mode: 'normal', elapsedMs, remainingMs, progress, lateMs: 0, message: input.lastError };
}

/** "03m 42s"; acima de 1h, "1h 03m". */
export function formatClock(msValue: number | null) {
  if (msValue === null) return '--m --s';
  const totalSeconds = Math.max(0, Math.floor(msValue / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  return `${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
}

/** "MM:SS" (ou "H:MM:SS"), para o aviso de atraso. */
export function formatMmSs(msValue: number) {
  const totalSeconds = Math.max(0, Math.floor(msValue / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mmss = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return hours > 0 ? `${hours}:${mmss}` : mmss;
}
