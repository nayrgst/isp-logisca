'use client';

import { useMemo, useState, type ReactNode } from 'react';
import {
  formatClock,
  formatMinutes,
  LATE_START_MIN,
  successRate,
  type Bucket,
  type ReportData,
  type TechnicianRow,
} from '@/lib/reports';

/* Uma série por gráfico: todas as barras na mesma cor (azul validado contra o
   fundo escuro). Texto sempre nas cores de texto; valores no fim das barras;
   detalhes no tooltip e na tabela. */
const SERIES = '#338ced';

const nf = new Intl.NumberFormat('pt-BR');
const pct = (value: number | null) => (value === null ? '—' : `${Math.round(value * 100)}%`);

type Tip = { x: number; y: number; title: string; lines: Array<[string, string]> } | null;

function useTooltip() {
  const [tip, setTip] = useState<Tip>(null);
  const bind = (title: string, lines: Array<[string, string]>) => ({
    onPointerMove: (event: React.PointerEvent) => setTip({ x: event.clientX, y: event.clientY, title, lines }),
    onPointerLeave: () => setTip(null),
    onFocus: (event: React.FocusEvent<HTMLElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      setTip({ x: rect.left + rect.width / 2, y: rect.top, title, lines });
    },
    onBlur: () => setTip(null),
    tabIndex: 0,
    'aria-label': `${title}: ${lines.map(([value, label]) => `${label} ${value}`).join(', ')}`,
  });
  const node = tip ? (
    <div
      role="tooltip"
      className="pointer-events-none fixed z-[1100] min-w-[9rem] rounded-card border border-line-strong bg-surface-raised px-3 py-2 text-xs shadow-popover"
      style={{ left: Math.min(tip.x + 14, window.innerWidth - 220), top: Math.max(8, tip.y - 12) }}
    >
      <p className="mb-1 font-medium text-ink-muted">{tip.title}</p>
      {tip.lines.map(([value, label]) => (
        <p key={label} className="flex items-baseline gap-2">
          <span className="font-semibold text-ink tabular-nums">{value}</span>
          <span className="text-ink-subtle">{label}</span>
        </p>
      ))}
    </div>
  ) : null;
  return { bind, node };
}

