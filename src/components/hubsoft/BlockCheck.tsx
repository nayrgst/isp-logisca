'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getBlockLookupResult, startBlockCheck } from '@/app/actions/timeBlock';
import { useToast } from '@/components/ui/Toast';
import { Spinner } from '@/components/ui/Spinner';
import { formatDateKeyBR } from '@/lib/schedule';
import type { HubsoftOpenBlock } from '@/lib/hubsoft/timeBlock';

/** Técnico do quadro conferido na verificação. */
export interface BlockCheckTechnician {
  id: string;
  hubsoftId: number;
  name: string;
  onLeave: boolean;
  /** Motivo da ausência, quando escolhido. */
  absenceLabel: string | null;
}

interface Props {
  technicians: BlockCheckTechnician[];
  /** A regional mostrada; null quando há mais de uma (ou nenhuma) na tela. */
  regional: string | null;
  /** Dia do quadro (YYYY-MM-DD). */
  dayKey: string;
  todayKey: string;
}

type Result = {
  key: string;
  status: 'BUSCANDO' | 'PRONTO' | 'ERRO';
  error: string | null;
  checked: Set<number>;
  blocks: Map<number, HubsoftOpenBlock[]>;
};

const POLL_MS = 4000;

/* O bloqueio pega alguma parte do dia? (datas do Hubsoft em "YYYY-MM-DD HH:mm"). */
const coversDay = (block: HubsoftOpenBlock, dayKey: string) =>
  block.startAt < `${dayKey} 23:59` && block.endAt > `${dayKey} 00:00`;

function periodLabel(block: HubsoftOpenBlock) {
  const [startDate, startTime] = block.startAt.split(' ');
  const [endDate, endTime] = block.endAt.split(' ');
  const start = formatDateKeyBR(startDate).slice(0, 5);
  const end = formatDateKeyBR(endDate).slice(0, 5);
  return startDate === endDate ? `${start} ${startTime}–${endTime}` : `${start} ${startTime} → ${end} ${endTime}`;
}

/* Botão do quadro: busca no Hubsoft os bloqueios de carga dos técnicos da regional
   e aponta quem está ativo com a carga bloqueada e quem está ausente sem bloqueio. */
