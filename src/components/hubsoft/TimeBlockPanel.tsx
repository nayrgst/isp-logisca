'use client';

import { useEffect, useMemo, useState, useTransition } from 'react';
import { Button } from '@/components/ui/Button';
import { cancelTimeBlock, createTimeBlocks, getTimeBlocks, retryTimeBlock } from '@/app/actions/timeBlock';
import { formatDateKeyBR } from '@/lib/schedule';
import {
  MAX_DESCRIPTION,
  TIME_BLOCK_STATUS_LABELS,
  validateTimeBlock,
  type TimeBlockStatus,
  type TimeBlockTechnician,
  type TimeBlockView,
} from '@/lib/hubsoft/timeBlock';

interface Props {
  technicians: TimeBlockTechnician[];
  regionals: string[];
  defaultRegional: string;
  initialBlocks: TimeBlockView[];
  todayDateKey: string;
}

type Feedback = { text: string; tone: 'ok' | 'error' } | null;

const label = 'mb-2 block text-xs font-medium uppercase tracking-wider text-ink-subtle';
const input =
  'w-full rounded-card border border-line-strong bg-canvas px-4 py-2.5 text-sm text-ink placeholder-ink-subtle focus:outline-none focus:ring-2 focus:ring-brand';

const STATUS_TONE: Record<TimeBlockStatus, string> = {
  PENDENTE: 'border-line-strong text-ink-muted',
  EXECUTANDO: 'border-brand/50 text-brand',
  CONCLUIDO: 'border-ok/50 text-ok',
  ERRO: 'border-danger/50 text-danger',
  CANCELADO: 'border-line text-ink-subtle',
  SIMULADO: 'border-warn/50 text-warn',
};

