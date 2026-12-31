'use client';

import { useEffect, useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { DatePicker } from '@/components/ui/DatePicker';
import { TimePicker } from '@/components/ui/TimePicker';
import { Button } from '@/components/ui/Button';
import {
  cancelTimeBlock,
  cancelUnblockRequest,
  deleteFailedTimeBlock,
  deleteFailedUnblockRequest,
  createTimeBlocks,
  getBlockLookupResult,
  getMyHubsoftAccount,
  getTimeBlocks,
  getUnblocks,
  removeMyHubsoftAccount,
  requestBlockLookup,
  requestUnblocks,
  retryTimeBlock,
  retryUnblockRequest,
  saveMyHubsoftAccount,
  unblockTimeBlock,
} from '@/app/actions/timeBlock';
import { formatDateKeyBR } from '@/lib/schedule';
import {
  MAX_DESCRIPTION,
  TIME_BLOCK_ACTIVE,
  TIME_BLOCK_STATUS_LABELS,
  UNBLOCK_STATUS_LABELS,
  cleanBlockDescription,
  validateTimeBlock,
  type BlockLookupView,
  type HubsoftAccountView,
  type TimeBlockStatus,
  type TimeBlockTechnician,
  type TimeBlockView,
  type UnblockStatus,
  type UnblockView,
} from '@/lib/hubsoft/timeBlock';

interface Props {
  technicians: TimeBlockTechnician[];
  regionals: string[];
  defaultRegional: string;
  initialBlocks: TimeBlockView[];
  initialUnblocks: UnblockView[];
  initialAccount: HubsoftAccountView | null;
  todayDateKey: string;
  initialTab?: Tab;
}

type Feedback = { text: string; tone: 'ok' | 'error' } | null;
type Tab = 'BLOQUEIO' | 'DESBLOQUEIO';

const label = 'mb-2 block text-xs font-medium uppercase tracking-wider text-ink-subtle';
const input =
  'w-full rounded-card border border-line-strong bg-canvas px-4 py-2.5 text-sm text-ink placeholder-ink-subtle focus:outline-none focus:ring-2 focus:ring-brand';
const panel = 'rounded-panel border border-line bg-surface p-5';
const sectionTitle = 'text-sm font-semibold uppercase tracking-wider text-ink-muted';

const STATUS_TONE: Record<TimeBlockStatus, string> = {
  PENDENTE: 'border-line-strong text-ink-muted',
  EXECUTANDO: 'border-brand/50 text-brand',
  CONCLUIDO: 'border-ok/50 text-ok',
  ERRO: 'border-danger/50 text-danger',
  CANCELADO: 'border-line text-ink-subtle',
  SIMULADO: 'border-warn/50 text-warn',
  DESBLOQUEIO_PENDENTE: 'border-line-strong text-ink-muted',
  DESBLOQUEANDO: 'border-brand/50 text-brand',
  DESBLOQUEADO: 'border-line text-ink-subtle',
  ERRO_DESBLOQUEIO: 'border-danger/50 text-danger',
};

const UNBLOCK_TONE: Record<UnblockStatus, string> = {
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

function dateTimeBR(value: string) {
  const [date, time] = value.split(' ');
  return `${formatDateKeyBR(date)} ${time ?? ''}`.trim();
}

function rangeBR(start: string, end: string) {
  const [startDate, startTime] = start.split(' ');
  const [endDate, endTime] = end.split(' ');
  return startDate === endDate
    ? `${formatDateKeyBR(startDate)} ${startTime} às ${endTime}`
    : `${dateTimeBR(start)} até ${dateTimeBR(end)}`;
}

function period(block: Pick<TimeBlockView, 'startDate' | 'startTime' | 'endDate' | 'endTime'>) {
  return rangeBR(`${block.startDate} ${block.startTime}`, `${block.endDate} ${block.endTime}`);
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

function errorText(error: unknown, fallback: string) {
  // Em produção o React troca a mensagem do servidor por "Minified React error #441".
  if (!(error instanceof Error) || /Minified React error|digest/i.test(error.message)) {
    return `${fallback} Tente de novo em alguns segundos.`;
  }
  return error.message;
}

/* ---------- Conta do Hubsoft ---------- */

function HubsoftLoginForm({
  account,
  onChange,
  onCancel,
}: {
  account: HubsoftAccountView | null;
  onChange: (account: HubsoftAccountView | null) => void;
  onCancel?: () => void;
}) {
  const [email, setEmail] = useState(account?.email ?? '');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <form
      className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
      onSubmit={(event) => {
        event.preventDefault();
        startTransition(async () => {
          try {
            onChange(await saveMyHubsoftAccount(email, password));
            setPassword('');
            setMessage(null);
          } catch (error) {
            setMessage(errorText(error, 'Não foi possível salvar.'));
          }
        });
      }}
    >
      <div>
        <label className={label} htmlFor="hs-email">
          E-mail do Hubsoft
        </label>
        <input
          id="hs-email"
          className={input}
          autoComplete="username"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
      </div>
      <div>
        <label className={label} htmlFor="hs-password">
          Senha do Hubsoft
        </label>
        <input
          id="hs-password"
          type="password"
          className={input}
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </div>
      <div className="flex gap-2">
        <Button type="submit" loading={pending} disabled={!email.trim() || !password}>
          Entrar
        </Button>
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            Cancelar
          </Button>
        )}
      </div>
      {message && <p className="text-sm text-danger sm:col-span-3">{message}</p>}
    </form>
  );
}

