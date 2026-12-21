import { prisma } from '@/lib/prisma';
import { compareRegionals, NO_REGIONAL, type Regional } from '@/lib/regional';

/** Regionais existentes (cidades e técnicos), em ordem: DF01, DF02, ..., GO01... */
export async function listRegionals(): Promise<Regional[]> {
  const [cities, technicians] = await Promise.all([
    prisma.city.findMany({ distinct: ['regional'], select: { regional: true } }),
    prisma.technician.findMany({ distinct: ['regional'], select: { regional: true } }),
  ]);
  return Array.from(
    new Set([...cities, ...technicians].map((row) => row.regional).filter((r) => r !== NO_REGIONAL))
  ).sort(compareRegionals);
}
