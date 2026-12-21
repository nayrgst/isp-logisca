/*
 * Junta os logins operacionais em um só.
 *
 * Mantém o usuário OPERATIONAL da DF03 (troca o email para operacional@isp.com
 * e o nome para "Operacional", com a mesma senha que já tinha) e apaga os
 * demais usuários OPERATIONAL (o da DF02). O operacional já enxerga as duas
 * regionais e escolhe a que quer no select do quadro, então nada se perde.
 *
 * Sessões abertas dos usuários apagados caem sozinhas em até 5 minutos.
 *
 * Por padrão só mostra o que faria. Para gravar, passe --aplicar:
 *   DATABASE_URL="postgresql://..." npx tsx prisma/scripts/unificar-operacional.ts
 *   DATABASE_URL="postgresql://..." npx tsx prisma/scripts/unificar-operacional.ts --aplicar
 */
import { PrismaClient, Role } from '@prisma/client';

const NEW_EMAIL = 'operacional@isp.com';
const NEW_NAME = 'Operacional';
const shouldApply = process.argv.includes('--aplicar');

const prisma = new PrismaClient();

async function main() {
  const operationals = await prisma.user.findMany({
    where: { role: Role.OPERATIONAL },
    orderBy: { createdAt: 'asc' },
    select: { id: true, email: true, name: true, regional: true },
  });

  console.log(`Usuários operacionais encontrados: ${operationals.length}`);
  operationals.forEach((user) => console.log(`  - ${user.email} (${user.name}, ${user.regional})`));

  if (operationals.length === 0) {
    console.log('Nada a fazer.');
    return;
  }

  const keeper =
    operationals.find((user) => user.email.toLowerCase() === NEW_EMAIL) ??
    operationals.find((user) => user.regional === 'DF03') ??
    operationals[0];
  const toDelete = operationals.filter((user) => user.id !== keeper.id);

  const emailTaken = await prisma.user.findFirst({
    where: { email: { equals: NEW_EMAIL, mode: 'insensitive' }, NOT: { id: keeper.id } },
    select: { email: true, role: true },
  });
  if (emailTaken && !toDelete.some((user) => user.email === emailTaken.email)) {
    throw new Error(`O email ${NEW_EMAIL} já é usado por outro usuário (${emailTaken.role}).`);
  }

  console.log('\nPlano:');
  console.log(`  manter:  ${keeper.email} -> ${NEW_EMAIL} ("${NEW_NAME}"), mesma senha`);
  toDelete.forEach((user) => console.log(`  apagar:  ${user.email}`));

  if (!shouldApply) {
    console.log('\nSimulação: nada foi gravado. Rode de novo com --aplicar para gravar.');
    return;
  }

  await prisma.$transaction([
    prisma.user.deleteMany({ where: { id: { in: toDelete.map((user) => user.id) } } }),
    prisma.user.update({
      where: { id: keeper.id },
      data: { email: NEW_EMAIL, name: NEW_NAME },
    }),
  ]);

  console.log(`\nPronto. Login operacional: ${NEW_EMAIL}`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