/** Tela de entrada: sem conta do Hubsoft conferida, a página não abre. */
function HubsoftGate({
  account,
  onChange,
}: {
  account: HubsoftAccountView | null;
  onChange: (account: HubsoftAccountView | null) => void;
}) {
  const verifying = account?.status === 'VERIFICANDO';
  return (
    <section className={`${panel} mx-auto w-full max-w-2xl`}>
      <h3 className={sectionTitle}>Entre com sua conta do Hubsoft</h3>
      <p className="mt-2 text-sm text-ink-muted">
        O bloqueio e o desbloqueio de carga são feitos no Hubsoft com a sua conta: na agenda dos técnicos vai aparecer
        o seu nome. A conta vale só neste computador: em outro computador, entre com a conta de quem estiver usando,
        mesmo com o mesmo usuário do ISP. A senha fica guardada criptografada e só o sistema do notebook consegue usá-la.
      </p>
      {verifying ? (
        <p className="mt-4 text-sm text-brand">
          Conferindo o login de {account?.email} no Hubsoft… isso leva menos de um minuto.
        </p>
      ) : (
        <>
          {account?.status === 'ERRO' && (
            <p className="mt-4 text-sm text-danger">
              Não deu para entrar com {account.email}: {account.error}
            </p>
          )}
          <HubsoftLoginForm account={account} onChange={onChange} />
        </>
      )}
    </section>
  );
}

