'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Spinner } from '@/components/ui/Spinner';
import { useToast } from '@/components/ui/Toast';
import { computeSyncTimer, formatClock, formatMmSs, type SyncTimerInput } from '@/lib/hubsoft/timer';

interface SyncStatus extends SyncTimerInput {
  lastSyncedDbAt: string | null;
  totalOs: number;
  totalRegionais: number;
  serverTime: string;
  canSyncNow: boolean;
}

const POLL_IDLE_MS = 12_000;
const POLL_NEAR_MS = 3_000;
/** Faltando menos que isso para a próxima coleta, o polling acelera. */
const NEAR_WINDOW_MS = 30_000;

function formatTime(iso: string | null) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date(iso));
}

/* Cronômetro da coleta do Hubsoft no cabeçalho: há quanto tempo foi a última
   atualização, quanto falta para a próxima (10 min), e alerta de atraso.
   Quando o banco recebe dados novos, atualiza a página sozinho. */
export function SyncTimerWidget() {
  const router = useRouter();
  const { showToast } = useToast();
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [isSyncing, setIsSyncing] = useState(false);
  const [offsetMs, setOffsetMs] = useState(0);
  // Diferença entre o relógio do servidor e o do navegador.
  const clockOffset = useRef(0);
  const lastSyncedRef = useRef<string | null | undefined>(undefined);
  const statusRef = useRef<SyncStatus | null>(null);

  const applyStatus = useCallback(
    (next: SyncStatus) => {
      clockOffset.current = new Date(next.serverTime).getTime() - Date.now();
      setOffsetMs(clockOffset.current);
      // Dados novos no banco: atualiza o quadro sem F5 (não na 1ª leitura).
      if (lastSyncedRef.current !== undefined && next.lastSyncedDbAt !== lastSyncedRef.current) {
        router.refresh();
      }
      lastSyncedRef.current = next.lastSyncedDbAt;
      statusRef.current = next;
      setStatus(next);
    },
    [router]
  );

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    const schedule = () => {
      const current = statusRef.current;
      let delay = POLL_IDLE_MS;
      if (current) {
        const state = computeSyncTimer(current, Date.now() + clockOffset.current);
        if (
          state.mode === 'collecting' ||
          (state.remainingMs !== null && state.remainingMs < NEAR_WINDOW_MS)
        ) {
          delay = POLL_NEAR_MS;
        }
      }
      if (document.visibilityState !== 'visible') delay = Math.max(delay, 30_000);
      timer = window.setTimeout(poll, delay);
    };

    const poll = async () => {
      try {
        const response = await fetch('/api/sync/hubsoft', { cache: 'no-store' });
        if (response.ok && !cancelled) applyStatus((await response.json()) as SyncStatus);
      } catch {
        // Sem rede: tenta de novo no próximo ciclo.
      }
      if (!cancelled) schedule();
    };

    void poll();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [applyStatus]);

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);

  async function handleSyncNow() {
    setIsSyncing(true);
    try {
      const response = await fetch('/api/sync/hubsoft', { method: 'POST' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        showToast(body.error ?? 'Não foi possível sincronizar agora.', 'error');
        return;
      }
      if (body.status) applyStatus(body.status as SyncStatus);
      router.refresh();
      showToast('Dados do Hubsoft relidos.', 'success');
    } catch {
      showToast('Não foi possível sincronizar agora.', 'error');
    } finally {
      setIsSyncing(false);
    }
  }

  if (!status) {
    return (
      <div className="hidden items-center gap-2 text-xs text-ink-subtle lg:flex" aria-live="polite">
        <Spinner className="h-3.5 w-3.5" />
        Carregando coleta…
      </div>
    );
  }

  const state = computeSyncTimer(status, now + offsetMs);
  const tone =
    state.mode === 'failed'
      ? 'border-danger/50 bg-danger/10 text-danger'
      : state.mode === 'late'
        ? 'border-warn/50 bg-warn/10 text-warn'
        : state.mode === 'collecting'
          ? 'border-brand/50 bg-brand/10 text-brand-strong'
          : 'border-line bg-surface/70 text-ink-muted';
  const barTone =
    state.mode === 'failed' ? 'bg-danger' : state.mode === 'late' ? 'bg-warn' : 'bg-brand';

  const lastLabel = status.lastUpdatedAt
    ? `Última coleta às ${formatTime(status.lastUpdatedAt)}`
    : 'Nenhuma coleta registrada';
  const details = [
    lastLabel,
    status.nextUpdateAt ? `Próxima prevista às ${formatTime(status.nextUpdateAt)}` : null,
    `${status.totalOs} OS · ${status.totalRegionais} regionais`,
    status.lastSyncedDbAt ? `Gravado no ISP às ${formatTime(status.lastSyncedDbAt)}` : null,
    state.message ? `Erro: ${state.message}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  return (
    <div className="hidden items-center gap-2 lg:flex">
      <div
        className={`relative flex min-w-[15.5rem] flex-col overflow-hidden rounded-control border px-3 py-1.5 transition-colors duration-300 ${tone}`}
        title={details}
        role="status"
        aria-live="polite"
      >
        {state.mode === 'collecting' ? (
          <span className="flex items-center gap-1.5 text-xs font-medium">
            <Spinner className="h-3.5 w-3.5" />
            Coletando dados no Hubsoft…
          </span>
        ) : state.mode === 'late' || state.mode === 'failed' ? (
          <span className="flex items-center gap-1.5 text-xs font-semibold">
            <svg className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden>
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
            </svg>
            {state.mode === 'late'
              ? `Atrasado há ${formatMmSs(state.lateMs)} — verificar coletor`
              : state.lateMs > 0
                ? `Falha na coleta · atrasado há ${formatMmSs(state.lateMs)}`
                : state.remainingMs !== null && state.remainingMs > 0
                  ? `Falha na coleta · nova tentativa em ${formatMmSs(state.remainingMs)}`
                  : 'Falha na coleta — verificar coletor'}
          </span>
        ) : state.mode === 'waiting-first' ? (
          <span className="text-xs font-medium">Aguardando a primeira coleta…</span>
        ) : (
          <span className="tabular text-xs font-medium">
            Próxima em <span className="text-ink">{formatClock(state.remainingMs)}</span>
          </span>
        )}
        <span className="tabular mt-0.5 truncate text-[11px] text-ink-subtle">
          {status.lastUpdatedAt ? (
            <>
              Atualizado há {formatClock(state.elapsedMs)}{' '}
              <span className="opacity-80">(às {formatTime(status.lastUpdatedAt)})</span>
            </>
          ) : (
            'Sem dados do coletor'
          )}
          {state.message && state.mode !== 'failed' && ' · erro no ISP'}
        </span>
        {/* Barra fina: quanto dos 10 minutos já passou. */}
        <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-line/60">
          <span
            className={`block h-full origin-left transition-transform duration-1000 ease-linear ${barTone} ${
              state.mode === 'collecting' ? 'animate-breathe' : ''
            }`}
            style={{ transform: `scaleX(${state.progress})` }}
          />
        </span>
      </div>
      <button
        type="button"
        onClick={handleSyncNow}
        disabled={isSyncing || !status.canSyncNow}
        title={
          status.canSyncNow
            ? 'Reler agora o JSON do coletor'
            : 'A sincronização manual só funciona no servidor que roda junto do coletor'
        }
        aria-label="Sincronizar agora"
        className="flex h-8 items-center gap-1 rounded-control border border-line-strong px-2 text-xs text-ink-subtle transition-[color,background-color,transform] duration-150 hover:bg-surface hover:text-ink active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {isSyncing ? (
          <Spinner className="h-3.5 w-3.5" />
        ) : (
          <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden>
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
        )}
        <span className="hidden xl:inline">Sincronizar agora</span>
      </button>
    </div>
  );
}
