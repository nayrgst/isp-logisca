import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getSessionUser } from '@/lib/session';
import { getHubsoftSyncStatus, isHubsoftFileAvailable, syncHubsoftFromFile } from '@/lib/hubsoftSync';

export const dynamic = 'force-dynamic';

async function requireUser() {
  return getSessionUser(await getServerSession(authOptions));
}

// Estado para o cronômetro: última coleta, próxima prevista, se está coletando.
export async function GET() {
  if (!(await requireUser())) {
    return Response.json({ error: 'Não autenticado' }, { status: 401 });
  }
  return Response.json(await getHubsoftSyncStatus(), { headers: { 'Cache-Control': 'no-store' } });
}

// "Sincronizar agora": relê o JSON na hora, mesmo sem mudança detectada.
export async function POST() {
  if (!(await requireUser())) {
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
    return Response.json({ result, status: await getHubsoftSyncStatus() });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'Falha ao sincronizar' },
      { status: 500 }
    );
  }
}