function AccountBar({
  account,
  onChange,
}: {
  account: HubsoftAccountView;
  onChange: (account: HubsoftAccountView | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [pending, startTransition] = useTransition();
  return (
    <div className="text-xs text-ink-subtle">
      <div className="flex flex-wrap items-center gap-2">
        <span>
          Hubsoft neste computador: <span className="text-ok">{account.email}</span>
        </span>
        <Button size="xs" variant="ghost" onClick={() => setEditing((value) => !value)}>
          Trocar conta
        </Button>
        <Button
          size="xs"
          variant="ghost"
          loading={pending}
          onClick={() => {
            if (!window.confirm('Sair da conta do Hubsoft neste computador? Para usar a página de novo, entre outra vez.')) return;
            startTransition(async () => onChange(await removeMyHubsoftAccount()));
          }}
        >
          Sair
        </Button>
      </div>
      {editing && <HubsoftLoginForm account={account} onChange={onChange} onCancel={() => setEditing(false)} />}
    </div>
  );
}

/* ---------- Escolha de técnicos ---------- */

function TechnicianPicker({
  technicians,
  regionals,
  regional,
  setRegional,
  selected,
  setSelected,
  idPrefix,
}: {
  technicians: TimeBlockTechnician[];
  regionals: string[];
  regional: string;
  setRegional: (value: string) => void;
  selected: Set<number>;
  setSelected: (update: (current: Set<number>) => Set<number>) => void;
  idPrefix: string;
}) {
  const [search, setSearch] = useState('');
  const visible = useMemo(() => {
    // Aceita uma lista colada (nomes separados por ";", "," ou linha): mostra quem bater com qualquer um.
    const terms = search
      .split(/[;,\n]+/)
      .map((term) => normalize(term.trim()))
      .filter(Boolean);
    return technicians.filter((technician) => {
      if (technician.regional !== regional) return false;
      if (terms.length === 0) return true;
      const haystack = normalize(`${technician.name} ${technician.city ?? ''}`);
      return terms.some((term) => haystack.includes(term));
    });
  }, [technicians, regional, search]);

  const toggle = (id: number) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <section className={panel}>
      <div className="flex flex-wrap items-end gap-3">
        {regionals.length > 1 && (
          <div>
            <label className={label} htmlFor={`${idPrefix}-regional`}>
              Regional
            </label>
            <select
              id={`${idPrefix}-regional`}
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
          <label className={label} htmlFor={`${idPrefix}-search`}>
            Técnicos {regionals.length > 1 ? '' : `· ${regional}`}
          </label>
          <input
            id={`${idPrefix}-search`}
            className={input}
            placeholder="Buscar por nome ou cidade (ou cole vários nomes separados por ;)"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
      </div>

      <div className="mt-3 flex items-center gap-2 text-xs text-ink-muted">
        <span>
          {selected.size} selecionado(s) · {visible.length} na lista
        </span>
        <Button
          size="xs"
          variant="ghost"
          disabled={visible.length === 0}
          onClick={() => setSelected((current) => new Set([...current, ...visible.map((t) => t.hubsoftId)]))}
        >
          Marcar os da lista
        </Button>
        <Button size="xs" variant="ghost" onClick={() => setSelected(() => new Set())} disabled={selected.size === 0}>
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
  );
}

/* ---------- Aba Bloqueio de carga ---------- */

function BlockTab({
  technicians,
  regionals,
  regional,
  setRegional,
  blocks,
  setBlocks,
  todayDateKey,
}: {
  technicians: TimeBlockTechnician[];
  regionals: string[];
  regional: string;
  setRegional: (value: string) => void;
  blocks: TimeBlockView[];
  setBlocks: (blocks: TimeBlockView[]) => void;
  todayDateKey: string;
}) {
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [description, setDescription] = useState('');
  const [startDate, setStartDate] = useState(todayDateKey);
  const [startTime, setStartTime] = useState('08:00:00');
  const [endDate, setEndDate] = useState(todayDateKey);
  const [endTime, setEndTime] = useState('18:00:00');
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [pending, startTransition] = useTransition();
  const byId = useMemo(() => new Map(technicians.map((technician) => [technician.hubsoftId, technician])), [technicians]);

  const request = { technicianHubsoftIds: [...selected], description, startDate, startTime, endDate, endTime };

  const submit = () => {
    const problem = validateTimeBlock(request, todayDateKey);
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
        setFeedback({ text: errorText(error, 'Não foi possível pedir o bloqueio.'), tone: 'error' });
      }
    });
  };

  const act = (fn: (id: string) => Promise<TimeBlockView[]>, id: string) =>
    startTransition(async () => {
      try {
        setBlocks(await fn(id));
      } catch (error) {
        setFeedback({ text: errorText(error, 'Não foi possível.'), tone: 'error' });
      }
    });

  return (
    <>
      <div className="grid gap-6 xl:grid-cols-[1fr_1fr]">
        <TechnicianPicker
          technicians={technicians}
          regionals={regionals}
          regional={regional}
          setRegional={setRegional}
          selected={selected}
          setSelected={setSelected}
          idPrefix="tb"
        />

        <section className={panel}>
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
                <DatePicker
                  id="tb-start-date"
                  block
                  min={todayDateKey}
                  todayDateKey={todayDateKey}
                  value={startDate}
                  onChange={(day) => {
                    setStartDate(day);
                    if (endDate < day) setEndDate(day);
                  }}
                />
              </div>
              <div>
                <label className={label} htmlFor="tb-start-time">
                  Hora de início
                </label>
                <TimePicker id="tb-start-time" value={startTime} onChange={setStartTime} />
              </div>
              <div>
                <label className={label} htmlFor="tb-end-date">
                  Data de término
                </label>
                <DatePicker
                  id="tb-end-date"
                  block
                  min={startDate}
                  value={endDate}
                  onChange={setEndDate}
                />
              </div>
              <div>
                <label className={label} htmlFor="tb-end-time">
                  Hora de término
                </label>
                <TimePicker id="tb-end-time" value={endTime} onChange={setEndTime} />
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
                <span className={`text-sm ${feedback.tone === 'ok' ? 'text-ok' : 'text-danger'}`}>{feedback.text}</span>
              )}
            </div>
          </div>
        </section>
      </div>

      <section className={panel}>
        <div className="flex items-center justify-between gap-3">
          <h3 className={sectionTitle}>Bloqueios pedidos nos últimos 14 dias</h3>
          <Button size="xs" variant="ghost" onClick={() => act(() => getTimeBlocks(), '')}>
            Atualizar
          </Button>
        </div>
        {blocks.length === 0 ? (
          <p className="mt-4 text-sm text-ink-subtle">Nenhum pedido ainda.</p>
        ) : (
          <div className="mt-4 max-h-[32rem] overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 z-10 bg-surface text-[11px] uppercase tracking-wider text-ink-subtle">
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
                      {block.unblockedByName && block.status !== 'CONCLUIDO' && (
                        <p className="mt-1 text-xs text-ink-subtle">
                          Desbloqueio: {block.unblockedByName}
                          {block.unblockedAt ? ` · ${createdAtBR(block.unblockedAt)}` : ''}
                        </p>
                      )}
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
                        <span className="inline-flex gap-1">
                          <Button size="xs" variant="outline" onClick={() => act(retryTimeBlock, block.id)}>
                            Tentar de novo
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => {
                              if (window.confirm(`Apagar da lista o pedido com erro de ${block.technicianName}?`)) {
                                act(deleteFailedTimeBlock, block.id);
                              }
                            }}
                          >
                            Apagar
                          </Button>
                        </span>
                      )}
                      {block.canUnblock && (
                        <Button
                          size="xs"
                          variant="danger"
                          onClick={() => {
                            if (
                              window.confirm(
                                `Desbloquear ${block.technicianName} (${period(block)})? O bloqueio será apagado da agenda do Hubsoft.`
                              )
                            )
                              act(unblockTimeBlock, block.id);
                          }}
                        >
                          Desbloquear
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
    </>
  );
}