export function BlockCheck({ technicians, regional, dayKey, todayKey }: Props) {
  const { showToast } = useToast();
  const [result, setResult] = useState<Result | null>(null);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const key = `${regional ?? ''}|${dayKey}`;
  const current = result?.key === key ? result : null;

  const pastDay = dayKey < todayKey;
  const disabledReason = !regional
    ? 'Escolha uma regional só no quadro para verificar os bloqueios'
    : pastDay
      ? 'Só dá para verificar hoje ou dias futuros'
      : technicians.length === 0
        ? 'Nenhum técnico ligado ao Hubsoft nesta regional'
        : null;

  useEffect(() => {
    if (!open) return;
    function close(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  // Some a cada troca de regional/dia, e para de consultar a busca antiga.
  const pollRef = useRef(0);
  useEffect(() => () => void (pollRef.current += 1), []);

  async function run() {
    if (disabledReason || !regional) return;
    const token = ++pollRef.current;
    const checked = new Set(technicians.map((technician) => technician.hubsoftId));
    setResult({ key, status: 'BUSCANDO', error: null, checked, blocks: new Map() });
    setOpen(true);
    try {
      const started = await startBlockCheck([...checked], `${regional} · ${formatDateKeyBR(dayKey)}`);
      if (started.error !== null) throw new Error(started.error);
      const ids = started.lookupIds;
      const pending = new Set(ids);
      const found: HubsoftOpenBlock[] = [];
      let failures = 0;
      while (pending.size > 0) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        if (pollRef.current !== token) return;
        for (const id of [...pending]) {
          // Queda rápida de conexão não derruba a verificação: tenta de novo na próxima volta.
          const lookup = await getBlockLookupResult(id).then(
            (value) => {
              failures = 0;
              return value;
            },
            () => {
              failures += 1;
              if (failures >= 8) throw new Error('Sem conexão com o servidor. Verifique de novo.');
              return undefined;
            }
          );
          if (lookup === undefined) continue;
          if (!lookup) throw new Error('A busca sumiu. Verifique de novo.');
          if (lookup.status === 'ERRO') throw new Error(lookup.error || 'O Hubsoft não respondeu. Verifique de novo.');
          if (lookup.status === 'CONCLUIDO') {
            pending.delete(id);
            found.push(...lookup.blocks);
          }
        }
      }
      const blocks = new Map<number, HubsoftOpenBlock[]>();
      for (const block of found) {
        if (!coversDay(block, dayKey)) continue;
        blocks.set(block.technicianHubsoftId, [...(blocks.get(block.technicianHubsoftId) ?? []), block]);
      }
      setResult({ key, status: 'PRONTO', error: null, checked, blocks });
    } catch (error) {
      if (pollRef.current !== token) return;
      setResult({
        key,
        status: 'ERRO',
        error:
          error instanceof Error && !/Minified React error|digest/i.test(error.message)
            ? error.message
            : 'Não foi possível verificar agora. Tente de novo em alguns segundos.',
        checked,
        blocks: new Map(),
      });
    }
  }

  // Cruza com o quadro de agora: se alguém for marcado ausente/ativo depois, o aviso acompanha.
  const groups = useMemo(() => {
    if (current?.status !== 'PRONTO') return null;
    const seen = current.checked;
    const list = technicians.filter((technician) => seen.has(technician.hubsoftId));
    const blocksOf = (technician: BlockCheckTechnician) => current.blocks.get(technician.hubsoftId) ?? [];
    return {
      activeBlocked: list.filter((technician) => !technician.onLeave && blocksOf(technician).length > 0),
      absentFree: list.filter((technician) => technician.onLeave && blocksOf(technician).length === 0),
      absentBlocked: list.filter((technician) => technician.onLeave && blocksOf(technician).length > 0),
      activeFree: list.filter((technician) => !technician.onLeave && blocksOf(technician).length === 0),
      blocksOf,
    };
  }, [current, technicians]);

  const problems = groups ? groups.activeBlocked.length + groups.absentFree.length : 0;

  async function copyNames(list: BlockCheckTechnician[]) {
    try {
      await navigator.clipboard.writeText(list.map((technician) => technician.name).join('; '));
      showToast(`${list.length} nome(s) copiado(s). Cole na busca de técnicos e use "Marcar os da lista".`, 'success');
    } catch {
      showToast('Não foi possível copiar. Selecione os nomes e copie com Ctrl+C.', 'error');
    }
  }

  const panelLink = (tab: 'bloqueio' | 'desbloqueio') =>
    `/bloqueio-carga?aba=${tab}${regional ? `&regional=${encodeURIComponent(regional)}` : ''}`;

  const section = (
    title: string,
    tone: 'danger' | 'warn',
    hint: string,
    list: BlockCheckTechnician[],
    tab: 'bloqueio' | 'desbloqueio',
    action: string
  ) =>
    list.length > 0 && (
      <div className={`rounded-card border p-2.5 ${tone === 'danger' ? 'border-danger/50 bg-danger/5' : 'border-warn/50 bg-warn/5'}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className={`text-[11px] font-semibold uppercase tracking-wider ${tone === 'danger' ? 'text-danger' : 'text-warn'}`}>
            {title} <span className="tabular">({list.length})</span>
          </p>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => copyNames(list)}
              className="cursor-pointer rounded-control border border-line-strong px-1.5 py-0.5 text-[10px] font-medium text-ink-muted transition-colors hover:border-brand hover:text-ink"
            >
              Copiar nomes
            </button>
            <Link
              href={panelLink(tab)}
              className="rounded-control border border-line-strong px-1.5 py-0.5 text-[10px] font-medium text-ink-muted transition-colors hover:border-brand hover:text-ink"
            >
              {action} →
            </Link>
          </div>
        </div>
        <p className="mt-1 text-[10px] text-ink-subtle">{hint}</p>
        <ul className="mt-2 space-y-1">
          {list.map((technician) => (
            <li key={technician.id} className="rounded-control border border-line bg-surface px-2 py-1">
              <p className="select-all text-xs font-semibold text-ink">{technician.name}</p>
              {technician.onLeave && technician.absenceLabel && (
                <p className="text-[10px] text-ink-subtle">Ausente · {technician.absenceLabel}</p>
              )}
              {groups?.blocksOf(technician).map((block) => (
                <p key={block.id} className="text-[10px] text-ink-muted">
                  <span className="tabular">{periodLabel(block)}</span>
                  {block.description && ` · ${block.description}`}
                </p>
              ))}
            </li>
          ))}
        </ul>
      </div>
    );

  const buttonTone =
    current?.status === 'ERRO' || problems > 0
      ? 'border-danger/50 bg-danger/10 text-danger'
      : current?.status === 'PRONTO'
        ? 'border-ok/50 bg-ok/10 text-ok'
        : 'border-line-strong text-ink-muted hover:border-brand/60 hover:bg-surface-raised hover:text-ink';

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        disabled={Boolean(disabledReason) && !current}
        title={disabledReason ?? 'Busca no Hubsoft quem está com a carga bloqueada nesta regional'}
        onClick={() => (current ? setOpen((value) => !value) : run())}
        aria-expanded={open}
        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-control border px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${buttonTone}`}
      >
        {current?.status === 'BUSCANDO' ? (
          <>
            <Spinner className="h-3.5 w-3.5" /> Verificando bloqueios…
          </>
        ) : current?.status === 'ERRO' ? (
          '⚠ Verificação falhou'
        ) : groups && problems > 0 ? (
          <>
            ⚠{' '}
            {[
              groups.activeBlocked.length > 0 && `${groups.activeBlocked.length} ativo(s) bloqueado(s)`,
              groups.absentFree.length > 0 && `${groups.absentFree.length} ausente(s) sem bloqueio`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </>
        ) : groups ? (
          '✓ Bloqueios conferidos'
        ) : (
          <>
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden>
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"
              />
            </svg>
            Verificar bloqueio de carga
          </>
        )}
      </button>
      {open && current && (
        <div className="absolute right-0 top-full z-40 mt-2 max-h-[75vh] w-[28rem] max-w-[calc(100vw-2rem)] animate-pop overflow-y-auto rounded-panel border border-line-strong bg-overlay p-3 shadow-popover">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
              Bloqueios de carga · {regional} · {formatDateKeyBR(dayKey).slice(0, 5)}
            </p>
            {current.status !== 'BUSCANDO' && !disabledReason && (
              <button
                type="button"
                onClick={run}
                className="cursor-pointer rounded-control border border-line-strong px-1.5 py-0.5 text-[10px] font-medium text-ink-muted transition-colors hover:border-brand hover:text-ink"
              >
                Verificar de novo
              </button>
            )}
          </div>

          {current.status === 'BUSCANDO' && (
            <p className="flex items-center gap-2 text-xs text-ink-muted">
              <Spinner className="h-3.5 w-3.5" />
              Buscando no Hubsoft os bloqueios de {current.checked.size} técnico(s)… pode levar alguns minutos. Pode
              fechar esta janela: o botão avisa quando terminar.
            </p>
          )}

          {current.status === 'ERRO' && (
            <div className="text-xs text-danger">
              <p>{current.error}</p>
              {/conta do Hubsoft/i.test(current.error ?? '') && (
                <Link href="/bloqueio-carga" className="mt-1 inline-block text-brand underline">
                  Entrar com a conta do Hubsoft →
                </Link>
              )}
            </div>
          )}

          {groups && (
            <div className="space-y-2.5">
              {section(
                'Ativos com a carga bloqueada',
                'danger',
                'Estão trabalhando hoje, mas a agenda está bloqueada no Hubsoft: confira e desbloqueie.',
                groups.activeBlocked,
                'desbloqueio',
                'Desbloquear'
              )}
              {section(
                'Ausentes sem bloqueio',
                'warn',
                'Estão ausentes no quadro, mas a agenda está livre no Hubsoft: confira e bloqueie.',
                groups.absentFree,
                'bloqueio',
                'Bloquear'
              )}
              {problems === 0 && (
                <p className="rounded-card border border-ok/50 bg-ok/5 p-2.5 text-xs text-ok">
                  ✓ Tudo certo: nenhum ativo bloqueado e nenhum ausente sem bloqueio.
                </p>
              )}
              <p className="text-[10px] text-ink-subtle">
                Conferidos {current.checked.size}: {groups.activeFree.length} ativo(s) liberado(s) e{' '}
                {groups.absentBlocked.length} ausente(s) bloqueado(s) estão certos. Bloqueios que já têm desbloqueio
                pedido não contam. Para levar a lista: Copiar nomes → cole na busca de técnicos da aba → Marcar os da
                lista.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