function normalize(text: string) {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function period(block: Pick<TimeBlockView, 'startDate' | 'startTime' | 'endDate' | 'endTime'>) {
  const start = `${formatDateKeyBR(block.startDate)} ${block.startTime}`;
  return block.startDate === block.endDate
    ? `${start} às ${block.endTime}`
    : `${start} até ${formatDateKeyBR(block.endDate)} ${block.endTime}`;
}

function createdAtBR(iso: string) {
  return new Date(iso).toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function TimeBlockPanel({ technicians, regionals, defaultRegional, initialBlocks, todayDateKey }: Props) {
  const [regional, setRegional] = useState(defaultRegional);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [description, setDescription] = useState('');
  const [startDate, setStartDate] = useState(todayDateKey);
  const [startTime, setStartTime] = useState('08:00');
  const [endDate, setEndDate] = useState(todayDateKey);
  const [endTime, setEndTime] = useState('18:00');
  const [blocks, setBlocks] = useState(initialBlocks);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [pending, startTransition] = useTransition();

  const byId = useMemo(() => new Map(technicians.map((technician) => [technician.hubsoftId, technician])), [technicians]);
  const visible = useMemo(() => {
    const query = normalize(search.trim());
    return technicians.filter(
      (technician) =>
        technician.regional === regional &&
        (!query || normalize(`${technician.name} ${technician.city ?? ''}`).includes(query))
    );
  }, [technicians, regional, search]);

  // Enquanto houver pedido na fila ou em execução, atualiza a lista sozinho.
  const active = blocks.some((block) => block.status === 'PENDENTE' || block.status === 'EXECUTANDO');
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      getTimeBlocks()
        .then(setBlocks)
        .catch(() => undefined);
    }, 8000);
    return () => clearInterval(timer);
  }, [active]);

  const toggle = (id: number) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const selectVisible = () =>
    setSelected((current) => new Set([...current, ...visible.map((technician) => technician.hubsoftId)]));

  const request = {
    technicianHubsoftIds: [...selected],
    description,
    startDate,
    startTime,
    endDate,
    endTime,
  };
  const problem = validateTimeBlock(request, todayDateKey);

  const submit = () => {
    if (problem) {
      setFeedback({ text: problem, tone: 'error' });
      return;
    }
    const names = [...selected].map((id) => byId.get(id)?.name ?? String(id));
    const ok = window.confirm(
      `Bloquear a agenda no Hubsoft de ${names.length} técnico(s)?\n\n` +
        `${period(request)}\n"${description.trim()}"\n\n${names.join('\n')}`
    );
    if (!ok) return;
    startTransition(async () => {
      try {
        setBlocks(await createTimeBlocks(request));
        setSelected(new Set());
        setFeedback({ text: `${names.length} pedido(s) na fila. O ISP vai criar os bloqueios no Hubsoft.`, tone: 'ok' });
      } catch (error) {
        setFeedback({ text: error instanceof Error ? error.message : 'Não foi possível pedir o bloqueio.', tone: 'error' });
      }
    });
  };

  const act = (fn: (id: string) => Promise<TimeBlockView[]>, id: string) =>
    startTransition(async () => {
      try {
        setBlocks(await fn(id));
      } catch (error) {
        setFeedback({ text: error instanceof Error ? error.message : 'Não foi possível.', tone: 'error' });
      }
    });

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-6">
      <div>
        <h2 className="text-2xl font-bold text-ink">Bloqueio de carga</h2>
        <p className="mt-1 text-sm text-ink-muted">
          Cria um bloqueio de horário na Agenda de Técnicos do Hubsoft para os técnicos escolhidos, no período
          informado. O pedido entra na fila e o sistema do notebook faz o bloqueio no Hubsoft, normalmente em
          menos de um minuto.
        </p>
      </div>

      <div className="grid gap-6 xl:grid-cols-[1fr_1fr]">
        <section className="rounded-panel border border-line bg-surface p-5">
          <div className="flex flex-wrap items-end gap-3">
            {regionals.length > 1 && (
              <div>
                <label className={label} htmlFor="tb-regional">
                  Regional
                </label>
                <select
                  id="tb-regional"
                  className={input}
                  value={regional}
                  onChange={(event) => setRegional(event.target.value)}
                >
                  {regionals.map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="min-w-48 flex-1">
              <label className={label} htmlFor="tb-search">
                Técnicos {regionals.length > 1 ? '' : `· ${regional}`}
              </label>
              <input
                id="tb-search"
                className={input}
                placeholder="Buscar por nome ou cidade"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
          </div>

          <div className="mt-3 flex items-center gap-2 text-xs text-ink-muted">
            <span>
              {selected.size} selecionado(s) · {visible.length} na lista
            </span>
            <Button size="xs" variant="ghost" onClick={selectVisible} disabled={visible.length === 0}>
              Marcar os da lista
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setSelected(new Set())} disabled={selected.size === 0}>
              Limpar
            </Button>
          </div>

          <ul className="mt-2 max-h-96 divide-y divide-line overflow-y-auto rounded-card border border-line bg-canvas">
            {visible.map((technician) => (
              <li key={technician.hubsoftId}>
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-surface-hover">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-[var(--color-brand)]"
                    checked={selected.has(technician.hubsoftId)}
                    onChange={() => toggle(technician.hubsoftId)}
                  />
                  <span className="min-w-0 flex-1 truncate text-ink">{technician.name}</span>
                  <span className="shrink-0 text-xs text-ink-subtle">{technician.city ?? 'Sem cidade'}</span>
                </label>
              </li>
            ))}
            {visible.length === 0 && <li className="px-3 py-6 text-center text-sm text-ink-subtle">Nenhum técnico.</li>}
          </ul>
        </section>

        <section className="rounded-panel border border-line bg-surface p-5">
          <div className="grid gap-4">
            <div>
              <label className={label} htmlFor="tb-description">
                Descrição
              </label>
              <input
                id="tb-description"
                className={input}
                maxLength={MAX_DESCRIPTION}
                placeholder="Ex.: Técnico ausente — carga bloqueada pela supervisão"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={label} htmlFor="tb-start-date">
                  Data de início
                </label>
                <input
                  id="tb-start-date"
                  type="date"
                  className={input}
                  min={todayDateKey}
                  value={startDate}
                  onChange={(event) => {
                    setStartDate(event.target.value);
                    if (endDate < event.target.value) setEndDate(event.target.value);
                  }}
                />
              </div>
              <div>
                <label className={label} htmlFor="tb-start-time">
                  Hora de início
                </label>
                <input
                  id="tb-start-time"
                  type="time"
                  className={input}
                  value={startTime}
                  onChange={(event) => setStartTime(event.target.value)}
                />
              </div>
              <div>
                <label className={label} htmlFor="tb-end-date">
                  Data de término
                </label>
                <input
                  id="tb-end-date"
                  type="date"
                  className={input}
                  min={startDate}
                  value={endDate}
                  onChange={(event) => setEndDate(event.target.value)}
                />
              </div>
              <div>
                <label className={label} htmlFor="tb-end-time">
                  Hora de término
                </label>
                <input
                  id="tb-end-time"
                  type="time"
                  className={input}
                  value={endTime}
                  onChange={(event) => setEndTime(event.target.value)}
                />
              </div>
            </div>

            {selected.size > 0 && (
              <div className="rounded-card border border-line bg-canvas p-3 text-xs text-ink-muted">
                <p className="mb-1 font-medium text-ink">Vai bloquear:</p>
                <p>{[...selected].map((id) => byId.get(id)?.name ?? id).join(', ')}</p>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={submit} loading={pending} disabled={selected.size === 0}>
                Bloquear {selected.size > 0 ? `${selected.size} técnico(s)` : 'técnicos'}
              </Button>
              {feedback && (
                <span className={`text-sm ${feedback.tone === 'ok' ? 'text-ok' : 'text-danger'}`}>
                  {feedback.text}
                </span>
              )}
            </div>
          </div>
        </section>
      </div>

      <section className="rounded-panel border border-line bg-surface p-5">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-ink-muted">Pedidos dos últimos 14 dias</h3>
          <Button size="xs" variant="ghost" onClick={() => act(() => getTimeBlocks(), '')}>
            Atualizar
          </Button>
        </div>
        {blocks.length === 0 ? (
          <p className="mt-4 text-sm text-ink-subtle">Nenhum pedido ainda.</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-[11px] uppercase tracking-wider text-ink-subtle">
                <tr>
                  <th className="py-2 pr-3 font-medium">Técnico</th>
                  <th className="py-2 pr-3 font-medium">Período</th>
                  <th className="py-2 pr-3 font-medium">Descrição</th>
                  <th className="py-2 pr-3 font-medium">Situação</th>
                  <th className="py-2 pr-3 font-medium">Pedido por</th>
                  <th className="py-2 font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {blocks.map((block) => (
                  <tr key={block.id} className="align-top">
                    <td className="py-2 pr-3 text-ink">
                      {block.technicianName}
                      <span className="ml-1 text-xs text-ink-subtle">{block.regional}</span>
                    </td>
                    <td className="whitespace-nowrap py-2 pr-3 text-ink-muted">{period(block)}</td>
                    <td className="py-2 pr-3 text-ink-muted">{block.description}</td>
                    <td className="py-2 pr-3">
                      <span className={`inline-block rounded-full border px-2 py-0.5 text-xs ${STATUS_TONE[block.status]}`}>
                        {TIME_BLOCK_STATUS_LABELS[block.status] ?? block.status}
                      </span>
                      {block.error && <p className="mt-1 max-w-xs text-xs text-danger">{block.error}</p>}
                    </td>
                    <td className="whitespace-nowrap py-2 pr-3 text-xs text-ink-subtle">
                      {block.createdByName}
                      <br />
                      {createdAtBR(block.createdAt)}
                    </td>
                    <td className="py-2 text-right">
                      {block.status === 'PENDENTE' && (
                        <Button size="xs" variant="ghost" onClick={() => act(cancelTimeBlock, block.id)}>
                          Cancelar
                        </Button>
                      )}
                      {block.status === 'ERRO' && (
                        <Button size="xs" variant="outline" onClick={() => act(retryTimeBlock, block.id)}>
                          Tentar de novo
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
