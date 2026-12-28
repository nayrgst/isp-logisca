import { DashboardHeader } from '@/components/DashboardHeader';
import { Footer } from '@/components/Footer';
import { TimeBlockPanel } from '@/components/hubsoft/TimeBlockPanel';
import { getPageUser } from '@/lib/pageSession';
import { getRegionalScope } from '@/lib/access';
import { getTodayDateKey } from '@/lib/schedule';
import { compareRegionals } from '@/lib/regional';
import { listTimeBlocks, listTimeBlockTechnicians } from '@/lib/hubsoft/timeBlock.server';

export const dynamic = 'force-dynamic';

export default async function TimeBlockPage() {
  const user = await getPageUser();
  const isSupervisor = user.role === 'SUPERVISOR';
  const scope = getRegionalScope(user);

  const [technicians, blocks] = await Promise.all([listTimeBlockTechnicians(scope), listTimeBlocks(scope)]);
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
          technicians={technicians}
          regionals={regionals}
          defaultRegional={regionals.includes(user.regional) ? user.regional : (regionals[0] ?? '')}
          initialBlocks={blocks}
          todayDateKey={getTodayDateKey()}
        />
      </main>
      <Footer />
    </div>
  );
}
