import Link from 'next/link';
import { prisma } from '@/lib/prisma';
import { DashboardHeader } from '@/components/DashboardHeader';
import { Footer } from '@/components/Footer';
import { ReportView } from '@/components/reports/ReportView';
import { getPageUser } from '@/lib/pageSession';
import { getRegionalScope, narrowScope } from '@/lib/access';
import { compareRegionals, isValidRegionalCode } from '@/lib/regional';
import { getTodayDateKey } from '@/lib/schedule';
import { isManagerRole } from '@/lib/session';
import { loadReport } from '@/lib/reports.server';
import { PERIOD_LABELS, shortDay, type ReportPeriod } from '@/lib/reports';

export const dynamic = 'force-dynamic';

type Params = Record<string, string | string[] | undefined>;

function one(params: Params, key: string) {
  const value = params[key];
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? '';
}

const field =
  'rounded-card border border-line-strong bg-canvas px-3 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-brand';

/* Relatórios de produtividade: todos os usuários. Supervisor vê só a regional
   dele; operacional e admin escolhem a regional (ou todas). */
export default async function ReportsPage({ searchParams }: { searchParams?: Promise<Params> }) {
  const user = await getPageUser();
  const params = (await searchParams) ?? {};
  const today = getTodayDateKey();

  const periodParam = one(params, 'periodo');
  const period: ReportPeriod = periodParam === 'semana' || periodParam === 'mes' ? periodParam : 'dia';
  const dateParam = one(params, 'data');
  const day = /^\d{4}-\d{2}-\d{2}$/.test(dateParam) && dateParam <= today ? dateParam : today;

  const baseScope = getRegionalScope(user);
  const isSupervisor = user.role === 'SUPERVISOR';
  let regionalOptions: string[] = [];
  if (!isSupervisor) {
    const rows = await prisma.technician.findMany({ distinct: ['regional'], select: { regional: true } });
    regionalOptions = rows.map((row) => row.regional).filter(isValidRegionalCode).sort(compareRegionals);
  }
  const regionalParam = one(params, 'regional');
  const regional = !isSupervisor && regionalOptions.includes(regionalParam) ? regionalParam : '';
  const scope = regional ? narrowScope(baseScope, regional) : baseScope;

  const data = await loadReport(period, day, scope, today);

  const href = (next: Partial<{ periodo: string; data: string; regional: string }>) => {
    const search = new URLSearchParams();
    const merged = { periodo: period, data: day, regional, ...next };
    if (merged.periodo !== 'dia') search.set('periodo', merged.periodo);
    if (merged.data !== today) search.set('data', merged.data);
    if (merged.regional) search.set('regional', merged.regional);
    const text = search.toString();
    return text ? `/relatorios?${text}` : '/relatorios';
  };

  return (
    <div className="flex min-h-screen flex-col bg-canvas">
      <DashboardHeader
        userName={user.name ?? 'Usuário'}
        role={user.role}
        regional={isSupervisor ? user.regional : 'Todas as regionais'}
        isSupervisor={isSupervisor}
        canManage={isManagerRole(user.role)}
      />
      <main className="mx-auto w-full max-w-7xl flex-1 p-6">
        <div className="mb-4">
          <h1 className="text-xl font-semibold text-ink">Relatórios</h1>
          <p className="mt-1 text-sm text-ink-muted">
            Produtividade dos técnicos · {data.label} · {regional || (isSupervisor ? user.regional : 'todas as regionais')}
          </p>
        </div>

        <form method="get" className="mb-5 flex flex-wrap items-end gap-3">
          <div className="flex rounded-card border border-line-strong p-0.5" role="group" aria-label="Período">
            {(Object.keys(PERIOD_LABELS) as ReportPeriod[]).map((key) => (
              <Link
                key={key}
                href={href({ periodo: key })}
                aria-current={key === period ? 'page' : undefined}
                className={`rounded-control px-4 py-1.5 text-sm font-medium ${
                  key === period ? 'bg-brand text-white' : 'text-ink-muted hover:bg-surface hover:text-ink'
                }`}
              >
                {PERIOD_LABELS[key]}
              </Link>
            ))}
          </div>
          {period !== 'dia' && <input type="hidden" name="periodo" value={period} />}
          <label className="flex flex-col gap-1 text-xs text-ink-subtle">
            {period === 'dia' ? 'Dia' : period === 'semana' ? 'Um dia da semana' : 'Um dia do mês'}
            <input type="date" name="data" defaultValue={day} max={today} className={field} />
          </label>
          {!isSupervisor && (
            <label className="flex flex-col gap-1 text-xs text-ink-subtle">
              Regional
              <select name="regional" defaultValue={regional} className={field}>
                <option value="">Todas</option>
                {regionalOptions.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button type="submit" className="rounded-control bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand/90">
            Ver
          </button>
          {day !== today && (
            <Link href={href({ data: today })} className="rounded-control px-3 py-2 text-sm text-ink-subtle hover:bg-surface hover:text-ink">
              Voltar para hoje
            </Link>
          )}
        </form>

        <ReportView data={data} showRegional={!isSupervisor && !regional} />

        <p className="mt-6 text-xs text-ink-subtle">
          Fonte: OS finalizadas no Hubsoft{data.oldestDay ? `, guardadas desde ${shortDay(data.oldestDay)}` : ''} (o histórico
          fica 2 meses). Realizada = finalizada sem motivo de não realização (cliente cancelou, não localizado,
          inviabilidade…). OS em dupla conta para os dois técnicos no ranking e uma vez nos totais. Tempo médio: do
          início ao fim da OS realizada, desconsiderando registros com menos de 5 min (OS aberta e fechada de uma vez no fim) ou mais de 8 h. Contas de equipe
          (área técnica, recepção, infra) entram nos totais, não no ranking. Início do dia: horário em que a 1ª OS do
          dia foi iniciada no Hubsoft, só em dias com 3 ou mais OS (quem só registra no fim do dia aparece como tarde). Evolução: OS realizadas por
          dia trabalhado, comparadas com o período anterior do mesmo tamanho.
        </p>
      </main>
      <Footer />
    </div>
  );
}
