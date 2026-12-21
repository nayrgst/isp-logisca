import { DashboardHeader } from '@/components/DashboardHeader';
import { ClosurePanel } from '@/components/ClosurePanel';
import { Footer } from '@/components/Footer';
import { getPageUser } from '@/lib/pageSession';
import { getMonthlyClosureCounts } from '@/app/actions/closure';
import { getTodayDateKey } from '@/lib/schedule';
import { listRegionals } from '@/lib/regionals.server';

export const dynamic = 'force-dynamic';

export default async function ClosurePage() {
  const user = await getPageUser();
  const { counts, monthLabel } = await getMonthlyClosureCounts();
  const todayDateKey = getTodayDateKey();
  const isSupervisor = user.role === 'SUPERVISOR';
  const regionals = await listRegionals();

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
        <ClosurePanel
          initialCounts={counts}
          monthLabel={monthLabel}
          todayDateKey={todayDateKey}
          defaultRegional={user.regional}
          followBoardRegional={!isSupervisor}
          regionals={regionals}
        />
      </main>
      <Footer />
    </div>
  );
}