function Card({ title, subtitle, children, className = '' }: { title: string; subtitle?: string; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-panel border border-line bg-surface p-5 ${className}`}>
      <h2 className="text-sm font-semibold text-ink">{title}</h2>
      {subtitle && <p className="mt-0.5 text-xs text-ink-subtle">{subtitle}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-panel border border-line bg-surface px-4 py-3">
      <p className="text-xs text-ink-subtle">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-ink">{value}</p>
      {note && <p className="mt-0.5 text-xs text-ink-subtle">{note}</p>}
    </div>
  );
}

type RankedBlock = {
  title: string;
  note?: string;
  list: TechnicianRow[];
  value: (t: TechnicianRow) => ReactNode;
  empty?: string;
};

/** Lista curta numerada (melhores, piores, evolução). */
function Ranked({ block, attention = false }: { block: RankedBlock; attention?: boolean }) {
  return (
    <Card title={block.title} subtitle={block.note}>
      {block.list.length === 0 ? (
        <p className="text-sm text-ink-subtle">{block.empty ?? 'Sem técnicos suficientes no período.'}</p>
      ) : (
        <ol className="space-y-2">
          {block.list.map((t, index) => (
            <li key={t.hubsoftId} className="flex items-center gap-3">
              <span
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                  index === 0 ? (attention ? 'bg-danger text-white' : 'bg-brand text-white') : 'bg-surface-hover text-ink-muted'
                }`}
              >
                {index + 1}
              </span>
              <span className="min-w-0 flex-1 truncate text-sm text-ink" title={t.name}>
                {t.name}
                <span className="ml-1 text-xs text-ink-subtle">{t.regional}</span>
              </span>
              <span className="whitespace-nowrap text-sm font-semibold text-ink tabular-nums">{block.value(t)}</span>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

const oneDecimal = (value: number) => value.toFixed(1).replace('.', ',');

/** Variação de OS realizadas por dia contra o período anterior (null: sem histórico). */
function delta(t: TechnicianRow) {
  if (t.prevDays === 0 || t.days === 0) return null;
  return t.done / t.days - t.prevDone / t.prevDays;
}

function LateTag({ minutes }: { minutes: number | null }) {
  if (minutes === null || minutes <= LATE_START_MIN) return null;
  return (
    <span className="ml-1.5 rounded-full border border-warn/50 px-1.5 py-px text-[10px] font-medium text-warn">⚠ tarde</span>
  );
}

/** Barras horizontais: nome à esquerda, valor na ponta. */
function HBars({
  rows,
  tipFor,
  bind,
  empty = 'Sem dados no período.',
}: {
  rows: Array<{ key: string; label: string; sub?: string; value: number }>;
  tipFor: (key: string) => { title: string; lines: Array<[string, string]> };
  bind: ReturnType<typeof useTooltip>['bind'];
  empty?: string;
}) {
  const max = Math.max(1, ...rows.map((row) => row.value));
  if (rows.length === 0 || rows.every((row) => row.value === 0)) return <p className="text-sm text-ink-subtle">{empty}</p>;
  return (
    <ul className="space-y-1.5">
      {rows.map((row) => {
        const tip = tipFor(row.key);
        return (
          <li
            key={row.key}
            {...bind(tip.title, tip.lines)}
            className="group grid cursor-default grid-cols-[minmax(7rem,13rem)_1fr] items-center gap-3 rounded-control px-1 py-0.5 outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-brand"
          >
            <span className="truncate text-sm text-ink-muted" title={row.label}>
              {row.label}
              {row.sub && <span className="ml-1 text-xs text-ink-subtle">{row.sub}</span>}
            </span>
            <span className="flex items-center gap-2">
              <span
                className="h-4 rounded-r-[4px] transition-opacity group-hover:opacity-80"
                style={{ width: `${(row.value / max) * 100}%`, minWidth: row.value > 0 ? 3 : 0, background: SERIES }}
              />
              <span className="text-xs font-medium text-ink tabular-nums">{nf.format(row.value)}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Colunas no tempo (dias ou horas). */
function Columns({ buckets, bind }: { buckets: Bucket[]; bind: ReturnType<typeof useTooltip>['bind'] }) {
  const max = Math.max(1, ...buckets.map((b) => b.done));
  const step = max <= 5 ? 1 : Math.ceil(max / 4 / 5) * 5;
  const top = Math.ceil(max / step) * step;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const best = buckets.reduce((a, b) => (b.done > a.done ? b : a), buckets[0]);
  const showEvery = buckets.length > 16 ? 2 : 1;
  return (
    <div className="flex gap-2">
      <div className="relative flex h-52 w-8 flex-col-reverse justify-between text-right text-[10px] text-ink-subtle tabular-nums">
        {ticks.map((tick) => (
          <span key={tick} className="leading-none">{nf.format(tick)}</span>
        ))}
      </div>
      <div className="min-w-0 flex-1">
        <div className="relative h-52">
          {ticks.map((tick) => (
            <div key={tick} className="absolute inset-x-0 border-t border-line" style={{ bottom: `${(tick / top) * 100}%` }} />
          ))}
          <div className="absolute inset-0 flex items-end gap-[2px]">
            {buckets.map((bucket) => (
              <div
                key={bucket.key}
                {...bind(bucket.label, [
                  [nf.format(bucket.done), 'realizadas'],
                  [nf.format(bucket.notDone), 'não realizadas'],
                  [pct(successRate(bucket.done, bucket.notDone)), 'taxa de sucesso'],
                ])}
                className="group relative flex h-full flex-1 cursor-default items-end justify-center outline-none focus-visible:ring-2 focus-visible:ring-brand"
              >
                {bucket.key === best?.key && bucket.done > 0 && (
                  <span
                    className="absolute text-[10px] font-medium text-ink tabular-nums"
                    style={{ bottom: `calc(${(bucket.done / top) * 100}% + 4px)` }}
                  >
                    {nf.format(bucket.done)}
                  </span>
                )}
                <div
                  className="w-full max-w-[24px] rounded-t-[4px] group-hover:opacity-80"
                  style={{ height: `${(bucket.done / top) * 100}%`, background: SERIES }}
                />
              </div>
            ))}
          </div>
        </div>
        <div className="mt-1 flex gap-[2px]">
          {buckets.map((bucket, index) => (
            <span key={bucket.key} className="flex-1 truncate text-center text-[10px] text-ink-subtle">
              {index % showEvery === 0 ? bucket.label : ''}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

type SortKey = 'done' | 'notDone' | 'rate' | 'perDay' | 'avg' | 'name' | 'start' | 'delta';

export function ReportView({ data, showRegional }: { data: ReportData; showRegional: boolean }) {
  const { bind, node } = useTooltip();
  const [sort, setSort] = useState<SortKey>('done');
  const [search, setSearch] = useState('');
  const { totals, technicians } = data;

  const minForRate = data.period === 'dia' ? 3 : data.period === 'semana' ? 8 : 20;
  // Dias com OS para entrar nas médias por dia, de horário e na evolução.
  const minDays = Math.max(
    1,
    Math.min(data.period === 'dia' ? 1 : data.period === 'semana' ? 3 : 8, Math.ceil(data.elapsedDays / 2))
  );

  const techDays = technicians.reduce((sum, t) => sum + t.days, 0);
  const techDone = technicians.reduce((sum, t) => sum + t.done, 0);
  const perTechDay = techDays > 0 ? techDone / techDays : null;
  const rate = successRate(totals.done, totals.notDone);
  const perDay = (t: TechnicianRow) => (t.days > 0 ? t.done / t.days : 0);

  const highlights = useMemo(() => {
    const eligible = technicians.filter((t) => t.done + t.notDone >= minForRate);
    const byRate = [...eligible].sort(
      (a, b) => (successRate(b.done, b.notDone) ?? 0) - (successRate(a.done, a.notDone) ?? 0) || b.done - a.done
    );
    const byTime = eligible
      .filter((t) => t.avgSeconds !== null && t.done >= minForRate)
      .sort((a, b) => (a.avgSeconds ?? 0) - (b.avgSeconds ?? 0));
    // Piores: só quem trabalhou o bastante no período para a média valer.
    const active = technicians.filter((t) => t.days >= minDays);
    const fewest = [...active].sort((a, b) => perDay(a) - perDay(b) || a.done - b.done);
    // Só quem teve OS não realizada: com todos a 100%, a lista ficava com quem mais fez.
    const worstRate = eligible
      .filter((t) => t.notDone > 0)
      .sort(
        (a, b) =>
          (successRate(a.done, a.notDone) ?? 1) - (successRate(b.done, b.notDone) ?? 1) ||
          b.notDone - a.notDone ||
          a.done - b.done
      );
    const slowest = [...byTime].reverse();
    const late = technicians
      .filter((t) => t.firstStartMin !== null && t.startDays >= minDays)
      .sort((a, b) => (b.firstStartMin ?? 0) - (a.firstStartMin ?? 0));
    // Evolução: OS realizadas por dia, agora × período anterior.
    const compared = technicians
      .filter((t) => t.days >= minDays && t.prevDays >= minDays)
      .map((t) => ({ t, delta: perDay(t) - t.prevDone / t.prevDays }));
    const improved = compared.filter((c) => c.delta > 0).sort((a, b) => b.delta - a.delta);
    const worsened = compared.filter((c) => c.delta < 0).sort((a, b) => a.delta - b.delta);
    return {
      top: technicians.slice(0, 3),
      byRate: byRate.slice(0, 3),
      byTime: byTime.slice(0, 3),
      fewest: fewest.slice(0, 5),
      worstRate: worstRate.slice(0, 5),
      slowest: slowest.slice(0, 5),
      late: late.slice(0, 5),
      improved: improved.slice(0, 5).map((c) => c.t),
      worsened: worsened.slice(0, 5).map((c) => c.t),
      comparedCount: compared.length,
    };
  }, [technicians, minForRate, minDays]);

  // Por regional: quem começa mais tarde e quem demora mais por OS.
  const regionals = useMemo(() => {
    const map = new Map<string, TechnicianRow[]>();
    for (const t of technicians) map.set(t.regional, [...(map.get(t.regional) ?? []), t]);
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([regional, list]) => ({
        regional,
        late: list
          .filter((t) => t.firstStartMin !== null && t.startDays >= minDays)
          .sort((a, b) => (b.firstStartMin ?? 0) - (a.firstStartMin ?? 0))
          .slice(0, 5),
        slow: list
          .filter((t) => t.avgSeconds !== null && t.done >= minForRate)
          .sort((a, b) => (b.avgSeconds ?? 0) - (a.avgSeconds ?? 0))
          .slice(0, 5),
      }))
      .filter((item) => item.late.length > 0 || item.slow.length > 0);
  }, [technicians, minDays, minForRate]);

  const sorted = useMemo(() => {
    const term = search.trim().toLocaleLowerCase('pt-BR');
    const list = technicians.filter((t) => !term || t.name.toLocaleLowerCase('pt-BR').includes(term));
    const value = (t: TechnicianRow): number | string => {
      switch (sort) {
        case 'name': return t.name;
        case 'notDone': return t.notDone;
        case 'rate': return successRate(t.done, t.notDone) ?? -1;
        case 'perDay': return perDay(t);
        case 'avg': return t.avgSeconds ?? Number.MAX_SAFE_INTEGER;
        case 'start': return t.firstStartMin ?? -1;
        case 'delta': return delta(t) ?? Number.NEGATIVE_INFINITY;
        default: return t.done;
      }
    };
    return [...list].sort((a, b) => {
      const va = value(a);
      const vb = value(b);
      if (typeof va === 'string' || typeof vb === 'string') return String(va).localeCompare(String(vb));
      return sort === 'avg' ? va - vb : vb - va;
    });
  }, [technicians, sort, search]);

  const techTip = (t: TechnicianRow) => ({
    title: `${t.name} · ${t.regional}`,
    lines: [
      [nf.format(t.done), 'realizadas'],
      [nf.format(t.notDone), 'não realizadas'],
      [pct(successRate(t.done, t.notDone)), 'taxa de sucesso'],
      [perDay(t).toFixed(1).replace('.', ','), `por dia (${t.days} dia${t.days === 1 ? '' : 's'} com OS)`],
      [formatMinutes(t.avgSeconds), 'tempo médio por OS'],
    ] as Array<[string, string]>,
  });
  const techById = new Map(technicians.map((t) => [String(t.hubsoftId), t]));
  const bucketTip = (list: Bucket[]) => (key: string) => {
    const b = list.find((item) => item.key === key)!;
    return {
      title: b.label,
      lines: [
        [nf.format(b.done), 'realizadas'],
        [nf.format(b.notDone), 'não realizadas'],
        [pct(successRate(b.done, b.notDone)), 'taxa de sucesso'],
      ] as Array<[string, string]>,
    };
  };

  const header = (key: SortKey, label: string, align = 'text-right') => (
    <th className={`py-2 pr-3 font-medium ${align}`}>
      <button
        type="button"
        onClick={() => setSort(key)}
        className={`uppercase tracking-wider hover:text-ink ${sort === key ? 'text-ink' : ''}`}
      >
        {label}
        {sort === key ? ' ▾' : ''}
      </button>
    </th>
  );

  return (
    <div className="space-y-5">
      {node}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="OS realizadas" value={nf.format(totals.done)} note={`${data.previousLabel}: ${nf.format(data.previous.done)}`} />
        <Stat label="Não realizadas" value={nf.format(totals.notDone)} note="cancelada, não localizado…" />
        <Stat label="Taxa de sucesso" value={pct(rate)} note="realizadas ÷ finalizadas" />
        <Stat label="Tempo médio por OS" value={formatMinutes(totals.avgSeconds)} note="do início ao fim" />
        <Stat label="Técnicos com OS" value={nf.format(technicians.length)} />
        <Stat
          label="Média por técnico/dia"
          value={perTechDay === null ? '—' : perTechDay.toFixed(1).replace('.', ',')}
          note="OS realizadas"
        />
      </div>

      <h2 className="pt-1 text-sm font-semibold uppercase tracking-wider text-ink-muted">Melhores</h2>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <Ranked block={{ title: 'Mais OS realizadas', list: highlights.top, value: (t) => `${nf.format(t.done)} OS` }} />
        <Ranked
          block={{
            title: 'Melhor taxa de sucesso',
            note: `mínimo de ${minForRate} OS finalizadas`,
            list: highlights.byRate,
            value: (t) => pct(successRate(t.done, t.notDone)),
          }}
        />
        <Ranked
          block={{
            title: 'Menor tempo médio por OS',
            note: `mínimo de ${minForRate} OS realizadas`,
            list: highlights.byTime,
            value: (t) => formatMinutes(t.avgSeconds),
          }}
        />
      </div>

      <h2 className="pt-1 text-sm font-semibold uppercase tracking-wider text-ink-muted">Pontos de atenção</h2>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        <Ranked
          attention
          block={{
            title: 'Menos OS por dia',
            note: `quem teve OS em pelo menos ${minDays} dia${minDays === 1 ? '' : 's'}`,
            list: highlights.fewest,
            value: (t) => `${oneDecimal(perDay(t))}/dia`,
          }}
        />
        <Ranked
          attention
          block={{
            title: 'Pior taxa de sucesso',
            note: `mínimo de ${minForRate} OS finalizadas`,
            list: highlights.worstRate,
            empty: 'Ninguém com OS não realizada no período.',
            value: (t) => `${pct(successRate(t.done, t.notDone))} (${t.notDone} não)`,
          }}
        />
        <Ranked
          attention
          block={{
            title: 'Maior tempo médio por OS',
            note: `mínimo de ${minForRate} OS realizadas`,
            list: highlights.slowest,
            value: (t) => formatMinutes(t.avgSeconds),
          }}
        />
        <Ranked
          attention
          block={{
            title: 'Começam mais tarde',
            note: 'média do horário da 1ª OS iniciada no Hubsoft no dia',
            list: highlights.late,
            value: (t) => formatClock(t.firstStartMin),
          }}
        />
      </div>

      <h2 className="pt-1 text-sm font-semibold uppercase tracking-wider text-ink-muted">
        Evolução: comparado com {data.previousLabel}
      </h2>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {[
          { title: 'Mais melhoraram', list: highlights.improved },
          { title: 'Mais pioraram', list: highlights.worsened, attention: true },
        ].map((block) => (
          <Ranked
            key={block.title}
            attention={block.attention}
            block={{
              title: block.title,
              note: `OS realizadas por dia: ${data.previousLabel} → agora`,
              list: block.list,
              empty:
                highlights.comparedCount === 0
                  ? `Ainda não há histórico suficiente do ${data.previousLabel} para comparar (o histórico começou em 19/12).`
                  : 'Ninguém neste grupo.',
              value: (t) => {
                const change = delta(t) ?? 0;
                return (
                  <span>
                    <span className="mr-2 text-xs font-normal text-ink-subtle">
                      {oneDecimal(t.prevDone / t.prevDays)} → {oneDecimal(perDay(t))}
                    </span>
                    {change > 0 ? '▲ +' : '▼ '}
                    {oneDecimal(change)}
                  </span>
                );
              },
            }}
          />
        ))}
      </div>

      <Card title={data.timelineTitle} subtitle={`Passe o mouse para ver as não realizadas · ${data.label}`}>
        <Columns buckets={data.timeline} bind={bind} />
      </Card>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Card title="Ranking dos técnicos" subtitle="Top 15 em OS realizadas (a tabela abaixo tem todos)">
          <HBars
            rows={technicians.slice(0, 15).map((t) => ({ key: String(t.hubsoftId), label: t.name, sub: t.regional, value: t.done }))}
            tipFor={(key) => techTip(techById.get(key)!)}
            bind={bind}
          />
        </Card>
        <div className="space-y-5">
          <Card title="Realizadas por tipo de OS">
            <HBars rows={data.byKind.map((b) => ({ key: b.key, label: b.label, value: b.done }))} tipFor={bucketTip(data.byKind)} bind={bind} />
          </Card>
          {showRegional && data.byRegional.length > 1 && (
            <Card title="Realizadas por regional" subtitle="Pelo local da OS">
              <HBars
                rows={data.byRegional.map((b) => ({ key: b.key, label: b.label, value: b.done }))}
                tipFor={bucketTip(data.byRegional)}
                bind={bind}
              />
            </Card>
          )}
          <Card title="Por que não foram realizadas" subtitle="Motivos de encerramento mais comuns">
            <HBars
              rows={data.notDoneReasons.map((r) => ({ key: r.reason, label: r.reason, value: r.count }))}
              tipFor={(key) => ({ title: key, lines: [[nf.format(data.notDoneReasons.find((r) => r.reason === key)?.count ?? 0), 'OS']] })}
              bind={bind}
              empty="Nenhuma OS não realizada no período."
            />
          </Card>
        </div>
      </div>

      <Card
        title="Por regional: início do dia e tempo por OS"
        subtitle={`Quem começa mais tarde (média da 1ª OS iniciada; ⚠ depois das ${formatClock(LATE_START_MIN)}) e quem demora mais em cada OS`}
      >
        {regionals.length === 0 ? (
          <p className="text-sm text-ink-subtle">Sem dados no período.</p>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {regionals.map((item) => (
              <div key={item.regional} className="rounded-card border border-line p-3">
                <p className="mb-2 text-sm font-semibold text-ink">{item.regional}</p>
                <p className="text-[11px] uppercase tracking-wider text-ink-subtle">Começam mais tarde</p>
                <ul className="mb-3 mt-1 space-y-1">
                  {item.late.length === 0 && <li className="text-xs text-ink-subtle">Sem dados.</li>}
                  {item.late.map((t) => (
                    <li key={t.hubsoftId} className="flex items-center gap-2 text-sm">
                      <span className="min-w-0 flex-1 truncate text-ink-muted" title={t.name}>{t.name}</span>
                      <span className="whitespace-nowrap text-ink tabular-nums">
                        {formatClock(t.firstStartMin)}
                        <LateTag minutes={t.firstStartMin} />
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="text-[11px] uppercase tracking-wider text-ink-subtle">Mais demorados por OS</p>
                <ul className="mt-1 space-y-1">
                  {item.slow.length === 0 && <li className="text-xs text-ink-subtle">Sem dados.</li>}
                  {item.slow.map((t) => (
                    <li key={t.hubsoftId} className="flex items-center gap-2 text-sm">
                      <span className="min-w-0 flex-1 truncate text-ink-muted" title={t.name}>{t.name}</span>
                      <span className="whitespace-nowrap text-ink tabular-nums">{formatMinutes(t.avgSeconds)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title="Todos os técnicos" subtitle="Clique no título da coluna para ordenar">
        <input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Buscar técnico…"
          className="mb-3 w-full max-w-xs rounded-card border border-line-strong bg-canvas px-3 py-2 text-sm text-ink placeholder-ink-subtle focus:outline-none focus:ring-2 focus:ring-brand"
        />
        <div className="max-h-[32rem] overflow-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 bg-surface text-[11px] text-ink-subtle">
              <tr>
                <th className="py-2 pr-3 text-left font-medium uppercase tracking-wider">#</th>
                {header('name', 'Técnico', 'text-left')}
                <th className="py-2 pr-3 text-left font-medium uppercase tracking-wider">Regional</th>
                <th className="py-2 pr-3 text-left font-medium uppercase tracking-wider">Vínculo</th>
                {header('done', 'Realizadas')}
                {header('notDone', 'Não realiz.')}
                {header('rate', 'Taxa')}
                {header('perDay', 'Por dia')}
                {header('avg', 'Tempo médio')}
                {header('start', '1º início')}
                {header('delta', `vs ${data.previousLabel}`)}
              </tr>
            </thead>
            <tbody className="divide-y divide-line tabular-nums">
              {sorted.map((t, index) => (
                <tr key={t.hubsoftId}>
                  <td className="py-1.5 pr-3 text-ink-subtle">{index + 1}</td>
                  <td className="py-1.5 pr-3 text-ink">{t.name}</td>
                  <td className="py-1.5 pr-3 text-ink-muted">{t.regional}</td>
                  <td className="py-1.5 pr-3 text-ink-muted">{t.bond === 'TER' ? 'Terceirizado' : t.bond}</td>
                  <td className="py-1.5 pr-3 text-right text-ink">{nf.format(t.done)}</td>
                  <td className="py-1.5 pr-3 text-right text-ink-muted">{nf.format(t.notDone)}</td>
                  <td className="py-1.5 pr-3 text-right text-ink-muted">{pct(successRate(t.done, t.notDone))}</td>
                  <td className="py-1.5 pr-3 text-right text-ink-muted">{perDay(t).toFixed(1).replace('.', ',')}</td>
                  <td className="py-1.5 pr-3 text-right text-ink-muted">{formatMinutes(t.avgSeconds)}</td>
                  <td className="whitespace-nowrap py-1.5 pr-3 text-right text-ink-muted">
                    {formatClock(t.firstStartMin)}
                    <LateTag minutes={t.firstStartMin} />
                  </td>
                  <td className="whitespace-nowrap py-1.5 pr-3 text-right text-ink-muted">
                    {delta(t) === null ? '—' : `${delta(t)! >= 0 ? '▲ +' : '▼ '}${oneDecimal(delta(t)!)}/dia`}
                  </td>
                </tr>
              ))}
              {sorted.length === 0 && (
                <tr>
                  <td colSpan={11} className="py-4 text-center text-ink-subtle">Nenhum técnico.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
