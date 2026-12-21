import type { Role } from '@prisma/client';
import type { Regional } from '@/lib/regional';

type SessionLike = {
  user?: Record<string, unknown> | null;
} | null;

export type AppSessionUser = {
  id: string;
  name: string;
  email: string;
  role: Role;
  regional: Regional;
};

function isAppSessionUser(
  user: Record<string, unknown> | null | undefined
): user is AppSessionUser {
  return (
    typeof user?.id === 'string' &&
    typeof user?.name === 'string' &&
    typeof user?.email === 'string' &&
    typeof user?.role === 'string' &&
    typeof user?.regional === 'string'
  );
}

/** Usuário da sessão, ou null (para rotas de API que respondem 401). */
export function getSessionUser(session: SessionLike): AppSessionUser | null {
  const user = session?.user;
  return isAppSessionUser(user) ? user : null;
}

export function requireSessionUser(session: SessionLike): AppSessionUser {
  const user = session?.user;
  if (!isAppSessionUser(user)) {
    throw new Error('Não autenticado');
  }

  return user;
}

/** Supervisor ou admin: quem pode mexer em ausência, carga e cadastro. */
export function isManagerRole(role: string | null | undefined) {
  return role === 'SUPERVISOR' || role === 'ADMIN';
}

/* Exige supervisor ou admin (o admin tem todos os poderes do supervisor, em
   todas as regionais). O nome ficou por compatibilidade. */
export function requireSupervisor(session: SessionLike): AppSessionUser {
  const user = requireSessionUser(session);
  if (!isManagerRole(user.role)) {
    throw new Error('Acesso negado: só supervisor ou admin');
  }

  return user;
}
