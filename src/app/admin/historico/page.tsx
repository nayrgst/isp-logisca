import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { DashboardHeader } from '@/components/DashboardHeader';
import { Footer } from '@/components/Footer';
import { getPageUser } from '@/lib/pageSession';
import { AUDIT_CATEGORIES, type AuditCategory } from '@/lib/audit';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 100;
const TIME_ZONE = 'America/Sao_Paulo';

const ROLE_LABELS: Record<string, string> = { ADMIN: 'Admin', SUPERVISOR: 'Supervisor', OPERATIONAL: 'Operacional' };

const CATEGORY_TONE: Record<string, string> = {
  LOGIN: 'border-line-strong text-ink-muted',
  QUADRO: 'border-brand/40 text-brand',
  CARGA: 'border-warn/40 text-warn',
  CADASTRO: 'border-ok/40 text-ok',
  BLOQUEIO: 'border-danger/40 text-danger',
  ENCERRAMENTO: 'border-line-strong text-ink',
  ADMIN: 'border-danger/60 text-danger',
};

const FAILED_ACTIONS = new Set(['LOGIN_SENHA_ERRADA', 'LOGIN_BLOQUEADO', 'LOGIN_EMAIL_DESCONHECIDO', 'LOGIN_RECUSADO_BLOQUEIO']);

const field =
  'rounded-card border border-line-strong bg-canvas px-3 py-2 text-sm text-ink placeholder-ink-subtle focus:outline-none focus:ring-2 focus:ring-brand';

type Params = Record<string, string | string[] | undefined>;

function one(params: Params, key: string) {
  const value = params[key];
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? '';
}

const isDateKey = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

// Datas do filtro são dias de Brasília (UTC-3, sem horário de verão).
const startOfDay = (key: string) => new Date(`${key}T00:00:00-03:00`);
const endOfDay = (key: string) => new Date(`${key}T23:59:59.999-03:00`);

function formatWhen(date: Date) {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: TIME_ZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
}

