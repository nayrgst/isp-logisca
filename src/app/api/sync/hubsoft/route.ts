import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getSessionUser, type AppSessionUser } from '@/lib/session';
import {
  getHubsoftSyncStatus,
  isHubsoftFileAvailable,
  syncHubsoftFromFile,
  type HubsoftSyncStatus,
} from '@/lib/hubsoftSync';

export const dynamic = 'force-dynamic';

async function requireUser() {
  return getSessionUser(await getServerSession(authOptions));
}

/* O texto cru de um erro pode trazer caminho de arquivo, nome de tabela ou
   detalhe do Hubsoft. Só o ADMIN vê o detalhe; os demais veem um aviso genérico. */
function statusFor(user: AppSessionUser, status: HubsoftSyncStatus): HubsoftSyncStatus {
  if (user.role === 'ADMIN') return status;
  return {
    ...status,
    lastError: status.lastError ? 'Falha ao gravar os dados do Hubsoft no ISP.' : null,
    collectorError: status.collectorError ? 'Falha na coleta do Hubsoft.' : null,
  };
}

// Estado para o cronômetro: última coleta, próxima prevista, se está coletando.
export async function GET() {
  const user = await requireUser();
  if (!user) {
    return Response.json({ error: 'Não autenticado' }, { status: 401 });
  }
  return Response.json(statusFor(user, await getHubsoftSyncStatus()), {
    headers: { 'Cache-Control': 'no-store' },
  });
}

// "Sincronizar agora": relê o JSON na hora, mesmo sem mudança detectada.
export async function POST() {
  const user = await requireUser();
  if (!user) {
    return Response.json({ error: 'Não autenticado' }, { status: 401 });
  }
  if (!(await isHubsoftFileAvailable())) {
    return Response.json(
      { error: 'Este servidor não tem acesso ao arquivo do coletor. A sincronização roda na máquina do coletor.' },
      { status: 409 }
    );
  }
  try {
    const result = await syncHubsoftFromFile({ force: true });
    return Response.json({ result, status: statusFor(user, await getHubsoftSyncStatus()) });
  } catch (error) {
    console.error('[hubsoft] Falha no "Sincronizar agora":', error);
    return Response.json({ error: 'Falha ao sincronizar. Tente de novo em instantes.' }, { status: 500 });
  }
}
