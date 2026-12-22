import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getSessionUser } from '@/lib/session';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

const stamp = (date: Date | null | undefined, count: number) => `${date?.getTime() ?? 0}.${count}`;

// "Mudou alguma coisa no quadro?" em poucos bytes. A tela consulta isto a cada
// 15 s e só recarrega o quadro inteiro (OS, técnicos, planos: alguns MB) quando
// a resposta muda. Recarregar tudo a cada 15 s esgotou o tráfego do Neon.
export async function GET() {
  if (!getSessionUser(await getServerSession(authOptions))) {
    return Response.json({ error: 'Não autenticado' }, { status: 401 });
  }
  const [technicians, cities, plans, removals, orders] = await Promise.all([
    prisma.technician.aggregate({ _max: { updatedAt: true }, _count: { _all: true } }),
    prisma.city.aggregate({ _max: { updatedAt: true }, _count: { _all: true } }),
    prisma.technicianDayPlan.aggregate({ _max: { updatedAt: true }, _count: { _all: true } }),
    prisma.hubsoftLoadRemoval.aggregate({ _max: { createdAt: true }, _count: { _all: true } }),
    prisma.hubsoftOrder.aggregate({ _max: { updatedAt: true }, _count: { _all: true } }),
  ]);
  const version = [
    stamp(technicians._max.updatedAt, technicians._count._all),
    stamp(cities._max.updatedAt, cities._count._all),
    stamp(plans._max.updatedAt, plans._count._all),
    stamp(removals._max.createdAt, removals._count._all),
    stamp(orders._max.updatedAt, orders._count._all),
  ].join('-');
  return Response.json({ version }, { headers: { 'Cache-Control': 'no-store' } });
}
