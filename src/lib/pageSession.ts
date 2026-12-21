import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { authOptions } from '@/lib/auth';
import { requireSessionUser, type AppSessionUser } from '@/lib/session';

// Para páginas: sessão ausente, incompleta ou revogada vai para o login em vez
// de estourar "Não autenticado" na tela de erro.
export async function getPageUser(): Promise<AppSessionUser> {
  const session = await getServerSession(authOptions);
  try {
    return requireSessionUser(session);
  } catch {
    redirect('/login');
  }
}