export default async function AuditHistoryPage({ searchParams }: { searchParams?: Promise<Params> }) {
  const user = await getPageUser();
  // Só o admin: o supervisor também entra em /admin, mas não aqui.
  if (user.role !== 'ADMIN') redirect('/dashboard');

  const params = (await searchParams) ?? {};
  const filters = {
    usuario: one(params, 'usuario'),
    categoria: one(params, 'categoria'),
    regional: one(params, 'regional'),
    de: one(params, 'de'),
    ate: one(params, 'ate'),
    busca: one(params, 'busca').slice(0, 100),
  };
  const page = Math.max(1, Math.floor(Number(one(params, 'pagina')) || 1));

  const where: Prisma.AuditLogWhereInput = {};
  if (filters.usuario === 'desconhecido') where.userId = null;
  else if (filters.usuario) where.userId = filters.usuario;
  if (filters.categoria in AUDIT_CATEGORIES) where.category = filters.categoria;
  if (filters.regional) where.regional = { contains: filters.regional, mode: 'insensitive' };
  if (isDateKey(filters.de) || isDateKey(filters.ate)) {
    where.createdAt = {
      ...(isDateKey(filters.de) ? { gte: startOfDay(filters.de) } : {}),
      ...(isDateKey(filters.ate) ? { lte: endOfDay(filters.ate) } : {}),
    };
  }
  if (filters.busca) {
    where.OR = [
      { summary: { contains: filters.busca, mode: 'insensitive' } },
      { hubsoftAccount: { contains: filters.busca, mode: 'insensitive' } },
      { userName: { contains: filters.busca, mode: 'insensitive' } },
      { userEmail: { contains: filters.busca, mode: 'insensitive' } },
    ];
  }

  const [rows, total, users] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    }),
    prisma.auditLog.count({ where }),
    prisma.user.findMany({ select: { id: true, name: true, role: true, regional: true }, orderBy: { name: 'asc' } }),
  ]);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const query = (nextPage: number) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) if (value) search.set(key, value);
    if (nextPage > 1) search.set('pagina', String(nextPage));
    const text = search.toString();
    return text ? `/admin/historico?${text}` : '/admin/historico';
  };

  return (
    <div className="flex min-h-screen flex-col bg-canvas">
      <DashboardHeader userName={user.name ?? 'Usuário'} role={user.role} regional="Todas as regionais" isSupervisor canManage />
      <main className="mx-auto w-full max-w-7xl flex-1 p-6">
        <div className="mb-5">
          <h1 className="text-xl font-semibold text-ink">Histórico de ações</h1>
          <p className="mt-1 text-sm text-ink-muted">
            Quem fez o quê no ISP: logins, mudanças no quadro, carga, cadastro, Central de Textos e bloqueios de
            carga (com a conta do Hubsoft usada). Só o admin vê esta página. Registros com mais de 1 ano são apagados.
          </p>
        </div>

        <form method="get" className="mb-5 grid grid-cols-1 gap-3 rounded-panel border border-line bg-surface p-4 sm:grid-cols-2 lg:grid-cols-6">
          <label className="flex flex-col gap-1 text-xs text-ink-subtle">
            Usuário
            <select name="usuario" defaultValue={filters.usuario} className={field}>
              <option value="">Todos</option>
              {users.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} · {ROLE_LABELS[item.role] ?? item.role} {item.role === 'SUPERVISOR' ? item.regional : ''}
                </option>
              ))}
              <option value="desconhecido">Desconhecido (login com email inexistente)</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-ink-subtle">
            Tipo
            <select name="categoria" defaultValue={filters.categoria} className={field}>
              <option value="">Todos</option>
              {(Object.keys(AUDIT_CATEGORIES) as AuditCategory[]).map((key) => (
                <option key={key} value={key}>
                  {AUDIT_CATEGORIES[key]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-ink-subtle">
            Regional
            <input name="regional" defaultValue={filters.regional} placeholder="Ex.: DF02" className={field} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-ink-subtle">
            De
            <input type="date" name="de" defaultValue={filters.de} className={field} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-ink-subtle">
            Até
            <input type="date" name="ate" defaultValue={filters.ate} className={field} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-ink-subtle">
            Buscar
            <input name="busca" defaultValue={filters.busca} placeholder="Técnico, OS, conta Hubsoft…" className={field} />
          </label>
          <div className="flex items-center gap-2 lg:col-span-6">
            <button type="submit" className="rounded-control bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand/90">
              Filtrar
            </button>
            <Link href="/admin/historico" className="rounded-control px-3 py-2 text-sm text-ink-subtle hover:bg-canvas hover:text-ink">
              Limpar
            </Link>
            <span className="ml-auto text-xs text-ink-subtle">
              {total.toLocaleString('pt-BR')} registro{total === 1 ? '' : 's'}
            </span>
          </div>
        </form>

        <div className="rounded-panel border border-line bg-surface p-4">
          {rows.length === 0 ? (
            <p className="text-sm text-ink-subtle">Nenhum registro com esses filtros.</p>
          ) : (
            <div className="max-h-[70vh] overflow-auto">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 z-10 bg-surface text-[11px] uppercase tracking-wider text-ink-subtle">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Quando</th>
                    <th className="py-2 pr-3 font-medium">Quem</th>
                    <th className="py-2 pr-3 font-medium">Tipo</th>
                    <th className="py-2 pr-3 font-medium">O que fez</th>
                    <th className="py-2 pr-3 font-medium">Regional</th>
                    <th className="py-2 pr-3 font-medium">Conta Hubsoft</th>
                    <th className="py-2 font-medium">IP</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.map((row) => (
                    <tr key={row.id} className="align-top">
                      <td className="whitespace-nowrap py-2 pr-3 text-ink-muted">{formatWhen(row.createdAt)}</td>
                      <td className="py-2 pr-3">
                        <span className="text-ink">{row.userName}</span>
                        <span className="block text-xs text-ink-subtle">
                          {row.userRole ? ROLE_LABELS[row.userRole] ?? row.userRole : ''}
                          {row.userEmail ? ` · ${row.userEmail}` : ''}
                        </span>
                      </td>
                      <td className="py-2 pr-3">
                        <span
                          className={`inline-block whitespace-nowrap rounded-full border px-2 py-0.5 text-xs ${CATEGORY_TONE[row.category] ?? 'border-line text-ink-muted'}`}
                        >
                          {AUDIT_CATEGORIES[row.category as AuditCategory] ?? row.category}
                        </span>
                      </td>
                      <td className={`py-2 pr-3 ${FAILED_ACTIONS.has(row.action) ? 'text-danger' : 'text-ink'}`}>{row.summary}</td>
                      <td className="py-2 pr-3 text-ink-muted">{row.regional ?? '—'}</td>
                      <td className="py-2 pr-3 text-ink-muted">{row.hubsoftAccount ?? '—'}</td>
                      <td className="whitespace-nowrap py-2 text-xs text-ink-subtle">{row.ip ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {pages > 1 && (
            <div className="mt-4 flex items-center justify-between text-sm">
              {page > 1 ? (
                <Link href={query(page - 1)} className="rounded-control px-3 py-1.5 text-ink-muted hover:bg-canvas hover:text-ink">
                  ← Mais novos
                </Link>
              ) : (
                <span />
              )}
              <span className="text-xs text-ink-subtle">
                Página {page} de {pages}
              </span>
              {page < pages ? (
                <Link href={query(page + 1)} className="rounded-control px-3 py-1.5 text-ink-muted hover:bg-canvas hover:text-ink">
                  Mais antigos →
                </Link>
              ) : (
                <span />
              )}
            </div>
          )}
        </div>
      </main>
      <Footer />
    </div>
  );
}