/* ---------- Aba Desbloqueio de carga ---------- */

function UnblockTab({
  technicians,
  regionals,
  regional,
  setRegional,
  unblocks,
  setUnblocks,
}: {
  technicians: TimeBlockTechnician[];
  regionals: string[];
  regional: string;
  setRegional: (value: string) => void;
  unblocks: UnblockView[];
  setUnblocks: (unblocks: UnblockView[]) => void;
}) {
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [lookup, setLookup] = useState<BlockLookupView | null>(null);
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [pending, startTransition] = useTransition();

  // A busca roda no Hubsoft pelo robô: acompanha até terminar.
  const searching = lookup?.status === 'PENDENTE' || lookup?.status === 'EXECUTANDO';
  const lookupId = lookup?.id;
  useEffect(() => {
    if (!searching || !lookupId) return;
    const timer = setInterval(() => {
      getBlockLookupResult(lookupId)
        .then((result) => {
          setLookup(result);
          if (result?.status === 'CONCLUIDO') setChosen(new Set());
        })
        .catch(() => undefined);
    }, 4000);
    return () => clearInterval(timer);
  }, [searching, lookupId]);

  const search = () =>
    startTransition(async () => {
      try {
        setFeedback(null);
        setLookup(await requestBlockLookup([...selected]));
      } catch (error) {
        setFeedback({ text: errorText(error, 'Não foi possível buscar.'), tone: 'error' });
      }
    });

  const unblock = () => {
    if (!lookup) return;
    const items = lookup.blocks.filter((block) => chosen.has(block.id));
    const ok = window.confirm(
      `Desbloquear ${items.length} bloqueio(s) na agenda do Hubsoft?\n\n` +
        items
          .map((item) => `${item.technicianName}: ${rangeBR(item.startAt, item.endAt)} — ${cleanBlockDescription(item.description)}`)
          .join('\n')
    );
    if (!ok) return;
    startTransition(async () => {
      try {
        setUnblocks(await requestUnblocks(lookup.id, [...chosen]));
        setLookup((current) =>
          current ? { ...current, blocks: current.blocks.filter((block) => !chosen.has(block.id)) } : current
        );
        setChosen(new Set());
        setFeedback({ text: `${items.length} desbloqueio(s) na fila. O ISP vai apagar no Hubsoft.`, tone: 'ok' });
      } catch (error) {
        setFeedback({ text: errorText(error, 'Não foi possível pedir o desbloqueio.'), tone: 'error' });
      }
    });
  };

  const act = (fn: (id: string) => Promise<UnblockView[]>, id: string) =>
    startTransition(async () => {
      try {
        setUnblocks(await fn(id));
      } catch (error) {
        setFeedback({ text: errorText(error, 'Não foi possível.'), tone: 'error' });
      }
    });

  const toggle = (id: number) =>
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <>
      <div className="grid gap-6 xl:grid-cols-[1fr_1fr]">
        <TechnicianPicker
          technicians={technicians}
          regionals={regionals}
          regional={regional}
          setRegional={setRegional}
          selected={selected}
          setSelected={setSelected}
          idPrefix="ub"
        />

        <section className={panel}>
          <h3 className={sectionTitle}>Bloqueios em aberto no Hubsoft</h3>
          <p className="mt-1 text-xs text-ink-subtle">
            Escolha os técnicos e busque: o ISP abre a agenda de cada um no Hubsoft e traz todos os bloqueios que ainda
            não terminaram, inclusive os feitos direto no Hubsoft.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button onClick={search} loading={pending || searching} disabled={selected.size === 0 || searching}>
              {searching ? 'Buscando no Hubsoft…' : `Buscar bloqueios${selected.size > 0 ? ` de ${selected.size} técnico(s)` : ''}`}
            </Button>
            {searching && (
              <span className="text-xs text-ink-subtle">Abrindo a agenda no Hubsoft, leva cerca de 1 minuto…</span>
            )}
          </div>

          {lookup?.status === 'ERRO' && <p className="mt-3 text-sm text-danger">A busca falhou: {lookup.error}</p>}
          {lookup?.status === 'CONCLUIDO' &&
            (lookup.blocks.length === 0 ? (
              <p className="mt-4 text-sm text-ink-subtle">Nenhum bloqueio em aberto para esses técnicos.</p>
            ) : (
              <>
                <ul className="mt-4 max-h-80 divide-y divide-line overflow-y-auto rounded-card border border-line bg-canvas">
                  {lookup.blocks.map((block) => (
                    <li key={block.id}>
                      <label className="flex cursor-pointer items-start gap-3 px-3 py-2 text-sm hover:bg-surface-hover">
                        <input
                          type="checkbox"
                          className="mt-0.5 h-4 w-4 accent-[var(--color-brand)]"
                          checked={chosen.has(block.id)}
                          onChange={() => toggle(block.id)}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block text-ink">{block.technicianName}</span>
                          <span className="block text-xs text-ink-muted">
                            {rangeBR(block.startAt, block.endAt)} · {cleanBlockDescription(block.description)}
                            {block.fromIsp && <span className="ml-1 text-ink-subtle">(feito pelo ISP)</span>}
                          </span>
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <Button variant="danger" onClick={unblock} loading={pending} disabled={chosen.size === 0}>
                    Desbloquear {chosen.size > 0 ? `${chosen.size} bloqueio(s)` : ''}
                  </Button>
                </div>
              </>
            ))}
          {feedback && (
            <p className={`mt-3 text-sm ${feedback.tone === 'ok' ? 'text-ok' : 'text-danger'}`}>{feedback.text}</p>
          )}
        </section>
      </div>

      <section className={panel}>
        <div className="flex items-center justify-between gap-3">
          <h3 className={sectionTitle}>Desbloqueios dos últimos 14 dias</h3>
          <Button size="xs" variant="ghost" onClick={() => act(() => getUnblocks(), '')}>
            Atualizar
          </Button>
        </div>
        {unblocks.length === 0 ? (
          <p className="mt-4 text-sm text-ink-subtle">Nenhum desbloqueio ainda.</p>
        ) : (
          <div className="mt-4 max-h-[32rem] overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 z-10 bg-surface text-[11px] uppercase tracking-wider text-ink-subtle">
                <tr>
                  <th className="py-2 pr-3 font-medium">Técnico</th>
                  <th className="py-2 pr-3 font-medium">Bloqueio</th>
                  <th className="py-2 pr-3 font-medium">Descrição</th>
                  <th className="py-2 pr-3 font-medium">Situação</th>
                  <th className="py-2 pr-3 font-medium">Pedido por</th>
                  <th className="py-2 font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {unblocks.map((row) => (
                  <tr key={row.id} className="align-top">
                    <td className="py-2 pr-3 text-ink">
                      {row.technicianName}
                      <span className="ml-1 text-xs text-ink-subtle">{row.regional}</span>
                    </td>
                    <td className="whitespace-nowrap py-2 pr-3 text-ink-muted">{rangeBR(row.startAt, row.endAt)}</td>
                    <td className="py-2 pr-3 text-ink-muted">{cleanBlockDescription(row.description)}</td>
                    <td className="py-2 pr-3">
                      <span className={`inline-block rounded-full border px-2 py-0.5 text-xs ${UNBLOCK_TONE[row.status]}`}>
                        {UNBLOCK_STATUS_LABELS[row.status] ?? row.status}
                      </span>
                      {row.error && <p className="mt-1 max-w-xs text-xs text-danger">{row.error}</p>}
                    </td>
                    <td className="whitespace-nowrap py-2 pr-3 text-xs text-ink-subtle">
                      {row.requestedByName}
                      <br />
                      {createdAtBR(row.createdAt)}
                    </td>
                    <td className="py-2 text-right">
                      {row.status === 'PENDENTE' && (
                        <Button size="xs" variant="ghost" onClick={() => act(cancelUnblockRequest, row.id)}>
                          Cancelar
                        </Button>
                      )}
                      {row.status === 'ERRO' && (
                        <span className="inline-flex gap-1">
                          <Button size="xs" variant="outline" onClick={() => act(retryUnblockRequest, row.id)}>
                            Tentar de novo
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => {
                              if (window.confirm(`Apagar da lista o desbloqueio com erro de ${row.technicianName}?`)) {
                                act(deleteFailedUnblockRequest, row.id);
                              }
                            }}
                          >
                            Apagar
                          </Button>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

/* ---------- Página ---------- */

export function TimeBlockPanel({
  technicians,
  regionals,
  defaultRegional,
  initialBlocks,
  initialUnblocks,
  initialAccount,
  todayDateKey,
  initialTab = 'BLOQUEIO',
}: Props) {
  const [account, setAccount] = useState(initialAccount);
  const [tab, setTab] = useState<Tab>(initialTab);
  const [regional, setRegional] = useState(defaultRegional);
  const [blocks, setBlocks] = useState(initialBlocks);
  const [unblocks, setUnblocks] = useState(initialUnblocks);

  // Enquanto houver pedido na fila, em execução ou login em teste, atualiza sozinho.
  const blocksActive = blocks.some((block) => TIME_BLOCK_ACTIVE.includes(block.status));
  const unblocksActive = unblocks.some((row) => row.status === 'PENDENTE' || row.status === 'EXECUTANDO');
  const verifying = account?.status === 'VERIFICANDO';
  useEffect(() => {
    if (!blocksActive && !unblocksActive && !verifying) return;
    const timer = setInterval(() => {
      if (blocksActive || unblocksActive) getTimeBlocks().then(setBlocks).catch(() => undefined);
      if (unblocksActive) getUnblocks().then(setUnblocks).catch(() => undefined);
      if (verifying) getMyHubsoftAccount().then(setAccount).catch(() => undefined);
    }, 5000);
    return () => clearInterval(timer);
  }, [blocksActive, unblocksActive, verifying]);

  const connected = account?.status === 'OK';
  // Entrou agora: busca técnicos e pedidos, que o servidor só manda para quem entrou.
  const router = useRouter();
  const loadedConnected = initialAccount?.status === 'OK';
  useEffect(() => {
    if (connected !== loadedConnected) router.refresh();
  }, [connected, loadedConnected, router]);

  const tabButton = (value: Tab, text: string) => (
    <button
      type="button"
      onClick={() => setTab(value)}
      aria-pressed={tab === value}
      className={`relative pb-1 text-2xl font-bold transition-colors ${
        tab === value ? 'text-ink' : 'text-ink-subtle hover:text-ink-muted'
      }`}
    >
      {text}
      <span
        aria-hidden
        className={`absolute inset-x-0 -bottom-0.5 h-0.5 rounded-full bg-brand transition-transform duration-200 ${
          tab === value ? 'scale-x-100' : 'scale-x-0'
        }`}
      />
    </button>
  );

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-6">
      {!connected ? (
        <>
          <h2 className="text-2xl font-bold text-ink">Bloqueio de carga</h2>
          <HubsoftGate account={account} onChange={setAccount} />
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-6">
                {tabButton('BLOQUEIO', 'Bloqueio de carga')}
                {tabButton('DESBLOQUEIO', 'Desbloqueio de carga')}
              </div>
              <p className="mt-2 text-sm text-ink-muted">
                {tab === 'BLOQUEIO'
                  ? 'Cria um bloqueio de horário na Agenda de Técnicos do Hubsoft para os técnicos escolhidos, no período informado.'
                  : 'Busca os bloqueios de horário dos técnicos na agenda do Hubsoft e apaga os escolhidos (como clicar no bloqueio e na lixeira).'}{' '}
                O sistema do notebook faz no Hubsoft com a sua conta, normalmente em menos de um minuto.
              </p>
            </div>
            <AccountBar account={account} onChange={setAccount} />
          </div>

          {tab === 'BLOQUEIO' ? (
            <BlockTab
              technicians={technicians}
              regionals={regionals}
              regional={regional}
              setRegional={setRegional}
              blocks={blocks}
              setBlocks={setBlocks}
              todayDateKey={todayDateKey}
            />
          ) : (
            <UnblockTab
              technicians={technicians}
              regionals={regionals}
              regional={regional}
              setRegional={setRegional}
              unblocks={unblocks}
              setUnblocks={setUnblocks}
            />
          )}
        </>
      )}
    </div>
  );
}
