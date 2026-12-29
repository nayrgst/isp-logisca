import { DashboardHeader } from '@/components/DashboardHeader';
import { Footer } from '@/components/Footer';
import { TimeBlockPanel } from '@/components/hubsoft/TimeBlockPanel';
import { getPageUser } from '@/lib/pageSession';
import { getRegionalScope } from '@/lib/access';
import { getTodayDateKey } from '@/lib/schedule';
import { compareRegionals } from '@/lib/regional';
import { getDeviceAccount } from '@/lib/hubsoft/hubsoftDevice.server';
import { listTimeBlocks, listTimeBlockTechnicians, listUnblocks } from '@/lib/hubsoft/timeBlock.server';

export const dynamic = 'force-dynamic';

export default async function TimeBlockPage({
  searchParams,
}: {
  searchParams: Promise<{ aba?: string; regional?: string }>;
}) {
  const params = await searchParams;
  const user = await getPageUser();
  const isSupervisor = user.role === 'SUPERVISOR';
  const scope = getRegionalScope(user);

  // Só abre para quem entrou com a conta do Hubsoft: antes disso, nada da página vai para o navegador.
  const account = await getDeviceAccount(user.id);
  const connected = account?.status === 'OK';
  const [technicians, blocks, unblocks] = connected
    ? await Promise.all([listTimeBlockTechnicians(scope), listTimeBlocks(scope), listUnblocks(scope)])
    : [[], [], []];
  const regionals = Array.from(new Set(technicians.map((technician) => technician.regional))).sort(compareRegionals);

  return (
    <div className="flex min-h-screen flex-col bg-canvas">
      <DashboardHeader
        userName={user.name ?? 'Usuário'}
        role={user.role}
        regional={isSupervisor ? user.regional : 'Todas as regionais'}
        isSupervisor={isSupervisor}
        canManage={user.role === 'SUPERVISOR' || user.role === 'ADMIN'}
      />
      <main className="flex-1">
        <TimeBlockPanel
          key={connected ? 'conectado' : 'entrada'}
          technicians={technicians}
          regionals={regionals}
          defaultRegional={
            params.regional && regionals.includes(params.regional)
              ? params.regional
              : regionals.includes(user.regional)
                ? user.regional
                : (regionals[0] ?? '')
          }
          initialTab={params.aba === 'desbloqueio' ? 'DESBLOQUEIO' : 'BLOQUEIO'}
          initialBlocks={blocks}
          initialUnblocks={unblocks}
          initialAccount={account}
          todayDateKey={getTodayDateKey()}
        />
      </main>
      <Footer />
    </div>
  );
}
