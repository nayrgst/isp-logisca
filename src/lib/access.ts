import { isValidRegionalCode, type Regional } from '@/lib/regional';

/* Quais regionais o usuário enxerga. Supervisor: só a dele. Operacional e
   admin: todas (as que existirem no banco). */
export type RegionalScope = Regional[] | 'ALL';

export function getRegionalScope(user: { role: string; regional: Regional }): RegionalScope {
  return user.role === 'SUPERVISOR' ? [user.regional] : 'ALL';
}

/* Regional em que um supervisor/admin está mexendo no cadastro: a do
   supervisor; o admin escolhe (vem da tela de Administração). */
export function resolveManagedRegional(
  user: { role: string; regional: Regional },
  requested?: string | null
): Regional {
  if (user.role !== 'ADMIN') return user.regional;
  if (!requested || !isValidRegionalCode(requested)) throw new Error('Escolha a regional');
  return requested;
}

/** Filtro Prisma `where` para o escopo: `{}` quando enxerga tudo. */
export function regionalWhere(scope: RegionalScope): { regional?: { in: Regional[] } } {
  return scope === 'ALL' ? {} : { regional: { in: scope } };
}

/** Restringe o escopo às regionais escolhidas no select ("ALL" ou nada = sem restrição). */
export function narrowScope(scope: RegionalScope, view?: string | string[] | null): RegionalScope {
  const views = (Array.isArray(view) ? view : view ? [view] : []).filter(
    (item): item is string => typeof item === 'string' && item !== 'ALL'
  );
  if (views.length === 0) return scope;
  return scope === 'ALL' ? views : scope.filter((regional) => views.includes(regional));
}
